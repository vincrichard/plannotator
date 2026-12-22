/**
 * Stepping through a thread's attachments without leaving the viewer (design
 * record "inbox-attachment-stepping", v2, not in this repo): the order across
 * messages, the stops at the ends, when `]` `[` `→` `←` stand down, the
 * question row before a typed comment is lost, the header's name rule, the
 * live region, and the image comment box starting empty on every file. The
 * real browser proof (the HTML bridge, Back, the list) is
 * tests/e2e/inbox-attachment-stepping.spec.ts.
 *
 * DOM-gated: the rendering tests run under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, expect, test } from "bun:test";

import type {
  InboxAttachmentState,
  InboxMessageWire,
} from "@plannotator/core/inbox-types";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { attachmentSequence, stepAnnouncement } from "./stepping";
import type { AttachmentStep } from "./stepping";
import { actAsync, eachInTurn, pause } from "./testing/act";
import { messageWith } from "./testing/fixtures";
import {
  NoDom,
  bodyText,
  find,
  findAs,
  focused,
  hasDom,
  isObject,
  isText,
  must,
  mustHtml,
  noop,
  parseJson,
  stubFetch,
  typeInto,
} from "./testing/helpers";

const attachmentPaneModule = hasDom
  ? await import("./components/attachment-pane")
  : null;
const AttachmentPane = attachmentPaneModule?.AttachmentPane ?? NoDom;
const imageAttachmentViewModule = hasDom
  ? await import("./components/image-attachment-view")
  : null;
const ImageAttachmentView =
  imageAttachmentViewModule?.ImageAttachmentView ?? NoDom;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) {
    window.getSelection()?.removeAllRanges();
  }
});

const M1 = "msg_01K7M1MMMMMMMMMMMMMMMMMMMM";
const M2 = "msg_01K7M2MMMMMMMMMMMMMMMMMMMM";

const file = (
  id: string,
  name: string,
  kind: InboxAttachmentState["kind"],
  messageId: string,
  extra: Partial<InboxAttachmentState> = {}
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
  message_id: messageId,
  changed_since_sent: false,
  unavailable: null,
  current: {
    sha256: "a".repeat(64),
    size: 1000,
    mtime: "2026-10-10T10:42:00.000Z",
  },
  ...extra,
});

const shotA = file(
  "att_01K7AAAAAAAAAAAAAAAAAAAAAA",
  "desktop.png",
  "image",
  M1,
  { media_type: "image/png" }
);
const spec = file(
  "att_01K7BBBBBBBBBBBBBBBBBBBBBB",
  "refund-policy.pdf",
  "pdf",
  M1,
  { media_type: "application/pdf" }
);
const shotB = file(
  "att_01K7CCCCCCCCCCCCCCCCCCCCCC",
  "checkout-mobile.png",
  "image",
  M2,
  { media_type: "image/png", changed_since_sent: true }
);
const zip = file("att_01K7DDDDDDDDDDDDDDDDDDDDDD", "fixtures.zip", "file", M2);

const message = (id: string, createdAt: string): InboxMessageWire =>
  messageWith({
    id,
    created_at: createdAt,
    author: {
      kind: "agent",
      host: "claude-code",
      session: "ses_a",
      name: "Claude",
    },
  });

// The model lists files in any order; the thread's order is message by message.
const STEPS: AttachmentStep[] = attachmentSequence(
  [
    message(M1, "2026-10-10T10:42:00.000Z"),
    message(M2, "2026-10-10T11:06:00.000Z"),
  ],
  [shotB, shotA, zip, spec]
);

test("the sequence is every attachment in thread order: message by message, tiles in their order", () => {
  expect(STEPS.map((s) => s.attachment.name)).toEqual([
    "desktop.png",
    "refund-policy.pdf",
    "checkout-mobile.png",
    "fixtures.zip",
  ]);
  expect(STEPS.map((s) => s.messageId)).toEqual([M1, M1, M2, M2]);
  // A file whose message is not in the thread still counts, last.
  const stray = file(
    "att_01K7EEEEEEEEEEEEEEEEEEEEEE",
    "stray.md",
    "markdown",
    "msg_gone"
  );
  expect(
    attachmentSequence(
      [message(M1, "2026-10-10T10:42:00.000Z")],
      [stray, shotA]
    ).map((s) => s.attachment.name)
  ).toEqual(["desktop.png", "stray.md"]);
});

test("a step announces position, name, kind, a change, and the message it came in", () => {
  expect(stepAnnouncement(STEPS, 2)).toMatch(
    /^3 of 4, checkout-mobile\.png, PNG image, changed since it was sent, from Claude's (?:[A-Z][a-z]{2} \d{1,2}, (?:\d{4}, )?)?\d{1,2}:\d{2} [AP]M message$/u
  );
  expect(stepAnnouncement(STEPS, 1)).toMatch(
    /^2 of 4, refund-policy\.pdf, PDF, from Claude's /u
  );
});

interface SavedAnnotation {
  attachment_id: string;
  annotation: { id: string; text?: string };
}
const isSavedAnnotation = (value: unknown): value is SavedAnnotation =>
  isObject(value) &&
  isText(value.attachment_id) &&
  isObject(value.annotation) &&
  isText(value.annotation.id);
const saves = async () => await Promise.resolve(true);

interface Harness {
  steps: { id: string; version: string }[];
  closed: number;
  saved: SavedAnnotation[];
}

/** The pane as the thread drives it: a step opens the next file in place. */
const Pane = ({
  start,
  full = true,
  harness,
  steps = STEPS,
  phone = false,
}: {
  start: InboxAttachmentState;
  full?: boolean;
  harness: Harness;
  steps?: AttachmentStep[];
  phone?: boolean;
}) => {
  const [open, setOpen] = useState(start);
  const all = steps.map((s) => s.attachment);
  return (
    <AttachmentPane
      attachment={open}
      attachments={all}
      records={[]}
      agent="Claude"
      projectName="shop"
      projectRoot="/work/shop"
      version="current"
      onVersion={noop}
      full={full}
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={noop}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={() => {
        closed(harness);
      }}
      strip={{ picks: 0, annotations: 0, onBack: noop, onWriteReply: noop }}
      steps={steps}
      phone={phone}
      onStep={(id, version) => {
        harness.steps.push({ id, version });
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

const pane = () => find(must(host), "[data-attachment-pane]");
const openId = () => pane().dataset.attachmentPane;
const closed = (harness: Harness) => {
  harness.closed += 1;
};
const harnessOf = (): Harness => ({ steps: [], closed: 0, saved: [] });

/** A keydown as the browser sends it, from `target`. */
const key = async (
  target: EventTarget,
  init: KeyboardEventInit
): Promise<KeyboardEvent> => {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await actAsync(() => {
    target.dispatchEvent(event);
  });
  return event;
};

const settle = async () => {
  await pause(60);
};

test.skipIf(!hasDom)(
  "] and [ step through the thread in order and stop at the ends with a note; the live region says where you are",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={shotA} harness={harness} />);
    expect(
      find(must(host), "[data-step-label]").getAttribute("aria-label")
    ).toBe("1 of 4, desktop.png. Show all attachments");
    const prev = findAs(must(host), "[data-step-prev]", HTMLButtonElement);
    expect(prev.getAttribute("aria-disabled")).toBe("true");
    expect(prev.getAttribute("aria-label")).toBe("Previous attachment");
    expect(
      find(must(host), "[data-step-next]").getAttribute("aria-label")
    ).toBe("Next attachment: refund-policy.pdf");

    // [ at the first file: no step, the note.
    await key(pane(), { key: "[" });
    expect(harness.steps).toEqual([]);
    expect(find(must(host), "[data-step-end-note]").textContent).toBe(
      "First attachment in this thread"
    );

    await eachInTurn([spec, shotB, zip], async (expected) => {
      await key(pane(), { key: "]" });
      expect(openId()).toBe(expected.id);
    });
    // Across messages: the message it came in is announced.
    await settle();
    expect(find(must(host), "[data-step-live]").textContent).toMatch(
      /^4 of 4, fixtures\.zip, ZIP file, from Claude's /u
    );
    expect(pane().getAttribute("aria-label")).toBe(
      "fixtures.zip, attachment 4 of 4"
    );
    // The end: › greys with aria-disabled (focusable), ] stops, and the note says so.
    const next = findAs(must(host), "[data-step-next]", HTMLButtonElement);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(next.disabled).toBe(false);
    expect(next.getAttribute("aria-label")).toBe("Next attachment");
    await actAsync(() => {
      next.click();
    });
    expect(openId()).toBe(zip.id);
    expect(harness.steps).toHaveLength(3);
    expect(find(must(host), "[data-step-end-note]").textContent).toBe(
      "Last attachment in this thread"
    );
    await settle();
    expect(find(must(host), "[data-step-live]").textContent).toBe(
      "Last attachment in this thread"
    );
    // ← goes back.
    await key(pane(), { key: "ArrowLeft" });
    expect(openId()).toBe(shotB.id);
  }
);

test.skipIf(!hasDom)(
  "the keys stand down: while typing, with a modifier, on repeat, mid-composition, Shift with an arrow, a selection, an arrow owner",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={spec} harness={harness} />);
    // Typing in a field: [ ] and the arrows are text.
    const field = document.createElement("textarea");
    pane().append(field);
    await eachInTurn(["]", "[", "ArrowRight"], async (k) => {
      await key(field, { key: k });
    });
    const input = document.createElement("input");
    pane().append(input);
    await key(input, { key: "]" });
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    pane().append(editable);
    await key(editable, { key: "]" });
    // ⌘ / Ctrl / Alt: the browser's Back and Forward.
    await key(pane(), { key: "]", metaKey: true });
    await key(pane(), { key: "]", ctrlKey: true });
    await key(pane(), { key: "]", altKey: true });
    await key(pane(), { key: "ArrowRight", altKey: true });
    // Holding the key steps once, not again on repeat; an IME composition is text.
    await key(pane(), { key: "]", repeat: true });
    await key(pane(), { key: "]", isComposing: true });
    // Shift extends a selection.
    await key(pane(), { key: "ArrowRight", shiftKey: true });
    // The diagram canvas pans with arrows (] still steps from it).
    const canvas = document.createElement("div");
    canvas.dataset.diagramCanvas = "";
    canvas.tabIndex = 0;
    pane().append(canvas);
    await key(canvas, { key: "ArrowRight" });
    // A menu, a listbox, a tab list keep their arrows.
    const owners = ["menu", "listbox", "tablist", "radiogroup", "slider"];
    await eachInTurn(owners, async (role) => {
      const owner = document.createElement("div");
      owner.setAttribute("role", role);
      const inner = document.createElement("button");
      owner.append(inner);
      pane().append(owner);
      await key(inner, { key: "ArrowRight" });
    });
    // A handler already used the arrow.
    const used = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    used.preventDefault();
    await actAsync(() => {
      pane().dispatchEvent(used);
    });
    // A text selection in the document: the arrows are the person's.
    const text = document.createElement("p");
    text.textContent = "Partial refunds are in for v1.";
    pane().append(text);
    const range = document.createRange();
    range.selectNodeContents(text);
    must(window.getSelection()).addRange(range);
    await key(pane(), { key: "ArrowRight" });
    must(window.getSelection()).removeAllRanges();
    expect(harness.steps).toEqual([]);

    // None of that held: ] from the diagram canvas steps, and a plain → steps.
    await key(canvas, { key: "]" });
    expect(harness.steps.map((s) => s.id)).toEqual([shotB.id]);
    await key(pane(), { key: "ArrowRight" });
    expect(harness.steps.map((s) => s.id)).toEqual([shotB.id, zip.id]);
  }
);

