import React, { createContext, useContext } from "react";

import type { DiffFile } from "./types";

/**
 * The guide chain (GuideView → GuideSectionCard → GuideFileCard) is rendered by
 * two hosts: the Plannotator review app and the portable guide viewer. Both
 * supply the same narrow contract through this context instead of the app's
 * ~200-field ReviewState, which is what lets the chain live in a package
 * without a server, a dock, or annotations behind it.
 *
 * Decision record: adr/decisions/007-portable-guided-reviews-20260815.md (D2).
 */

/** A "reveal this file" navigation event. `token` bumps per event so re-revealing the same path re-fires. */
export interface GuideRevealTarget {
  path: string;
  token: number;
  lineNumber?: number;
  side?: "old" | "new";
}

/** The host's active global-search match, if it has a search. */
export interface GuideActiveSearchMatch {
  id: string;
  filePath: string;
  lineNumber?: number;
  side?: "addition" | "deletion" | "context";
}

/**
 * The minimum a diff renderer must accept from the guide chain. In Plannotator
 * this is `AllFilesCodeView`; the props below are exactly the guide-specific
 * subset added for the virtualized guide (#1158): one file per instance, a
 * tokenized scroll target, and remount-continuity for the viewport window.
 */
export interface GuideDiffRendererProps {
  files: DiffFile[];
  fileScrollTarget: { filePath: string; token: number } | null;
  fileOrder: "list";
  mountCollapsed: boolean;
  initialScrollPosition: number;
  onScrollPositionChange: (position: number) => void;
  onFileCollapsedChange: (filePath: string, collapsed: boolean) => void;
  /** The focused card is the keyboard/annotation target. */
  isActive: boolean;
  allowScrollChaining: true;
  /** Focused excerpts must not be replaced by live full-file augmentation. */
  contextExpansionAvailable?: boolean;
  /** Complete patch used to expand a cropped block only after an explicit action. */
  contextExpansionPatch?: string;
  /** Receives the excerpt grown to the requested lines; the block stays focused. */
  onExpandContext?: (expansion: {
    patch: string;
    additions: number;
    deletions: number;
  }) => void;
  /** An unchanged repository excerpt anchors all interactions to current source. */
  sourceSide?: "new";
}

export interface GuideDiffRendererContext {
  guideContext?: string;
  file: DiffFile;
  focused: boolean;
  /** Stable block identity, separate from source coordinates shared by comments. */
  blockId?: string;
  contextOnly?: boolean;
}

export interface GuideHostValue<P extends object = Record<string, unknown>> {
  /** Host-supplied rich prose renderer; lightweight hosts retain the default formatting. */
  renderExplanation?: (markdown: string) => React.ReactNode;
  /** Optional review activity beside file names; portable guides have no live feedback. */
  renderFileBadges?: (filePath: string) => React.ReactNode;
  /** Hidden in-app guides retain state without taking keyboard/search focus. */
  active?: boolean;
  /** Every file of the review the guide describes. Guide refs resolve against this list. */
  files: DiffFile[];
  /** Renders one file's diff. */
  DiffRenderer: React.ComponentType<GuideDiffRendererProps & P>;
  /**
   * Extra props forwarded to every DiffRenderer instance (annotation, staging,
   * search and AI wiring in-app; nothing in a read-only host). Called per card
   * so per-card values (e.g. a pending selection only for the focused file) can
   * be expressed without leaking focus state into the host.
   */
  getDiffRendererProps: (context: GuideDiffRendererContext) => P;
  /** Host-owned reveal channel (sidebar/outline jumps). Optional — the chain falls back to a local channel. */
  revealFile?: GuideRevealTarget | null;
  onRevealFile?: (path: string) => void;
  /** Host-owned global search: the active match is routed to its chapter so an offscreen file mounts first. */
  activeSearchMatch?: GuideActiveSearchMatch | null;
}

// Keep the host-specific props paired with the component that accepts them.
type BoundRenderer = (props: GuideDiffRendererProps) => React.ReactElement;
const HostDiff = ({
  renderGuideDiff,
  ...props
}: GuideDiffRendererProps & { renderGuideDiff?: BoundRenderer }) =>
  renderGuideDiff?.(props);
const GuideHostContext = createContext<GuideHostValue | null>(null);

export const GuideHostProvider = <P extends object>({
  value,
  children,
}: {
  value: GuideHostValue<P>;
  children: React.ReactNode;
}) => {
  const host = React.useMemo<GuideHostValue>(
    () => ({
      ...value,
      DiffRenderer: HostDiff,
      getDiffRendererProps: (context) => {
        const extra = value.getDiffRendererProps(context);
        const renderGuideDiff: BoundRenderer = (props) => (
          <value.DiffRenderer {...extra} {...props} />
        );
        return { ...extra, renderGuideDiff };
      },
    }),
    [value]
  );
  return (
    <GuideHostContext.Provider value={host}>
      {children}
    </GuideHostContext.Provider>
  );
};

/** Throws when no host is mounted — rendering the guide chain without one is always a wiring bug. */
export const useGuideHost = (): GuideHostValue => {
  const value = useContext(GuideHostContext);
  if (!value) {
    throw new Error("GuideHostProvider is missing above the guide chain");
  }
  return value;
};
