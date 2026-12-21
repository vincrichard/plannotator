import type { GuideSection } from "@plannotator/core/guide";
import { limitDiscussionContext } from "@plannotator/core/review-discussion-context";
import { ChevronDown } from "lucide-react";
import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { GuideFileCard } from "./guide-file-card";
import type { ResolvedGuideBlock } from "./guide-view";
import { useGuideHost } from "./host";
import { renderMarkdownProse } from "./render-markdown-prose";
import type { DiffFile } from "./types";

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span
      className={`flex h-[15px] w-[15px] flex-shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
        checked ? "border-primary bg-primary" : "border-border bg-transparent"
      }`}
    >
      {checked && (
        <svg width="9" height="9" viewBox="0 0 12 12" fill="none">
          <path
            d="M2.5 6.25L4.75 8.5L9.5 3.5"
            stroke="white"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </span>
  );
}

function FileChip({
  filePath,
  summary,
  location,
  file,
  active,
  onClick,
}: {
  filePath: string;
  summary?: string;
  location?: string;
  file: DiffFile | undefined;
  active: boolean;
  onClick: () => void;
}) {
  const { renderFileBadges } = useGuideHost();
  const slash = filePath.lastIndexOf("/");
  const name = slash === -1 ? filePath : filePath.slice(slash + 1);
  const dir = slash === -1 ? "" : filePath.slice(0, slash);
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors pointer-coarse:py-2.5 ${
        active
          ? "border-primary/40 bg-primary/10"
          : "border-border/50 bg-background hover:border-border"
      }`}
      title={summary ? `${filePath}\n\n${summary}` : filePath}
    >
      <span className="text-foreground truncate font-mono text-[11px] font-medium">
        {name}
        {location && (
          <span className="text-muted-foreground ml-1 font-normal">
            {location}
          </span>
        )}
      </span>
      {renderFileBadges?.(filePath)}
      {dir && (
        <span className="text-muted-foreground/60 min-w-0 flex-1 truncate font-mono text-[10px]">
          {dir}
        </span>
      )}
      {file ? (
        <span className="ml-auto flex-shrink-0 font-mono text-[10px]">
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
      ) : (
        <span className="text-muted-foreground/50 flex-shrink-0 font-mono text-[9px] tracking-wider uppercase">
          outdated
        </span>
      )}
    </button>
  );
}

interface GuideSectionCardProps {
  guideContext?: string;
  section: GuideSection;
  files: DiffFile[];
  blocks?: ResolvedGuideBlock[];
  focusedBlock?: string;
  index: number;
  total: number;
  /** False for the "Everything else" card: it is not one of the guide's sections, so it carries no "NN / NN". */
  numbered?: boolean;
  reviewed?: boolean;
  showReviewed?: boolean;
  onToggleReviewed?: () => void;
  focusedFile: string | null;
  revealTarget: { filePath: string; token: number; blockId?: string } | null;
  onActivate: (filePath: string, blockId?: string) => void;
  onRequestReveal: (filePath: string, blockId?: string) => void;
}

/**
 * One original Guided Review chapter. Every file keeps its natural description
 * and bounded card in document flow; GuideFileCard decides whether that shell's
 * one-file Pierre CodeView is inside the shared outer mount window.
 */
export const GuideSectionCard: React.FC<GuideSectionCardProps> = ({
  section,
  guideContext,
  files,
  blocks,
  focusedBlock,
  index,
  total,
  reviewed = false,
  showReviewed = true,
  numbered = true,
  onToggleReviewed,
  focusedFile,
  revealTarget,
  onActivate,
  onRequestReveal,
}) => {
  const [collapsedOverride, setCollapsedOverride] = useState<boolean | null>(
    null
  );
  const host = useGuideHost();
  const filesId = useId();
  const [filesWidth, setFilesWidth] = useState(25);
  const hasCode = (blocks ?? files).length > 0;
  const [filesVisible, setFilesVisible] = useState(true);
  const resize = (width: number) => {
    setFilesWidth(Math.max(15, Math.min(40, width)));
  };
  const position = numbered
    ? `${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`
    : null;
  const isCollapsed = showReviewed
    ? (collapsedOverride ?? reviewed)
    : collapsedOverride === true;

  const filesByPath = useMemo(
    () => new Map(host.files.map((file) => [file.path, file])),
    [host.files]
  );
  const summaryByPath = useMemo(() => {
    const summaries = new Map<string, string>();
    for (const ref of section.diffs) {
      if (ref.summary) {
        summaries.set(ref.file, ref.summary);
      }
    }
    return summaries;
  }, [section.diffs]);

  const targetBelongsHere =
    revealTarget &&
    (blocks
      ? blocks.some((block) => block.id === revealTarget.blockId)
      : section.diffs.some((ref) => ref.file === revealTarget.filePath))
      ? revealTarget
      : null;

  // Reopen a reviewed chapter before its target file shell force-mounts and
  // scrolls itself into view. Reviewed persistence remains unchanged because
  // this is only the local visual override.
  const revealActivationRef = useRef({ onActivate, targetBelongsHere });
  revealActivationRef.current = { onActivate, targetBelongsHere };
  const targetBelongsToken = targetBelongsHere?.token;
  useEffect(() => {
    const currentTarget = revealActivationRef.current.targetBelongsHere;
    if (targetBelongsToken === undefined || !currentTarget) {
      return;
    }
    setCollapsedOverride(false);
    revealActivationRef.current.onActivate(
      currentTarget.filePath,
      currentTarget.blockId
    );
    // Token identifies the reveal event; callback identity must not replay it.
  }, [targetBelongsToken]);

  // Folding a long card from its footer would leave the reader far below it;
  // bring the folded row back on screen so the next card sits right under it.
  const cardRef = useRef<HTMLDivElement>(null);
  const keepInView = useRef(false);
  useLayoutEffect(() => {
    if (isCollapsed && keepInView.current) {
      cardRef.current?.scrollIntoView?.({ block: "nearest" });
    }
    keepInView.current = false;
  }, [isCollapsed]);

  const handleToggleReviewed = () => {
    keepInView.current = true;
    setCollapsedOverride(null);
    onToggleReviewed?.();
  };
  const collapse = () => {
    keepInView.current = true;
    setCollapsedOverride(true);
  };

  if (isCollapsed) {
    return (
      <div
        ref={cardRef}
        className="border-border/50 bg-muted/10 flex w-full scroll-mt-4 items-center gap-3 rounded-lg border px-4 py-3"
      >
        {showReviewed && (
          <button
            type="button"
            onClick={handleToggleReviewed}
            aria-label={reviewed ? "Un-mark as reviewed" : "Mark as reviewed"}
            className="relative flex-shrink-0 rounded pointer-coarse:before:absolute pointer-coarse:before:-inset-3.5 pointer-coarse:before:content-['']"
          >
            <Checkbox checked={reviewed} />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setCollapsedOverride(false);
          }}
          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
          title="Expand"
        >
          <span className="text-foreground/70 min-w-0 flex-1 truncate text-sm font-medium">
            {section.title}
          </span>
          <span className="text-muted-foreground/60 flex-shrink-0 text-[11px]">
            {section.diffs.length} diff{section.diffs.length === 1 ? "" : "s"}
            {reviewed ? " · reviewed" : ""}
          </span>
          {position && (
            <span className="text-muted-foreground/40 flex-shrink-0 font-mono text-[10px]">
              {position}
            </span>
          )}
          <ChevronDown
            className="text-muted-foreground/40 group-hover:text-muted-foreground flex-shrink-0 -rotate-90 transition-transform"
            size={13}
          />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      data-guide-section-with-code={hasCode || undefined}
      className="border-border/50 bg-card scroll-mt-4 overflow-clip rounded-lg border"
    >
      <div data-guide-section-layout={hasCode ? "stacked" : "prose"}>
        <div data-guide-explanation className="min-w-0">
          <div className="px-4 py-4 md:px-6 md:py-5">
            <div className="flex items-start gap-2 md:flex-none">
              <h3 className="text-foreground flex-1 text-[15px] leading-snug font-semibold [text-wrap:balance]">
                {section.title}
              </h3>
              <button
                type="button"
                onClick={collapse}
                className="text-muted-foreground/40 hover:text-foreground relative mt-0.5 flex-shrink-0 rounded p-0.5 transition-colors pointer-coarse:before:absolute pointer-coarse:before:-inset-3.5 pointer-coarse:before:content-['']"
                title="Collapse section"
                aria-label="Collapse section"
              >
                <ChevronDown className="rotate-180" size={13} />
              </button>
            </div>
            {(position || showReviewed) && (
              <div className="mt-2 flex items-center gap-3 md:flex-none">
                {position && (
                  <span className="text-muted-foreground/60 font-mono text-[11px]">
                    {position}
                  </span>
                )}
                {showReviewed && (
                  <button
                    type="button"
                    onClick={handleToggleReviewed}
                    className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-[11.5px] transition-colors pointer-coarse:-my-3 pointer-coarse:py-3"
                    title={
                      reviewed ? "Un-mark as reviewed" : "Mark as reviewed"
                    }
                  >
                    <Checkbox checked={reviewed} />
                    Reviewed
                  </button>
                )}
              </div>
            )}

            {section.overview && (
              <div className="mt-3.5 min-w-0 space-y-2.5 md:flex-none">
                {host.renderExplanation?.(section.overview) ??
                  renderMarkdownProse(section.overview, { tone: "muted" })}
              </div>
            )}

            {!hasCode && section.diffs.length > 0 && (
              <p className="text-muted-foreground mt-4 text-xs">
                No code references available in this section. Check the guide
                coverage or regenerate outdated references.
              </p>
            )}
          </div>
        </div>

        {section.diffs.length > 0 && (
          <div className="border-border/40 border-t px-4 py-2 md:px-6">
            <button
              type="button"
              aria-expanded={filesVisible}
              aria-controls={filesId}
              onClick={() => {
                setFilesVisible((visible) => !visible);
              }}
              className="text-muted-foreground hover:text-foreground rounded py-1 text-xs pointer-coarse:py-3"
            >
              {filesVisible ? "Hide file list" : "Show file list"}
            </button>
          </div>
        )}
        <div
          data-guide-content
          className={
            hasCode && filesVisible && section.diffs.length > 0
              ? "md:grid md:grid-cols-[minmax(0,var(--guide-file-width))_8px_minmax(0,1fr)]"
              : undefined
          }
          style={
            { "--guide-file-width": `${filesWidth}%` } as React.CSSProperties
          }
        >
          {filesVisible && section.diffs.length > 0 && (
            <>
              <aside
                id={filesId}
                data-guide-files
                className="border-border/40 min-w-0 border-b p-4 md:border-b-0"
              >
                <div className="space-y-1.5 md:sticky md:top-4 md:max-h-[calc(100dvh-80px)] md:overflow-x-hidden md:overflow-y-auto">
                  {section.diffs.map((ref, refIndex) => {
                    const location = blocks
                      ? [
                          ref.oldRange &&
                            `old ${ref.oldRange.start}–${ref.oldRange.end}`,
                          ref.newRange &&
                            `${ref.newRange.start}–${ref.newRange.end}`,
                        ]
                          .filter(Boolean)
                          .join(" / ")
                      : undefined;
                    return (
                      <FileChip
                        key={ref.id ?? `${ref.file}:${refIndex}`}
                        filePath={ref.file}
                        {...(ref.summary !== undefined
                          ? { summary: ref.summary }
                          : {})}
                        {...(location !== undefined ? { location } : {})}
                        file={
                          blocks
                            ? blocks.find((block) => block.ref === ref)?.file
                            : filesByPath.get(ref.file)
                        }
                        active={
                          blocks
                            ? focusedBlock === ref.id
                            : focusedFile === ref.file
                        }
                        onClick={() => {
                          onRequestReveal(
                            ref.file,
                            blocks ? ref.id : undefined
                          );
                        }}
                      />
                    );
                  })}
                </div>
              </aside>
              {hasCode && (
                <div
                  role="separator"
                  aria-label={`Resize file list and code: ${section.title}`}
                  aria-orientation="vertical"
                  aria-controls={filesId}
                  aria-valuemin={15}
                  aria-valuemax={40}
                  aria-valuenow={filesWidth}
                  aria-valuetext={`${Math.round(filesWidth)}% file list`}
                  tabIndex={0}
                  title="Drag to resize · Arrow keys to adjust · Double-click or Enter to reset"
                  className="border-border/40 bg-muted/20 hover:bg-primary/20 focus-visible:bg-primary/20 hidden cursor-col-resize touch-none border-x focus-visible:outline-none md:block"
                  onPointerDown={(event) => {
                    if (event.button !== 0) {
                      return;
                    }
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    if (
                      !event.currentTarget.hasPointerCapture(event.pointerId)
                    ) {
                      return;
                    }
                    const bounds =
                      event.currentTarget.parentElement?.getBoundingClientRect();
                    if (bounds?.width) {
                      resize(
                        ((event.clientX - bounds.left) / bounds.width) * 100
                      );
                    }
                  }}
                  onDoubleClick={() => {
                    setFilesWidth(25);
                  }}
                  onKeyDown={(event) => {
                    const widths: Record<string, number> = {
                      ArrowLeft: filesWidth - 5,
                      ArrowRight: filesWidth + 5,
                      Home: 15,
                      End: 40,
                      Enter: 25,
                    };
                    const next = widths[event.key];
                    if (next === undefined) {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    resize(next);
                  }}
                />
              )}
            </>
          )}
          {hasCode && (
            <div
              data-guide-code
              className="bg-muted/[0.07] min-w-0 space-y-4 px-1.5 py-3 md:px-4 md:py-4"
            >
              {blocks
                ? blocks.map((block) => (
                    <GuideFileCard
                      guideContext={`${guideContext ?? ""}\nSection: ${limitDiscussionContext(section.title, 200)}\n${limitDiscussionContext(section.overview ?? "", 1200)}`}
                      key={block.id}
                      file={block.file}
                      blockId={block.id}
                      {...(block.fullFile !== undefined
                        ? { fullFile: block.fullFile }
                        : {})}
                      contextOnly={block.ref.kind === "context"}
                      {...(block.ref.summary !== undefined
                        ? { summary: block.ref.summary }
                        : {})}
                      focused={focusedBlock === block.id}
                      revealTarget={targetBelongsHere}
                      onActivate={onActivate}
                    />
                  ))
                : files.map((file) => {
                    const fileSummary = summaryByPath.get(file.path);
                    return (
                      <GuideFileCard
                        guideContext={`${guideContext ?? ""}\nSection: ${limitDiscussionContext(section.title, 200)}\n${limitDiscussionContext(section.overview ?? "", 1200)}`}
                        key={file.path}
                        file={file}
                        {...(fileSummary !== undefined
                          ? { summary: fileSummary }
                          : {})}
                        focused={focusedFile === file.path}
                        revealTarget={targetBelongsHere}
                        onActivate={onActivate}
                      />
                    );
                  })}
            </div>
          )}
        </div>
      </div>
      <div
        data-guide-section-footer
        className="border-border/40 flex items-center gap-3 border-t px-4 py-2 md:px-6"
      >
        {showReviewed && (
          <button
            type="button"
            onClick={handleToggleReviewed}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-[11.5px] transition-colors pointer-coarse:-my-3 pointer-coarse:py-3"
            title={reviewed ? "Un-mark as reviewed" : "Mark as reviewed"}
          >
            <Checkbox checked={reviewed} />
            Reviewed
          </button>
        )}
        <button
          type="button"
          onClick={collapse}
          className="text-muted-foreground hover:text-foreground ml-auto flex items-center gap-1 rounded py-1 text-xs pointer-coarse:py-3"
        >
          <ChevronDown className="rotate-180" size={13} />
          Collapse section
        </button>
      </div>
    </div>
  );
};
