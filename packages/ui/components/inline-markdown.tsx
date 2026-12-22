import {
  isCodeFilePath,
  isCodeFilePathStrict,
  CODE_PATH_BARE_REGEX,
  parseCodePath,
} from "@plannotator/core/code-file";
import { forgeRefLinks } from "@plannotator/core/forge-refs";
import React, {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { createPortal } from "react-dom";

import { useFenceTheme } from "../hooks/use-fence-theme";
import { useMathRenderer } from "../hooks/use-math-renderer";
import type { ValidationEntry } from "../hooks/use-validated-code-paths";
import { ensureHighlight, highlightToHtml } from "../utils/code-highlight";
import { transformPlainText } from "../utils/inline-transforms";
import { hasLinkedDocExtension } from "../utils/markdown-extensions";
import { normalizeMathTex, renderMathToHtml } from "../utils/math";
import { CodeFilePicker } from "./code-file-picker";
import { useCodePathValidation } from "./code-path-validation-context";
import type { CodePathValidationContextValue } from "./code-path-validation-context";
import {
  UNAVAILABLE_IMAGE_CLASS,
  useImageResolver,
} from "./image-resolver-context";
import { getImageSrc } from "./image-thumbnail";
import {
  isLocalLinkTarget,
  isNewTabClick,
  useLocalLinkResolver,
} from "./local-link-context";

export interface DocPreviewResult {
  contents?: string;
  markdown?: string;
  filepath?: string;
}
export type DocPreviewFetcher = (
  path: string,
  base?: string
) => Promise<DocPreviewResult | null>;

/**
 * Default code-file hover-preview fetcher — Plannotator's `/api/doc` behavior, verbatim.
 */
const defaultDocPreviewFetcher: DocPreviewFetcher = async (path, base) => {
  const params = new URLSearchParams({ path });
  if (base) {
    params.set("base", base);
  }
  const res = await fetch(`/api/doc?${params}`);
  return await res.json();
};

// Module-level fetcher, stable identity. Defaults to Plannotator's `/api/doc`.
// A host (e.g. Workspaces) calls setDocPreviewFetcher once at startup to load
// hover previews from its own backend.
let docPreviewFetcher: DocPreviewFetcher = defaultDocPreviewFetcher;

/** Override how code-file hover previews are fetched. Call once at app startup. */
export const setDocPreviewFetcher = (fetcher: DocPreviewFetcher): void => {
  docPreviewFetcher = fetcher;
};

/** Reset to the default (Plannotator `/api/doc`) fetcher. Mainly for tests. */
export const resetDocPreviewFetcher = (): void => {
  docPreviewFetcher = defaultDocPreviewFetcher;
};

/** Read the active fetcher at call time (so a late override is honored). */
export const getDocPreviewFetcher = (): DocPreviewFetcher => docPreviewFetcher;

/**
 * Decide how a candidate code-file path should render based on validation state:
 *   - 'link'           → clickable, opens directly via onOpenCodeFile(resolvedOrInput)
 *   - 'ambiguous-link' → clickable, opens a picker over `matches`
 *   - 'plain'          → not a link (file does not exist anywhere in the repo)
 *
 * No provider or `ready: false` falls back to optimistic 'link' behavior.
 */
const gateCodePath = (
  candidate: string,
  validation: CodePathValidationContextValue | null
):
  | { render: "link"; resolved?: string }
  | { render: "ambiguous-link"; matches: string[] }
  | { render: "plain" } => {
  if (!validation || !validation.ready) {
    return { render: "link" };
  }
  const entry = validation.validated.get(candidate);
  // If the validator is ready but has no entry for this candidate, the
  // extractor intentionally excluded it (e.g., inside an HTML comment or
  // fenced code block). Demote rather than optimistically linking.
  if (!entry) {
    return { render: "plain" };
  }
  switch (entry.status) {
    case "found": {
      return {
        render: "link",
        resolved: (entry as Extract<ValidationEntry, { status: "found" }>)
          .resolved,
      };
    }
    case "ambiguous": {
      return {
        render: "ambiguous-link",
        matches: (entry as Extract<ValidationEntry, { status: "ambiguous" }>)
          .matches,
      };
    }
    case "unavailable": {
      return { render: "link" };
    }
    case "missing": {
      return { render: "plain" };
    }
    default: {
      return { render: "link" };
      // unknown status — degrade to optimistic
    }
  }
};

const extToLanguage = (filepath: string): string | undefined => {
  const ext = filepath.split(".").pop()?.toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    py: "python",
    rb: "ruby",
    rs: "rust",
    go: "go",
    java: "java",
    css: "css",
    scss: "scss",
    json: "json",
    yml: "yaml",
    yaml: "yaml",
    sql: "sql",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    md: "markdown",
    html: "html",
    xml: "xml",
    toml: "toml",
    swift: "swift",
    kt: "kotlin",
  };
  return ext ? map[ext] : undefined;
};