test.skipIf(!hasDom)(
  "an image at its own size that scrolls keeps the arrows; ] still steps",
  async () => {
    // happy-dom has no layout: every image stage reports it is wider than it shows.
    const own = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollWidth"
    );
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("ib-imgstage") ? 2400 : 0;
      },
    });
    try {
      // At its own size and wider than the stage: the stage claims the arrows.
      await render(
        <ImageAttachmentView
          attachment={shotA}
          version="current"
          annotations={[]}
          selectedId={null}
          readOnly={false}
          onSave={saves}
          onError={noop}
          initialFit="actual"
        />
      );
      expect(find(must(host), ".ib-imgstage").dataset.fit).toBe("actual");
      expect(find(must(host), ".ib-imgstage").dataset.claimsArrows).toBe(
        "true"
      );
      act(() => {
        must(root).unmount();
      });
      must(host).remove();
      // Fitted: it does not.
      await render(
        <ImageAttachmentView
          attachment={shotA}
          version="current"
          annotations={[]}
          selectedId={null}
          readOnly={false}
          onSave={saves}
          onError={noop}
        />
      );
      expect(
        find(must(host), ".ib-imgstage").dataset.claimsArrows !== undefined
      ).toBe(false);
      act(() => {
        must(root).unmount();
      });
      must(host).remove();
    } finally {
      if (own) {
        Object.defineProperty(HTMLElement.prototype, "scrollWidth", own);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
      }
    }

    // In the pane, a part that claims the arrows keeps them; ] still steps.
    const harness = harnessOf();
    await render(<Pane start={shotA} harness={harness} />);
    find(must(host), ".ib-imgstage").dataset.claimsArrows = "true";
    await key(pane(), { key: "ArrowRight" });
    expect(harness.steps).toEqual([]);
    await key(pane(), { key: "]" });
    expect(harness.steps.map((s) => s.id)).toEqual([spec.id]);
  }
);

