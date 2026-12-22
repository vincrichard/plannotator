import type { SavedFileChangeDraftData } from "./editable-documents";
import { forEachSerial } from "./for-each-serial";
import type { SourceSaveProbeResult } from "./source-document-client";

export interface SavedFileChangeValidationResult {
  valid: SavedFileChangeDraftData[];
  dropped: {
    change: SavedFileChangeDraftData;
    reason: "changed" | "missing" | "noop";
  }[];
  unverified: SavedFileChangeDraftData[];
}

export const validateSavedFileChanges = async (
  changes: SavedFileChangeDraftData[],
  resolveSourceSave: (
    change: SavedFileChangeDraftData
  ) => Promise<SourceSaveProbeResult>
): Promise<SavedFileChangeValidationResult> => {
  const valid: SavedFileChangeDraftData[] = [];
  const dropped: SavedFileChangeValidationResult["dropped"] = [];
  const unverified: SavedFileChangeDraftData[] = [];

  await forEachSerial(changes, async (change) => {
    if (change.beforeText === change.afterText) {
      dropped.push({ change, reason: "noop" });
      return;
    }

    const expectedHash = change.afterHash ?? change.sourceSave.hash;
    const probe = await resolveSourceSave(change);
    if (probe.status === "unavailable") {
      unverified.push(change);
      return;
    }
    if (probe.status === "missing") {
      dropped.push({ change, reason: "missing" });
      return;
    }
    if (probe.sourceSave.hash !== expectedHash) {
      dropped.push({ change, reason: "changed" });
      return;
    }

    valid.push({
      ...change,
      sourceSave: probe.sourceSave,
      afterHash: probe.sourceSave.hash,
    });
  });
  return { valid, dropped, unverified };
};
