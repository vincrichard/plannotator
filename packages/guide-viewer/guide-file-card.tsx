import { hasValue } from "@plannotator/core/project";
import { limitDiscussionContext } from "@plannotator/core/review-discussion-context";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useGuideFileWindow } from "./guide-viewport-manager";
import { useGuideHost } from "./host";
import { renderInlineMarkdown } from "./render-inline-markdown";
import type { DiffFile } from "./types";

const estimateDiffHeight = (patch: string): number => {
  const lineCount = patch.split("\n").length;
  return Math.max(150, Math.min(lineCount * 21 + 52, 620));
};

interface GuideFileCardProps {
  guideContext?: string;
  file: DiffFile;
  blockId?: string;
  fullFile?: DiffFile;
  contextOnly?: boolean;
  summary?: string;
  focused: boolean;
  revealTarget: { filePath: string; token: number; blockId?: string } | null;
  onActivate: (filePath: string, blockId?: string) => void;
}

/**
 * One original-style Guided Review file block. The description and sized
 * shell always remain in document flow; the expensive one-file CodeView only
 * exists while the shared outer viewport manager admits this file.
 */
export const GuideFileCard: React.FC<GuideFileCardProps> = ({
  file,
  guideContext,
  blockId,
  fullFile,
  contextOnly,
  summary,
  focused,
  revealTarget,
  onActivate,
}) => {
  const {
    DiffRenderer,
    getDiffRendererProps,
    renderExplanation,
    active = true,
  } = useGuideHost();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const scrollPosition = useMemo(() => {
    let offset = 0;
    return {
      read: () => offset,
      save: (value: number) => {
        offset = value;
      },
    };
  }, []);
  const [collapsed, setCollapsed] = useState(false);
  const [expandedContext, setExpandedContext] = useState(false);
  const [grownFile, setGrownFile] = useState<DiffFile | null>(null);
  const shownFile =
    expandedContext && fullFile ? fullFile : (grownFile ?? file);
  // A grown excerpt is built from the old patch; a refreshed diff starts from its own excerpt.
  const [previousPatch, setPreviousPatch] = useState({
    excerpt: file.patch,
    full: fullFile?.patch,
  });
  if (
    previousPatch.excerpt !== file.patch ||
    previousPatch.full !== fullFile?.patch
  ) {
    setPreviousPatch({ excerpt: file.patch, full: fullFile?.patch });
    setGrownFile(null);
  }
  const fileList = useMemo(() => [shownFile], [shownFile]);
  const { mounted, register, requestMount } = useGuideFileWindow(
    blockId ?? file.path,
    focused
  );
  const diffHeight = useMemo(
    () => estimateDiffHeight(shownFile.patch),
    [shownFile.patch]
  );
  const findTarget = () =>
    revealTarget?.filePath === file.path &&
    (!hasValue(blockId) || revealTarget.blockId === blockId)
      ? revealTarget
      : null;
  const target = findTarget();
  const [threadHeight, setThreadHeight] = useState(0);
  const renderedHeight = collapsed ? 49 : diffHeight + threadHeight;

  // An open discussion thread grows the block by its own height, so a long answer
  // reads in the page instead of a small inner scroll; collapsing it shrinks back.
  useEffect(() => {
    const shell = shellRef.current;
    // Keep the placeholder at its last measured height when a distant block is evicted.
    if (!mounted || !shell) {
      return () => {
        /* No observer was installed. */
      };
    }
    const openThreads = () =>
      [...shell.querySelectorAll<HTMLElement>("[data-discussion-id]")].filter(
        (thread) =>
          thread.querySelector(':scope > button[aria-expanded="true"]')
      );
    let observed = new Set<HTMLElement>();
    const measure = () => {
      setThreadHeight(
        [...observed].reduce((sum, thread) => sum + thread.offsetHeight, 0)
      );
    };
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    const observeThreads = () => {
      const next = new Set(openThreads());
      for (const thread of observed) {
        if (!next.has(thread)) {
          resize?.unobserve(thread);
        }
      }
      for (const thread of next) {
        if (!observed.has(thread)) {
          resize?.observe(thread);
        }
      }
      observed = next;
      measure();
    };
    const mutation = new MutationObserver(observeThreads);
    mutation.observe(shell, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded"],
    });
    observeThreads();
    return () => {
      mutation.disconnect();
      resize?.disconnect();
    };
  }, [mounted]);

  // A navigation target can live far outside the current outer window or in a
  // chapter that was just reopened. Force its CodeView first, then move the
  // lightweight shell into view; the tokenized inner target completes the jump.
  const targetNavRef = useRef({
    blockId,
    filePath: file.path,
    onActivate,
    requestMount,
    target,
  });
  React.useLayoutEffect(() => {
    targetNavRef.current = {
      blockId,
      filePath: file.path,
      onActivate,
      requestMount,
      target,
    };
  });
  const targetToken = target?.token;
  useEffect(() => {
    if (targetToken === undefined || !targetNavRef.current.target) {
      return () => {
        /* No frame was requested. */
      };
    }
    setCollapsed(false);
    targetNavRef.current.requestMount();
    targetNavRef.current.onActivate(
      targetNavRef.current.filePath,
      targetNavRef.current.blockId
    );
    const raf = requestAnimationFrame(() => {
      shellRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => {
      cancelAnimationFrame(raf);
    };
    // Token identifies the navigation event; callback identity must not replay it.
  }, [targetToken]);

  // Keyboard/sidebar focus may reach a file through a path that does not emit a
  // fresh guide reveal token. Ensure the focused shell is eligible to mount.
  useEffect(() => {
    if (focused) {
      requestMount();
    }
  }, [focused, requestMount]);

  const attachShell = useCallback(
    (element: HTMLDivElement | null) => {
      shellRef.current = element;
      register(element);
    },
    [register]
  );

  const renderCaption = () => (
    <>
      {hasValue(blockId) && (
        <div className="text-muted-foreground mb-1.5 flex flex-wrap items-center gap-2 px-1 text-[11px]">
          <span>
            {contextOnly === true ? "Unchanged context" : "Focused diff"}
          </span>
          {fullFile && fullFile.patch !== file.patch && (
            <button
              type="button"
              className="hover:text-foreground underline underline-offset-2"
              aria-expanded={expandedContext}
              onClick={() => {
                setExpandedContext((value) => !value);
                setGrownFile(null);
                scrollPosition.save(0);
              }}
            >
              {expandedContext ? "Show focused block" : "Show full file diff"}
            </button>
          )}
          {grownFile && !expandedContext && (
            <button
              type="button"
              className="hover:text-foreground underline underline-offset-2"
              onClick={() => {
                setGrownFile(null);
                scrollPosition.save(0);
              }}
            >
              Show focused block
            </button>
          )}
        </div>
      )}
      {hasValue(summary) && (
        <div className="text-muted-foreground mb-1.5 min-w-0 px-1 text-xs leading-relaxed">
          {renderExplanation?.(summary) ?? renderInlineMarkdown(summary)}
        </div>
      )}
    </>
  );
  const renderDiff = () => (
    <DiffRenderer
      {...getDiffRendererProps({
        file: shownFile,
        focused,
        ...(blockId === undefined ? {} : { blockId }),
        ...(contextOnly === undefined ? {} : { contextOnly }),
        guideContext: `${guideContext ?? ""}${hasValue(summary) ? `\nBlock: ${limitDiscussionContext(summary, 800)}` : ""}`,
      })}
      files={fileList}
      {...(contextOnly === true ? { sourceSide: "new" as const } : {})}
      {...(hasValue(blockId) &&
      !(contextOnly === true) &&
      shownFile.patch !== fullFile?.patch
        ? {
            contextExpansionAvailable: false,
            ...(fullFile?.patch === undefined
              ? {}
              : { contextExpansionPatch: fullFile.patch }),
            onExpandContext: (
              expansion: Pick<DiffFile, "patch" | "additions" | "deletions">
            ) => {
              setGrownFile({ ...file, ...expansion });
            },
          }
        : {})}
      fileScrollTarget={target}
      fileOrder="list"
      mountCollapsed={collapsed}
      initialScrollPosition={scrollPosition.read()}
      onScrollPositionChange={(position) => {
        scrollPosition.save(position);
      }}
      onFileCollapsedChange={(filePath, nextCollapsed) => {
        if (filePath === file.path) {
          setCollapsed(nextCollapsed);
        }
      }}
      isActive={active && focused}
      allowScrollChaining
    />
  );
  return (
    <div
      ref={attachShell}
      data-guide-file-shell={file.path}
      data-guide-block={blockId}
      className="scroll-mt-4"
      onPointerEnter={() => {
        requestMount();
        onActivate(file.path, blockId);
      }}
      onFocusCapture={() => {
        requestMount();
        onActivate(file.path, blockId);
      }}
    >
      {renderCaption()}

      <div
        style={{ height: renderedHeight }}
        className="border-border/40 bg-background overflow-hidden rounded-lg border"
        data-guide-code-view-mounted={mounted ? "true" : "false"}
      >
        {mounted ? (
          renderDiff()
        ) : (
          <div className="flex h-full flex-col" aria-hidden="true">
            <div className="border-border/40 text-muted-foreground/70 flex h-[33px] flex-shrink-0 items-center border-b px-3 font-mono text-[11px]">
              <span className="min-w-0 flex-1 truncate">{file.path}</span>
              <span className="ml-2 flex-shrink-0">
                {file.additions > 0 && (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    +{file.additions}
                  </span>
                )}
                {file.deletions > 0 && (
                  <span className="ml-1 text-red-600/80 dark:text-red-400/80">
                    -{file.deletions}
                  </span>
                )}
              </span>
            </div>
            {!collapsed && <div className="bg-muted/[0.06] min-h-0 flex-1" />}
          </div>
        )}
      </div>
    </div>
  );
};

export { estimateDiffHeight };
