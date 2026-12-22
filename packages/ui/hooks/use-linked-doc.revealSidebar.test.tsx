/**
 * Opening a linked document reveals the sidebar, because the sidebar's
 * "Viewing / Back to …" header is the markdown surface's only way back.
 * A raw-HTML surface is the exception: it hands the page the whole viewport
 * and carries its own Back control in the header, so a link click there must
 * leave the sidebar exactly as the user had it — closed stays closed.
 *
 * The failure this guards: the sidebar popping open (on the Contents tab, over
 * a full-screen HTML document) every time the reviewer follows a link.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type { ViewerHandle } from "../components/viewer";
import { actAndFlush } from "../test-setup/act";
import type { Annotation, DocumentRenderAs, ImageAttachment } from "../types";
import { useLinkedDoc } from "./use-linked-doc";
import type { UseLinkedDocReturn } from "./use-linked-doc";

const hasDom = typeof document !== "undefined";

const noopViewerHandle: ViewerHandle = {
  removeHighlight: () => {},
  clearAllHighlights: () => {},
  applySharedAnnotations: () => {},
};

type SidebarOpenCall = string | undefined;

const Harness = (props: {
  onLatest: (v: UseLinkedDocReturn) => void;
  opens: SidebarOpenCall[];
}) => {
  const [markdown, setMarkdown] = useState("root markdown");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<
    string | null
  >(null);
  const [globalAttachments, setGlobalAttachments] = useState<ImageAttachment[]>(
    []
  );
  const [renderAs, setRenderAs] = useState<DocumentRenderAs>("markdown");
  const [rawHtml, setRawHtml] = useState("");
  const [shareHtml, setShareHtml] = useState("");
  const viewerRef = useRef<ViewerHandle | null>(noopViewerHandle);

  const hook = useLinkedDoc({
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
    sidebar: {
      open: (tab) => {
        props.opens.push(tab);
      },
    },
  });

  props.onLatest(hook);
  return null;
};

let root: Root | null = null;
let host: HTMLElement | null = null;

const mountHarness = async (
  opens: SidebarOpenCall[]
): Promise<() => UseLinkedDocReturn> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  let latest: UseLinkedDocReturn | null = null;
  await actAndFlush(() => {
    root?.render(
      <Harness
        onLatest={(v) => {
          latest = v;
        }}
        opens={opens}
      />
    );
  });
  return () => {
    if (!latest) {
      throw new Error("hook was not mounted");
    }
    return latest;
  };
};

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
});

describe.if(hasDom)("useLinkedDoc sidebar reveal", () => {
  test("a markdown document opens the Contents tab, as it always has", async () => {
    const opens: SidebarOpenCall[] = [];
    const get = await mountHarness(opens);
    await actAndFlush(() => {
      get().openLoaded({
        filepath: "/site/notes.md",
        markdown: "# Notes",
        renderAs: "markdown",
      });
    });
    expect(opens).toEqual(["toc"]);
    expect(get().filepath).toBe("/site/notes.md");
  });

  test("revealSidebar: false opens the document without touching the sidebar", async () => {
    const opens: SidebarOpenCall[] = [];
    const get = await mountHarness(opens);
    await actAndFlush(() => {
      get().openLoaded(
        {
          filepath: "/site/01-entry-point.html",
          rawHtml: "<h1>Entry</h1>",
          renderAs: "html",
        },
        undefined,
        { revealSidebar: false }
      );
    });
    expect(opens).toEqual([]);
    // The navigation itself still happened — only the sidebar was left alone.
    expect(get().filepath).toBe("/site/01-entry-point.html");
    expect(get().isActive).toBe(true);
  });

  test("back() does not reveal the sidebar either", async () => {
    const opens: SidebarOpenCall[] = [];
    const get = await mountHarness(opens);
    await actAndFlush(() => {
      get().openLoaded(
        {
          filepath: "/site/01-entry-point.html",
          rawHtml: "<h1>Entry</h1>",
          renderAs: "html",
        },
        undefined,
        { revealSidebar: false }
      );
    });
    await actAndFlush(() => {
      get().back();
    });
    expect(opens).toEqual([]);
    expect(get().isActive).toBe(false);
  });
});