test.skipIf(!hasDom)(
  "beside the thread, keys step only from inside the file; full screen, from anywhere",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={shotA} harness={harness} full={false} />);
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      await key(outside, { key: "]" });
      expect(harness.steps).toEqual([]);
      await key(pane(), { key: "]" });
      expect(harness.steps).toHaveLength(1);
    } finally {
      outside.remove();
    }
  }
);

test.skipIf(!hasDom)(
  "the list opens with every file grouped by message; it owns the keys while open, and a choice opens that file",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={shotA} harness={harness} />);
    const labelButton = findAs(
      must(host),
      "[data-step-label]",
      HTMLButtonElement
    );
    await actAsync(() => {
      labelButton.click();
    });
    const list = find(must(host), '[role="menu"]');
    expect(labelButton.getAttribute("aria-expanded")).toBe("true");
    expect(
      [...list.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map(
        (i) => i.dataset.stepItem
      )
    ).toEqual(STEPS.map((s) => s.attachment.id));
    expect(list.querySelectorAll<HTMLElement>(".ib-stepgroup")).toHaveLength(2);
    expect(find(list, '[aria-checked="true"]').dataset.stepItem).toBe(shotA.id);
    // The open file's item has focus; ] does not step under the list.
    expect(focused()?.dataset.stepItem).toBe(shotA.id);
    await key(pane(), { key: "]" });
    expect(harness.steps).toEqual([]);
    await key(must(document.activeElement), { key: "End" });
    expect(focused()?.dataset.stepItem).toBe(zip.id);
    await actAsync(() => {
      mustHtml(document.activeElement).click();
    });
    expect(openId()).toBe(zip.id);
    expect(must(host).querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(
      must(host).querySelector("[data-step-label]")
    );
    // Escape closes it and hands focus back to the label.
    await actAsync(() => {
      findAs(must(host), "[data-step-label]", HTMLButtonElement).click();
    });
    await key(must(document.activeElement), { key: "Escape" });
    expect(must(host).querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(
      must(host).querySelector("[data-step-label]")
    );
  }
);

const box = () =>
  findAs(must(host), "[data-image-composer] textarea", HTMLTextAreaElement);

const guard = () => must(host).querySelector<HTMLElement>("[data-step-guard]");

test.skipIf(!hasDom)(
  "a typed image comment asks first: keep writing, discard, or save it and go on",
  async () => {
    const saved: SavedAnnotation[] = [];
    globalThis.fetch = stubFetch(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = parseJson(bodyText(init) ?? "{}", isSavedAnnotation);
        saved.push(body);
        return Response.json({
          annotation: {
            id: body.annotation.id,
            attachment_id: body.attachment_id,
            path: shotA.path,
            version: "current",
            annotation: body.annotation,
            message_id: M1,
          },
        });
      }
    );
    const harness = harnessOf();
    await render(<Pane start={shotA} harness={harness} />);
    const type = async (words: string) => {
      await actAsync(() => {
        typeInto(box(), words);
      });
    };
    await type("The Pay button sits under the fold.");
    await actAsync(() => {
      findAs(must(host), "[data-step-next]", HTMLButtonElement).click();
    });
    expect(guard()).not.toBeNull();
    expect(must(guard()).textContent).toContain(
      "Your comment on desktop.png is not saved yet."
    );
    expect(find(must(guard()), "[data-guard-discard]").textContent).toBe(
      "Discard and go to refund-policy.pdf"
    );
    expect(document.activeElement).toBe(
      must(guard()).querySelector("[data-guard-save]")
    );
    expect(harness.steps).toEqual([]);
    // The row owns the keys while it is open.
    await key(pane(), { key: "]" });
    expect(harness.steps).toEqual([]);
    // Esc is Keep writing: the text is focused, the cursor at its end.
    await key(find(must(guard()), "[data-guard-save]"), { key: "Escape" });
    expect(guard()).toBeNull();
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(box().value.length);

    // Discard: the file changes and the next image's box starts empty.
    await actAsync(() => {
      findAs(must(host), "[data-step-next]", HTMLButtonElement).click();
    });
    await actAsync(() => {
      findAs(must(guard()), "[data-guard-discard]", HTMLButtonElement).click();
    });
    expect(openId()).toBe(spec.id);
    expect(saved).toEqual([]);
    await key(pane(), { key: "]" });
    expect(openId()).toBe(shotB.id);
    expect(box().value).toBe("");

    // Save it and go on: the comment is saved on the file it was typed on, then the step.
    await type("Move it above the fold.");
    await key(pane(), { key: "]" });
    expect(guard()).not.toBeNull();
    await actAsync(() => {
      findAs(must(guard()), "[data-guard-save]", HTMLButtonElement).click();
    });
    await settle();
    expect(openId()).toBe(zip.id);
    expect(saved).toHaveLength(1);
    expect(must(saved[0]).attachment_id).toBe(shotB.id);
    expect(must(saved[0]).annotation.text).toBe("Move it above the fold.");

    // Close asks too.
    await key(pane(), { key: "[" });
    expect(openId()).toBe(shotB.id);
    await type("One more thought.");
    await actAsync(() => {
      findAs(
        must(host),
        '[aria-label="Close checkout-mobile.png"]',
        HTMLButtonElement
      ).click();
    });
    expect(harness.closed).toBe(0);
    expect(find(must(guard()), "[data-guard-discard]").textContent).toBe(
      "Discard and close the file"
    );
    await actAsync(() => {
      findAs(must(guard()), "[data-guard-discard]", HTMLButtonElement).click();
    });
    expect(harness.closed).toBe(1);
  }
);

