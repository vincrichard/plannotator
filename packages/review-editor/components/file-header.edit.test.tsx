/**
 * DOM-gated tests (DOM_TESTS=1) for the experimental edit-to-suggestion
 * affordance in FileHeader. Registered in .github/workflows/test.yml's
 * "Run UI seam-contract + DOM tests" step.
 *
 * Flag-off invariant: when the feature is off, AllFilesCodeView passes no
 * onEditFile, so FileHeader must render ZERO edit UI (byte-identical header).
 */
import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

// Relative import: the ui package exposes './config' (no ./config/settings
// subpath), and the registry itself is not re-exported from the barrel.
import { SETTINGS } from "../../ui/config/settings";
import { must, act } from "../testing/helpers";
import { requireInstance } from "../utils/values";
import { EditSessionHud } from "./edit-session-hud";
import { FileHeader } from "./file-header";

const hasDom = typeof document !== "undefined";

let host: HTMLDivElement | null = null;
let root: Root | null = null;

const mount = async (node: React.ReactElement): Promise<HTMLDivElement> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    must(root).render(node);
  });
  return host;
};

afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
});

describe("edit-to-suggestion flag", () => {
  test("the editSuggestions setting defaults OFF", () => {
    expect(SETTINGS.editSuggestions.defaultValue).toBe(false);
    // Cookie-only while experimental: never synced to server config.
    expect(SETTINGS.editSuggestions.serverKey).toBeUndefined();
  });
});

describe.if(hasDom)("FileHeader edit affordance (DOM)", () => {
  const baseProps = { filePath: "src/calc.ts", patch: "@@ -1 +1 @@\n-a\n+b\n" };

  test("renders no edit UI when the feature is off (no onEditFile)", async () => {
    const el = await mount(<FileHeader {...baseProps} />);
    expect(el.querySelector('[data-testid="edit-session-start"]')).toBeNull();
    expect(el.querySelector('[data-testid="edit-session-badge"]')).toBeNull();
    expect(
      el.querySelector('[data-testid="edit-session-complete"]')
    ).toBeNull();
    expect(el.querySelector('[data-testid="edit-session-cancel"]')).toBeNull();
  });

  test("renders the Edit entry button when enabled and idle", async () => {
    let started = 0;
    const el = await mount(
      <FileHeader
        {...baseProps}
        onEditFile={() => {
          started += 1;
        }}
      />
    );
    const btn = el.querySelector<HTMLButtonElement>(
      '[data-testid="edit-session-start"]'
    );
    expect(btn).not.toBeNull();
    await act(() => {
      must(btn).click();
    });
    expect(started).toBe(1);
    expect(el.querySelector('[data-testid="edit-session-badge"]')).toBeNull();
  });

  test("Edit entry renders at the far right of the action row, after other buttons", async () => {
    const el = await mount(
      <FileHeader
        {...baseProps}
        onEditFile={() => {}}
        onToggleViewed={() => {}}
        onFileComment={() => {}}
      />
    );
    const editBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="edit-session-start"]'
    );
    expect(editBtn).not.toBeNull();
    const buttons = [...el.querySelectorAll("button")];
    // Viewed and Comment precede Edit; only the OpenInApp file-actions
    // dropdown may follow it (Edit sits adjacent to the dropdown/chevron).
    const viewedBtn = buttons.find((b) => b.title.includes("viewed"));
    const commentBtn = buttons.find(
      (b) => b.title === "Add file-scoped comment"
    );
    expect(viewedBtn).not.toBeUndefined();
    expect(commentBtn).not.toBeUndefined();
    for (const btn of [must(viewedBtn), must(commentBtn)]) {
      expect(
        btn.compareDocumentPosition(must(editBtn)) ===
          Node.DOCUMENT_POSITION_FOLLOWING ||
          btn.compareDocumentPosition(must(editBtn)) ===
            Node.DOCUMENT_POSITION_FOLLOWING +
              Node.DOCUMENT_POSITION_CONTAINED_BY
      ).toBeTruthy();
    }
    const after = buttons.slice(buttons.indexOf(must(editBtn)) + 1);
    for (const btn of after) {
      const label = btn.getAttribute("aria-label") ?? btn.title;
      expect(/open in|file actions|choose app/iu.test(label)).toBe(true);
    }
  });

  test("disabled reason blocks entry and surfaces as tooltip", async () => {
    let started = 0;
    const el = await mount(
      <FileHeader
        {...baseProps}
        onEditFile={() => {
          started += 1;
        }}
        editDisabledReason="Full file content unavailable"
      />
    );
    const btn = el.querySelector<HTMLButtonElement>(
      '[data-testid="edit-session-start"]'
    );
    expect(btn).not.toBeNull();
    expect(must(btn).disabled).toBe(true);
    expect(must(btn).title).toBe("Full file content unavailable");
    await act(() => {
      must(btn).click();
    });
    expect(started).toBe(0);
  });

  test("editing state hides the entry button and renders NO session controls (the HUD owns them)", async () => {
    const el = await mount(
      <FileHeader {...baseProps} onEditFile={() => {}} isEditing />
    );
    expect(el.querySelector('[data-testid="edit-session-start"]')).toBeNull();
    expect(el.querySelector('[data-testid="edit-session-badge"]')).toBeNull();
    expect(
      el.querySelector('[data-testid="edit-session-complete"]')
    ).toBeNull();
    expect(el.querySelector('[data-testid="edit-session-cancel"]')).toBeNull();
  });

  test("compact touch header toggles viewed without collapsing the file and hides desktop-only actions", async () => {
    let toggled = 0;
    let collapsed = 0;
    const longPath =
      "packages/review-editor/components/ExtremelyDescriptiveMobileFilename.tsx";
    const el = await mount(
      <FileHeader
        {...baseProps}
        filePath={longPath}
        compactTouchLayout
        status="modified"
        onToggleViewed={() => {
          toggled += 1;
        }}
        onCollapseToggle={() => {
          collapsed += 1;
        }}
        onStage={() => {}}
        canStage
        onFileComment={() => {}}
        onEditFile={() => {}}
        collapseToggle={<button type="button" aria-label="Collapse diff" />}
      />
    );

    const header = requireInstance(el.firstElementChild, HTMLElement);
    expect(header.style.height).toBe("44px");
    const compactPath = header.querySelector<HTMLElement>(
      "[data-pn-compact-file-path]"
    );
    expect(compactPath?.textContent).toBe(longPath);
    expect(compactPath?.className).toContain("[direction:rtl]");
    expect(header.textContent).toContain("+1");
    expect(header.textContent).toContain("-1");
    expect(
      [...header.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label")
      )
    ).toEqual(["Collapse diff", "Mark file as viewed"]);
    const viewed = must(
      header.querySelector<HTMLButtonElement>(
        '[aria-label="Mark file as viewed"]'
      )
    );
    expect(viewed.textContent).toBe("");
    expect(viewed.getAttribute("aria-pressed")).toBe("false");
    await act(() => {
      viewed.click();
    });
    expect(toggled).toBe(1);
    expect(collapsed).toBe(0);
    await act(() => {
      must(root).render(
        <FileHeader
          {...baseProps}
          compactTouchLayout
          isViewed
          onToggleViewed={() => {}}
        />
      );
    });
    expect(
      el
        .querySelector('[aria-label="Mark file as not viewed"]')
        ?.getAttribute("aria-pressed")
    ).toBe("true");
    await act(() => {
      must(root).render(
        <FileHeader
          {...baseProps}
          compactTouchLayout
          showViewedControl={false}
          onToggleViewed={() => {}}
        />
      );
    });
    expect(el.querySelector("[aria-pressed]")).toBeNull();
    expect(
      header.querySelector('[data-testid="edit-session-start"]')
    ).toBeNull();
  });
});