const CodeSnippetPreview: React.FC<{
  anchorEl: HTMLElement | null;
  contents: string;
  filepath: string;
  line: number;
  lineEnd?: number | undefined;
  onMouseEnter?: (() => void) | undefined;
  onMouseLeave?: (() => void) | undefined;
}> = ({
  anchorEl,
  contents,
  filepath,
  line,
  lineEnd,
  onMouseEnter,
  onMouseLeave,
}) => {
  const allLines = contents.split("\n");
  const start = Math.max(0, line - 1);
  const end = Math.min(allLines.length, lineEnd ?? line);
  const snippet = allLines.slice(start, end).join("\n");

  const fenceTheme = useFenceTheme();
  // Bumped once the grammar is attached, to re-run the memo below with the
  // highlighter warm. Until then the snippet renders as plain text — no
  // auto-detection, and an unknown extension simply stays plain.
  const [highlighterGeneration, setHighlighterGeneration] = useState(0);
  const lang = extToLanguage(filepath);

  useEffect(() => {
    if (!lang) {
      return;
    }
    let cancelled = false;
    void ensureHighlight(lang, fenceTheme).then((ok) => {
      if (ok && !cancelled) {
        setHighlighterGeneration((n) => n + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [lang, fenceTheme]);

  const highlightedLines = useMemo(() => {
    // Highlight the snippet as one unit so multi-line constructs (block
    // comments, template literals) tokenise correctly, then split back into
    // rows: the highlighter joins lines with "\n" and never emits one inside a
    // span, so the split is exact.
    // highlighterGeneration is the "grammar just became available" signal.
    const html =
      lang && highlighterGeneration >= 0
        ? highlightToHtml(snippet, lang, fenceTheme)
        : null;
    if (html !== null) {
      return html.split("\n");
    }
    return snippet
      .split("\n")
      .map((line) =>
        line
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
      );
  }, [snippet, lang, fenceTheme, highlighterGeneration]);

  if (!anchorEl) {
    return null;
  }

  const rect = anchorEl.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  const showAbove = spaceBelow < 200 && rect.top > spaceBelow;
  const top = showAbove ? undefined : rect.bottom + 4;
  const bottom = showAbove ? window.innerHeight - rect.top + 4 : undefined;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - 520));

  return createPortal(
    <div
      className="border-border bg-card fixed z-[9999] flex flex-col rounded-lg border shadow-xl"
      style={{
        top,
        bottom,
        left,
        maxWidth: "min(600px, 90vw)",
        maxHeight: "300px",
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="border-border/50 text-muted-foreground flex flex-shrink-0 items-center justify-between gap-4 border-b px-3 py-1.5 font-mono text-[10px]">
        <span>{filepath.split("/").pop()}</span>
        <span className="opacity-60">
          {lineEnd && lineEnd !== line
            ? `lines ${line}–${lineEnd}`
            : `line ${line}`}
        </span>
      </div>
      <div
        className="code-snippet-preview min-h-0 overflow-auto text-[12px] leading-5"
        style={{ padding: 0, background: "var(--code-bg, #1e293b)" }}
      >
        <table className="w-full border-collapse">
          <tbody>
            {snippet.split("\n").map((_, i) => (
              <tr key={start + i} className="hover:bg-white/5">
                <td
                  className="text-muted-foreground/40 w-8 py-0 pr-3 pl-3 text-right align-top font-mono whitespace-nowrap select-none"
                  style={{ userSelect: "none" }}
                >
                  {start + i + 1}
                </td>
                <td
                  className="py-0 pr-3 font-mono whitespace-pre"
                  dangerouslySetInnerHTML={{
                    __html: highlightedLines[i] ?? "",
                  }}
                />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>,
    document.body
  );
};

const CodeFileLink: React.FC<{
  candidate: string;
  display: string;
  onOpenCodeFile: (path: string) => void;
  baseDir?: string | undefined;
}> = ({ candidate, display, onOpenCodeFile, baseDir }) => {
  const validation = useCodePathValidation();
  const gate = gateCodePath(candidate, validation);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hoverPreview, setHoverPreview] = useState<{
    contents: string;
    filepath: string;
  } | null>(null);
  const hoverPreviewRef = useRef(hoverPreview);
  hoverPreviewRef.current = hoverPreview;
  const anchorRef = useRef<HTMLElement | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parsed = parseCodePath(candidate);
  const hasLineRef = parsed.line != null;

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => {
      setHoverPreview(null);
    }, 200);
  }, [cancelHide]);

  const handleMouseEnter = useCallback(() => {
    if (!hasLineRef || gate.render === "plain") {
      return;
    }
    cancelHide();
    if (hoverPreviewRef.current) {
      return;
    }
    showTimerRef.current = setTimeout(async () => {
      try {
        const data = await docPreviewFetcher(candidate, baseDir);
        if (data?.contents) {
          setHoverPreview({
            contents: data.contents,
            filepath: data.filepath ?? candidate,
          });
        }
      } catch {}
    }, 150);
  }, [candidate, hasLineRef, gate.render, cancelHide, baseDir]);

  const handleMouseLeave = useCallback(() => {
    if (showTimerRef.current) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    scheduleHide();
  }, [scheduleHide]);

  const handlePreviewEnter = useCallback(() => {
    cancelHide();
  }, [cancelHide]);

  const handlePreviewLeave = useCallback(() => {
    scheduleHide();
  }, [scheduleHide]);

  useEffect(
    () => () => {
      if (showTimerRef.current) {
        clearTimeout(showTimerRef.current);
      }
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }
    },
    []
  );

  if (gate.render === "plain") {
    return (
      <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-sm">
        {display}
      </code>
    );
  }

  const isAmbiguous = gate.render === "ambiguous-link";
  const lineSuffix =
    parsed.line == null
      ? ""
      : `:${parsed.line}${parsed.lineEnd == null ? "" : `-${parsed.lineEnd}`}`;
  const handleClick = () => {
    handleMouseLeave();
    if (isAmbiguous) {
      setPickerOpen(true);
      return;
    }
    const resolvedPath =
      gate.render === "link" && gate.resolved ? gate.resolved : candidate;
    onOpenCodeFile(
      gate.render === "link" && gate.resolved
        ? resolvedPath + lineSuffix
        : candidate
    );
  };

  return (
    <>
      <code
        ref={(el) => {
          anchorRef.current = el;
        }}
        role="button"
        tabIndex={0}
        data-ambiguous={isAmbiguous ? "true" : undefined}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleClick();
          }
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="code-file-link bg-muted hover:text-primary inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-sm transition-colors"
        title={
          isAmbiguous ? `${display} — multiple matches` : `View: ${display}`
        }
      >
        {display}
        <CodeFileIcon />
        {isAmbiguous && (
          <sup className="-ml-0.5 text-[0.6rem] opacity-70">
            {(gate as { matches: string[] }).matches.length}
          </sup>
        )}
      </code>
      {hoverPreview && parsed.line != null && (
        <CodeSnippetPreview
          anchorEl={anchorRef.current}
          contents={hoverPreview.contents}
          filepath={hoverPreview.filepath}
          line={parsed.line}
          lineEnd={parsed.lineEnd}
          onMouseEnter={handlePreviewEnter}
          onMouseLeave={handlePreviewLeave}
        />
      )}
      {pickerOpen && isAmbiguous && (
        <CodeFilePicker
          anchorEl={anchorRef.current}
          matches={(gate as { matches: string[] }).matches}
          onPick={(path) => {
            setPickerOpen(false);
            onOpenCodeFile(path + lineSuffix);
          }}
          onDismiss={() => {
            setPickerOpen(false);
          }}
        />
      )}
    </>
  );
};

const DANGEROUS_PROTOCOL = /^\s*(javascript|data|vbscript|file)\s*:/iu;
const sanitizeLinkUrl = (url: string): string | null => {
  if (DANGEROUS_PROTOCOL.test(url)) {
    return null;
  }
  return url;
};

const CodeFileIcon = () => (
  <svg
    className="h-3 w-3 flex-shrink-0 opacity-50"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2}
    aria-hidden="true"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"
    />
  </svg>
);

const InlineMath: React.FC<{ tex: string }> = ({ tex }) => {
  const normalizedTex = normalizeMathTex(tex);
  const renderer = useMathRenderer();
  const html = useMemo(
    () => renderMathToHtml(normalizedTex, false, renderer),
    [normalizedTex, renderer]
  );

  // Same wrapper in both branches (see MathBlock): the placeholder carries the
  // attributes annotation restore keys on, with the TeX as a text child.
  if (html === null) {
    return (
      <span
        className="math-inline math-annotatable text-foreground"
        data-math-tex={normalizedTex}
        data-math-display="false"
        aria-label={normalizedTex}
      >
        {normalizedTex}
      </span>
    );
  }

  return (
    <span
      className="math-inline math-annotatable text-foreground"
      data-math-tex={normalizedTex}
      data-math-display="false"
      aria-label={normalizedTex}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

const canRenderSpacedDollarMath = (tex: string): boolean => {
  const trimmed = normalizeMathTex(tex);
  if (!trimmed) {
    return false;
  }
  if (!/^\s|\s$/u.test(tex)) {
    return true;
  }
  return (
    /\\[a-zA-Z]+/u.test(trimmed) ||
    /[=^_{}+\-*/<>|]/u.test(trimmed) ||
    /^[a-zA-Z]$/u.test(trimmed)
  );
};

// Trim trailing sentence punctuation from a bare URL, but keep closing
// brackets when they balance an opener inside the URL (Wikipedia-style
// https://…/Function_(mathematics) should keep its closing paren).
export const trimUrlTail = (url: string): string => {
  const balanced = (u: string, close: string, open: string): boolean => {
    let closes = 0;
    let opens = 0;
    for (const c of u) {
      if (c === open) {
        opens += 1;
      } else if (c === close) {
        closes += 1;
      }
    }
    return opens >= closes;
  };
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (!last || !/[.,;:!?)\]}>"']/u.test(last)) {
      break;
    }
    if (last === ")" && balanced(url, ")", "(")) {
      break;
    }
    if (last === "]" && balanced(url, "]", "[")) {
      break;
    }
    if (last === "}" && balanced(url, "}", "{")) {
      break;
    }
    url = url.slice(0, -1);
  }
  return url;
};