test.skipIf(!hasDom)(
  "the header drops the file name when the thread has more than one file; one file keeps it and has no stepper",
  async () => {
    await render(<Pane start={shotA} harness={harnessOf()} />);
    expect(must(host).querySelector("[data-header-name]")).toBeNull();
    expect(find(must(host), "[data-step-name]").textContent).toBe(
      "desktop.png"
    );
    act(() => {
      must(root).unmount();
    });
    must(host).remove();

    const only = attachmentSequence(
      [message(M1, "2026-10-10T10:42:00.000Z")],
      [shotA]
    );
    await render(
      <Pane start={shotA} harness={harnessOf()} steps={only} full={false} />
    );
    expect(find(must(host), "[data-header-name]").textContent).toBe(
      "desktop.png"
    );
    expect(must(host).querySelector("[data-attachment-stepper]")).toBeNull();
    // Beside the thread with one file there is no bar at all.
    expect(must(host).querySelector("[data-view-foot]")).toBeNull();
    expect(pane().getAttribute("aria-label")).toBe("desktop.png");
  }
);

const wide = (el: HTMLElement) => {
  el.style.overflowX = "auto";
  Object.defineProperty(el, "scrollWidth", {
    configurable: true,
    get: () => 2000,
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => 600,
  });
};

test.skipIf(!hasDom)(
  "the arrows stand down inside a block that scrolls sideways, through a shadow root too",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={spec} harness={harness} />);
    const block = document.createElement("pre");
    wide(block);
    const line = document.createElement("code");
    line.tabIndex = 0;
    block.append(line);
    pane().append(block);
    await key(line, { key: "ArrowRight" });
    // Pierre's code scroller lives in a shadow root.
    const shadowHost = document.createElement("div");
    pane().append(shadowHost);
    const shadow = shadowHost.attachShadow({ mode: "open" });
    const scroller = document.createElement("div");
    wide(scroller);
    const inner = document.createElement("span");
    inner.tabIndex = 0;
    scroller.append(inner);
    shadow.append(scroller);
    await key(inner, { key: "ArrowRight" });
    expect(harness.steps).toEqual([]);
    // ] is not an arrow: it still steps from there.
    await key(line, { key: "]" });
    expect(harness.steps.map((s) => s.id)).toEqual([shotB.id]);
  }
);

test.skipIf(!hasDom)(
  "on a phone the end note takes the place of the count in the bar, never floating over the file",
  async () => {
    const harness = harnessOf();
    await render(<Pane start={zip} harness={harness} phone />);
    const label = findAs(must(host), "[data-step-label]", HTMLButtonElement);
    expect(label.textContent).toContain("4 of 4");
    await actAsync(() => {
      findAs(must(host), "[data-step-next]", HTMLButtonElement).click();
    });
    const note = find(must(host), "[data-step-end-note]");
    expect(note.textContent).toBe("Last attachment in this thread");
    expect(label.contains(note)).toBe(true);
    expect(label.textContent).not.toContain("4 of 4");
    expect(
      must(host).querySelectorAll<HTMLElement>("[data-step-end-note]")
    ).toHaveLength(1);
  }
);
