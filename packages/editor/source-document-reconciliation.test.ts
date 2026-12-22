import { describe, expect, test } from "bun:test";

import type { EnabledSourceSaveCapability } from "./editable-documents";
import type { SourceDocumentSnapshotResult } from "./source-document-client";
import { reconcileSourceDocuments } from "./source-document-reconciliation";
import type { OpenSourceDocumentRecord } from "./source-document-reconciliation";

const sourceSave = (
  hash: string,
  text = "after\n"
): EnabledSourceSaveCapability => ({
  enabled: true,
  kind: "local-text-file",
  scope: "folder-file",
  path: "/repo/docs/a.md",
  basename: "a.md",
  language: "markdown",
  hash,
  mtimeMs: hash === "sha256:after" ? 1000 : 2000,
  size: text.length,
  eol: "lf",
});

const record = (
  source = sourceSave("sha256:after"),
  text = "after\n"
): OpenSourceDocumentRecord => ({
  key: "file:/repo/docs/a.md",
  path: source.path,
  basename: source.basename,
  sourceSave: source,
  sessionOpenText: text,
  sessionOpenHash: source.hash,
  diskBaseline: text,
  currentText: text,
  editMountText: text,
  saveStatus: "clean",
  lastKnownHash: source.hash,
  lastKnownMtimeMs: source.mtimeMs,
});

describe("reconcileSourceDocuments", () => {
  test("ignores an older disk read after a newer reconcile starts", async () => {
    let current: OpenSourceDocumentRecord = record();
    const oldFetch = Promise.withResolvers<SourceDocumentSnapshotResult>();
    const newSource = sourceSave("sha256:new", "new\n");
    const fetches = [
      oldFetch.promise,
      Promise.resolve<SourceDocumentSnapshotResult>({
        status: "ok",
        snapshot: { markdown: "new\n", sourceSave: newSource },
      }),
    ];
    const applied: string[] = [];
    const sequenceByKey = new Map<string, number>();
    const options = {
      documents: [current],
      sequenceByKey,
      getDocument: () => current,
      fetchSnapshot: async () =>
        await (fetches.shift() ??
          Promise.reject(new Error("unexpected fetch"))),
      markFileMissing: () => null,
      reconcileDiskSnapshot: () => {
        applied.push(newSource.hash);
        current = record(newSource, "new\n");
        return {
          type: "clean-updated" as const,
          record: current,
          clearedSavedChange: false,
        };
      },
      onEvent: () => {},
    };

    const first = reconcileSourceDocuments(options);
    const second = reconcileSourceDocuments(options);

    expect(await second).toBe(true);
    oldFetch.resolve({
      status: "ok",
      snapshot: {
        markdown: "old\n",
        sourceSave: sourceSave("sha256:old", "old\n"),
      },
    });
    expect(await first).toBe(false);

    expect(applied).toEqual(["sha256:new"]);
    expect(current.sourceSave?.enabled ? current.sourceSave.hash : null).toBe(
      "sha256:new"
    );
  });

  test("ignores a disk read when the document changed while fetch was pending", async () => {
    let current: OpenSourceDocumentRecord = record();
    const staleFetch = Promise.withResolvers<SourceDocumentSnapshotResult>();
    let applied = false;
    const reconcile = reconcileSourceDocuments({
      documents: [current],
      sequenceByKey: new Map(),
      getDocument: () => current,
      fetchSnapshot: async () => await staleFetch.promise,
      markFileMissing: () => null,
      reconcileDiskSnapshot: () => {
        applied = true;
        return {
          type: "clean-updated" as const,
          record: current,
          clearedSavedChange: false,
        };
      },
      onEvent: () => {},
    });

    current = record(sourceSave("sha256:newer", "newer\n"), "newer\n");
    staleFetch.resolve({
      status: "ok",
      snapshot: {
        markdown: "old\n",
        sourceSave: sourceSave("sha256:old", "old\n"),
      },
    });

    expect(await reconcile).toBe(false);
    expect(applied).toBe(false);
    expect(current.sourceSave?.enabled ? current.sourceSave.hash : null).toBe(
      "sha256:newer"
    );
  });
});
