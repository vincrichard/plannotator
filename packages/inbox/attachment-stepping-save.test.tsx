/**
 * "Save it and go on" never drops a typed comment (stepping design record,
 * v2): the question row waits for the save to answer before it moves, keeps
 * the words when nothing was saved, stays on the file when the save fails,
 * and covers every composer the pane draws through the real viewers: a
 * markdown selection's comment popover, an HTML pinpoint's, a diagram node's
 * composer, and an annotation being edited in the panel. Also: a page that
 * posts the bridge's `step` itself, without the person's focus, never moves
 * the pane, and no bridge step moves it while the question row is open.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 * The diagram fixture and its geometry are diagram-block.askAI.test.tsx's.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import type {
  InboxAnnotationRecord,
  InboxAttachmentState,
} from "@plannotator/core/inbox-types";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { attachmentSequence } from "./stepping";
import type { AttachmentStep } from "./stepping";
import { actAsync, pause, repeat } from "./testing/act";
import { annotationWith, messageWith } from "./testing/fixtures";
import {
  NoDom,
  bodyText,
  find,
  findAs,
  hasDom,
  isNumber,
  isObject,
  isText,
  must,
  noop,
  parseJson,
  readGlobal,
  setFieldValue,
  shapeOf,
  stubFetch,
  stubProperty,
  urlOf,
} from "./testing/helpers";

const attachmentPaneModule = hasDom
  ? await import("./components/attachment-pane")
  : null;
const AttachmentPane = attachmentPaneModule?.AttachmentPane ?? NoDom;
const diagramSvg = hasDom
  ? await import("@plannotator/ui/test-setup/diagram-svg")
  : null;
const mermaid = hasDom ? await import("@plannotator/ui/utils/mermaid") : null;
const htmlViewer = hasDom
  ? await import("@plannotator/ui/components/html-viewer/html-viewer")
  : null;

const FIXTURES = path.join(
  import.meta.dir,
  "..",
  "ui",
  "test-setup",
  "fixtures",
  "diagrams"
);
const CAPTURE_ID = "diagram-fixture";
const SVG = readFileSync(
  path.join(FIXTURES, "06-flowchart-review-decision.svg"),
  "utf-8"
);
interface CapturedBox {
  bbox: { x: number; y: number; width: number; height: number };
  ctm: Record<string, unknown>;
}
const isCapturedBox = shapeOf<CapturedBox>({
  bbox: shapeOf<CapturedBox["bbox"]>({
    x: isNumber,
    y: isNumber,
    width: isNumber,
    height: isNumber,
  }),
  ctm: isObject,
});
const isCapturedElements = (
  value: unknown
): value is Record<string, CapturedBox> =>
  isObject(value) && Object.values(value).every(isCapturedBox);
const GEOMETRY = parseJson(
  readFileSync(
    path.join(FIXTURES, "06-flowchart-review-decision.geometry.json"),
    "utf-8"
  ),
  shapeOf<{ elements: Record<string, CapturedBox> }>({
    elements: isCapturedElements,
  })
);
const CAPTURED = Object.entries(GEOMETRY.elements).map(
  ([id, entry]) => [id.slice(CAPTURE_ID.length), entry] as const
);
const FLOW = [
  "flowchart LR",
  "  U([Reviewer]) --> D{Approve?}",
  "  D -->|Yes| M[(Merge)]",
  "  D -->|No| R[Revise]",
  "",
].join("\n");
const MARKDOWN = [
  "# Scope",
  "",
  "Payment retries stop after five attempts.",
  "",
  "Partial refunds stay out of v1.",
  "",
].join("\n");
const PAGE = "<html><body><p>Pinpoint target</p></body></html>";

/** Mermaid's runtime, answering every diagram with the captured one. */
const FIXTURE_RUNTIME = {
  initialize: noop,
  render: async (id: string) =>
    await Promise.resolve({ svg: SVG.replaceAll(CAPTURE_ID, id) }),
};
/** happy-dom may lack SVGGraphicsElement; its SVGElement then carries the geometry. */
const svgPrototype = (): object | null => {
  const graphics = readGlobal("SVGGraphicsElement") ?? readGlobal("SVGElement");
  return typeof graphics === "function" && isObject(graphics.prototype)
    ? graphics.prototype
    : null;
};
/** Put back what beforeAll put on the browser's prototypes. */
const restorers: (() => void)[] = [];
const extent = (width: number, height: number) => ({
  x: 0,
  y: 0,
  width,
  height,
});
const captured = (el: Element) =>
  CAPTURED.find(([suffix]) => el.id.endsWith(suffix))?.[1];