const makeStore = (initial: number) => {
  let count = initial;
  const listeners = new Set<() => void>();
  return {
    store: {
      subscribe: (notify: () => void) => {
        listeners.add(notify);
        return () => listeners.delete(notify);
      },
      getSnapshot: () => count,
    },
    set: (next: number) => {
      count = next;
      for (const notify of listeners) {
        notify();
      }
    },
  };
};

describe.if(hasDom)("EditSessionHud (DOM)", () => {
  test("renders session controls, dirty indicator, and the experimental label", async () => {
    let completed = 0;
    let cancelled = 0;
    const { store, set } = makeStore(0);
    const el = await mount(
      <EditSessionHud
        onComplete={() => {
          completed += 1;
        }}
        onCancel={() => {
          cancelled += 1;
        }}
        dirtyStore={store}
      />
    );
    expect(el.querySelector('[data-testid="edit-session-hud"]')).not.toBeNull();
    expect(
      el.querySelector('[data-history-owner="edit-session"]')
    ).not.toBeNull();
    expect(
      el.querySelector('[data-testid="edit-session-badge"]')
    ).not.toBeNull();
    expect(el.textContent).toContain("Experimental");
    expect(
      must(el.querySelector('[data-testid="edit-session-dirty"]')).textContent
    ).toBe("No changes yet");

    await act(() => {
      set(1);
    });
    expect(
      must(el.querySelector('[data-testid="edit-session-dirty"]')).textContent
    ).toBe("1 change");
    await act(() => {
      set(3);
    });
    expect(
      must(el.querySelector('[data-testid="edit-session-dirty"]')).textContent
    ).toBe("3 changes");

    const complete = el.querySelector<HTMLButtonElement>(
      '[data-testid="edit-session-complete"]'
    );
    const cancel = el.querySelector<HTMLButtonElement>(
      '[data-testid="edit-session-cancel"]'
    );
    expect(complete).not.toBeNull();
    expect(cancel).not.toBeNull();
    await act(() => {
      must(complete).click();
    });
    await act(() => {
      must(cancel).click();
    });
    expect(completed).toBe(1);
    expect(cancelled).toBe(1);
  });
});
