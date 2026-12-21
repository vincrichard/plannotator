import { Button } from "@plannotator/ui/components/ui/button";
import React from "react";

export function FolderAnnotationEmptyState({
  compactTouchLayout,
  onChooseFile,
}: {
  compactTouchLayout: boolean;
  onChooseFile: () => void;
}) {
  return (
    <div className="flex w-full justify-center">
      <div className="text-muted-foreground w-full max-w-3xl p-12 text-center">
        <p className="mb-2 text-lg font-medium">Select a file to annotate</p>
        <p className="text-sm">
          {compactTouchLayout
            ? "Choose a markdown, text, HTML, or diagram file to begin."
            : "Pick a markdown, HTML, or diagram file from the sidebar to begin."}
        </p>
        {compactTouchLayout && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={onChooseFile}
          >
            Choose a file
          </Button>
        )}
      </div>
    </div>
  );
}
