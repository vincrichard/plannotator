/**
 * The two host toolbar seams (DOM-gated), both opt-in:
 *
 *   selectionActions — one wand button that opens the package's dropdown and
 *                      hands the host the selection context. The package
 *                      creates no annotation of its own.
 *   quickLabels      — false hides the Zap picker AND the Alt+digit label
 *                      shortcuts on that toolbar.
 *
 * The failure each test catches: a host's actions silently not reaching the
 * toolbar, an action invoked with the wrong selection context (the whole
 * point of the seam is the ctx), a quick-label opt-out that hides the button
 * but leaves the Alt+digit keys live, and — the one that matters most for
 * Plannotator — either prop leaking into the default toolbar, which passes
 * NEITHER and must stay exactly what it was.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { at, must } from "../test-setup/assert";
import type { QuickLabel } from "../utils/quick-labels";
import type {
  SelectionAction,
  SelectionActionContext,
} from "../utils/selection-actions";
import { elementData } from "../utils/values";
import { AnnotationToolbar } from "./annotation-toolbar";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let block: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  block = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
});

interface MountOptions {
  selectionActions?: SelectionAction[];
  selectionActionsIcon?: React.ReactNode;
  quickLabels?: boolean;
  withQuickLabelHandler?: boolean;
  onQuickLabel?: (label: QuickLabel) => void;
  onClose?: () => void;
  copyText?: string;
}

/** A paragraph inside a data-block-id block, the markdown surface's shape. */
const mount = async (options: MountOptions = {}) => {
  block = document.createElement("div");
  block.dataset.blockId = "block-7";
  block.textContent = "lead in SELECTED tail";
  document.body.append(block);
  const anchor = document.createElement("span");
  anchor.textContent = "SELECTED";
  block.append(anchor);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await actAndFlush(() => {
    root?.render(
      <AnnotationToolbar
        element={anchor}
        positionMode="center-above"
        onAnnotate={() => {}}
        onClose={options.onClose ?? (() => {})}
        onRequestComment={() => {}}
        onQuickLabel={
          options.withQuickLabelHandler === false
            ? undefined
            : (options.onQuickLabel ?? (() => {}))
        }
        copyText={options.copyText ?? "SELECTED"}
        selectionActions={options.selectionActions}
        selectionActionsIcon={options.selectionActionsIcon}
        quickLabels={options.quickLabels}
      />
    );
  });
  return anchor;
};

const toolbar = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>(".annotation-toolbar");
  if (!el) {
    throw new Error("annotation toolbar did not render");
  }
  return el;
};

const buttonTitles = (): string[] =>
  [...toolbar().querySelectorAll<HTMLButtonElement>("button")].map(
    (b) => b.title
  );

const wand = (): HTMLButtonElement | null =>
  toolbar().querySelector<HTMLButtonElement>("[data-selection-actions]");

const click = async (el: Element) => {
  await actAndFlush(() => {
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true })
    );
  });
};

const press = async (key: string, init: KeyboardEventInit = {}) => {
  await actAndFlush(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      })
    );
  });
};

