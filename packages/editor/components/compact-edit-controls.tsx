import type { FC } from "react";

import type { EditableDocumentSaveStatus } from "../editable-documents";

interface CompactEditControlsProps {
  documentTitle: string;
  sourceBacked: boolean;
  saveStatus: EditableDocumentSaveStatus | undefined;
  cancelMode: boolean;
  confirmDiscard: boolean;
  onSave: () => void;
  onExit: () => void;
}

/** Normal-flow mobile editing chrome. It deliberately avoids sticky/fixed
 * placement so the Plan keeps the page-scrolling Safari behavior. */
export const CompactEditControls: FC<CompactEditControlsProps> = ({
  documentTitle,
  sourceBacked,
  saveStatus,
  cancelMode,
  confirmDiscard,
  onSave,
  onExit,
}) => {
  const saving = saveStatus === "saving";
  const saveFailed = saveStatus === "conflict" || saveStatus === "error";
  const canSave =
    sourceBacked && saveStatus !== "clean" && saveStatus !== "saved";
  const getSaveLabel = () => {
    if (saving) {
      return "Saving…";
    }
    if (saveFailed) {
      return "Retry save";
    }
    if (saveStatus === "missing") {
      return "Recreate file";
    }
    if (canSave) {
      return "Save";
    }
    return "Saved";
  };
  const saveLabel = getSaveLabel();
  const getExitLabel = () => {
    if (cancelMode) {
      if (confirmDiscard) {
        return "Discard changes";
      }
      return "Cancel";
    }
    return "Done";
  };
  const exitLabel = getExitLabel();

  return (
    <div
      data-pn-compact-edit-controls="true"
      className="border-border/60 bg-card/95 mb-3 flex w-full items-center gap-2 rounded-xl border p-1.5 shadow-sm"
    >
      <div className="min-w-0 flex-1 px-2">
        <span className="text-foreground block truncate text-sm font-medium">
          Editing {documentTitle}
        </span>
        <span className="text-muted-foreground block text-[11px] leading-4">
          {sourceBacked
            ? "Save writes to the source file"
            : "Done adds this edit to your feedback"}
        </span>
      </div>
      {sourceBacked && (
        <button
          type="button"
          data-pn-touch-target
          onClick={onSave}
          disabled={saving || !canSave}
          className={`focus-visible:ring-ring/60 shrink-0 rounded-lg px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50 ${(() => {
            if (saveFailed) {
              return "bg-destructive/10 text-destructive";
            }
            if (canSave) {
              return "bg-primary text-primary-foreground";
            }
            return "bg-muted text-muted-foreground";
          })()}`}
        >
          {saveLabel}
        </button>
      )}
      <button
        type="button"
        data-pn-touch-target
        onClick={onExit}
        className={`focus-visible:ring-ring/60 shrink-0 rounded-lg px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 ${(() => {
          if (confirmDiscard) {
            return "bg-destructive text-destructive-foreground";
          }
          if (cancelMode) {
            return "bg-muted text-foreground";
          }
          return "bg-success text-success-foreground";
        })()}`}
      >
        {exitLabel}
      </button>
    </div>
  );
};