const bboxOf = function bboxOf(this: Element) {
  if (this.tagName.toLowerCase() === "svg") {
    return extent(452, 182);
  }
  const found = captured(this);
  return found ? { ...found.bbox } : extent(0, 0);
};
const screenMatrixOf = function screenMatrixOf(this: Element) {
  return this.tagName.toLowerCase() === "svg"
    ? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
    : (captured(this)?.ctm ?? null);
};
let restoreParser: (() => void) | null = null;

beforeAll(() => {
  if (!hasDom) {
    return;
  }
  restoreParser = must(diagramSvg).installInertDiagramSvgParser();
  Reflect.apply(must(mermaid).setMermaidRuntime, undefined, [
    FIXTURE_RUNTIME,
    "host",
  ]);
  for (const [key, value] of [
    ["setPointerCapture", noop],
    ["releasePointerCapture", noop],
    ["hasPointerCapture", () => false],
  ] as const) {
    if (Reflect.get(Element.prototype, key) === undefined) {
      Object.defineProperty(Element.prototype, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
  }
  const svgProto = must(svgPrototype());
  restorers.push(
    stubProperty(svgProto, "getBBox", { writable: true, value: bboxOf }),
    stubProperty(svgProto, "getScreenCTM", {
      writable: true,
      value: screenMatrixOf,
    })
  );
});

afterAll(() => {
  if (!hasDom) {
    return;
  }
  for (const restore of restorers.splice(0)) {
    restore();
  }
  must(mermaid).__setMermaidRuntimeLoaderForTests(undefined);
  restoreParser?.();
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

afterEach(async () => {
  if (root) {
    await actAsync(() => root?.unmount());
  }
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

const M1 = "msg_01K7M1MMMMMMMMMMMMMMMMMMMM";

const file = (
  id: string,
  name: string,
  kind: InboxAttachmentState["kind"]
): InboxAttachmentState => ({
  id,
  name,
  path: `/work/shop/${name}`,
  kind,
  named_path: null,
  sent_sha256: "a".repeat(64),
  size: 1000,
  sent_at: "2026-10-10T10:42:00.000Z",
  sent_mtime: "2026-10-10T10:42:00.000Z",
  message_id: M1,
  changed_since_sent: false,
  unavailable: null,
  current: {
    sha256: "a".repeat(64),
    size: 1000,
    mtime: "2026-10-10T10:42:00.000Z",
  },
});

const scope = file("att_01K7AAAAAAAAAAAAAAAAAAAAAA", "SCOPE.md", "markdown");
const page = file("att_01K7BBBBBBBBBBBBBBBBBBBBBB", "checkout.html", "html");
const flow = file("att_01K7CCCCCCCCCCCCCCCCCCCCCC", "retry.mmd", "mermaid");
const policy = file(
  "att_01K7DDDDDDDDDDDDDDDDDDDDDD",
  "refund-policy.pdf",
  "pdf"
);
const message = messageWith({
  id: M1,
  created_at: "2026-10-10T10:42:00.000Z",
  author: {
    kind: "agent",
    host: "claude-code",
    session: "ses_a",
    name: "Claude",
  },
});
const STEPS: AttachmentStep[] = attachmentSequence(
  [message],
  [scope, page, flow, policy]
);
const TEXT: Record<string, { text: string; html: string | null }> = {
  [scope.id]: { text: MARKDOWN, html: null },
  [page.id]: { text: PAGE, html: PAGE },
  [flow.id]: { text: FLOW, html: null },
};

interface SavedAnnotation {
  attachment_id: string;
  annotation: {
    id: string;
    text?: string;
    htmlAnchor?: unknown;
    diagramAnchor?: unknown;
  };
}
const isSavedAnnotation = (value: unknown): value is SavedAnnotation =>
  isObject(value) &&
  isText(value.attachment_id) &&
  isObject(value.annotation) &&
  isText(value.annotation.id);

interface Server {
  /** The bodies of every annotation save. */
  saved: SavedAnnotation[];
  /** The next saves fail with a 500 while true. */
  failing: boolean;
  /** A save answers only once released (the row must wait for it). */
  hold: boolean;
  release: () => void;
}

const serve = (): Server => {
  const server: Server = {
    saved: [],
    failing: false,
    hold: false,
    release: noop,
  };
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input);
      const view =
        /\/api\/inbox\/attachments\/(?<id>att_[0-9A-Z]+)\/view/u.exec(url);
      if (view) {
        const attachment = must(
          [scope, page, flow, policy].find((a) => a.id === view.groups?.id)
        );
        const body = TEXT[attachment.id];
        if (!body) {
          throw new Error(`Missing fixture text for ${attachment.id}`);
        }
        return Response.json({
          serverSession: "s",
          attachment,
          version: "current",
          text: body.text,
          html: body.html,
        });
      }
      if (url.endsWith("/api/inbox/annotations")) {
        const body = parseJson(bodyText(init) ?? "{}", isSavedAnnotation);
        server.saved.push(body);
        if (server.hold) {
          const { promise, resolve } = Promise.withResolvers<undefined>();
          server.release = () => {
            resolve(undefined);
          };
          await promise;
        }
        if (server.failing) {
          return Response.json(
            {
              error: "The Inbox is not answering.",
              code: "unavailable",
            },
            { status: 500 }
          );
        }
        const owner = must(
          [scope, page, flow, policy].find((a) => a.id === body.attachment_id)
        );
        const record: Partial<InboxAnnotationRecord> = {
          id: body.annotation.id,
          attachment_id: owner.id,
          path: owner.path,
          version: "current",
          annotation: { ...body.annotation },
          message_id: M1,
        };
        return Response.json({ annotation: record });
      }
      return new Response("{}", { status: 404 });
    }
  );
  return server;
};

const NO_RECORDS: InboxAnnotationRecord[] = [];

const Pane = ({
  start,
  steps,
  records = NO_RECORDS,
}: {
  start: InboxAttachmentState;
  steps: { id: string }[];
  records?: InboxAnnotationRecord[];
}) => {
  const [open, setOpen] = useState(start);
  const all = STEPS.map((s) => s.attachment);
  return (
    <AttachmentPane
      attachment={open}
      attachments={all}
      records={records}
      agent="Claude"
      projectName="shop"
      projectRoot="/work/shop"
      version="current"
      onVersion={noop}
      full
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={noop}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={noop}
      strip={{ picks: 0, annotations: 0, onBack: noop, onWriteReply: noop }}
      steps={STEPS}
      onStep={(id) => {
        steps.push({ id });
        setOpen(must(all.find((a) => a.id === id)));
      }}
    />
  );
};

const render = async (node: React.ReactNode) => {
  host = document.createElement("div");
  document.body.append(host);
  await actAsync(() => {
    root = createRoot(must(host));
    root.render(node);
  });
};

const settle = async (ms = 25) => {
  await pause(ms);
};

const waitFor = async (check: () => void, tries = 60): Promise<void> => {
  try {
    check();
  } catch (error) {
    if (tries <= 1) {
      throw error;
    }
    await settle();
    await waitFor(check, tries - 1);
  }
};

const type = async (area: HTMLTextAreaElement, words: string) => {
  await actAsync(() => {
    setFieldValue(area, words);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const pane = () => find(must(host), "[data-attachment-pane]");
const guard = () => must(host).querySelector<HTMLElement>("[data-step-guard]");
const popoverBox = () =>
  document.querySelector<HTMLTextAreaElement>(
    "[data-comment-popover] textarea"
  );

const pressNext = async () => {
  await actAsync(() => {
    findAs(must(host), "[data-step-next]", HTMLButtonElement).click();
  });
};

const saveAndGoOn = async () => {
  await actAsync(() => {
    findAs(must(guard()), "[data-guard-save]", HTMLButtonElement).click();
  });
};

/** Select `phrase` in the open markdown file and open its comment popover from the toolbar. */
const commentOnPhrase = async (phrase: string) => {
  await waitFor(() => {
    expect(pane().querySelector(".ib-docscroll")?.textContent).toContain(
      phrase
    );
  });
  const walker = document.createTreeWalker(
    find(pane(), ".ib-docscroll"),
    NodeFilter.SHOW_TEXT
  );
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.data.includes(phrase)) {
      node = n;
    }
  }
  const at = must(node).textContent.indexOf(phrase);
  const range = document.createRange();
  range.setStart(must(node), at);
  range.setEnd(must(node), at + phrase.length);
  must(window.getSelection()).removeAllRanges();
  must(window.getSelection()).addRange(range);
  const article = must(must(node).parentElement).closest("article") ?? pane();
  await actAsync(() => {
    article.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, cancelable: true })
    );
  });
  await settle();
  const comment = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".annotation-toolbar button"
    ),
  ].find((b) => b.title === "Comment");
  if (comment) {
    await actAsync(() => {
      comment.click();
    });
  }
  await waitFor(() => {
    expect(popoverBox()).not.toBeNull();
  });
};