// Scan a plain-text chunk for bare https?:// URLs and bare code file paths
// at word boundaries, emitting them as interactive nodes. Surrounding text
// passes through transformPlainText for emoji shortcodes + smart punctuation.
const emitPlainTextWithBareUrls = (
  text: string,
  previousChar: string,
  parts: React.ReactNode[],
  nextKey: () => number,
  onOpenCodeFile?: (path: string) => void,
  validation?: CodePathValidationContextValue | null,
  baseDir?: string
): void => {
  if (text.length === 0) {
    return;
  }

  type Span =
    | { start: number; end: number; kind: "url"; value: string }
    | { start: number; end: number; kind: "path"; value: string };
  const spans: Span[] = [];

  // Collect bare URLs
  const urlRe = /https?:\/\/[^\s<>"']+/gu;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(text)) !== null) {
    const before = m.index === 0 ? previousChar : (text[m.index - 1] ?? "");
    if (/\w/u.test(before)) {
      continue;
    }
    const url = trimUrlTail(m[0]);
    const safe = url.length > 0 ? sanitizeLinkUrl(url) : null;
    if (!safe) {
      continue;
    }
    spans.push({
      start: m.index,
      end: m.index + url.length,
      kind: "url",
      value: url,
    });
    urlRe.lastIndex = m.index + url.length;
  }

  // Collect bare code file paths (require /)
  if (onOpenCodeFile) {
    const pathRe = new RegExp(CODE_PATH_BARE_REGEX.source, "g");
    while ((m = pathRe.exec(text)) !== null) {
      const before = m.index === 0 ? previousChar : (text[m.index - 1] ?? "");
      if (/\w/u.test(before)) {
        continue;
      }
      const candidate = m[0];
      if (!isCodeFilePathStrict(candidate)) {
        continue;
      }
      const overlaps = spans.some(
        (s) => m!.index < s.end && m!.index + candidate.length > s.start
      );
      if (overlaps) {
        continue;
      }
      spans.push({
        start: m.index,
        end: m.index + candidate.length,
        kind: "path",
        value: candidate,
      });
    }
  }

  if (spans.length === 0) {
    parts.push(transformPlainText(text));
    return;
  }

  spans.sort((a, b) => a.start - b.start);

  let last = 0;
  for (const span of spans) {
    if (span.start > last) {
      parts.push(transformPlainText(text.slice(last, span.start)));
    }
    if (span.kind === "url") {
      parts.push(
        <a
          key={nextKey()}
          href={span.value}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:text-primary/80 underline underline-offset-2"
        >
          {span.value}
        </a>
      );
    } else {
      const cleanPath = span.value.replace(/#.*$/u, "");
      const gate = gateCodePath(cleanPath, validation ?? null);
      if (gate.render === "plain") {
        // Bare prose, file doesn't exist — emit as plain text, no link styling.
        parts.push(transformPlainText(span.value));
      } else {
        parts.push(
          <CodeFileLink
            key={nextKey()}
            candidate={cleanPath}
            display={span.value}
            onOpenCodeFile={onOpenCodeFile!}
            baseDir={baseDir}
          />
        );
      }
    }
    last = span.end;
  }
  if (last < text.length) {
    parts.push(transformPlainText(text.slice(last)));
  }
};

/** An image a host resolver chose; a load failure shows the placeholder. */
const HostResolvedImage: React.FC<{
  src: string;
  alt: string;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
}> = ({ src, alt, onImageClick }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) {
    return (
      <span
        className={UNAVAILABLE_IMAGE_CLASS}
        title="Image could not be loaded"
        data-image-unavailable=""
      >
        {alt || "Image"}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      className="my-2 max-w-full cursor-zoom-in rounded"
      loading="lazy"
      onError={() => {
        setFailedSrc(src);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onImageClick?.(src, alt);
      }}
    />
  );
};

/**
 * Scanner that walks a text string and emits React nodes for inline markdown:
 * emphasis (**bold**, *italic*, _italic_, ***both***), `code`, ~~strikethrough~~,
 * [label](url) / ![alt](src) / <autolink>, bare https:// URLs, [[wiki-links]],
 * inline math ($...$), hex color swatches (#fff / #123abc), @mentions, #issue-refs, and backslash
 * escapes. Plain-text chunks outside these patterns pass through
 * `transformPlainText` for emoji shortcodes + smart punctuation.
 */
export const InlineMarkdown: React.FC<{
  text: string;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  /**
   * SYNCHRONOUS wiki-link resolution (host-backed, e.g. an in-memory cache).
   * Called with the RAW stored target of a `[[target]]` / `[[target|label]]`
   * wiki-link — before any path normalization (no `.md` appended), so opaque
   * ids like `doc_01XYZ` arrive verbatim.
   *
   * Absent, or returning null/undefined → exactly today's rendering (stored
   * label, live link). `label` → displayed instead of the stored label (the
   * stored label is the fallback, the target the last resort). `status:
   * 'deleted'` → a muted, non-interactive span (no anchor, no link icon,
   * `onOpenLinkedDoc` is NOT wired) titled "Document deleted".
   *
   * Deliberately sync-only: no async variant, no loading states. Back it
   * with a cache you keep hydrated.
   */
  resolveLinkedDoc?:
    | ((
        target: string
      ) => { label?: string; status?: "active" | "deleted" } | null)
    | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  /** Repo path (`owner/repo`, `group/sub/project`) bare `#123` / `@user` refs link into. */
  githubRepo?: string | undefined;
  /** Host of that repo's git remote; picks the forge refs link to. Absent means github.com. */
  repoHost?: string | undefined;
}> = ({
  text,
  onOpenLinkedDoc,
  resolveLinkedDoc,
  onOpenCodeFile,
  onNavigateAnchor,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
}) => {
  const validation = useCodePathValidation();
  const resolveLocalLink = useLocalLinkResolver();
  const resolveImage = useImageResolver();
  const refLinks = forgeRefLinks({
    ...(githubRepo === undefined ? {} : { display: githubRepo }),
    ...(repoHost === undefined ? {} : { host: repoHost }),
  });
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;
  let previousChar = "";

  while (remaining.length > 0) {
    // HTML comments: skip entirely — they should be invisible per CommonMark.
    // The parser doesn't recognize <!-- --> as a block-level construct, so
    // comments inside paragraphs land here. Without this, path detection
    // would linkify paths inside comments.
    let match = /^<!--[\s\S]*?-->/u.exec(remaining);
    if (match) {
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // Inline math: \( ... \) or $...$ — require non-space content and avoid
    // display fences.
    if (remaining.startsWith("\\(")) {
      let end = -1;
      for (let i = 2; i < remaining.length - 1; i += 1) {
        if (remaining[i] === "\\" && remaining[i + 1] === ")") {
          if (i > 0 && remaining[i - 1] === "\\") {
            continue;
          }
          end = i;
          break;
        }
      }
      if (end > 1) {
        const tex = remaining.slice(2, end);
        if (tex.trim()) {
          parts.push(<InlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 2);
          previousChar = ")";
          continue;
        }
      }
    }

    // Backslash escaping: \. \* \_ \` \[ \~ \$ etc. — emit literal char, hide backslash
    match = /^\\([\\*_`\[\]~!.()\-#>+|{}&$])/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(match[1]);
      remaining = remaining.slice(2);
      previousChar = match[1];
      continue;
    }

    // Inline math: $...$ — require non-space content and avoid $$ display fences.
    if (
      remaining.startsWith("$") &&
      previousChar !== "$" &&
      !remaining.startsWith("$$")
    ) {
      let end = -1;
      for (let i = 1; i < remaining.length; i += 1) {
        if (remaining[i] === "\\") {
          i += 1;
          continue;
        }
        if (remaining[i] === "$") {
          end = i;
          break;
        }
      }
      if (end > 1) {
        const tex = remaining.slice(1, end);
        // Money guard: `$A$B` where a digit immediately follows the closing `$`
        // is almost always two currency amounts ("$5-$10", "$50,000-$100,000",
        // "$5/mo and tier B is $10/mo"), not inline math — real inline math never
        // abuts a digit across the closing delimiter. Leave such text literal.
        const afterClose = remaining[end + 1];
        const looksLikeMoney =
          /^\s*\d/u.test(tex) &&
          afterClose !== undefined &&
          /\d/u.test(afterClose);
        if (!looksLikeMoney && canRenderSpacedDollarMath(tex)) {
          parts.push(<InlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 1);
          previousChar = "$";
          continue;
        }
      }
    }

    // Bare URL autolink: https://… preceded by word boundary.
    // Trailing sentence punctuation is trimmed so "See https://x.com."
    // renders the period outside the link. Closing brackets are kept when
    // they balance an earlier opener inside the URL (e.g. Wikipedia's
    // https://…/Function_(mathematics) keeps its trailing paren).
    if (!/\w/u.test(previousChar)) {
      const bareMatch = /^https?:\/\/[^\s<>"']+/u.exec(remaining);
      if (bareMatch) {
        const url = trimUrlTail(bareMatch[0]);
        const safe = url.length > 0 ? sanitizeLinkUrl(url) : null;
        if (safe) {
          parts.push(
            <a
              key={key++}
              href={safe}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:text-primary/80 underline underline-offset-2"
            >
              {url}
            </a>
          );
          remaining = remaining.slice(url.length);
          previousChar = url[url.length - 1] ?? previousChar;
          continue;
        }
      }
    }

    // Autolinks: <https://url> or <email@domain.com>
    match = /^<(https?:\/\/[^>]+)>/u.exec(remaining);
    if (match) {
      const url = match[1];
      parts.push(
        <a
          key={key++}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:text-primary/80 underline underline-offset-2"
        >
          {url}
        </a>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }
    match = /^<([^@>\s]+@[^>\s]+)>/u.exec(remaining);
    if (match) {
      const email = match[1];
      parts.push(
        <a
          key={key++}
          href={`mailto:${email}`}
          className="text-primary hover:text-primary/80 underline underline-offset-2"
        >
          {email}
        </a>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // Keep custom autolinks literal; their contents should not
    // recurse into markdown parsing.
    match = /^<([A-Za-z][A-Za-z0-9.+-]{0,31}:[^\s<>]*)>/u.exec(remaining);
    if (match) {
      const content = match[1];
      parts.push(<span key={key++}>{`<${content}>`}</span>);
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // Strikethrough: ~~text~~
    match = /^~~([\s\S]+?)~~/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <del key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </del>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Bold + italic: ***text***
    match = /^\*\*\*([\s\S]+?)\*\*\*/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <strong key={key++} className="font-semibold">
          <em>
            <InlineMarkdown
              imageBaseDir={imageBaseDir}
              onImageClick={onImageClick}
              text={match[1]}
              onOpenLinkedDoc={onOpenLinkedDoc}
              resolveLinkedDoc={resolveLinkedDoc}
              onOpenCodeFile={onOpenCodeFile}
              onNavigateAnchor={onNavigateAnchor}
              githubRepo={githubRepo}
              repoHost={repoHost}
            />
          </em>
        </strong>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Bold: **text** ([\s\S]+? allows matching across hard line breaks)
    match = /^\*\*([\s\S]+?)\*\*/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <strong key={key++} className="font-semibold">
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </strong>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Italic: *text* or _text_ (avoid intraword underscores)
    match = /^\*([\s\S]+?)\*/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <em key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </em>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    match = /\w/u.test(previousChar)
      ? null
      : /^_([^_\s](?:[\s\S]*?[^_\s])?)_(?!\w)/u.exec(remaining);
    if (match && match[1] !== undefined) {
      parts.push(
        <em key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </em>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Inline code: `code` — when the content is a code file path, render as clickable
    match = /^`([^`]+)`/u.exec(remaining);
    if (match && match[1] !== undefined) {
      const codeContent = match[1];
      if (isCodeFilePath(codeContent) && onOpenCodeFile) {
        const cleanPath = codeContent.replace(/#.*$/u, "");
        parts.push(
          <CodeFileLink
            key={key++}
            candidate={cleanPath}
            display={codeContent}
            onOpenCodeFile={onOpenCodeFile}
            baseDir={imageBaseDir}
          />
        );
      } else {
        parts.push(
          <code
            key={key++}
            className="bg-muted rounded px-1.5 py-0.5 font-mono text-sm"
          >
            {codeContent}
          </code>
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Hex color swatch — 3/4-digit forms need an a-f letter to avoid matching issue refs like #123.
    match =
      /^(#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{4}|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{3}))(?![0-9a-fA-F\w])/u.exec(
        remaining
      );
    if (match) {
      const hex = match[1];
      parts.push(
        <span
          key={key++}
          className="inline-flex items-center gap-1 align-middle"
        >
          <span
            className="inline-block h-3.5 w-3.5 flex-shrink-0 rounded-sm border border-black/20 dark:border-white/20"
            style={{ backgroundColor: hex }}
            title={hex}
          />
          <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-sm">
            {hex}
          </code>
        </span>
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Issue / PR reference: #123 — only at word boundary, digits only.
    // Hex-swatch branch above already consumed #fff / #123abc etc., so a bare
    // #\d+ here is safe to treat as an issue ref.
    if (!/\w/u.test(previousChar)) {
      match = /^#(\d+)(?!\w)/u.exec(remaining);
      if (match && match[1] !== undefined) {
        const num = match[1];
        const href = refLinks?.issue(num) ?? null;
        const label = `#${num}`;
        parts.push(
          href ? (
            <a
              key={key++}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary font-medium hover:underline"
            >
              {label}
            </a>
          ) : (
            <span key={key++} className="text-primary font-medium">
              {label}
            </span>
          )
        );
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1] ?? previousChar;
        continue;
      }
    }

    // @mention — only at word boundary. GitHub-style handle pattern.
    if (!/\w/u.test(previousChar)) {
      match = /^@([a-zA-Z][a-zA-Z0-9_-]{0,38})(?!\w)/u.exec(remaining);
      if (match && match[1] !== undefined) {
        const handle = match[1];
        const href = refLinks?.user(handle) ?? null;
        const label = `@${handle}`;
        parts.push(
          href ? (
            <a
              key={key++}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary font-medium hover:underline"
            >
              {label}
            </a>
          ) : (
            <span key={key++} className="text-primary font-medium">
              {label}
            </span>
          )
        );
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1] ?? previousChar;
        continue;
      }
    }

    // Wikilinks: [[filename]] or [[filename|display text]]
    match = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/u.exec(remaining);
    if (match && match[1] !== undefined) {
      const target = match[1].trim();
      const storedLabel = match[2]?.trim();
      // Host resolution gets the RAW target (pre-`.md` normalization): host
      // targets are opaque doc ids, not paths. null → today's rendering.
      const resolution = resolveLinkedDoc?.(target) ?? null;
      const display = resolution?.label || storedLabel || target;
      const targetPath = hasLinkedDocExtension(target)
        ? target
        : `${target}.md`;

      if (resolution?.status === "deleted") {
        // Deleted doc: muted NON-link — no anchor, no pointer, no link icon —
        // even when onOpenLinkedDoc is present.
        parts.push(
          <span
            key={key++}
            className="text-muted-foreground decoration-muted-foreground/60 line-through"
            title="Document deleted"
          >
            {display}
          </span>
        );
      } else if (onOpenLinkedDoc) {
        parts.push(
          <a
            key={key++}
            href={targetPath}
            onClick={(e) => {
              e.preventDefault();
              onOpenLinkedDoc(targetPath);
            }}
            className="text-primary hover:text-primary/80 inline-flex cursor-pointer items-center gap-1 underline underline-offset-2"
            title={`Open: ${target}`}
          >
            {display}
            <svg
              className="h-3 w-3 flex-shrink-0 opacity-50"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>
        );
      } else {
        parts.push(
          <span key={key++} className="text-primary">
            {display}
          </span>
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Images: ![alt](path)
    match = /^!\[([^\]]*)\]\(([^)]+)\)/u.exec(remaining);
    if (match && match[1] !== undefined && match[2] !== undefined) {
      const alt = match[1];
      const src = match[2];
      // A host's resolver (RenderedMarkdown `resolveImage`) decides first;
      // null from it, or no resolver, keeps the default resolution.
      const resolvedImage = resolveImage ? resolveImage(src) : null;
      if (resolvedImage?.kind === "unavailable") {
        parts.push(
          <span
            key={key++}
            className={UNAVAILABLE_IMAGE_CLASS}
            title={resolvedImage.title}
            data-image-unavailable=""
          >
            {alt || "Image"}
          </span>
        );
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1] || previousChar;
        continue;
      }
      const imgSrc =
        resolvedImage?.kind === "src"
          ? resolvedImage.src
          : /^(https?:\/\/|data:|blob:)/iu.test(src)
            ? src
            : getImageSrc(src, imageBaseDir);
      parts.push(
        resolveImage ? (
          // With a host resolver, an image that fails to load becomes the
          // same placeholder instead of a broken-image icon.
          <HostResolvedImage
            key={key++}
            src={imgSrc}
            alt={alt}
            onImageClick={onImageClick}
          />
        ) : (
          <img
            key={key++}
            src={imgSrc}
            alt={alt}
            className="my-2 max-w-full cursor-zoom-in rounded"
            loading="lazy"
            onClick={(e) => {
              e.stopPropagation();
              onImageClick?.(imgSrc, alt);
            }}
          />
        )
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Links: [text](url) — url may contain balanced parens (e.g. Wikipedia
    // /Function_(mathematics)). Plain `[^)]+` would truncate at the first
    // inner close-paren, so we scan the destination manually tracking depth.
    const linkParsed = (() => {
      if (!remaining.startsWith("[")) {
        return null;
      }
      let i = 1;
      let depth = 1;
      while (i < remaining.length && depth > 0) {
        const ch = remaining[i];
        if (ch === "\\" && i + 1 < remaining.length) {
          i += 2;
          continue;
        }
        if (ch === "[") {
          depth += 1;
        } else if (ch === "]") {
          depth -= 1;
        }
        if (depth === 0) {
          break;
        }
        i += 1;
      }
      if (depth !== 0 || remaining[i + 1] !== "(") {
        return null;
      }
      const textEnd = i;
      let j = i + 2;
      let parenDepth = 1;
      while (j < remaining.length && parenDepth > 0) {
        const ch = remaining[j];
        if (ch === "\\" && j + 1 < remaining.length) {
          j += 2;
          continue;
        }
        if (ch === "(") {
          parenDepth += 1;
        } else if (ch === ")") {
          parenDepth -= 1;
          if (parenDepth === 0) {
            break;
          }
        } else if (ch === "\n") {
          return null;
        }
        j += 1;
      }
      if (parenDepth !== 0) {
        return null;
      }
      const linkText = remaining.slice(1, textEnd);
      const linkUrl = remaining.slice(i + 2, j);
      if (!linkText || !linkUrl) {
        return null;
      }
      return { linkText, linkUrl, consumed: j + 1 };
    })();
    if (linkParsed) {
      const { linkText, linkUrl, consumed } = linkParsed;
      const safeLinkUrl = sanitizeLinkUrl(linkUrl);

      // Dangerous protocol stripped — render as plain text, not a dead link
      if (safeLinkUrl === null) {
        parts.push(<span key={key++}>{linkText}</span>);
        remaining = remaining.slice(consumed);
        previousChar = ")";
        continue;
      }

      // Local doc: .md / .mdx / .txt / .html / .htm, optionally with #fragment.
      // Fragment is stripped before handing to onOpenLinkedDoc (overlay has
      // no anchor-scroll support today).
      const isLocalDoc =
        hasLinkedDocExtension(linkUrl, { allowFragment: true }) &&
        !linkUrl.startsWith("http://") &&
        !linkUrl.startsWith("https://");
      const isCodeFile = !isLocalDoc && isCodeFilePath(linkUrl);
      const linkedDocPath = isLocalDoc ? linkUrl.replace(/#.*$/u, "") : linkUrl;
      const codeFilePath = isCodeFile ? linkUrl.replace(/#.*$/u, "") : linkUrl;
      const isInPageAnchor = safeLinkUrl.startsWith("#");
      // A host's resolver (Viewer `resolveLocalLink`) decides local paths
      // first; null from it, or no resolver, keeps the branches below.
      const localLink =
        resolveLocalLink && isLocalLinkTarget(linkUrl)
          ? resolveLocalLink(linkUrl)
          : null;

      if (localLink?.kind === "open") {
        const openLink = localLink.open;
        const hostHref = localLink.href;
        parts.push(
          <a
            key={key++}
            href={hostHref ?? safeLinkUrl}
            onClick={(e) => {
              // With the host's own address, a new-tab click goes there.
              if (hostHref && isNewTabClick(e)) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              openLink();
            }}
            // Without it, a middle click would open the path on the host's own origin.
            onAuxClick={
              hostHref
                ? undefined
                : (e) => {
                    e.preventDefault();
                  }
            }
            className="text-primary hover:text-primary/80 inline-flex cursor-pointer items-center gap-1 underline underline-offset-2"
            title={localLink.title}
            data-local-link="open"
          >
            {linkText}
            <svg
              className="h-3 w-3 flex-shrink-0 opacity-50"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>
        );
      } else if (localLink?.kind === "unavailable") {
        parts.push(
          <span
            key={key++}
            className="text-muted-foreground underline decoration-dotted underline-offset-2"
            title={localLink.title}
            data-local-link="unavailable"
          >
            {linkText}
          </span>
        );
      } else if (isInPageAnchor) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={
              onNavigateAnchor
                ? (e) => {
                    e.preventDefault();
                    onNavigateAnchor(safeLinkUrl);
                  }
                : undefined
            }
            className="text-primary hover:text-primary/80 underline underline-offset-2"
          >
            {linkText}
          </a>
        );
      } else if (isLocalDoc && onOpenLinkedDoc) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={(e) => {
              e.preventDefault();
              onOpenLinkedDoc(linkedDocPath);
            }}
            className="text-primary hover:text-primary/80 inline-flex cursor-pointer items-center gap-1 underline underline-offset-2"
            title={`Open: ${linkUrl}`}
          >
            {linkText}
            <svg
              className="h-3 w-3 flex-shrink-0 opacity-50"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>
        );
      } else if (isCodeFile && onOpenCodeFile) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={(e) => {
              e.preventDefault();
              onOpenCodeFile(codeFilePath);
            }}
            className="text-primary hover:text-primary/80 inline-flex cursor-pointer items-center gap-1 underline underline-offset-2"
            title={`View: ${linkUrl}`}
          >
            {linkText}
            <CodeFileIcon />
          </a>
        );
      } else if (isLocalDoc) {
        // No handler — render as plain link (e.g., in shared/portal views)
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            className="text-primary hover:text-primary/80 underline underline-offset-2"
          >
            {linkText}
          </a>
        );
      } else {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:text-primary/80 underline underline-offset-2"
          >
            {linkText}
          </a>
        );
      }
      remaining = remaining.slice(consumed);
      previousChar = ")";
      continue;
    }

    // Hard line break: two+ trailing spaces + newline, or backslash + newline
    match = / {2,}\n|\\\n/u.exec(remaining);
    if (match && match.index !== undefined) {
      const before = remaining.slice(0, match.index);
      if (before) {
        parts.push(
          <InlineMarkdown
            key={key++}
            text={before}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
          />
        );
      }
      parts.push(<br key={key++} />);
      remaining = remaining.slice(match.index + match[0].length);
      previousChar = "\n";
      continue;
    }

    // Find next special character or consume one regular character.
    // `h` is intentionally NOT in this class — plain-text chunks may contain
    // `h` mid-word (e.g. ":heart:", "hello"), and splitting on it breaks
    // multi-char patterns like emoji shortcodes. Bare URLs are instead
    // detected inline via emitPlainTextWithBareUrls() below.
    const nextSpecial = remaining.slice(1).search(/[\*_`\[!~\\<#@$]/u);
    const plainText =
      nextSpecial === -1 ? remaining : remaining.slice(0, nextSpecial + 1);
    emitPlainTextWithBareUrls(
      plainText,
      previousChar,
      parts,
      () => key++,
      onOpenCodeFile,
      validation,
      imageBaseDir
    );
    previousChar = plainText[plainText.length - 1] || previousChar;
    if (nextSpecial === -1) {
      break;
    }
    remaining = remaining.slice(nextSpecial + 1);
  }

  return <>{parts}</>;
};
