import type { DraftEditedDocument } from "@plannotator/ui/hooks/use-annotation-draft";

import { hasText } from "./has-text";

export const pickRestoredSingleFileDraftToDisplay = (
  documents: DraftEditedDocument[],
  restoredKeys: string[],
  activeKey: string | null
): DraftEditedDocument | undefined => {
  const restored = documents.filter(
    (doc) =>
      doc.sourceSave.scope === "single-file" && restoredKeys.includes(doc.key)
  );
  if (hasText(activeKey)) {
    return restored.find((doc) => doc.key === activeKey);
  }
  return restored.length === 1 ? restored[0] : undefined;
};