/** Pin the HTML page's paragraph the way the bridge reports a pinpoint click. */
const pinParagraph = async () => {
  await waitFor(() => {
    expect(pane().querySelector("iframe")).not.toBeNull();
  });
  const iframe = findAs(pane(), "iframe", HTMLIFrameElement);
  await actAsync(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          type: "plannotator-bridge-selection",
          text: "Pinpoint target",
          rect: { top: 10, left: 10, width: 120, height: 24 },
          anchor: {
            selector: "p:nth-of-type(1)",
            tagName: "p",
            text: "Pinpoint target",
          },
          pinpoint: true,
        },
      })
    );
  });
  await waitFor(() => {
    expect(popoverBox()).not.toBeNull();
  });
};

/** Click the diagram's node D, which opens its composer. */
const clickNodeD = async () => {
  await waitFor(() => {
    expect(pane().querySelector('[id$="-flowchart-D-1"]')).not.toBeNull();
  });
  const node = find(pane(), '[id$="-flowchart-D-1"]');
  const Ctor = typeof PointerEvent === "undefined" ? MouseEvent : PointerEvent;
  const fire = (kind: string) =>
    node.dispatchEvent(
      new Ctor(kind, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
        button: 0,
        ...(Ctor === MouseEvent ? {} : { pointerId: 1 }),
      })
    );
  await actAsync(() => {
    fire("pointerdown");
    fire("pointerup");
  });
  await waitFor(() => {
    expect(
      pane().querySelector("[data-diagram-composer] textarea")
    ).not.toBeNull();
  });
};

