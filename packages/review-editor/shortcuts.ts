import {
  createDoubleTapShortcutsHook,
  createShortcutRegistry,
  createShortcutScopeHook,
  decisionControlShortcuts,
  defineShortcutScope,
  historyShortcuts,
  reviewAiShortcuts,
  reviewAllFilesDiffShortcuts,
  reviewAnnotationToolbarShortcuts,
  reviewFileTreeShortcuts,
  reviewPrCommentsShortcuts,
  reviewSuggestionModalShortcuts,
  reviewTourDialogShortcuts,
  reviewMarkdownPreviewShortcuts,
} from "@plannotator/ui/shortcuts";
import type { ShortcutSurface } from "@plannotator/ui/shortcuts";

export const reviewEditorShortcuts = defineShortcutScope({
  id: "review-editor",
  title: "Review Editor",
  shortcuts: {
    submit: {
      description: "Approve / Send feedback, whichever the header shows",
      bindings: ["Mod+Enter"],
      section: "Actions",
      hint: "Fires the adaptive header primary: Approve with no annotations, Send Feedback otherwise.",
      displayOrder: 10,
    },
    copyFeedback: {
      description: "Copy feedback to clipboard",
      bindings: ["Mod+Shift+Y"],
      section: "Actions",
      displayOrder: 20,
    },
    focusSearch: {
      description: "Focus search",
      bindings: ["Mod+F"],
      section: "Search",
      hint: "Available when the file tree search bar is shown.",
      displayOrder: 10,
    },
    nextSearchMatch: {
      description: "Next search result",
      bindings: ["Enter", "F3"],
      section: "Search",
      displayOrder: 20,
    },
    prevSearchMatch: {
      description: "Previous search result",
      bindings: ["Shift+Enter", "Shift+F3"],
      section: "Search",
      displayOrder: 30,
    },
    clearSearch: {
      description: "Clear search / close panel",
      bindings: ["Escape"],
      section: "Search",
      displayOrder: 40,
    },
    toggleDestination: {
      description: "Toggle review destination",
      bindings: ["Alt Alt"],
      section: "Actions",
      hint: "Double-tap to switch between platform and agent in PR review mode.",
      displayOrder: 30,
    },
    closeTab: {
      description: "Close focused review tab",
      bindings: ["Mod+W", "W"],
      section: "Layout",
      hint: "Outside text fields and dialogs. Use W when the browser reserves Cmd/Ctrl+W for its own tabs.",
      preventDefault: true,
      displayOrder: 5,
    },
    referenceBack: {
      description: "Previous reference location",
      bindings: ["Mod+-"],
      section: "Layout",
      hint: "Back past the first reference closes References and returns to the source pane.",
      preventDefault: true,
      displayOrder: 6,
    },
    referenceForward: {
      description: "Next reference location",
      bindings: ["Mod+Shift+-"],
      section: "Layout",
      hint: "Return forward after a backward jump, reopening References if needed.",
      preventDefault: true,
      displayOrder: 7,
    },
    toggleFileTree: {
      description: "Toggle file tree",
      bindings: ["Mod+B"],
      section: "Layout",
      displayOrder: 10,
    },
    toggleSidebar: {
      description: "Toggle review sidebar",
      bindings: ["Mod+."],
      section: "Layout",
      displayOrder: 20,
    },
    toggleTour: {
      description: "Toggle demo tour dialog",
      bindings: ["Mod+Shift+T"],
      section: "Layout",
      hint: "Available in dev builds only.",
      displayOrder: 30,
    },
    toggleGuide: {
      description: "Toggle guided review",
      bindings: ["Mod+Shift+G"],
      section: "Layout",
      hint: "Opens or closes the guided review screen takeover.",
      displayOrder: 40,
    },
    toggleViewed: {
      description: "Toggle file viewed",
      bindings: ["V"],
      section: "File Actions",
      hint: "Marks the active diff file as viewed (and auto-collapses in all-files view).",
      displayOrder: 10,
    },
    stageFile: {
      description: "Stage current file",
      bindings: ["A"],
      section: "File Actions",
      hint: "Available when staging is supported (not in PR review mode).",
      displayOrder: 20,
    },
  },
});

export const useReviewEditorShortcuts = createShortcutScopeHook(
  reviewEditorShortcuts
);
export const useReviewEditorDoubleTap = createDoubleTapShortcutsHook(
  reviewEditorShortcuts
);

export const reviewSettingsShortcutRegistry = createShortcutRegistry([
  reviewEditorShortcuts,
  decisionControlShortcuts,
  historyShortcuts,
  reviewFileTreeShortcuts,
  reviewAllFilesDiffShortcuts,
  reviewMarkdownPreviewShortcuts,
  reviewAnnotationToolbarShortcuts,
  reviewSuggestionModalShortcuts,
  reviewAiShortcuts,
  reviewPrCommentsShortcuts,
  reviewTourDialogShortcuts,
] as const);

export const codeReviewSurface: ShortcutSurface = {
  slug: "code-review",
  title: "Code review",
  description: "Shortcuts surfaced by the code review UI.",
  registry: reviewSettingsShortcutRegistry,
};
