import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { useAnnotationModeShortcuts } from "../shortcuts/plan-review/annotation-mode.shortcuts";
import { actAndFlush } from "../test-setup/act";
import { AnnotationToolbar } from "./annotation-toolbar";

/**
 * Shift+1..4 vs type-to-comment (DOM-gated, #1244 follow-up).
 *
 * The annotation-mode shortcuts produce printable characters (! @ # $).
 * While the annotation toolbar's type-to-comment listener is active (a
 * selection exists and the toolbar is open), those keys belong to the
 * comment being started: the failure this guards is Shift+3 ("#") silently
 * arming Redline while the user thinks they are typing into the toolbar.
 * With no toolbar open, the shortcuts must keep working.
 */

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;
let anchor: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await actAndFlush(() => {
      root?.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
  anchor?.remove();
  anchor = null;
  if (hasDom) {
    document.body.replaceChildren();
  }
});

const ModeShortcutHost = ({ onMode }: { onMode: (mode: string) => void }) => {
  useAnnotationModeShortcuts({
    handlers: {
      selectMarkupMode: () => {
        onMode("selection");
      },
      selectCommentMode: () => {
        onMode("comment");
      },
      selectRedlineMode: () => {
        onMode("redline");
      },
      selectQuickLabelMode: () => {
        onMode("quickLabel");
      },
    },
  });
  return null;
};

const pressShiftDigit = (digit: number, key: string): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key,
    code: `Digit${digit}`,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
};

const mount = async (ui: React.ReactElement): Promise<void> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await actAndFlush(() => {
    root?.render(ui);
  });
};

describe.if(hasDom)("annotation-mode shortcuts vs type-to-comment", () => {
  test("with no toolbar open, Shift+3 switches to redline", async () => {
    const modes: string[] = [];
    await mount(
      <ModeShortcutHost
        onMode={(m) => {
          modes.push(m);
        }}
      />
    );
    await actAndFlush(() => {
      pressShiftDigit(3, "#");
    });
    expect(modes).toEqual(["redline"]);
  });

  test('with the toolbar open, typing "!" starts a comment and does NOT switch mode', async () => {
    const modes: string[] = [];
    const commentChars: (string | undefined)[] = [];
    anchor = document.createElement("p");
    anchor.textContent = "annotated paragraph";
    document.body.append(anchor);
    await mount(
      <>
        <ModeShortcutHost
          onMode={(m) => {
            modes.push(m);
          }}
        />
        <AnnotationToolbar
          element={anchor}
          positionMode="center-above"
          onAnnotate={() => {}}
          onClose={() => {}}
          onRequestComment={(initialChar) => {
            commentChars.push(initialChar);
          }}
        />
      </>
    );
    expect(document.querySelector(".annotation-toolbar")).not.toBeNull();
    await actAndFlush(() => {
      pressShiftDigit(1, "!");
    });
    // The character reached the comment path with its identity intact...
    expect(commentChars).toEqual(["!"]);
    // ...and no mode changed underneath the user.
    expect(modes).toEqual([]);
  });

  test("closing the toolbar releases the capture: the shortcut works again", async () => {
    const modes: string[] = [];
    anchor = document.createElement("p");
    anchor.textContent = "annotated paragraph";
    document.body.append(anchor);
    const withToolbar = (
      <>
        <ModeShortcutHost
          onMode={(m) => {
            modes.push(m);
          }}
        />
        <AnnotationToolbar
          element={anchor}
          positionMode="center-above"
          onAnnotate={() => {}}
          onClose={() => {}}
          onRequestComment={() => {}}
        />
      </>
    );
    await mount(withToolbar);
    await actAndFlush(() => {
      pressShiftDigit(2, "@");
    });
    expect(modes).toEqual([]);
    // The toolbar unmounts (selection resolved/dismissed): shortcuts return.
    await actAndFlush(() => {
      root?.render(
        <ModeShortcutHost
          onMode={(m) => {
            modes.push(m);
          }}
        />
      );
    });
    await actAndFlush(() => {
      pressShiftDigit(2, "@");
    });
    expect(modes).toEqual(["comment"]);
  });
});