test.skipIf(!hasDom)(
  "markdown: the popover comment is saved on its file before the step, and the row waits for the save",
  async () => {
    const server = serve();
    server.hold = true;
    const steps: { id: string }[] = [];
    await render(<Pane start={scope} steps={steps} />);
    await commentOnPhrase("Partial refunds stay out of v1.");
    await type(must(popoverBox()), "Partial refunds are in for v1.");
    await pressNext();
    expect(guard()).not.toBeNull();
    await saveAndGoOn();
    await settle();
    // The save has not answered: nothing moved, and the row says it is saving.
    expect(server.saved).toHaveLength(1);
    expect(steps).toEqual([]);
    expect(
      find(must(guard()), "[data-guard-save]").getAttribute("aria-busy")
    ).toBe("true");
    await actAsync(() => {
      server.release();
    });
    await waitFor(() => {
      expect(steps.map((s) => s.id)).toEqual([page.id]);
    });
    expect(server.saved[0]?.attachment_id).toBe(scope.id);
    expect(server.saved[0]?.annotation.text).toBe(
      "Partial refunds are in for v1."
    );
  }
);

test.skipIf(!hasDom)(
  "markdown: a failed save stays on the file with the error, never steps",
  async () => {
    const server = serve();
    server.failing = true;
    const steps: { id: string }[] = [];
    await render(<Pane start={scope} steps={steps} />);
    await commentOnPhrase("Payment retries stop after five attempts.");
    await type(must(popoverBox()), "Make it per merchant.");
    await pressNext();
    await saveAndGoOn();
    await waitFor(() => {
      expect(pane().querySelector('[role="alert"]')?.textContent).toContain(
        "The Inbox is not answering."
      );
    });
    expect(steps).toEqual([]);
    expect(pane().dataset.attachmentPane).toBe(scope.id);
    expect(guard()).toBeNull();
  }
);

