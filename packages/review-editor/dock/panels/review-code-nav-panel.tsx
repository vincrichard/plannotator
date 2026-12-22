import type { CodeNavLocation } from "@plannotator/shared/code-nav";
import { patchFileOwners } from "@plannotator/shared/diff-files";
import { describePatchFiles } from "@plannotator/shared/patch-sections";
import type { PatchSection } from "@plannotator/shared/patch-sections";
import { matchSourceLine } from "@plannotator/shared/source-line";
import type { SelectedLineRange } from "@plannotator/ui/types";
import type { IDockviewPanelProps } from "dockview-react";
import React, {
  useEffect,
  useMemo,
  useState,
  useCallback,
  useRef,
} from "react";

import type { ReferenceTarget } from "../../hooks/use-code-nav";
import { useCodeNavPreview } from "../../hooks/use-code-nav-preview";
import { useOnChange } from "../../hooks/use-on-change";
import type { DiffFile } from "../../types";
import { readPatchLines } from "../../utils/code-annotation-anchor";
import {
  patchPreviewFile,
  referenceLineInSnapshot,
} from "../../utils/reference-preview";
import { isRecord, hasNumber, hasText } from "../../utils/values";
import { useReviewState } from "../review-state-context";
import { ReviewFileDiff } from "./review-diff-panel";

const basename = (filePath: string): string => {
  const i = filePath.lastIndexOf("/");
  return i === -1 ? filePath : filePath.slice(i + 1);
};

const dirname = (filePath: string): string => {
  const i = filePath.lastIndexOf("/");
  return i === -1 ? "" : filePath.slice(0, i);
};

interface FileGroup {
  filePath: string;
  locations: CodeNavLocation[];
}

const groupByFile = (locations: CodeNavLocation[]): FileGroup[] => {
  const map = new Map<string, CodeNavLocation[]>();
  for (const loc of locations) {
    const existing = map.get(loc.filePath);
    if (existing) {
      existing.push(loc);
    } else {
      map.set(loc.filePath, [loc]);
    }
  }
  return [...map.entries()].map(([filePath, matches]) => ({
    filePath,
    locations: matches,
  }));
};

const CodePreview: React.FC<{
  target: ReferenceTarget;
  isActive: boolean;
  section?: PatchSection;
  changedFile?: DiffFile;
}> = ({ target, isActive, section, changedFile }) => {
  const state = useReviewState();
  const preview = useCodeNavPreview(
    changedFile?.path ?? target.filePath,
    changedFile,
    state.reviewBase,
    state.snapshotId
  );
  // With no whole file to read, the patch shows more of it than its last change does.
  const file = useMemo(
    () =>
      section &&
      preview.file === changedFile &&
      (preview.fileContents?.new === null ||
        preview.fileContents?.new === undefined)
        ? patchPreviewFile(section)
        : preview.file,
    [section, changedFile, preview.file, preview.fileContents]
  );
  const range = useMemo<SelectedLineRange | null>(() => {
    let line: number | null = target.line;
    if (target.snippet !== undefined) {
      const content = preview.fileContents?.new;
      line = (() => {
        if (content === null || content === undefined) {
          if (
            file &&
            matchSourceLine(
              readPatchLines(file.patch, "new", target.line, target.line),
              {
                snippet: target.snippet,
                ...(target.lineHash === undefined
                  ? {}
                  : { lineHash: target.lineHash }),
              }
            )
          ) {
            return target.line;
          }

          return null;
        }

        return referenceLineInSnapshot(
          content,
          target.line,
          target.snippet,
          target.lineHash
        );
      })();
    }
    return line === null || line === undefined
      ? null
      : {
          start: line,
          end: line,
          side: target.side === "old" ? "deletions" : "additions",
        };
  }, [target, preview.fileContents, file]);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-reference-file={preview.file?.path ?? target.filePath}
    >
      {hasText(preview.error) && (
        <output className="text-muted-foreground p-3 text-xs">
          {preview.error}{" "}
          <button
            type="button"
            className="text-primary underline"
            {...{ onClick: preview.retry }}
          >
            Retry file
          </button>
        </output>
      )}
      {!hasText(preview.error) &&
        !preview.loading &&
        target.snippet !== undefined &&
        !range && (
          <output className="text-muted-foreground px-3 py-2 text-xs">
            This working-tree reference could not be located unambiguously in
            the review snapshot. Select a line in the reviewed code to comment.
          </output>
        )}
      {!changedFile && preview.file && (
        <div className="text-muted-foreground px-3 py-1 text-xs">
          Unchanged file ·{" "}
          {state.sourceKind === "patch" ? "Working tree" : "review snapshot"}
        </div>
      )}
      {!preview.loading && file ? (
        <div className="min-h-0 flex-1">
          <ReviewFileDiff
            file={file}
            reference={{
              target: range,
              isActive,
              unchanged: preview.isWholeFile,
              fileContents: preview.fileContents,
              ...(changedFile === undefined ? {} : { source: changedFile }),
            }}
          />
        </div>
      ) : (
        preview.loading && (
          <output className="text-muted-foreground p-3 text-xs">
            Loading reviewed file…
          </output>
        )
      )}
    </div>
  );
};

