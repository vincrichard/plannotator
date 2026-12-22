/**
 * The one-time "The Inbox can ring now" dialog as drawn
 * (components/sound-intro.tsx): the notification line in each of its four
 * states, the buttons, and the keyboard (Keep it on has the first focus,
 * Escape keeps the sound on, Tab stays inside, focus follows the line when
 * it changes).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type {
  NotificationLine,
  SoundIntroDialogProps,
} from "./components/sound-intro";
import { NoDom, find, findAs, focused, hasDom, must } from "./testing/helpers";

const soundIntroModule = hasDom
  ? await import("./components/sound-intro")
  : null;
const SoundIntroDialog = soundIntroModule?.SoundIntroDialog ?? NoDom;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
});

const calls = () => {
  const seen: string[] = [];
  const props: SoundIntroDialogProps = {
    line: "on",
    playing: false,
    onPlay: () => {
      seen.push("play");
    },
    onTurnOnNotifications: () => {
      seen.push("turn-on-notifications");
    },
    onKeep: () => {
      seen.push("keep");
    },
    onTurnOff: () => {
      seen.push("off");
    },
  };
  return { seen, props };
};

const render = (props: SoundIntroDialogProps) => {
  host = document.createElement("div");
  host.className = "pn-inbox";
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(<SoundIntroDialog {...props} />);
  });
  return findAs(host, 'dialog[data-dialog="sound-intro"]', HTMLDialogElement);
};

const button = (dialog: HTMLElement, name: string) =>
  must(
    [...dialog.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name
    )
  );

/** The dialog's Play: named by its own words, "Play" or "Playing…". */
const playButton = (dialog: HTMLElement) =>
  findAs(dialog, "[data-sound-play]", HTMLButtonElement);

const key = (target: Element, init: KeyboardEventInit) => {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
    );
  });
};

describe.if(hasDom)("the sound dialog", () => {
  test("notifications on: the title with Play, the one sentence, no notification line, Turn it off · Keep it on", () => {
    const { props } = calls();
    const dialog = render(props);
    expect(dialog.getAttribute("aria-labelledby")).toBe("ib-sound-title");
    expect(dialog.getAttribute("aria-describedby")).toBe("ib-sound-desc");
    expect(dialog.querySelector("#ib-sound-title")?.textContent).toBe(
      "The Inbox can ring now"
    );
    expect(dialog.querySelector("#ib-sound-desc")?.textContent?.trim()).toBe(
      "A soft doorbell when an agent asks you something and this tab is hidden."
    );
    expect(dialog.querySelector("[data-sound-nline]")).toBeNull();
    expect(
      [...dialog.querySelectorAll<HTMLElement>(".ib-acts-row button")].map(
        (b) => b.textContent
      )
    ).toEqual(["Turn it off", "Keep it on"]);
    expect(playButton(dialog).textContent).toBe("Play");
    // No aria-label: the words themselves ("Play", "Playing…") are what a screen reader announces.
    expect(playButton(dialog).hasAttribute("aria-label")).toBe(false);
  });

  const lines: [NotificationLine, string, string | null][] = [
    ["not-allowed", "Notifications aren't allowed yet.Allow", "Allow"],
    ["off", "Notifications are off.Turn on", "Turn on"],
    [
      "blocked",
      "Notifications are blocked. Allow them from the address bar.",
      null,
    ],
  ];
  for (const [line, text, action] of lines) {
    test(`notifications ${line}: one line${action === null ? ", no button (a page cannot unblock itself)" : ` with ${action}`}`, () => {
      const { seen, props } = calls();
      const dialog = render({ ...props, line });
      const el = find(dialog, `[data-sound-nline="${line}"]`);
      expect(el.textContent).toBe(text);
      expect(el.closest('[aria-live="polite"]')).not.toBeNull();
      if (action === null) {
        expect(el.querySelector("button")).toBeNull();
      } else {
        act(() => {
          button(dialog, action).click();
        });
        expect(seen).toEqual(["turn-on-notifications"]);
      }
    });
  }

  test("Keep it on has the first focus; Escape keeps the sound on and never reaches the page", () => {
    const { seen, props } = calls();
    let pageHeard = 0;
    const onPage = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        pageHeard += 1;
      }
    };
    window.addEventListener("keydown", onPage);
    try {
      const dialog = render({ ...props, line: "not-allowed" });
      expect(document.activeElement?.textContent).toBe("Keep it on");
      key(must(document.activeElement), { key: "Escape" });
      expect(seen).toEqual(["keep"]);
      expect(pageHeard).toBe(0);
      expect(dialog).toBeTruthy();
    } finally {
      window.removeEventListener("keydown", onPage);
    }
  });

  test("Tab stays inside: from Keep it on to Play, and Shift+Tab back", () => {
    const { props } = calls();
    const dialog = render({ ...props, line: "off" });
    const keep = button(dialog, "Keep it on");
    const play = playButton(dialog);
    expect(document.activeElement).toBe(keep);
    key(keep, { key: "Tab" });
    expect(document.activeElement).toBe(play);
    key(play, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(keep);
  });

  test("Turn it off and Play report to the page; Play reads Playing… while it plays", () => {
    const { seen, props } = calls();
    const dialog = render(props);
    act(() => {
      playButton(dialog).click();
    });
    act(() => {
      button(dialog, "Turn it off").click();
    });
    expect(seen).toEqual(["play", "off"]);
    act(() => {
      must(root).render(<SoundIntroDialog {...props} playing />);
    });
    expect(playButton(dialog).textContent).toBe("Playing…");
  });

  test("Allow answered: the line goes and focus moves to Keep it on; Block: the blocked line takes focus", () => {
    const { props } = calls();
    const dialog = render({ ...props, line: "not-allowed" });
    button(dialog, "Allow").focus();
    act(() => {
      must(root).render(<SoundIntroDialog {...props} line="on" />);
    });
    expect(dialog.querySelector("[data-sound-nline]")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Keep it on");
    act(() => {
      must(root).render(<SoundIntroDialog {...props} line="blocked" />);
    });
    expect(focused()?.dataset.soundNline).toBe("blocked");
  });
});

describe.if(hasDom)("notificationLine", () => {
  test("the browser first, then the Inbox switch", () => {
    expect(must(soundIntroModule).notificationLine(true, "granted")).toBe("on");
    expect(must(soundIntroModule).notificationLine(true, "default")).toBe(
      "not-allowed"
    );
    expect(must(soundIntroModule).notificationLine(false, "granted")).toBe(
      "off"
    );
    expect(must(soundIntroModule).notificationLine(false, "default")).toBe(
      "off"
    );
    expect(must(soundIntroModule).notificationLine(false, "denied")).toBe(
      "blocked"
    );
    expect(must(soundIntroModule).notificationLine(true, "unsupported")).toBe(
      "on"
    );
  });
});