describe.if(hasDom)("AnnotationToolbar host seams", () => {
  test("with NEITHER prop the toolbar is what it always was: no wand, the Zap present, same order", async () => {
    await mount();
    // The pin: the exact button set and order Plannotator ships, and no
    // trace of either seam in the DOM.
    expect(buttonTitles()).toEqual([
      "Copy",
      "Delete",
      "Comment",
      "Quick label",
      "Looks good",
      "Cancel",
    ]);
    expect(wand()).toBeNull();
    expect(document.querySelectorAll("[data-selection-actions]").length).toBe(
      0
    );
    expect(
      document.querySelectorAll("[data-selection-actions-picker]").length
    ).toBe(0);
    // No stray attributes on the buttons the seam touched.
    const zap = must(
      [...toolbar().querySelectorAll("button")].find(
        (b) => b.title === "Quick label"
      ),
      "Quick label button"
    );
    expect(zap.getAttributeNames().toSorted()).toEqual([
      "class",
      "data-pn-touch-target",
      "data-pn-touch-target-icon",
      "title",
      "type",
    ]);
  });

  test("an EMPTY selectionActions array renders no wand", async () => {
    await mount({ selectionActions: [] });
    expect(wand()).toBeNull();
    expect(buttonTitles()).toEqual([
      "Copy",
      "Delete",
      "Comment",
      "Quick label",
      "Looks good",
      "Cancel",
    ]);
  });

  test("actions take the Zap slot; quickLabels:false hides the Zap and keeps the thumbs-up", async () => {
    await mount({
      selectionActions: [{ id: "a", label: "Ask", onSelect: () => {} }],
      quickLabels: false,
    });
    const titles = buttonTitles();
    expect(titles).toEqual([
      "Copy",
      "Delete",
      "Comment",
      "Actions",
      "Looks good",
      "Cancel",
    ]);
    expect(wand()).not.toBeNull();
  });

  test("selectionActionsIcon replaces the glyph inside the wand button and nothing else", async () => {
    // Sentinel node: the only thing asserted is that the host's node is what
    // the button contains, and that the package's own svg is gone.
    await mount({
      selectionActions: [{ id: "a", label: "A", onSelect: () => {} }],
      selectionActionsIcon: <span data-host-icon="true">W</span>,
    });
    const button = must(wand(), "wand");
    expect(button.querySelector("[data-host-icon]")).not.toBeNull();
    expect(button.querySelector("svg")).toBeNull();
    expect(button.title).toBe("Actions");
    expect(button.dataset.selectionActions).toBe("true");
  });

  test("without selectionActionsIcon the wand button carries the package svg", async () => {
    await mount({
      selectionActions: [{ id: "a", label: "A", onSelect: () => {} }],
    });
    expect(must(wand(), "wand").querySelector("svg")).not.toBeNull();
    expect(must(wand(), "wand").querySelector("[data-host-icon]")).toBeNull();
  });

  test("with both, the wand sits immediately left of the Zap", async () => {
    await mount({
      selectionActions: [{ id: "a", label: "Ask", onSelect: () => {} }],
    });
    expect(buttonTitles()).toEqual([
      "Copy",
      "Delete",
      "Comment",
      "Actions",
      "Quick label",
      "Looks good",
      "Cancel",
    ]);
  });

  test("the dropdown opens under the wand, arrows + Enter invoke with the selection context, and the toolbar closes", async () => {
    const seen: SelectionActionContext[] = [];
    let closed = 0;
    const anchor = await mount({
      onClose: () => {
        closed += 1;
      },
      selectionActions: [
        { id: "first", label: "Explain", detail: "Ask the agent" },
        { id: "second", label: "Rewrite" },
      ].map((a) => ({
        ...a,
        onSelect: (ctx: SelectionActionContext) => seen.push(ctx),
      })),
    });

    await click(must(wand(), "wand"));
    const picker = must(
      document.querySelector("[data-selection-actions-picker]"),
      "picker"
    );
    expect(
      [...picker.querySelectorAll("[data-selection-action]")].map(
        (b) => elementData(b).selectionAction
      )
    ).toEqual(["first", "second"]);
    // Nothing is preselected until the first arrow.
    expect(picker.querySelector('[aria-selected="true"]')).toBeNull();

    await press("ArrowDown");
    await press("ArrowDown");
    await press("Enter");

    expect(seen).toHaveLength(1);
    expect(at(seen, 0).text).toBe("SELECTED");
    expect(at(seen, 0).blockId).toBe("block-7");
    expect(at(seen, 0).startOffset).toBe("lead in ".length);
    expect(at(seen, 0).endOffset).toBe("lead in ".length + "SELECTED".length);
    expect(at(seen, 0).element).toBe(anchor);
    // Selecting an item closes the toolbar, exactly as a quick label does.
    expect(closed).toBe(1);
    expect(
      document.querySelector("[data-selection-actions-picker]")
    ).toBeNull();
  });

  test("a click on a row invokes it without ever arming Enter", async () => {
    const seen: string[] = [];
    await mount({
      selectionActions: [
        {
          id: "only",
          label: "Explain",
          onSelect: (ctx) => {
            seen.push(ctx.text);
          },
        },
      ],
    });
    await click(must(wand(), "wand"));
    await click(
      must(
        document.querySelector('[data-selection-action="only"]'),
        "only action"
      )
    );
    expect(seen).toEqual(["SELECTED"]);
  });

  test("Escape closes the dropdown without closing the toolbar", async () => {
    let closed = 0;
    await mount({
      onClose: () => {
        closed += 1;
      },
      selectionActions: [{ id: "only", label: "Explain", onSelect: () => {} }],
    });
    await click(must(wand(), "wand"));
    expect(
      document.querySelector("[data-selection-actions-picker]")
    ).not.toBeNull();
    await press("Escape");
    expect(
      document.querySelector("[data-selection-actions-picker]")
    ).toBeNull();
    expect(closed).toBe(0);
  });

  test("an actions list that empties while the dropdown is open does not wedge the toolbar", async () => {
    // The failure this catches: the open flag outliving the button that owns
    // it. The dropdown (and its Escape handler) unmount with the wand, but a
    // raw `showSelectionActions` would keep the toolbar's own Escape,
    // type-to-comment and outside-dismiss listeners stood down forever.
    let closed = 0;
    const anchor = await mount({
      onClose: () => {
        closed += 1;
      },
      selectionActions: [{ id: "only", label: "Explain", onSelect: () => {} }],
    });
    await click(must(wand(), "wand"));
    expect(
      document.querySelector("[data-selection-actions-picker]")
    ).not.toBeNull();

    // The host recomputes its actions for this selection and has none.
    await actAndFlush(() => {
      root?.render(
        <AnnotationToolbar
          element={anchor}
          positionMode="center-above"
          onAnnotate={() => {}}
          onClose={() => {
            closed += 1;
          }}
          onRequestComment={() => {}}
          onQuickLabel={() => {}}
          copyText="SELECTED"
          selectionActions={[]}
        />
      );
    });
    expect(wand()).toBeNull();
    expect(
      document.querySelector("[data-selection-actions-picker]")
    ).toBeNull();
    await press("Escape");
    expect(closed).toBeGreaterThan(0);
  });

  test("Alt+digit applies a quick label by default and is dead with quickLabels:false", async () => {
    const applied: string[] = [];
    await mount({
      onQuickLabel: (label) => {
        applied.push(label.id);
      },
    });
    await press("1", { code: "Digit1", altKey: true });
    expect(applied).toHaveLength(1);

    await actAndFlush(() => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    document.body.replaceChildren();

    const off: string[] = [];
    await mount({
      quickLabels: false,
      onQuickLabel: (label) => {
        off.push(label.id);
      },
    });
    await press("1", { code: "Digit1", altKey: true });
    expect(off).toEqual([]);
  });
});
