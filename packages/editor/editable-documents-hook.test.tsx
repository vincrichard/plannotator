import { afterEach, describe, expect, test } from "bun:test";

import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { useEditableDocuments } from "./editable-documents";
import type { EnabledSourceSaveCapability } from "./editable-documents";
import { forEachSerial, act } from "./testing/async";

const hasDom = typeof document !== "undefined";

type EditableDocumentsApi = ReturnType<typeof useEditableDocuments>;

const sourceSave = (
  hash: string,
  text: string
): EnabledSourceSaveCapability => ({
  enabled: true,
  kind: "local-text-file",
  scope: "folder-file",
  path: "/repo/docs/a.md",
  basename: "a.md",
  language: "markdown",
  hash,
  mtimeMs: (() => {
    if (hash === "sha256:a") {
      return 1000;
    }
    if (hash === "sha256:b") {
      return 2000;
    }
    return 3000;
  })(),
  size: text.length,
  eol: "lf",
});

const KEY = "file:/repo/docs/a.md";
const SOURCE_A = sourceSave("sha256:a", "a\n");
const SOURCE_B = sourceSave("sha256:b", "b\n");
const SOURCE_EXTERNAL = sourceSave("sha256:external", "external\n");
const SOURCE_OVERWRITE = sourceSave("sha256:overwrite", "local\n");

let roots: Root[] = [];
let containers: HTMLElement[] = [];

const mountEditableDocuments = async (): Promise<{
  current: () => EditableDocumentsApi;
  unmount: () => Promise<void>;
}> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);

  let latest: EditableDocumentsApi | null = null;
  const Harness = () => {
    latest = useEditableDocuments();
    return null;
  };

  await act(() => {
    root.render(<Harness />);
  });

  return {
    current: () => {
      if (!latest) {
        throw new Error("hook was not mounted");
      }
      return latest;
    },
    unmount: async () => {
      await act(() => {
        root.unmount();
      });
      container.remove();
      roots = roots.filter((entry) => entry !== root);
      containers = containers.filter((entry) => entry !== container);
    },
  };
};

afterEach(async () => {
  await forEachSerial(roots.splice(0), async (root) => {
    await act(() => {
      root.unmount();
    });
  });
  for (const container of containers.splice(0)) {
    container.remove();
  }
});