test.skipIf(!hasDom)(
  "HTML pinpoint: the pinned comment is saved with its anchor before the step",
  async () => {
    const server = serve();
    const steps: { id: string }[] = [];
    await render(<Pane start={page} steps={steps} />);
    await pinParagraph();
    await type(must(popoverBox()), "Say the amount on the button.");
    await pressNext();
    expect(find(must(guard()), "[data-guard-discard]").textContent).toBe(
      "Discard and go to retry.mmd"
    );
    await saveAndGoOn();
    await waitFor(() => {
      expect(steps.map((s) => s.id)).toEqual([flow.id]);
    });
    expect(server.saved).toHaveLength(1);
    expect(server.saved[0]?.attachment_id).toBe(page.id);
    expect(server.saved[0]?.annotation.text).toBe(
      "Say the amount on the button."
    );
    expect(server.saved[0]?.annotation.htmlAnchor).toBeTruthy();
  }
);

test.skipIf(!hasDom)(
  "diagram node: the node comment is saved with its anchor before the step",
  async () => {
    const server = serve();
    const steps: { id: string }[] = [];
    await render(<Pane start={flow} steps={steps} />);
    await clickNodeD();
    await type(
      findAs(pane(), "[data-diagram-composer] textarea", HTMLTextAreaElement),
      "Who approves on a holiday?"
    );
    await pressNext();
    expect(guard()).not.toBeNull();
    await saveAndGoOn();
    await waitFor(() => {
      expect(steps.map((s) => s.id)).toEqual([policy.id]);
    });
    expect(server.saved).toHaveLength(1);
    expect(server.saved[0]?.attachment_id).toBe(flow.id);
    expect(server.saved[0]?.annotation.text).toBe("Who approves on a holiday?");
    expect(server.saved[0]?.annotation.diagramAnchor).toBeTruthy();
  }
);

test.skipIf(!hasDom)(
  "a composer that saves nothing keeps the row open and the words focused",
  async () => {
    serve();
    const steps: { id: string }[] = [];
    await render(<Pane start={policy} steps={steps} />);
    // A comment popover whose Cmd/Ctrl+Enter does nothing (it refused the words).
    const layer = document.createElement("div");
    layer.dataset.commentPopover = "true";
    const box = document.createElement("textarea");
    box.value = "Typed and not saved.";
    layer.append(box);
    document.body.append(layer);
    await actAsync(() => {
      findAs(must(host), "[data-step-prev]", HTMLButtonElement).click();
    });
    expect(guard()).not.toBeNull();
    await saveAndGoOn();
    await settle();
    expect(steps).toEqual([]);
    expect(guard()).not.toBeNull();
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(box.value.length);
  }
);

