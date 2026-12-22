import { isLineRangeInPatch } from "@plannotator/core/diff-files";
import type {
  CodeGuideData,
  GuideSection,
  GuideDiffRef,
} from "@plannotator/core/guide";
import {
  analyzeGuideCoverage,
  resolveGuideBlock,
} from "@plannotator/core/guide-blocks";
import { hasValue } from "@plannotator/core/project";
import { limitDiscussionContext } from "@plannotator/core/review-discussion-context";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { GuideSectionCard } from "./guide-section-card";
import {
  GUIDE_EAGER_MOUNT_MAX_FILES,
  GuideViewportProvider,
} from "./guide-viewport-manager";
import { useGuideHost } from "./host";
import { renderInlineMarkdown } from "./render-inline-markdown";
import type { DiffFile } from "./types";

interface GuideViewProps {
  guide: CodeGuideData;
  reviewed: boolean[];
  onToggleReviewed: (index: number) => void;
  /** e.g. "Claude" / "Codex" — omitted when the generating job/engine is unknown. */
  engineLabel?: string;
  focusedFile: string | null;
  onFocusFile: (filePath: string) => void;
  /** Launch a fresh guide when a persisted guide no longer matches this branch. */
  onRegenerate?: () => void;
  /** Extra provenance line under the counts (portable exports: repo, PR link, changeset). */
  sourceLine?: React.ReactNode;
  /** Host-provided controls rendered top-right of the header (in-app: the export button). */
  headerActions?: React.ReactNode;
}

export interface ResolvedGuideBlock {
  id: string;
  ref: GuideDiffRef;
  file: DiffFile;
  fullFile?: DiffFile;
}

export interface ResolvedGuideSections {
  sectionBlocks?: ResolvedGuideBlock[][];
  sectionFiles: DiffFile[][];
  unplacedFiles: DiffFile[];
}

/** Resolve guide refs against the current patch while preserving generated
 * order. Focused refs keep distinct block identities; legacy refs retain
 * first-file placement. Invalid refs remain visible through coverage feedback. */
export const resolveGuideSectionFiles = (
  guide: CodeGuideData,
  files: DiffFile[]
): ResolvedGuideSections => {
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  if (guide.focused) {
    const sectionBlocks = guide.sections.map((section, sectionIndex) =>
      section.diffs.flatMap((ref, index) => {
        const result = resolveGuideBlock(ref, files);
        if ("error" in result) {
          return [];
        }
        const fullFile =
          ref.kind === "context" ? undefined : filesByPath.get(ref.file);
        return [
          {
            id: ref.id ?? `block:${sectionIndex}:${index}`,
            ref,
            file: result.file,
            ...(fullFile === undefined ? {} : { fullFile }),
          },
        ];
      })
    );
    return {
      sectionBlocks,
      sectionFiles: sectionBlocks.map((blocks) =>
        blocks.map((block) => block.file)
      ),
      unplacedFiles: [],
    };
  }
  const seen = new Set<string>();
  const sectionFiles = guide.sections.map((section) => {
    const resolved: DiffFile[] = [];
    for (const ref of section.diffs) {
      if (seen.has(ref.file)) {
        continue;
      }
      seen.add(ref.file);
      const file = filesByPath.get(ref.file);
      if (file) {
        resolved.push(file);
      }
    }
    return resolved;
  });

  const unplacedFiles: DiffFile[] = [];
  for (const filePath of guide.unplacedFiles ?? []) {
    if (seen.has(filePath)) {
      continue;
    }
    seen.add(filePath);
    const file = filesByPath.get(filePath);
    if (file) {
      unplacedFiles.push(file);
    }
  }

  return { sectionFiles, unplacedFiles };
};

/**
 * Generated guide with the original vertical chapter/file-card layout. Every
 * lightweight file shell stays in document flow while GuideViewportProvider
 * bounds the mounted one-file Pierre CodeViews across all chapters.
 */
