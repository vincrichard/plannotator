/**
 * The surface's channel to its shell (adr/implementation/inbox-mobile.md,
 * sections 5 and 10): `window.webkit` first, as the iPhone's WKWebView
 * injects it; else the Android shell's `window.plannotatorShell`, which takes
 * strings; with neither (a desktop browser opening the file), nothing.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";

import {
  isObject,
  parseObject,
  readGlobal,
  setGlobal,
} from "../testing/helpers";
import { listenToShell, postToShell } from "./bridge";

// The bridge needs only a global `window`, not a DOM: the default run has no
// happy-dom, so globalThis stands in for it here (this file runs in every sweep).
const borrowed = typeof window === "undefined";
if (borrowed) {
  setGlobal("window", globalThis);
}
afterAll(() => {
  if (borrowed) {
    Reflect.deleteProperty(globalThis, "window");
  }
});

interface Channels {
  webkit?: unknown;
  plannotatorShell?: unknown;
}
const win: Channels & Window = window;

const webkitChannel = (): unknown[] => {
  const got: unknown[] = [];
  win.webkit = {
    messageHandlers: {
      plannotatorSurface: {
        postMessage: (m: unknown) => {
          got.push(m);
        },
      },
    },
  };
  return got;
};

const androidChannel = (): unknown[] => {
  const got: unknown[] = [];
  win.plannotatorShell = {
    postMessage: (m: unknown) => {
      got.push(m);
    },
  };
  return got;
};

afterEach(() => {
  delete win.webkit;
  delete win.plannotatorShell;
});

/** What the shell does: hand the page a message. */
const fromShell = (message: object) => {
  const surface = readGlobal("plannotatorSurface");
  if (!isObject(surface) || typeof surface.receive !== "function") {
    throw new TypeError("Expected the surface to listen");
  }
  Reflect.apply(surface.receive, surface, [message]);
};

describe("postToShell", () => {
  test("iOS: the message object goes to the WebKit handler with its version", () => {
    const got = webkitChannel();
    postToShell({ type: "ready", bridge: 1, build: "test" });
    expect(got).toEqual([{ v: 1, type: "ready", bridge: 1, build: "test" }]);
  });

  test("Android: with no window.webkit, the message goes to plannotatorShell as a JSON string", () => {
    const got = androidChannel();
    postToShell({ type: "selection", quote: "retries on 409", draft: null });
    expect(got).toHaveLength(1);
    expect(typeof got[0]).toBe("string");
    expect(parseObject(String(got[0]))).toEqual({
      v: 1,
      type: "selection",
      quote: "retries on 409",
      draft: null,
    });
  });

  test("both present: window.webkit wins and the Android channel hears nothing", () => {
    const ios = webkitChannel();
    const android = androidChannel();
    postToShell({ type: "link", href: "https://docs.stripe.com/" });
    expect(ios).toEqual([
      { v: 1, type: "link", href: "https://docs.stripe.com/" },
    ]);
    expect(android).toEqual([]);
  });

  test("window.webkit without the surface handler still takes the first path: nothing reaches plannotatorShell", () => {
    win.webkit = { messageHandlers: {} };
    const android = androidChannel();
    expect(() => {
      postToShell({ type: "ready", bridge: 1, build: "test" });
    }).not.toThrow();
    expect(android).toEqual([]);
  });

  test("neither present: nothing is posted and nothing throws", () => {
    expect(() => {
      postToShell({ type: "ready", bridge: 1, build: "test" });
    }).not.toThrow();
  });
});

describe("listenToShell on Android", () => {
  test("a message in another bridge version is answered with error over plannotatorShell", () => {
    const got = androidChannel();
    const seen: unknown[] = [];
    const stop = listenToShell((m) => {
      seen.push(m);
    });
    try {
      fromShell({
        v: 2,
        type: "set_mode",
        mode: "interact",
      });
    } finally {
      stop();
    }
    expect(seen).toEqual([]);
    expect(got).toHaveLength(1);
    expect(parseObject(String(got[0]))).toMatchObject({
      v: 1,
      type: "error",
      code: "bridge_version",
    });
  });
});