test.skipIf(!hasDom)(
  "an annotation edited in the panel and not saved asks too, and Save it and go on saves the edit",
  async () => {
    const server = serve();
    const steps: { id: string }[] = [];
    const record = annotationWith({
      id: "ann-1",
      attachment_id: scope.id,
      path: scope.path,
      version: "current",
      message_id: M1,
      annotation: {
        id: "ann-1",
        blockId: "block-2",
        startOffset: 0,
        endOffset: 8,
        type: "COMMENT",
        text: "Five is fine.",
        originalText: "Payment",
        createdA: 1,
      },
    });
    await render(<Pane start={scope} steps={steps} records={[record]} />);
    await waitFor(() => {
      expect(
        pane().querySelector('[data-annotation-id="ann-1"]')
      ).not.toBeNull();
    });
    // Opening the editor without changing a word does not ask.
    await actAsync(() => {
      findAs(
        pane(),
        '[data-annotation-id="ann-1"] button[title="Edit annotation"]',
        HTMLButtonElement
      ).click();
    });
    const box = findAs(
      pane(),
      '[data-annotation-id="ann-1"] textarea',
      HTMLTextAreaElement
    );
    expect(box.value).toBe("Five is fine.");
    await pressNext();
    expect(guard()).toBeNull();
    expect(steps.map((s) => s.id)).toEqual([page.id]);
    await actAsync(() => {
      findAs(must(host), "[data-step-prev]", HTMLButtonElement).click();
    });
    await waitFor(() => {
      expect(
        pane().querySelector('[data-annotation-id="ann-1"]')
      ).not.toBeNull();
    });
    await actAsync(() => {
      findAs(
        pane(),
        '[data-annotation-id="ann-1"] button[title="Edit annotation"]',
        HTMLButtonElement
      ).click();
    });
    await type(
      findAs(
        pane(),
        '[data-annotation-id="ann-1"] textarea',
        HTMLTextAreaElement
      ),
      "Make it eight for big accounts."
    );
    await pressNext();
    expect(guard()).not.toBeNull();
    await saveAndGoOn();
    await waitFor(() => {
      expect(steps.map((s) => s.id)).toEqual([page.id, scope.id, page.id]);
    });
    expect(server.saved.map((s) => s.annotation.text)).toEqual([
      "Make it eight for big accounts.",
    ]);
    expect(server.saved[0]?.annotation.id).toBe("ann-1");
  }
);

test.skipIf(!hasDom)(
  "a page posting the bridge step every 50 ms without focus never moves the pane; with the row open no bridge step does",
  async () => {
    serve();
    const steps: { id: string }[] = [];
    await render(<Pane start={page} steps={steps} />);
    await waitFor(() => {
      expect(pane().querySelector("iframe")).not.toBeNull();
    });
    const iframe = findAs(pane(), "iframe", HTMLIFrameElement);
    const post = async () => {
      await actAsync(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe.contentWindow,
            data: { type: "plannotator-bridge-step", dir: 1 },
          })
        );
      });
    };
    await repeat(6, async () => {
      await post();
      await settle(50);
    });
    expect(steps).toEqual([]);

    // A typed comment raises the row; the page's own steps, even with focus, are ignored under it.
    await pinParagraph();
    await type(must(popoverBox()), "Not saved yet.");
    await pressNext();
    expect(guard()).not.toBeNull();
    await actAsync(() => {
      iframe.focus();
    });
    await settle(must(htmlViewer).STEP_MESSAGE_MIN_INTERVAL_MS + 20);
    await post();
    expect(steps).toEqual([]);
    expect(pane().dataset.attachmentPane).toBe(page.id);
  }
);
