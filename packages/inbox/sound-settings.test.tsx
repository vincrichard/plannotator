/**
 * The question sound in Settings and around the page: the one row (switch,
 * volume, Play), the "Click once in this tab to allow sound." line before
 * the first click, the sidebar hint, the notification ask's "Sound is on.",
 * and the hook itself against a recording AudioContext: nothing rings before
 * the first click or with the tab in front, a burst rings once, Play always
 * plays. Never audible: the AudioContext is a stub that only counts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type { SettingsModel } from "./api";
import { useInboxSound } from "./sound";
import type { InboxSound } from "./sound";
import {
  NoDom,
  elementNamed,
  find,
  findAs,
  hasDom,
  must,
  noop,
  readGlobal,
  setGlobal,
  stubProperty,
  typeInto,
} from "./testing/helpers";

const settingsModule = hasDom ? await import("./components/settings") : null;
const SettingsPage = settingsModule?.SettingsPage ?? NoDom;
const notificationAskModule = hasDom
  ? await import("./components/notification-ask")
  : null;
const NotificationAsk = notificationAskModule?.NotificationAsk ?? NoDom;
const sidebarModule = hasDom ? await import("./components/sidebar") : null;
const Sidebar = sidebarModule?.Sidebar ?? NoDom;
const shellModule = hasDom ? await import("./shell/sidebar") : null;
const SidebarProvider = shellModule?.SidebarProvider ?? NoDom;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
});

const mount = (node: React.ReactNode): HTMLElement => {
  host = document.createElement("div");
  host.className = "pn-inbox";
  document.body.append(host);
  act(() => {
    root = createRoot(must(host));
    root.render(node);
  });
  return host;
};

const settingsModel: SettingsModel = {
  serverSession: "s",
  version: "0.29.0",
  port: 1,
  url: "http://localhost:1/",
  mcp_url: "http://127.0.0.1:1/mcp",
  mcp_command: ["plannotator", "inbox", "mcp"],
  home: "/home/u",
  data_dir: "/home/u/.plannotator",
  inbox_tool: {
    hosts: { "claude-code": true, pi: false, opencode: false },
    env: null,
  },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  sound: { enabled: true, volume: 60, dialog_shown_for: null },
  phones: false,
  store: { dir: "/home/u/.plannotator/inbox", bytes: 0, projects: [] },
};

const fakeSound = (over: Partial<InboxSound> = {}) => {
  const seen: string[] = [];
  const sound: InboxSound = {
    settings: { enabled: true, volume: 60, dialog_shown_for: null },
    armed: true,
    playing: false,
    preview: (volume) => {
      seen.push(`preview:${volume ?? "saved"}`);
    },
    questionsArrived: () => {},
    setEnabled: async (next) => {
      seen.push(`enabled:${next}`);
      return await Promise.resolve(true);
    },
    setVolume: async (next) => {
      seen.push(`volume:${next}`);
      return await Promise.resolve(true);
    },
    ...over,
  };
  return { sound, seen };
};

const renderSettings = (sound: InboxSound) => {
  const el = mount(
    <SidebarProvider>
      <SettingsPage
        settings={settingsModel}
        context={null}
        error={null}
        onToggleTool={noop}
        onToggleTailscale={noop}
        tailscaleBusy={false}
        permission="granted"
        onToggleNotifications={noop}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
        sound={sound}
      />
    </SidebarProvider>
  );
  return find(el, "[data-settings-notifications]");
};

/** Set a range input's value the way a drag does: input events while moving, change on release. */
const drag = (slider: HTMLInputElement, value: number) => {
  act(() => {
    typeInto(slider, String(value));
  });
  act(() => {
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const hint = (over: Partial<InboxSound>) => {
  const block = renderSettings(fakeSound(over).sound);
  const text =
    block.querySelector("[data-sound-click-hint]")?.textContent ?? null;
  act(() => root?.unmount());
  return text;
};

describe.if(hasDom)("Settings: the sound row", () => {
  test("one row under the notifications switch: label, when, volume, Play, switch", () => {
    const { sound } = fakeSound();
    const block = renderSettings(sound);
    const row = find(block, "[data-settings-sound]");
    expect(row.dataset.settingsSound).toBe("on");
    // The label, then when it rings (Settings in sections: the row's description, .product/approved/inbox-settings-tabs/).
    expect(row.querySelector("#ib-sound-label")?.textContent).toBe(
      "Play a sound"
    );
    expect(row.textContent).toContain("When an agent asks you");
    const slider = findAs(row, 'input[type="range"]', HTMLInputElement);
    expect([slider.min, slider.max, slider.step, slider.value]).toEqual([
      "10",
      "100",
      "10",
      "60",
    ]);
    expect(slider.getAttribute("aria-label")).toBe("Volume");
    expect(slider.getAttribute("aria-valuetext")).toBe("60 percent");
    expect(
      row.querySelector("[data-sound-play]")?.getAttribute("aria-label")
    ).toBe("Play the sound");
    const sw = findAs(row, '[role="switch"]', HTMLButtonElement);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(elementNamed(sw.getAttribute("aria-labelledby"))?.textContent).toBe(
      "Play a sound"
    );
  });

  test("the switch saves; off, the slider is disabled and Play still plays", () => {
    const on = fakeSound();
    let block = renderSettings(on.sound);
    act(() => {
      findAs(
        block,
        '[data-settings-sound] [role="switch"]',
        HTMLButtonElement
      ).click();
    });
    expect(on.seen).toEqual(["enabled:false"]);
    act(() => root?.unmount());
    const off = fakeSound({
      settings: { enabled: false, volume: 40, dialog_shown_for: null },
    });
    block = renderSettings(off.sound);
    expect(
      findAs(block, 'input[type="range"]', HTMLInputElement).disabled
    ).toBe(true);
    act(() => {
      findAs(block, "[data-sound-play]", HTMLButtonElement).click();
    });
    expect(off.seen).toEqual(["preview:40"]);
  });

  test("letting go of the slider saves the volume and plays it once at the new level; moving it does neither", () => {
    const { sound, seen } = fakeSound();
    const block = renderSettings(sound);
    const slider = findAs(block, 'input[type="range"]', HTMLInputElement);
    act(() => {
      typeInto(slider, "80");
    });
    expect(seen).toEqual([]);
    expect(slider.getAttribute("aria-valuetext")).toBe("80 percent");
    drag(slider, 30);
    expect(seen).toEqual(["preview:30", "volume:30"]);
  });

  test('"Click once in this tab to allow sound." only while the sound is on and the tab has had no click', () => {
    expect(hint({ armed: false })).toBe(
      "Click once in this tab to allow sound."
    );
    expect(hint({ armed: true })).toBeNull();
    expect(
      hint({
        armed: false,
        settings: { enabled: false, volume: 60, dialog_shown_for: null },
      })
    ).toBeNull();
  });
});

const sidebar = (soundNeedsClick: boolean) => (
  <SidebarProvider>
    <Sidebar
      page="inbox"
      projectId={null}
      inboxCount={0}
      decisionsCount={0}
      projects={[]}
      projectCounts={new Map()}
      update={null}
      restarting={false}
      updated={null}
      onInbox={noop}
      onProject={noop}
      onSettings={noop}
      onDecisions={noop}
      onUpdate={noop}
      onWhatsNew={noop}
      soundNeedsClick={soundNeedsClick}
    />
  </SidebarProvider>
);

describe.if(hasDom)("around the page", () => {
  test('the notification ask says "Sound is on." while it is', () => {
    const el = mount(
      <NotificationAsk kind="ask" soundOn onTurnOn={noop} onNotNow={noop} />
    );
    expect(el.textContent).toContain("Your browser asks once. Sound is on.");
    act(() => {
      must(root).render(
        <NotificationAsk
          kind="ask"
          soundOn={false}
          onTurnOn={noop}
          onNotNow={noop}
        />
      );
    });
    expect(el.textContent).not.toContain("Sound is on.");
  });

  test('the sidebar shows "Click to turn on sound" only when asked to', () => {
    const el = mount(sidebar(true));
    expect(el.querySelector("[data-sound-hint]")?.textContent).toBe(
      "Click to turn on sound"
    );
    act(() => {
      must(root).render(sidebar(false));
    });
    expect(el.querySelector("[data-sound-hint]")).toBeNull();
  });
});

// ───────────────────────────── The hook, against a recording AudioContext ─────────────────────────────

interface Recorder {
  contexts: number;
  oscillators: number;
  gains: number[];
}

let recorder: Recorder;
let front = { visible: true, focused: true };
const saved: {
  ctx?: unknown;
  hasFocus?: () => void;
  visibility?: PropertyDescriptor | undefined;
} = {};

const audioParam = () => ({
  value: 1,
  setValueAtTime: noop,
  exponentialRampToValueAtTime: noop,
});
const connect = (to: unknown) => to;
const resumed = async () => {
  await Promise.resolve();
};
const recordedGain = () => ({ gain: audioParam(), connect });
const recordedOscillator = () => {
  recorder.oscillators += 1;
  return {
    type: "sine",
    frequency: audioParam(),
    connect,
    start: noop,
    stop: noop,
  };
};

const installStubs = () => {
  recorder = { contexts: 0, oscillators: 0, gains: [] };
  saved.ctx = readGlobal("AudioContext");
  setGlobal(
    "AudioContext",
    class StubContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = resumed;
      createGain = recordedGain;
      createOscillator = recordedOscillator;
      constructor() {
        recorder.contexts += 1;
      }
    }
  );
  saved.hasFocus = stubProperty(document, "hasFocus", {
    writable: true,
    value: () => front.focused,
  });
  saved.visibility = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState"
  );
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (front.visible ? "visible" : "hidden"),
  });
};

