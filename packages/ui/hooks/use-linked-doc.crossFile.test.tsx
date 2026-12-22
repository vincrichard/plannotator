/**
 * Cross-file annotation mutations from the panel's "All files" view (DOM-gated).
 *
 * This wires the real pieces the app wires — useLinkedDoc's per-document store,
 * groupAnnotationsByDocument, and AnnotationPanel — because the interesting
 * behaviour only exists at their seam.
 *
 * Failures to catch:
 *  - Deleting a card that belongs to another document mutating the OPEN
 *    document's live annotations (the same id can be absent there, so the
 *    delete silently does nothing and the comment still ships in the export).
 *  - The mutation not reaching `getDocAnnotations()`, which is what the export
 *    and the feedback payload read: a delete the user saw but the agent still
 *    receives.
 *  - The session total the decision control runs on (`annotations.length +
 *    docAnnotationCount`) moving when the reviewer only changed which
 *    documents the panel shows.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { AnnotationPanel } from "../components/annotation-panel";
import type { ViewerHandle } from "../components/viewer";
import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation, DocumentRenderAs, ImageAttachment } from "../types";
import { groupAnnotationsByDocument } from "../utils/annotation-scope";
import type { AnnotationScope } from "../utils/annotation-scope";
import { elementData } from "../utils/values";
import { useLinkedDoc } from "./use-linked-doc";
import type { UseLinkedDocReturn } from "./use-linked-doc";

const hasDom = typeof document !== "undefined";

const ROOT_PATH = "/repo/a.md";
const OTHER_PATH = "/repo/b.md";

const row = (id: string): Annotation => ({
  id,
  blockId: "b1",
  startOffset: 0,
  endOffset: 4,
  type: AnnotationType.COMMENT,
  text: `note ${id}`,
  originalText: "quoted",
  createdA: 1,
});

interface HarnessApi {
  linkedDoc: UseLinkedDocReturn;
  setAnnotations: (a: Annotation[]) => void;
  sessionTotal: number;
  setScope: (s: AnnotationScope) => void;
}

let api: HarnessApi | null = null;

const Harness: React.FC = () => {
  const [markdown, setMarkdown] = useState("# a");
  const [annotations, setAnnotations] = useState<Annotation[]>([row("a1")]);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<
    string | null
  >(null);
  const [globalAttachments, setGlobalAttachments] = useState<ImageAttachment[]>(
    []
  );
  const [renderAs, setRenderAs] = useState<DocumentRenderAs>("markdown");
  const [rawHtml, setRawHtml] = useState("");
  const [shareHtml, setShareHtml] = useState("");
  const [scope, setScope] = useState<AnnotationScope>("current");
  const viewerRef = useRef<ViewerHandle | null>(null);

  const linkedDoc = useLinkedDoc({
    markdown,
    annotations,
    selectedAnnotationId,
    globalAttachments,
    setMarkdown,
    setAnnotations,
    setSelectedAnnotationId,
    setGlobalAttachments,
    renderAs,
    rawHtml,
    shareHtml,
    setRenderAs,
    setRawHtml,
    setShareHtml,
    viewerRef,
    sidebar: { open: () => {} },
    sourceFilePath: ROOT_PATH,
  });

  const currentPath = linkedDoc.filepath ?? ROOT_PATH;
  const byPath = new Map<string, readonly Annotation[]>();
  for (const [path, entry] of linkedDoc.getDocAnnotations()) {
    byPath.set(path, entry.annotations);
  }
  byPath.set(currentPath, annotations);
  const groups = groupAnnotationsByDocument(
    Array.from(byPath, ([path, anns]) => ({ path, annotations: anns })),
    currentPath,
    ["/repo"]
  );

  // What App feeds the decision control: the session, not the view.
  const sessionTotal = annotations.length + linkedDoc.docAnnotationCount;
  React.useLayoutEffect(() => {
    api = { linkedDoc, setAnnotations, sessionTotal, setScope };
  }, [linkedDoc, sessionTotal]);

  return (
    <AnnotationPanel
      isOpen
      annotations={annotations}
      blocks={[]}
      selectedId={selectedAnnotationId}
      onSelect={setSelectedAnnotationId}
      onDelete={(id) => {
        setAnnotations((prev) => prev.filter((a) => a.id !== id));
      }}
      annotationScope={scope}
      onAnnotationScopeChange={setScope}
      documentGroups={groups}
      onDeleteInDocument={(path, id) => {
        linkedDoc.updateStoredAnnotations(path, (anns) =>
          anns.filter((a) => a.id !== id)
        );
      }}
      onEditInDocument={(path, id, updates) => {
        linkedDoc.updateStoredAnnotations(path, (anns) =>
          anns.map((a) => (a.id === id ? { ...a, ...updates } : a))
        );
      }}
    />
  );
};

let root: Root | null = null;
let host: HTMLElement | null = null;

const getApi = () => must(api, "api");

afterEach(async () => {
  if (root) {
    const activeRoot = root;
    await actAndFlush(() => {
      activeRoot.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  api = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
});

/** Root document has a1; after this the other document is open with b1, b2. */
const mountWithTwoAnnotatedDocuments = async (): Promise<void> => {
  const nextHost = document.createElement("div");
  host = nextHost;
  document.body.append(nextHost);
  await actAndFlush(() => {
    const nextRoot = createRoot(nextHost);
    root = nextRoot;
    nextRoot.render(<Harness />);
  });
  await actAndFlush(() => {
    getApi().linkedDoc.openLoaded({ filepath: OTHER_PATH, markdown: "# b" });
  });
  await actAndFlush(() => {
    getApi().setAnnotations([row("b1"), row("b2")]);
  });
  await actAndFlush(() => {
    getApi().setScope("all");
  });
};