export const GuideView: React.FC<GuideViewProps> = ({
  guide,
  reviewed,
  onToggleReviewed,
  engineLabel,
  focusedFile,
  onFocusFile,
  onRegenerate,
  sourceLine,
  headerActions,
}) => {
  const host = useGuideHost();
  const resolved = useMemo(
    () => resolveGuideSectionFiles(guide, host.files),
    [guide, host.files]
  );
  // Only the guide's own files register shells; in-app the review may hold many more.
  const guideFileCount =
    resolved.sectionFiles.reduce((n, files) => n + files.length, 0) +
    resolved.unplacedFiles.length;
  const hasUnplaced = !guide.focused && (guide.unplacedFiles?.length ?? 0) > 0;
  const coverage = useMemo(
    () => (guide.focused ? analyzeGuideCoverage(guide, host.files) : null),
    [guide, host.files]
  );
  const [focusedBlock, setFocusedBlock] = useState<string | null>(null);
  const blocks = resolved.sectionBlocks?.flat() ?? [];
  const currentBlock =
    blocks.find(
      (block) =>
        block.id === focusedBlock &&
        (!hasValue(focusedFile) || block.file.path === focusedFile)
    ) ??
    blocks.find((block) => block.file.path === focusedFile) ??
    blocks[0];
  const activateBlock = (path: string, blockId?: string) => {
    if (hasValue(blockId)) {
      setFocusedBlock(blockId);
    }
    onFocusFile(path);
  };
  // The header counts sections, so the cards do too: "Everything else" is unnumbered.
  const cardTotal = guide.sections.length;
  const reviewedCount = reviewed.filter(Boolean).length;
  const getFocusedFile = () => {
    const effectiveFocusedFile =
      focusedFile ??
      resolved.sectionFiles.find((files) => files.length > 0)?.[0]?.path ??
      resolved.unplacedFiles[0]?.path ??
      null;
    return effectiveFocusedFile;
  };
  const effectiveFocusedFile = getFocusedFile();

  const localRevealTokenRef = useRef(0);
  const [localRevealTarget, setLocalRevealTarget] = useState<{
    filePath: string;
    token: number;
    blockId?: string;
  } | null>(null);
  const externalTarget = () => {
    const externalRevealTarget = host.revealFile
      ? {
          filePath: host.revealFile.path,
          token: host.revealFile.token,
          ...(host.revealFile.lineNumber === undefined
            ? {}
            : { lineNumber: host.revealFile.lineNumber }),
          ...(host.revealFile.side === undefined
            ? {}
            : { side: host.revealFile.side }),
        }
      : null;
    return externalRevealTarget;
  };
  const externalRevealTarget = externalTarget();
  const [lastExternalReveal, setLastExternalReveal] = useState<
    number | undefined
  >();
  if (host.revealFile?.token !== lastExternalReveal) {
    setLastExternalReveal(host.revealFile?.token);
    setLocalRevealTarget(null);
  }
  const rawRevealTarget: {
    filePath: string;
    token: number;
    blockId?: string;
    lineNumber?: number;
    side?: "old" | "new";
  } | null = localRevealTarget ?? externalRevealTarget;
  const resolveTarget = () => {
    const resolvedBlockId =
      rawRevealTarget && guide.focused
        ? (rawRevealTarget.blockId ??
          blocks.find(
            (block) =>
              block.file.path === rawRevealTarget.filePath &&
              (!hasValue(rawRevealTarget.lineNumber) ||
                isLineRangeInPatch(
                  block.file.patch,
                  rawRevealTarget.lineNumber,
                  rawRevealTarget.lineNumber,
                  rawRevealTarget.side ?? "new"
                ))
          )?.id ??
          blocks.find((block) => block.file.path === rawRevealTarget.filePath)
            ?.id)
        : undefined;
    const revealTarget =
      rawRevealTarget && guide.focused
        ? {
            ...rawRevealTarget,
            ...(resolvedBlockId === undefined
              ? {}
              : { blockId: resolvedBlockId }),
          }
        : rawRevealTarget;
    return revealTarget;
  };
  const revealTarget = resolveTarget();

  const revealFocusRef = useRef({ onFocusFile, revealTarget });
  React.useLayoutEffect(() => {
    revealFocusRef.current = { onFocusFile, revealTarget };
  });
  const revealFilePath = revealTarget?.filePath;
  const revealToken = revealTarget?.token;
  useEffect(() => {
    const currentTarget = revealFocusRef.current.revealTarget;
    if (
      revealFilePath === undefined ||
      revealToken === undefined ||
      !currentTarget
    ) {
      return;
    }
    if (
      "blockId" in currentTarget &&
      typeof currentTarget.blockId === "string"
    ) {
      setFocusedBlock(currentTarget.blockId);
    }
    revealFocusRef.current.onFocusFile(revealFilePath);
    // Token identifies a navigation event; callback identity must not replay it.
  }, [revealFilePath, revealToken]);

  const onHostRevealFile = host.onRevealFile;
  const handleRequestReveal = useCallback(
    (filePath: string, blockId?: string) => {
      if (hasValue(blockId)) {
        setFocusedBlock(blockId);
      }
      onFocusFile(filePath);
      if (onHostRevealFile && !hasValue(blockId)) {
        onHostRevealFile(filePath);
      } else {
        localRevealTokenRef.current += 1;
        setLocalRevealTarget({
          filePath,
          ...(blockId === undefined ? {} : { blockId }),
          token: localRevealTokenRef.current,
        });
      }
    },
    [onFocusFile, onHostRevealFile, setLocalRevealTarget]
  );

  // Search results are global to the review, but an offscreen guide file has no
  // CodeView to receive the active match. Route each match change through the
  // same reveal channel as outline/sidebar jumps so its chapter opens, its shell
  // mounts, and the target viewer becomes active before line navigation runs.
  const { activeSearchMatch } = host;
  const searchRevealContextRef = useRef({ activeSearchMatch, blocks });
  React.useLayoutEffect(() => {
    searchRevealContextRef.current = { activeSearchMatch, blocks };
  });
  const activeSearchMatchId = activeSearchMatch?.id;
  const activeSearchMatchFilePath = activeSearchMatch?.filePath;
  useEffect(() => {
    const { activeSearchMatch: currentMatch, blocks: currentBlocks } =
      searchRevealContextRef.current;
    if (
      activeSearchMatchId === undefined ||
      activeSearchMatchFilePath === undefined ||
      !currentMatch
    ) {
      return;
    }
    const matchingBlock = currentBlocks.find(
      (block) =>
        block.file.path === activeSearchMatchFilePath &&
        (!hasValue(currentMatch.lineNumber) ||
          isLineRangeInPatch(
            block.file.patch,
            currentMatch.lineNumber,
            currentMatch.lineNumber,
            currentMatch.side === "deletion" ? "old" : "new"
          ))
    );
    handleRequestReveal(activeSearchMatchFilePath, matchingBlock?.id);
  }, [activeSearchMatchId, activeSearchMatchFilePath, handleRequestReveal]);

  const unplacedSection = useMemo<GuideSection | null>(
    () =>
      hasUnplaced
        ? {
            title: "Everything else",
            overview:
              "Changed files the guide didn't place into a section — shown so nothing is silently left out.",
            diffs: (guide.unplacedFiles ?? []).map((file) => ({ file })),
          }
        : null,
    [guide.unplacedFiles, hasUnplaced]
  );

  const renderHeader = () => (
    <>
      {/* Header actions sit in a row above the title on narrow screens and float beside it from md up (desktop unchanged). */}
      {hasValue(headerActions) && (
        <div className="mb-3 flex items-center justify-end gap-2 md:float-right md:mb-0 md:ml-6">
          {headerActions}
        </div>
      )}
      <div className="max-w-[72ch]">
        <h1 className="text-foreground text-[22px] font-semibold tracking-tight [text-wrap:balance]">
          {guide.title}
        </h1>
        {guide.intent && (
          <p className="text-muted-foreground mt-1.5 text-[13px] leading-relaxed">
            {renderInlineMarkdown(guide.intent)}
          </p>
        )}
        <p className="text-muted-foreground/60 mt-2 flex items-center gap-1.5 font-mono text-[11px]">
          <span>
            {guide.sections.length} section
            {guide.sections.length === 1 ? "" : "s"}
            {reviewedCount > 0 &&
              ` · ${reviewedCount}/${guide.sections.length} reviewed`}
            {hasValue(engineLabel) && ` · generated by ${engineLabel}`}
          </span>
          {guide.saved === true && (
            <span
              className="border-border/50 bg-muted/40 text-muted-foreground rounded border px-1.5 py-px text-[10px]"
              title="This guide is persisted and will be available the next time this review opens"
            >
              Saved
            </span>
          )}
        </p>
        {hasValue(sourceLine) && (
          <p className="text-muted-foreground/60 mt-1.5 font-mono text-[11px]">
            {sourceLine}
          </p>
        )}
        {guide.moved === true && (
          <p className="text-muted-foreground/50 mt-1.5 font-mono text-[11px]">
            Generated on a different version of this branch
            {onRegenerate && (
              <>
                {" · "}
                <button
                  type="button"
                  onClick={onRegenerate}
                  className="hover:text-foreground underline-offset-2 hover:underline"
                >
                  Regenerate
                </button>
              </>
            )}
          </p>
        )}
      </div>
    </>
  );
  const renderCoverage = () =>
    coverage && (
      <details
        className="border-border/50 bg-muted/20 mt-4 rounded-lg border px-4 py-3"
        open={!coverage.complete}
      >
        <summary className="cursor-pointer text-sm font-medium">
          {coverage.complete ? "Complete coverage" : "Guide incomplete"} ·{" "}
          {coverage.coveredLines}/{coverage.totalLines} changed lines explained
        </summary>
        {!coverage.complete && (
          <>
            <p className="text-muted-foreground mt-2 text-xs">
              The author can add or replace individual blocks to address these
              gaps. The ordinary diff remains available.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
              {coverage.issues.map((issue, index) => (
                <li key={`${issue.blockId ?? issue.file}:${index}`}>
                  {issue.message}
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    );
  return (
    <GuideViewportProvider
      className="w-full px-[var(--guide-page-inset)] py-5 [--guide-page-inset:0.75rem] sm:py-6 sm:[--guide-page-inset:1.5rem] lg:py-8 lg:[--guide-page-inset:2.5rem]"
      eager={guideFileCount <= GUIDE_EAGER_MOUNT_MAX_FILES}
    >
      {renderHeader()}
      {renderCoverage()}

      <div className="mt-6 space-y-4">
        {guide.sections.map((section, index) => {
          const sectionBlocks = resolved.sectionBlocks?.[index];
          const focusedBlockId = currentBlock?.id;
          return (
            <GuideSectionCard
              guideContext={`Guide: ${limitDiscussionContext(guide.title, 300)}\nIntent: ${limitDiscussionContext(guide.intent ?? "", 500)}`}
              key={`${section.title}:${index}`}
              section={section}
              files={resolved.sectionFiles[index] ?? []}
              {...(sectionBlocks === undefined
                ? {}
                : { blocks: sectionBlocks })}
              {...(focusedBlockId === undefined
                ? {}
                : { focusedBlock: focusedBlockId })}
              index={index}
              total={cardTotal}
              reviewed={reviewed[index] === true}
              onToggleReviewed={() => {
                onToggleReviewed(index);
              }}
              focusedFile={effectiveFocusedFile}
              revealTarget={revealTarget}
              onActivate={activateBlock}
              onRequestReveal={handleRequestReveal}
            />
          );
        })}

        {unplacedSection && (
          <GuideSectionCard
            guideContext={`Guide: ${limitDiscussionContext(guide.title, 300)}\nIntent: ${limitDiscussionContext(guide.intent ?? "", 500)}`}
            section={unplacedSection}
            files={resolved.unplacedFiles}
            index={guide.sections.length}
            total={cardTotal}
            showReviewed={false}
            numbered={false}
            focusedFile={effectiveFocusedFile}
            revealTarget={revealTarget}
            onActivate={activateBlock}
            onRequestReveal={handleRequestReveal}
          />
        )}
      </div>
    </GuideViewportProvider>
  );
};