const ReferenceList: React.FC<{
  groups: FileGroup[];
  selectedLocation: ReferenceTarget | null;
  onSelect: (loc: CodeNavLocation) => void;
}> = ({ groups, selectedLocation, onSelect }) => {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const toggleCollapse = (filePath: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) {
        next.delete(filePath);
      } else {
        next.add(filePath);
      }
      return next;
    });
  };

  return (
    <div className="text-[11px]">
      {groups.map((group) => {
        const isCollapsed = collapsed.has(group.filePath);
        return (
          <div key={group.filePath}>
            <button
              type="button"
              className="hover:bg-muted/50 bg-card/95 sticky top-0 z-10 flex w-full items-center gap-1.5 px-2 py-1 text-left backdrop-blur-sm transition-colors"
              onClick={() => {
                toggleCollapse(group.filePath);
              }}
              title={group.filePath}
            >
              <svg
                className={`text-muted-foreground h-3 w-3 flex-shrink-0 transition-transform ${isCollapsed ? "" : "rotate-90"}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 5l7 7-7 7"
                />
              </svg>
              <span className="text-foreground truncate font-medium">
                {basename(group.filePath)}
              </span>
              <span className="text-muted-foreground/60 truncate text-[10px]">
                {dirname(group.filePath)}
              </span>
              <span className="text-muted-foreground/50 ml-auto flex-shrink-0 font-mono text-[10px]">
                ({group.locations.length})
              </span>
            </button>
            {!isCollapsed && (
              <div>
                {group.locations.map((loc, i) => {
                  const isSelected =
                    selectedLocation?.filePath === loc.filePath &&
                    selectedLocation?.line === loc.line;
                  return (
                    <button
                      type="button"
                      key={`${loc.line}-${i}`}
                      className={`flex w-full items-center gap-1.5 py-0.5 pr-2 pl-7 text-left transition-colors ${
                        isSelected
                          ? "bg-primary/15 text-primary"
                          : "hover:bg-muted/40 text-muted-foreground"
                      }`}
                      onClick={() => {
                        onSelect(loc);
                      }}
                    >
                      <span className="w-8 flex-shrink-0 text-right font-mono text-[10px]">
                        :{loc.line}
                      </span>
                      <span className="truncate font-mono text-[10px]">
                        {loc.snippet.trim()}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export const ReviewCodeNavPanel: React.FC<{
  api: Pick<
    IDockviewPanelProps["api"],
    "isActive" | "onDidActiveChange" | "setTitle" | "updateParameters" | "close"
  >;
  params: IDockviewPanelProps["params"];
}> = (props) => {
  const state = useReviewState();
  const containerRef = useRef<HTMLDivElement>(null);
  const { codeNavResult, codeNavIsLoading, codeNavActiveSymbol } = state;
  const rawParams: unknown = props.params;
  const panelParams = isRecord(rawParams) ? rawParams : undefined;
  const [isActive, setIsActive] = useState(props.api.isActive);
  useEffect(() => {
    const listener = props.api.onDidActiveChange((event) => {
      setIsActive(event.isActive);
    });
    return () => {
      listener.dispose();
    };
  }, [props.api]);

  const definitions = useMemo(
    () => groupByFile(codeNavResult?.definitions ?? []),
    [codeNavResult]
  );
  const references = useMemo(
    () => groupByFile(codeNavResult?.references ?? []),
    [codeNavResult]
  );
  const selectedLocation = state.codeNavTarget;
  const setSelectedLocation = state.onSelectCodeNavTarget;
  // Only a caller's patch can hold several commits. Kept here, as each reference opened mounts its own preview.
  const isPatch = state.sourceKind === "patch";
  const sections = useMemo(
    () => (isPatch ? describePatchFiles(state.files).owners : null),
    [state.files, isPatch]
  );
  const owners = useMemo(
    () => (isPatch ? null : patchFileOwners(state.files)),
    [state.files, isPatch]
  );
  const section = selectedLocation
    ? sections?.get(selectedLocation.filePath)
    : undefined;

  useEffect(() => {
    props.api.setTitle(
      hasText(codeNavActiveSymbol)
        ? `References: ${codeNavActiveSymbol}`
        : "References"
    );
  }, [codeNavActiveSymbol, props.api]);

  const requestedAnnotation = state.allAnnotations.find(
    (annotation) => annotation.id === panelParams?.annotationId
  );
  useOnChange(
    useMemo(
      () => [
        requestedAnnotation,
        state.scrollTargetAnnotation,
        setSelectedLocation,
      ],
      [requestedAnnotation, state.scrollTargetAnnotation, setSelectedLocation]
    ),
    () => {
      if (requestedAnnotation) {
        setSelectedLocation({
          filePath: requestedAnnotation.filePath,
          line: Math.max(1, requestedAnnotation.lineStart),
          side: requestedAnnotation.side,
        });
      }
    }
  );

  useEffect(() => {
    props.api.updateParameters({ filePath: selectedLocation?.filePath });
  }, [selectedLocation?.filePath, props.api]);

  const handleSelect = useCallback(
    (loc: CodeNavLocation) => {
      props.api.updateParameters({ annotationId: undefined });
      setSelectedLocation({ ...loc, side: "new" });
    },
    [props.api, setSelectedLocation]
  );

  return (
    <section aria-label="References" className="h-full min-h-0 min-w-0">
      <div
        role="presentation"
        ref={containerRef}
        tabIndex={-1}

        className="border-border/50 flex h-full min-h-0 min-w-0 border-t"
        onKeyDown={(event) => {
          // Escape in a comment composer belongs to the composer, not the panel.
          if (event.key === "Escape" && event.target === containerRef.current) {
            props.api.close();
          }
        }}
      >
        <div className="min-h-0 min-w-0 flex-1">
          {selectedLocation ? (
            <CodePreview
              key={`${selectedLocation.filePath}:${state.snapshotId ?? ""}:${state.reviewBase ?? ""}:${state.activeDiffBase ?? ""}`}
              target={selectedLocation}
              isActive={isActive}
              {...(section === undefined ? {} : { section })}
              {...(() => {
                const resolvedChangedFile =
                  section?.file ?? owners?.get(selectedLocation.filePath);
                return resolvedChangedFile === undefined
                  ? {}
                  : { changedFile: resolvedChangedFile };
              })()}
            />
          ) : (
            <div className="text-muted-foreground p-3 text-xs">
              Select a reference to review
            </div>
          )}
        </div>
        <div
          className="border-border/30 w-[28%] max-w-72 min-w-40 shrink-0 overflow-auto border-l"
          aria-label="Symbol locations"
        >
          {(() => {
            if (codeNavIsLoading) {
              return (
                <output className="text-muted-foreground p-3 text-xs">
                  Searching for {codeNavActiveSymbol}…
                </output>
              );
            }

            if (codeNavResult?.backend === "unavailable") {
              return (
                <div className="text-muted-foreground p-3 text-xs">
                  Install{" "}
                  <a
                    href="https://github.com/BurntSushi/ripgrep"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    ripgrep
                  </a>{" "}
                  for code navigation
                </div>
              );
            }

            return (
              <>
                {codeNavResult?.searchScope === "patch" && (
                  <div className="text-muted-foreground px-2 py-1 text-xs">
                    Searched only the lines in this patch
                  </div>
                )}
                {hasNumber(codeNavResult?.unsearchedFiles) && (
                  <div className="text-muted-foreground px-2 py-1 text-xs">
                    Not searched: {codeNavResult.unsearchedFiles}{" "}
                    {codeNavResult.unsearchedFiles === 1 ? "file" : "files"}{" "}
                    only moved, copied or changed mode
                  </div>
                )}
                {definitions.length > 0 && (
                  <>
                    <h3 className="px-2 py-1 text-xs font-medium">
                      Definitions
                    </h3>
                    <ReferenceList
                      groups={definitions}
                      selectedLocation={selectedLocation}
                      onSelect={handleSelect}
                    />
                  </>
                )}
                {references.length > 0 && (
                  <>
                    <h3 className="px-2 py-1 text-xs font-medium">
                      References
                    </h3>
                    <ReferenceList
                      groups={references}
                      selectedLocation={selectedLocation}
                      onSelect={handleSelect}
                    />
                  </>
                )}
                {codeNavResult && !definitions.length && !references.length && (
                  <div className="text-muted-foreground p-3 text-xs">
                    No results for {codeNavActiveSymbol}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>
    </section>
  );
};
