import { Popover } from "@base-ui/react/popover";
import { buildMinimalStackTree } from "@plannotator/shared/pr-stack";
import type {
  PRDiffScope,
  PRDiffScopeOption,
  PRStackInfo,
  PRStackTree,
  PRStackNode,
} from "@plannotator/shared/pr-stack";
import { getPlatformLabel } from "@plannotator/shared/pr-types";
import type { PRMetadata } from "@plannotator/shared/pr-types";
import { getItem, setItem } from "@plannotator/ui/utils/storage";
import React, { useState } from "react";

import { hasText } from "../utils/values";

interface StackedPRLabelProps {
  metadata: PRMetadata;
  mrNumberLabel: string;
  stackInfo: PRStackInfo | null;
  stackTree: PRStackTree | null;
  scope: PRDiffScope;
  scopeOptions: PRDiffScopeOption[];
  isSwitchingScope: boolean;
  onSelectScope: (scope: PRDiffScope) => void;
  onNavigatePR?: (url: string) => void;
}

const nodeLabel = (node: PRStackNode): string => {
  if (node.isDefaultBranch) {
    return node.branch;
  }
  if (
    node.number !== null &&
    node.number !== undefined &&
    hasText(node.title)
  ) {
    return `#${node.number} ${node.title}`;
  }
  if (node.number !== null && node.number !== undefined) {
    return `#${node.number}`;
  }
  return node.branch;
};

const shortNodeLabel = (node: PRStackNode): string => {
  if (node.isDefaultBranch) {
    return node.branch;
  }
  if (node.number !== null && node.number !== undefined) {
    return `#${node.number}`;
  }
  return node.branch;
};

type NodeAction =
  | { kind: "full-stack" }
  | { kind: "current" }
  | { kind: "navigate"; url: string };

const classifyNode = (node: PRStackNode): NodeAction => {
  if (node.isCurrent) {
    return { kind: "current" };
  }
  if (node.isDefaultBranch) {
    return { kind: "full-stack" };
  }
  return { kind: "navigate", url: node.url ?? "" };
};

const HIDE_MERGED_KEY = "plannotator-stack-hide-merged";

const isMergedNode = (node: PRStackNode): boolean =>
  !node.isCurrent && !node.isDefaultBranch && node.state === "merged";