const deleteButtonOf = (id: string): HTMLButtonElement => {
  const card = document.querySelector<HTMLElement>(
    `[data-annotation-id="${id}"]`
  );
  return must(
    [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (b) => b.getAttribute("title") === "Delete annotation"
    ),
    `delete button for ${id}`
  );
};

describe.if(hasDom)("cross-file annotation mutations", () => {
  test("the All files view shows both documents once one is open and the other is stored", async () => {
    await mountWithTwoAnnotatedDocuments();

    expect(document.querySelector('[data-annotation-id="b1"]')).not.toBeNull();
    expect(document.querySelector('[data-annotation-id="a1"]')).not.toBeNull();
    const sections = [
      ...document.querySelectorAll("[data-annotation-group]"),
    ].map((el) => elementData(el).annotationGroup);
    expect(sections).toEqual([OTHER_PATH, ROOT_PATH]);
  });

  test("deleting another document's card removes it from THAT document's store", async () => {
    await mountWithTwoAnnotatedDocuments();
    expect(
      getApi()
        .linkedDoc.getDocAnnotations()
        .get(ROOT_PATH)
        ?.annotations.map((a) => a.id)
    ).toEqual(["a1"]);

    await actAndFlush(() => {
      deleteButtonOf("a1").click();
    });

    // The stored document lost it — this map is what the export reads.
    expect(
      getApi().linkedDoc.getDocAnnotations().get(ROOT_PATH)?.annotations
    ).toEqual([]);
    // The open document is untouched.
    expect(
      getApi()
        .linkedDoc.getDocAnnotations()
        .get(OTHER_PATH)
        ?.annotations.map((a) => a.id)
    ).toEqual(["b1", "b2"]);
    expect(document.querySelector('[data-annotation-id="a1"]')).toBeNull();
    expect(document.querySelector('[data-annotation-id="b1"]')).not.toBeNull();
  });

  test("a cross-file delete lowers the session total; the scope toggle never does", async () => {
    await mountWithTwoAnnotatedDocuments();
    expect(getApi().sessionTotal).toBe(3);

    await actAndFlush(() => {
      getApi().setScope("current");
    });
    expect(getApi().sessionTotal).toBe(3);
    await actAndFlush(() => {
      getApi().setScope("all");
    });
    expect(getApi().sessionTotal).toBe(3);

    await actAndFlush(() => {
      deleteButtonOf("a1").click();
    });
    expect(getApi().sessionTotal).toBe(2);
  });

  test("a stored document is reached by its normalized spelling (Windows cache keys)", async () => {
    // The cache is keyed by the RAW path the server sent; the panel addresses
    // documents by the normalized path `groupAnnotationsByDocument` emits. On
    // Windows those differ (`C:\\repo\\win.md` vs `C:/repo/win.md`), and the
    // raw lookup missed every time: Edit and Delete on a cross-file card were
    // silent no-ops and the comment still shipped in the export.
    const WIN_RAW = "C:\\repo\\docs\\win.md";
    const nextHost = document.createElement("div");
    host = nextHost;
    document.body.append(nextHost);
    await actAndFlush(() => {
      const nextRoot = createRoot(nextHost);
      root = nextRoot;
      nextRoot.render(<Harness />);
    });
    // Open the Windows-spelled document, annotate it, then leave it: that is
    // what puts it in the cache under its raw key.
    await actAndFlush(() => {
      getApi().linkedDoc.openLoaded({ filepath: WIN_RAW, markdown: "# win" });
    });
    await actAndFlush(() => {
      getApi().setAnnotations([row("w1"), row("w2")]);
    });
    await actAndFlush(() => {
      getApi().linkedDoc.openLoaded({ filepath: OTHER_PATH, markdown: "# b" });
    });

    let accepted = false;
    await actAndFlush(() => {
      accepted = getApi().linkedDoc.updateStoredAnnotations(
        "C:/repo/docs/win.md",
        (anns) => anns.filter((a) => a.id !== "w1")
      );
    });

    expect(accepted).toBe(true);
    expect(
      getApi()
        .linkedDoc.getDocAnnotations()
        .get(WIN_RAW)
        ?.annotations.map((a) => a.id)
    ).toEqual(["w2"]);
  });

  test("the stashed source document is reached by its normalized spelling too", async () => {
    await mountWithTwoAnnotatedDocuments();

    let accepted = false;
    await actAndFlush(() => {
      // Same path as ROOT_PATH, differently spelled.
      accepted = getApi().linkedDoc.updateStoredAnnotations(
        "/repo//a.md",
        () => []
      );
    });

    expect(accepted).toBe(true);
    expect(
      getApi().linkedDoc.getDocAnnotations().get(ROOT_PATH)?.annotations
    ).toEqual([]);
  });

  // getDocAnnotations() deliberately carries the OPEN document too (panel,
  // counts); an export that read it beside the host's live state printed the
  // open document twice. getFeedbackDocuments() is the export's split: each
  // document once, the root apart from the others.
  test("the feedback split holds the root once and every other document once", async () => {
    const nextHost = document.createElement("div");
    host = nextHost;
    document.body.append(nextHost);
    await actAndFlush(() => {
      const nextRoot = createRoot(nextHost);
      root = nextRoot;
      nextRoot.render(<Harness />);
    });
    // Root active: its annotations are the host's live state, so no root entry.
    let split = getApi().linkedDoc.getFeedbackDocuments();
    expect(split.root).toBeNull();
    expect([...split.documents.keys()]).toEqual([]);

    await actAndFlush(() => {
      getApi().linkedDoc.openLoaded({ filepath: OTHER_PATH, markdown: "# b" });
    });
    await actAndFlush(() => {
      getApi().setAnnotations([row("b1"), row("b2")]);
    });

    split = getApi().linkedDoc.getFeedbackDocuments();
    expect(split.root?.annotations.map((a) => a.id)).toEqual(["a1"]);
    expect([...split.documents.keys()]).toEqual([OTHER_PATH]);
    expect(
      split.documents.get(OTHER_PATH)?.annotations.map((a) => a.id)
    ).toEqual(["b1", "b2"]);

    // Back on the root: the visited document is stored, the root is live again.
    await actAndFlush(() => {
      getApi().linkedDoc.back();
    });
    split = getApi().linkedDoc.getFeedbackDocuments();
    expect(split.root).toBeNull();
    expect([...split.documents.keys()]).toEqual([OTHER_PATH]);
  });

  // Opening the root's own path FROM the root (an HTML "Home" link, or
  // index.html#intro from index.html) is not a backlink: no linked doc is
  // open yet, so it becomes a separate copy with its own comments. Those
  // must reach the export, matching the count the decision control shows.
  test("comments on a self-opened copy of the root are exported, not dropped", async () => {
    const nextHost = document.createElement("div");
    host = nextHost;
    document.body.append(nextHost);
    await actAndFlush(() => {
      const nextRoot = createRoot(nextHost);
      root = nextRoot;
      nextRoot.render(<Harness />);
    });
    await actAndFlush(() => {
      getApi().linkedDoc.openLoaded({ filepath: ROOT_PATH, markdown: "# a" });
    });
    await actAndFlush(() => {
      getApi().setAnnotations([row("s1")]);
    });
    await actAndFlush(() => {
      getApi().linkedDoc.openLoaded({ filepath: OTHER_PATH, markdown: "# b" });
    });
    await actAndFlush(() => {
      getApi().linkedDoc.back();
    });

    expect(getApi().linkedDoc.docAnnotationCount).toBe(1);
    const split = getApi().linkedDoc.getFeedbackDocuments();
    const exported = [...split.documents.values()].flatMap((d) =>
      d.annotations.map((a) => a.id)
    );
    expect(exported).toEqual(["s1"]);
    expect(
      split.documents.get(ROOT_PATH)?.annotations.map((a) => a.id)
    ).toEqual(["s1"]);
  });

  test("the active document is never written through the stored-document path", async () => {
    await mountWithTwoAnnotatedDocuments();
    // App routes open-document cards to its own handlers; the store refuses the
    // active document outright so a mis-route cannot write a doomed copy.
    let accepted = true;
    await actAndFlush(() => {
      accepted = getApi().linkedDoc.updateStoredAnnotations(
        OTHER_PATH,
        () => []
      );
    });
    expect(accepted).toBe(false);
    expect(document.querySelector('[data-annotation-id="b1"]')).not.toBeNull();
  });
});
