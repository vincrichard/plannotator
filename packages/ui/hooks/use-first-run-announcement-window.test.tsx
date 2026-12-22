import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { forEachInOrder } from "../test-setup/assert";
import { elementData } from "../utils/values";
import { useFirstRunAnnouncementWindow } from "./use-first-run-announcement-window";

const hasDom = typeof document !== "undefined";
let root: Root | null = null;
let host: HTMLElement | null = null;

interface Props {
  readonly pending?: boolean;
  readonly eligible?: boolean;
  readonly armed?: boolean;
  readonly windowMs?: number;
  readonly blurGraceMs?: number;
}

const Probe = ({
  pending = true,
  eligible = false,
  armed = true,
  windowMs = 10_000,
  blurGraceMs = 1000,
}: Props) => {
  const visible = useFirstRunAnnouncementWindow({
    pending,
    eligible,
    armed,
    windowMs,
    blurGraceMs,
  });
  return <div data-probe={visible ? "shown" : "hidden"} />;
};

const render = async (props: Props) => {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await actAndFlush(() => {
    root?.render(<Probe {...props} />);
  });
};

const state = () => elementData(document.querySelector("[data-probe]")).probe;
const wait = async (ms: number) => {
  await act(async () => {
    await delay(ms);
  });
};

describe("useFirstRunAnnouncementWindow", () => {
  afterEach(async () => {
    if (root) {
      await actAndFlush(() => {
        root?.unmount();
      });
    }
    root = null;
    host?.remove();
    host = null;
    if (hasDom) {
      document.body.replaceChildren();
    }
  });

  test.skipIf(!hasDom)(
    "opens when the conditions hold before the reader has done anything",
    async () => {
      await render({ eligible: false });
      expect(state()).toBe("hidden");
      await render({ eligible: true });
      expect(state()).toBe("shown");
    }
  );

  test.skipIf(!hasDom)(
    "a pointer press or key press first means it waits for a later load",
    async () => {
      await forEachInOrder(
        [
          new MouseEvent("pointerdown", { bubbles: true }),
          new KeyboardEvent("keydown", { key: "a", bubbles: true }),
        ],
        async (event) => {
          await render({ eligible: false });
          await actAndFlush(() => {
            document.body.dispatchEvent(event);
          });
          await render({ eligible: true });
          expect(state()).toBe("hidden");
          if (root) {
            await actAndFlush(() => {
              root?.unmount();
            });
          }
          root = null;
        }
      );
    }
  );

  test.skipIf(!hasDom)(
    "focus into a text field closes the window; focus on a button does not",
    async () => {
      const button = document.createElement("button");
      document.body.append(button);
      await render({ eligible: false });
      await actAndFlush(() => {
        button.focus();
      });
      await render({ eligible: true });
      expect(state()).toBe("shown");
      if (root) {
        await actAndFlush(() => {
          root?.unmount();
        });
      }
      root = null;

      const textarea = document.createElement("textarea");
      document.body.append(textarea);
      await render({ eligible: false });
      await actAndFlush(() => {
        textarea.focus();
      });
      await render({ eligible: true });
      expect(state()).toBe("hidden");
    }
  );

  test.skipIf(!hasDom)(
    "never opens over a field the reader is in",
    async () => {
      // e.g. a comment composer that took focus before the window could close.
      const textarea = document.createElement("textarea");
      document.body.append(textarea);
      textarea.focus();
      await render({ eligible: true });
      expect(state()).toBe("hidden");
    }
  );

  test.skipIf(!hasDom)(
    "never opens while the reader is inside a framed page",
    async () => {
      // Raw-HTML and live-app annotate: typing in the iframe never reaches this
      // document, and the iframe is what the parent sees as focused.
      const frame = document.createElement("iframe");
      frame.tabIndex = 0;
      document.body.append(frame);
      frame.focus();
      expect(document.activeElement).toBe(frame);
      await render({ eligible: true });
      expect(state()).toBe("hidden");
    }
  );

  test.skipIf(!hasDom)(
    "leaving the window (into a framed page) after startup closes the window",
    async () => {
      await render({ eligible: false, blurGraceMs: 10 });
      await wait(30);
      await actAndFlush(() => {
        window.dispatchEvent(new FocusEvent("blur"));
      });
      await render({ eligible: true, blurGraceMs: 10 });
      expect(state()).toBe("hidden");
    }
  );

  test.skipIf(!hasDom)(
    "a blur during the app's own startup does not count",
    async () => {
      // A viewer that focuses its iframe while loading is not the reader working.
      await render({ eligible: false, blurGraceMs: 200 });
      await actAndFlush(() => {
        window.dispatchEvent(new FocusEvent("blur"));
      });
      await render({ eligible: true, blurGraceMs: 200 });
      expect(state()).toBe("shown");
    }
  );

  test.skipIf(!hasDom)(
    "conditions that arrive after the window (a slow capabilities answer) miss this load",
    async () => {
      await render({ eligible: false, windowMs: 20 });
      await wait(60);
      await render({ eligible: true, windowMs: 20 });
      expect(state()).toBe("hidden");
    }
  );

  test.skipIf(!hasDom)(
    "the clock only starts once the initial load is done",
    async () => {
      await render({ eligible: false, armed: false, windowMs: 20 });
      await wait(60);
      await render({ eligible: true, armed: true, windowMs: 20 });
      expect(state()).toBe("shown");
    }
  );

  test.skipIf(!hasDom)(
    "once open it stays until dismissed, whatever the reader presses",
    async () => {
      await render({ eligible: true, windowMs: 20 });
      expect(state()).toBe("shown");
      await actAndFlush(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "a", bubbles: true })
        );
      });
      await wait(60);
      await render({ eligible: false, windowMs: 20 });
      expect(state()).toBe("shown");
      // Dismissal (the cookie written) is what closes it.
      await render({ pending: false, eligible: false, windowMs: 20 });
      expect(state()).toBe("hidden");
    }
  );
});