export const StackedPRLabel = ({
  metadata,
  mrNumberLabel,
  stackInfo,
  stackTree,
  scope,
  scopeOptions,
  isSwitchingScope,
  onSelectScope,
  onNavigatePR,
}: StackedPRLabelProps) => {
  const [open, setOpen] = useState(false);

  const [hideMerged, setHideMerged] = useState(
    () => getItem(HIDE_MERGED_KEY) === "true"
  );
  const toggleHideMerged = () => {
    const next = !hideMerged;
    setHideMerged(next);
    setItem(HIDE_MERGED_KEY, String(next));
  };

  const hasStack =
    !!stackInfo ||
    (!!stackTree &&
      stackTree.nodes.filter((n) => !n.isDefaultBranch).length > 1);

  if (!hasStack) {
    return null;
  }

  const tree =
    stackTree ??
    (stackInfo ? buildMinimalStackTree(metadata, stackInfo) : { nodes: [] });
  const prNodes = tree.nodes.filter((n) => !n.isDefaultBranch);
  const currentIndex = tree.nodes.findIndex((n) => n.isCurrent);
  const parentNode = currentIndex > 0 ? tree.nodes[currentIndex - 1] : null;
  const [rootNode] = tree.nodes;

  const hasStateInfo = tree.nodes.some(
    (n) => !n.isDefaultBranch && n.state !== undefined
  );
  const mergedCount = tree.nodes.filter(
    (n) => !n.isDefaultBranch && !n.isCurrent && n.state === "merged"
  ).length;
  const showToggle = hasStateInfo && mergedCount > 0;

  const visibleNodes =
    hideMerged && showToggle
      ? tree.nodes.filter(
          (n) => n.isCurrent || n.isDefaultBranch || n.state !== "merged"
        )
      : tree.nodes;

  const layerTarget = parentNode
    ? shortNodeLabel(parentNode)
    : (stackInfo?.baseBranch ?? "base");
  const fullStackTarget =
    rootNode?.isDefaultBranch === true
      ? rootNode.branch
      : (stackInfo?.defaultBranch ?? "main");
  const scopeTarget = scope === "full-stack" ? fullStackTarget : layerTarget;
  const hasScopeOptions = scopeOptions.length > 0;

  const layerOption = scopeOptions.find((o) => o.id === "layer");
  const fullStackOption = scopeOptions.find((o) => o.id === "full-stack");

  const handleSelect = (nextScope: PRDiffScope) => {
    if (nextScope === scope) {
      setOpen(false);
      return;
    }
    onSelectScope(nextScope);
    setOpen(false);
  };

  const isNodeDisabled = (node: PRStackNode): boolean => {
    if (isMergedNode(node)) {
      return true;
    }
    const action = classifyNode(node);
    if (action.kind === "current") {
      return true;
    }
    if (action.kind === "full-stack") {
      return fullStackOption?.enabled !== true || isSwitchingScope;
    }
    if (action.kind === "navigate") {
      return !action.url || isSwitchingScope || !onNavigatePR;
    }
    return false;
  };

  const nodeTooltip = (node: PRStackNode): string | undefined => {
    const action = classifyNode(node);
    switch (action.kind) {
      case "current": {
        return undefined;
      }
      case "full-stack": {
        return fullStackOption?.enabled === true
          ? "Switch to full-stack diff"
          : "Full-stack diff requires local checkout";
      }
      case "navigate": {
        return action.url ? `Review ${shortNodeLabel(node)}` : undefined;
      }
      default: {
        break;
      }
    }

    return undefined;
  };

  const handleNodeClick = (node: PRStackNode) => {
    const action = classifyNode(node);
    switch (action.kind) {
      case "current": {
        setOpen(false);
        return;
      }
      case "full-stack": {
        handleSelect("full-stack");
        return;
      }
      case "navigate": {
        if (action.url && onNavigatePR) {
          onNavigatePR(action.url);
          setOpen(false);
        }
        break;
      }
      default: {
        break;
      }
    }
  };

  const renderPopoverRoot = () => (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <button
            aria-label={`Stack: comparing vs ${scopeTarget}`}
            data-pn-touch-target
            type="button"
            disabled={isSwitchingScope}
            title={`Stack: comparing vs ${scopeTarget}`}
            className="text-annotation-comment/70 hover:text-annotation-comment hover:bg-muted/20 inline-flex h-7 items-center gap-1 rounded px-1.5 text-[10px] whitespace-nowrap transition-colors disabled:cursor-wait disabled:opacity-60"
          />
        }
      >
        <svg
          className="h-[18px] w-[18px] flex-shrink-0"
          viewBox="0 0 500 400"
          fill="none"
          stroke="currentColor"
          strokeWidth={28}
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          <polygon points="250,30 470,160 250,290 30,160" />
          <polyline points="30,220 250,350 470,220" />
          <polyline points="30,280 250,410 470,280" />
        </svg>
        <span>vs {scopeTarget}</span>
        <svg
          className={`h-2.5 w-2.5 flex-shrink-0 opacity-40 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={6}
          className="z-50"
        >
          <Popover.Popup className="bg-popover text-popover-foreground border-border max-h-[calc(var(--pn-viewport-height,100vh)-2rem-var(--pn-safe-top)-var(--pn-safe-bottom))] w-[min(20rem,calc(100vw-1rem))] origin-[var(--transform-origin)] overflow-y-auto rounded border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0">
            {/* Section 1: Stack Tree */}
            <div className="px-3 pt-3 pb-2">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-muted-foreground text-[11px] font-medium">
                  Stack ({prNodes.length} {prNodes.length === 1 ? "PR" : "PRs"})
                  {hideMerged && showToggle && (
                    <span className="text-muted-foreground/50 ml-1 text-[10px]">
                      · {mergedCount} merged hidden
                    </span>
                  )}
                </span>
                {showToggle && (
                  <button
                    data-pn-touch-target
                    type="button"
                    onClick={toggleHideMerged}
                    title={hideMerged ? "Show merged PRs" : "Hide merged PRs"}
                    className={`cc-blocking-toggle ${hideMerged ? "is-on" : ""}`}
                    style={{ borderLeft: "none", marginLeft: 0 }}
                  >
                    <span className="cc-toggle-track">
                      <span className="cc-toggle-thumb" />
                    </span>
                    <span>Hide merged</span>
                  </button>
                )}
              </div>
              <div>
                {visibleNodes.map((node, i) => {
                  const depth = node.isDefaultBranch ? 0 : i;
                  const isLast = i === visibleNodes.length - 1;
                  const disabled = isNodeDisabled(node);
                  const merged = isMergedNode(node);
                  const action = classifyNode(node);
                  const tooltip = nodeTooltip(node);

                  return (
                    <div
                      key={node.branch}
                      className="flex items-start"
                      style={{ paddingLeft: `${depth * 2}px` }}
                    >
                      <div className="mt-[5px] flex flex-shrink-0 items-center">
                        {depth > 0 && (
                          <span className="text-border/70 mr-0.5 font-mono text-[10px] leading-none">
                            {isLast ? "└─" : "├─"}
                          </span>
                        )}
                        <span
                          className={`inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full ${(() => {
                            if (node.isCurrent) {
                              return "bg-annotation-comment";
                            }

                            if (node.isDefaultBranch) {
                              return "bg-muted-foreground/30";
                            }

                            if (merged) {
                              return "bg-muted-foreground/20";
                            }

                            return "bg-muted-foreground/40";
                          })()}`}
                        />
                      </div>
                      <button
                        data-pn-touch-target
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          handleNodeClick(node);
                        }}
                        title={tooltip}
                        className={`-mx-0.5 ml-1.5 flex min-w-0 items-center gap-1.5 rounded px-1 text-xs leading-6 transition-colors ${(() => {
                          if (node.isCurrent) {
                            return "text-annotation-comment cursor-default font-medium";
                          }

                          if (merged) {
                            return "text-muted-foreground/40 cursor-default";
                          }

                          if (disabled) {
                            return "text-muted-foreground/40 cursor-not-allowed";
                          }

                          if (action.kind === "navigate") {
                            return "text-muted-foreground hover:text-foreground hover:bg-muted/30 cursor-pointer";
                          }

                          return "text-muted-foreground hover:text-annotation-comment hover:bg-muted/30 cursor-pointer";
                        })()}`}
                      >
                        <span
                          className={`truncate ${merged ? "line-through" : ""}`}
                        >
                          {nodeLabel(node)}
                        </span>
                        {node.isCurrent && (
                          <span className="text-annotation-comment/60 text-[9px] whitespace-nowrap">
                            reviewing
                          </span>
                        )}
                        {merged && (
                          <span className="text-muted-foreground/40 border-muted-foreground/20 rounded border px-0.5 text-[9px] leading-tight whitespace-nowrap">
                            merged
                          </span>
                        )}
                        {action.kind === "navigate" &&
                          hasText(node.url) &&
                          !disabled && (
                            <svg
                              className="h-2.5 w-2.5 flex-shrink-0 opacity-40"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M13 7l5 5m0 0l-5 5m5-5H6"
                              />
                            </svg>
                          )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {hasScopeOptions && (
              <>
                <div className="border-border/50 border-t" />

                {/* Section 2: Scope Selector */}
                <div className="px-3 py-2">
                  <div className="text-muted-foreground mb-1.5 text-[11px] font-medium">
                    Comparing against
                  </div>
                  {layerOption && (
                    <button
                      data-pn-touch-target
                      type="button"
                      disabled={!layerOption.enabled || isSwitchingScope}
                      onClick={() => {
                        handleSelect("layer");
                      }}
                      className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition-colors ${(() => {
                        if (scope === "layer") {
                          return "bg-muted text-foreground";
                        }

                        if (layerOption.enabled) {
                          return "text-foreground/80 hover:bg-muted/70";
                        }

                        return "text-muted-foreground/40 cursor-not-allowed";
                      })()}`}
                    >
                      <span className="mt-0.5 w-3 flex-shrink-0 text-xs">
                        {scope === "layer" ? "◉" : "○"}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium">
                          {parentNode
                            ? nodeLabel(parentNode)
                            : (stackInfo?.baseBranch ?? "base")}
                        </span>
                        <span className="text-muted-foreground block text-[11px] leading-snug">
                          Only changes in this PR
                        </span>
                      </span>
                    </button>
                  )}
                  {fullStackOption && (
                    <button
                      data-pn-touch-target
                      type="button"
                      disabled={!fullStackOption.enabled || isSwitchingScope}
                      onClick={() => {
                        handleSelect("full-stack");
                      }}
                      title={
                        fullStackOption.enabled
                          ? undefined
                          : "Requires local checkout"
                      }
                      className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition-colors ${(() => {
                        if (scope === "full-stack") {
                          return "bg-muted text-foreground";
                        }

                        if (fullStackOption.enabled) {
                          return "text-foreground/80 hover:bg-muted/70";
                        }

                        return "text-muted-foreground/40 cursor-not-allowed";
                      })()}`}
                    >
                      <span className="mt-0.5 w-3 flex-shrink-0 text-xs">
                        {scope === "full-stack" ? "◉" : "○"}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium">
                          {fullStackTarget}
                        </span>
                        <span className="text-muted-foreground block text-[11px] leading-snug">
                          All changes from {fullStackTarget} to here
                        </span>
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}

            <div className="border-border/50 border-t" />

            {/* Section 3: PR Link */}
            <div className="px-3 py-2">
              <a
                href={metadata.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11px] transition-colors"
              >
                View {mrNumberLabel} on {getPlatformLabel(metadata)}
                <svg
                  className="h-2.5 w-2.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                  />
                </svg>
              </a>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
  return renderPopoverRoot();
};