describe("useEditableDocuments conflict actions", () => {
  test.skipIf(!hasDom)(
    "overwrite conflict records the diff from the latest disk version",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "b\n", sourceSave: SOURCE_B });
        session.current().beginEdit("b\n");
        session.current().updateActiveText("local\n");
        session.current().reconcileDiskSnapshot({
          key: KEY,
          text: "external\n",
          sourceSave: SOURCE_EXTERNAL,
        });
      });

      expect(
        session.current().getDocument(KEY)?.diskConflict?.sourceSave.hash
      ).toBe("sha256:external");

      await act(() => {
        session.current().markSaved({
          key: KEY,
          text: "local\n",
          sourceSave: SOURCE_OVERWRITE,
          savedChangeBaseText: "external\n",
          savedChangeBaseHash: "sha256:external",
        });
      });

      const doc = session.current().getDocument(KEY);
      expect(doc?.diskConflict).toBeUndefined();
      expect(doc?.saveStatus).toBe("saved");
      expect(doc?.savedChange).toEqual({
        key: KEY,
        path: SOURCE_OVERWRITE.path,
        basename: SOURCE_OVERWRITE.basename,
        beforeText: "external\n",
        afterText: "local\n",
        beforeHash: "sha256:external",
        afterHash: "sha256:overwrite",
      });

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "reload conflict discards the local buffer and adopts disk",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "b\n", sourceSave: SOURCE_B });
        session.current().beginEdit("b\n");
        session.current().updateActiveText("local\n");
        session.current().reconcileDiskSnapshot({
          key: KEY,
          text: "external\n",
          sourceSave: SOURCE_EXTERNAL,
        });
      });

      await act(() => {
        session.current().reloadDiskConflict(KEY);
      });

      const doc = session.current().getDocument(KEY);
      expect(doc?.currentText).toBe("external\n");
      expect(doc?.diskBaseline).toBe("external\n");
      expect(doc?.sessionOpenText).toBe("external\n");
      expect(doc?.saveStatus).toBe("clean");
      expect(doc?.savedChange).toBeUndefined();
      expect(doc?.diskConflict).toBeUndefined();
      expect(session.current().getUnsavedDocuments()).toEqual([]);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "dirty saved-then-edited drafts keep saved context nested without duplicating it",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "a\n", sourceSave: SOURCE_A });
        session.current().beginEdit("a\n");
        session.current().updateActiveText("b\n");
        session
          .current()
          .markSaved({ key: KEY, text: "b\n", sourceSave: SOURCE_B });
        session.current().updateActiveText("c\n");
      });

      expect(session.current().getDraftDocuments()).toEqual([
        {
          key: KEY,
          sourceSave: SOURCE_B,
          sessionOpenText: "a\n",
          diskBaseline: "b\n",
          currentText: "c\n",
          savedChange: {
            key: KEY,
            path: SOURCE_B.path,
            basename: SOURCE_B.basename,
            beforeText: "a\n",
            afterText: "b\n",
            beforeHash: "sha256:a",
            afterHash: "sha256:b",
            sourceSave: SOURCE_B,
          },
        },
      ]);
      expect(session.current().getDraftSavedFileChanges()).toEqual([]);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "restoring draft documents does not overwrite a live dirty buffer",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "b\n", sourceSave: SOURCE_B });
        session.current().beginEdit("b\n");
        session.current().updateActiveText("live edit\n");
      });

      const restoredKeys = session.current().restoreDraftDocuments([
        {
          key: KEY,
          sourceSave: SOURCE_B,
          sessionOpenText: "draft open\n",
          diskBaseline: "draft disk\n",
          currentText: "draft edit\n",
        },
      ]);

      const doc = session.current().getDocument(KEY);
      expect(restoredKeys).toEqual([]);
      expect(doc?.currentText).toBe("live edit\n");
      expect(doc?.diskBaseline).toBe("b\n");
      expect(doc?.saveStatus).toBe("dirty");

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "missing source files keep the buffer and clear stale saved context",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "a\n", sourceSave: SOURCE_A });
        session.current().updateActiveText("b\n");
        session
          .current()
          .markSaved({ key: KEY, text: "b\n", sourceSave: SOURCE_B });
      });

      await act(() => {
        session.current().markFileMissing(KEY);
      });

      const doc = session.current().getDocument(KEY);
      expect(doc?.currentText).toBe("b\n");
      expect(doc?.diskBaseline).toBe("b\n");
      expect(doc?.saveStatus).toBe("missing");
      expect(doc?.missingOnDisk).toBe(true);
      expect(doc?.savedChange).toBeUndefined();
      expect(doc?.diskConflict).toBeUndefined();

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "saving a missing source file clears missing state",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "a\n", sourceSave: SOURCE_A });
        session.current().markFileMissing(KEY);
        session
          .current()
          .markSaved({ key: KEY, text: "a\n", sourceSave: SOURCE_B });
      });

      const doc = session.current().getDocument(KEY);
      expect(doc?.saveStatus).toBe("saved");
      expect(doc?.missingOnDisk).toBeUndefined();
      expect(doc?.error).toBeUndefined();

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "discarding a missing source file removes the in-memory buffer",
    async () => {
      const session = await mountEditableDocuments();

      await act(() => {
        session
          .current()
          .openDocument({ key: KEY, text: "a\n", sourceSave: SOURCE_A });
        session.current().markFileMissing(KEY);
        session.current().discardDocument(KEY);
      });

      expect(session.current().getDocument(KEY)).toBeNull();
      expect(session.current().getActiveDocument()).toBeNull();
      expect(session.current().getUnsavedDocuments()).toEqual([]);

      await session.unmount();
    }
  );
});

describe("useEditableDocuments return identity", () => {
  // app.tsx keys effects (via getLinkedDocumentMarkdown → getDocAnnotations →
  // the skill-prime effect) on this object. A fresh literal every render made
  // those effects re-fire unconditionally, which fed a re-render loop.
  test.skipIf(!hasDom)(
    "stable across unrelated re-renders, new only after a document mutation",
    async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      containers.push(container);

      const seen: EditableDocumentsApi[] = [];
      let forceRender: (() => void) | undefined;
      const Harness = () => {
        const [, setTick] = useState(0);
        forceRender = () => {
          setTick((t) => t + 1);
        };
        seen.push(useEditableDocuments());
        return null;
      };

      await act(() => {
        root.render(<Harness />);
      });
      await act(() => {
        if (!forceRender) {
          throw new Error("Harness did not mount");
        }
        forceRender();
      });
      expect(seen.length).toBeGreaterThanOrEqual(2);
      const [first] = seen;
      const before = seen.at(-1);
      if (!first || !before) {
        throw new Error("Expected at least two renders");
      }
      // A re-render with no document state change keeps the same identity.
      expect(before).toBe(first);

      await act(() => {
        before.openDocument({
          key: KEY,
          text: "a\n",
          sourceSave: SOURCE_A,
        });
      });
      // A real state change still produces a new object so consumers react.
      const after = seen.at(-1);
      if (!after) {
        throw new Error("Expected render after openDocument");
      }
      expect(after).not.toBe(first);
      expect(after.version).toBeGreaterThan(first.version);
    }
  );
});
