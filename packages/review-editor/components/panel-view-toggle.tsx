import React from "react";

export type ReviewPanelView = "sections" | "commits" | "tree";

/**
 * View switcher for the left review panel — Git status ⇄ Commits ⇄ Tree.
 * Rendered as the full-width top row in every view (nothing else shares the
 * row) so the control never moves under the user. Segments a session can't
 * offer (e.g. Git status on a repo with no resolvable base, Commits outside
 * a plain git session) are omitted rather than disabled; Tree is always
 * available.
 */
export const PanelViewToggle: React.FC<{
  view: ReviewPanelView;
  onSelect: (view: ReviewPanelView) => void;
  /** Offer the Git status segment (default true). */
  showSections?: boolean | undefined;
  /** Offer the Commits segment (default false — git-local sessions opt in). */
  showCommits?: boolean | undefined;
}> = ({ view, onSelect, showSections = true, showCommits = false }) => {
  const segment = (key: ReviewPanelView, label: string, title: string) => (
    <button
      type="button"
      onClick={() => {
        onSelect(key);
      }}
      className={`min-w-0 flex-1 truncate rounded-sm px-1 py-0.5 text-center text-xs leading-none whitespace-nowrap transition-colors ${
        view === key
          ? "bg-background text-foreground font-medium shadow-sm"
          : "text-muted-foreground hover:text-foreground"
      }`}
      title={title}
      aria-pressed={view === key}
    >
      {label}
    </button>
  );

  return (
    <fieldset
      className="bg-muted/50 flex w-full items-center rounded p-0.5"

      aria-label="Panel view"
    >
      {segment("tree", "Tree", "Tree view")}
      {showSections &&
        segment(
          "sections",
          "Git status",
          "Git status view (Committed / Changes / Untracked)"
        )}
      {showCommits &&
        segment(
          "commits",
          "Commits",
          "Commit history — click a commit to review its diff"
        )}
    </fieldset>
  );
};