const restoreStubs = () => {
  setGlobal("AudioContext", saved.ctx);
  saved.hasFocus?.();
  if (saved.visibility) {
    Object.defineProperty(document, "visibilityState", saved.visibility);
  } else {
    Reflect.deleteProperty(document, "visibilityState");
  }
  try {
    window.localStorage.clear();
  } catch {
    // No storage in this page: nothing to forget.
  }
};

/** Rings so far: the sound is four oscillators. */
const rings = () => recorder.oscillators / 4;

const SOUND_ON = { enabled: true, volume: 60, dialog_shown_for: null };
let api: InboxSound;
const keepSound = (sound: InboxSound) => {
  api = sound;
};
const Probe = () => {
  const sound = useInboxSound({
    settings: SOUND_ON,
    onSettings: noop,
  });
  useLayoutEffect(() => {
    keepSound(sound);
  });
  return <span data-armed={sound.armed ? "yes" : "no"} />;
};

describe.if(hasDom)("useInboxSound", () => {
  beforeEach(() => {
    front = { visible: true, focused: true };
    installStubs();
  });
  afterEach(() => {
    restoreStubs();
  });

  test("before the first click a question rings nothing; the first click arms it; then a hidden tab rings once per burst", () => {
    const el = mount(<Probe />);
    front = { visible: false, focused: false };
    act(() => {
      api.questionsArrived();
    });
    expect(rings()).toBe(0);
    expect(el.querySelector<HTMLElement>("[data-armed]")?.dataset.armed).toBe(
      "no"
    );
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(el.querySelector<HTMLElement>("[data-armed]")?.dataset.armed).toBe(
      "yes"
    );
    // That question was this burst's first: a burst of three more rings nothing until 30 s pass.
    // A fresh burst: back in front, then away again.
    front = { visible: true, focused: true };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    front = { visible: false, focused: false };
    act(() => {
      api.questionsArrived();
    });
    act(() => {
      api.questionsArrived();
    });
    act(() => {
      api.questionsArrived();
    });
    expect(rings()).toBe(1);
  });

  test("a key press the browser does not count as an activation (Escape) does not arm; the next click that does, arms", () => {
    const activation = { isActive: false, hasBeenActive: false };
    const before = Object.getOwnPropertyDescriptor(navigator, "userActivation");
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      get: () => activation,
    });
    try {
      const el = mount(<Probe />);
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      });
      expect(el.querySelector<HTMLElement>("[data-armed]")?.dataset.armed).toBe(
        "no"
      );
      activation.isActive = true;
      activation.hasBeenActive = true;
      act(() => {
        window.dispatchEvent(new Event("click"));
      });
      expect(el.querySelector<HTMLElement>("[data-armed]")?.dataset.armed).toBe(
        "yes"
      );
    } finally {
      if (before) {
        Object.defineProperty(navigator, "userActivation", before);
      } else {
        Reflect.deleteProperty(navigator, "userActivation");
      }
    }
  });

  test("the tab in front: nothing rings; Play always plays, in front or not", () => {
    mount(<Probe />);
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    act(() => {
      api.questionsArrived();
    });
    expect(rings()).toBe(0);
    act(() => {
      api.preview();
    });
    expect(rings()).toBe(1);
    expect(api.playing).toBe(true);
  });
});
