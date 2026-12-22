/**
 * The bridge-as-asset seam, package side (no DOM registration needed):
 *
 * - the generated `bridge-script.asset.js` is byte-for-byte `BRIDGE_SCRIPT`
 *   and the generated `bridge-script.lite.ts` carries the other exports
 *   unchanged with the literal stubbed (a generator that drifts from the
 *   source module would ship a bridge that disagrees with the parent);
 * - the package manifest wires both files (exports subpaths, `files`,
 *   `prepack`) so `bun pm pack` ships them and a `?url` import resolves;
 * - the srcdoc injection has ONE bridge script element: inline by default,
 *   `<script src>` on the URL path, with no `crossorigin` and no CSP meta;
 * - the real bridge, executed in an isolated window, posts a `ready` that
 *   carries `BRIDGE_PROTOCOL_VERSION`, and the parent's check accepts exactly
 *   that and rejects a stamp-less ready (a stale asset).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { requireRecord, isRecord } from "@plannotator/core/project";

import pkg from "../../package.json";
import {
  BRIDGE_ASSET_DIR,
  BRIDGE_ASSET_FILENAME,
  BRIDGE_LITE_FILENAME,
  writeBridgeAssets,
} from "../../scripts/build-bridge-assets";
import { compileBridge } from "../../test-setup/bridge";
import {
  ANNOTATION_HIGHLIGHT_CSS,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_SCRIPT,
  LIVE_BRIDGE_BOOTSTRAP,
} from "./bridge-script";
import {
  buildBridgeScriptTag,
  buildSrcdocInjection,
  injectIntoHead,
  resolveBridgeScriptUrl,
} from "./srcdoc";
import {
  checkBridgeProtocolVersion,
  formatBridgeProtocolWarning,
} from "./use-html-annotation";

const uiRoot = nodePath.resolve(import.meta.dir, "../..");

describe("generated bridge assets", () => {
  test("the asset is byte-for-byte BRIDGE_SCRIPT and the lite module keeps every other export", async () => {
    const dir = mkdtempSync(
      nodePath.join(tmpdir(), "plannotator-bridge-asset-")
    );
    try {
      const written = writeBridgeAssets(dir);
      expect(written.map((p) => p.slice(dir.length + 1)).toSorted()).toEqual(
        [BRIDGE_ASSET_FILENAME, BRIDGE_LITE_FILENAME].toSorted()
      );
      const asset = readFileSync(nodePath.join(dir, BRIDGE_ASSET_FILENAME));
      expect(asset.equals(Buffer.from(BRIDGE_SCRIPT, "utf-8"))).toBe(true);

      // Determinism: a second run produces the same bytes.
      writeBridgeAssets(dir);
      expect(
        readFileSync(nodePath.join(dir, BRIDGE_ASSET_FILENAME)).equals(asset)
      ).toBe(true);

      const lite = requireRecord(
        await import(nodePath.join(dir, BRIDGE_LITE_FILENAME))
      );
      expect(lite.ANNOTATION_HIGHLIGHT_CSS).toBe(ANNOTATION_HIGHLIGHT_CSS);
      expect(lite.LIVE_BRIDGE_BOOTSTRAP).toBe(LIVE_BRIDGE_BOOTSTRAP);
      expect(lite.BRIDGE_PROTOCOL_VERSION).toBe(BRIDGE_PROTOCOL_VERSION);
      expect(lite.BRIDGE_SCRIPT).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A stale local artifact (generated before a bridge edit) would ship a
  // bridge that disagrees with the parent. Only checked when present: the
  // files are gitignored and exist after `prepack`.
  test.skipIf(
    !existsSync(nodePath.join(BRIDGE_ASSET_DIR, BRIDGE_ASSET_FILENAME))
  )(
    "an already-generated asset in the package matches the current source",
    () => {
      const asset = readFileSync(
        nodePath.join(BRIDGE_ASSET_DIR, BRIDGE_ASSET_FILENAME),
        "utf-8"
      );
      expect(asset === BRIDGE_SCRIPT).toBe(true);
    }
  );

  test("the package manifest ships and exports both generated files", () => {
    expect(
      pkg.exports[`./components/html-viewer/${BRIDGE_ASSET_FILENAME}`]
    ).toBe(`./components/html-viewer/${BRIDGE_ASSET_FILENAME}`);
    expect(pkg.exports["./components/html-viewer/bridge-script.lite"]).toBe(
      `./components/html-viewer/${BRIDGE_LITE_FILENAME}`
    );
    // `files` covers components/ and nothing excludes the generated names.
    expect(pkg.files).toContain("components");
    expect(
      pkg.files.some(
        (entry) => entry.startsWith("!") && entry.includes("bridge-script")
      )
    ).toBe(false);
    expect(pkg.scripts.prepack).toContain("build:bridge-assets");
    // The generated directory is the source module's own directory.
    expect(BRIDGE_ASSET_DIR).toBe(
      nodePath.dirname(nodePath.resolve(import.meta.dir, "bridge-script.ts"))
    );
  });
});

describe("srcdoc bridge script tag", () => {
  const base = {
    tokens: {},
    isLight: true,
    hostTheme: false,
    diffActive: false,
  };

  test("default (no URL): the inline literal, exactly one script element, no src", () => {
    const injection = buildSrcdocInjection(base);
    expect(injection.endsWith(`<script>${BRIDGE_SCRIPT}</script>`)).toBe(true);
    expect(injection.split("<script").length - 1).toBe(1);
    expect(buildBridgeScriptTag()).toBe(`<script>${BRIDGE_SCRIPT}</script>`);
    // An empty string is "absent": a host misconfiguration must not produce
    // <script src=""> (which would load the host page itself as a script).
    expect(buildBridgeScriptTag("")).toBe(`<script>${BRIDGE_SCRIPT}</script>`);
  });

  test("URL path: a classic <script src> takes the inline script's place, without crossorigin", () => {
    const url = "https://host.example/assets/bridge-script.abc123.js";
    const injection = buildSrcdocInjection({ ...base, bridgeScriptUrl: url });
    const inline = buildSrcdocInjection(base);
    // Same prefix (the style block), same position: the tag replaces the
    // inline element rather than being added beside it.
    const stylePrefix = inline.slice(0, inline.indexOf("<script"));
    expect(injection.startsWith(stylePrefix)).toBe(true);
    expect(injection.slice(stylePrefix.length)).toBe(
      `<script src="${url}"></script>`
    );
    expect(injection).not.toContain(BRIDGE_SCRIPT);
    expect(injection).not.toContain("crossorigin");
  });

  test("the URL is attribute-escaped so it cannot break out of the tag", () => {
    const tag = buildBridgeScriptTag('/b.js" onerror="alert(1)');
    expect(tag).toBe(
      '<script src="/b.js&quot; onerror=&quot;alert(1)"></script>'
    );
  });

  test("the URL resolves against the parent base, never the framed page's <base href>", () => {
    const parent = "https://host.example/workspace/doc/42";
    expect(resolveBridgeScriptUrl("/assets/bridge.abc.js", parent)).toBe(
      "https://host.example/assets/bridge.abc.js"
    );
    expect(resolveBridgeScriptUrl("./bridge.js", parent)).toBe(
      "https://host.example/workspace/doc/bridge.js"
    );
    expect(resolveBridgeScriptUrl("https://cdn.example/b.js", parent)).toBe(
      "https://cdn.example/b.js"
    );
    // Unparsable input is passed through rather than thrown at render.
    expect(resolveBridgeScriptUrl("http://[bad", "not a url")).toBe(
      "http://[bad"
    );

    // A page carrying its own <base href> still precedes the injected tag
    // (end of <head>); the resolved src is absolute and unaffected by it.
    const page =
      '<html><head><base href="https://attacker.example/"><title>t</title></head><body></body></html>';
    const doc = injectIntoHead(
      page,
      buildSrcdocInjection({
        ...base,
        bridgeScriptUrl: resolveBridgeScriptUrl(
          "/assets/bridge.abc.js",
          parent
        ),
      })
    );
    expect(doc).toContain(
      '<script src="https://host.example/assets/bridge.abc.js"></script>'
    );
    expect(doc.indexOf("<base href")).toBeLessThan(doc.indexOf("<script src="));
  });

  test("the package adds no CSP meta to the srcdoc document on either path", () => {
    const page =
      "<html><head><title>t</title></head><body><p>x</p></body></html>";
    for (const bridgeScriptUrl of [undefined, "/assets/bridge.js"]) {
      const doc = injectIntoHead(
        page,
        buildSrcdocInjection({
          ...base,
          ...(bridgeScriptUrl === undefined ? {} : { bridgeScriptUrl }),
        })
      );
      expect(doc).not.toMatch(/<meta[^>]*http-equiv/iu);
    }
    // Nor does the bridge itself write one at runtime.
    expect(BRIDGE_SCRIPT).not.toMatch(/http-equiv/iu);
    expect(BRIDGE_SCRIPT).not.toMatch(/content-security-policy/iu);
  });
});

/** Run the real bridge in an isolated happy-dom window whose `parent` is a
 * spy, so the test sees exactly what a srcdoc frame would post. happy-dom
 * is reached through the registrator's own dependency so no new package
 * dependency is needed; the global document (if any) is untouched. */
const runBridgeIsolated = async (): Promise<unknown[]> => {
  const registrator = Bun.resolveSync("@happy-dom/global-registrator", uiRoot);
  const happyDom = Bun.resolveSync("happy-dom", nodePath.dirname(registrator));
  const runtime: unknown = await import(happyDom);
  const { Window: Frame } = requireRecord(runtime);
  if (typeof Frame !== "function") {
    throw new TypeError("Expected happy-dom Window");
  }
  const win = requireRecord(
    Reflect.construct(Frame, [{ url: "about:srcdoc" }])
  );
  const doc = requireRecord(win.document);
  const { write } = doc;
  if (typeof write !== "function") {
    throw new TypeError("Expected document.write");
  }
  Reflect.apply(write, doc, ["<html><body><p>hi</p></body></html>"]);
  const posted: unknown[] = [];
  const parent = { postMessage: (message: unknown) => posted.push(message) };
  const names = [
    "window",
    "document",
    "parent",
    "top",
    "self",
    "globalThis",
    "location",
    "ResizeObserver",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "setTimeout",
    "clearTimeout",
    "Node",
    "Element",
    "HTMLElement",
    "performance",
    "getSelection",
    "navigator",
  ];
  const values = names.map((name) => {
    if (name === "parent") {
      return parent;
    }
    if (name === "top" || name === "self" || name === "globalThis") {
      return win;
    }
    return win[name];
  });
  try {
    compileBridge(BRIDGE_SCRIPT, ...names)(...values);
  } finally {
    const happy = requireRecord(win.happyDOM);
    const { close } = happy;
    if (typeof close === "function") {
      await Reflect.apply(close, happy, []);
    }
  }
  return posted;
};

describe("bridge protocol version", () => {
  test("the executed bridge posts a ready stamped with BRIDGE_PROTOCOL_VERSION", async () => {
    const posted = await runBridgeIsolated();
    const ready = posted.find(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        isRecord(m) &&
        m.type === "plannotator-bridge-ready"
    );
    expect(ready).toBeDefined();
    if (!isRecord(ready)) {
      throw new Error("ready message missing");
    }
    expect(ready.protocolVersion).toBe(BRIDGE_PROTOCOL_VERSION);
    // The parent's check accepts the real bridge's ready as-is.
    expect(checkBridgeProtocolVersion(ready).ok).toBe(true);
  });

  test("a stale asset's ready (no stamp, or another version) is a detected mismatch naming both versions", () => {
    const stale = checkBridgeProtocolVersion({
      type: "plannotator-bridge-ready",
    });
    expect(stale).toEqual({
      ok: false,
      expected: BRIDGE_PROTOCOL_VERSION,
      reported: undefined,
    });
    const other = checkBridgeProtocolVersion({
      type: "plannotator-bridge-ready",
      protocolVersion: BRIDGE_PROTOCOL_VERSION + 1,
    });
    expect(other.ok).toBe(false);
    expect(other.reported).toBe(BRIDGE_PROTOCOL_VERSION + 1);
    // Non-numeric stamps are not a version.
    expect(
      checkBridgeProtocolVersion({
        type: "plannotator-bridge-ready",
        protocolVersion: "1",
      }).ok
    ).toBe(false);

    const warning = formatBridgeProtocolWarning(other, "https://h/bridge.js");
    expect(warning).toContain(`expects ${BRIDGE_PROTOCOL_VERSION}`);
    expect(warning).toContain(`reported ${BRIDGE_PROTOCOL_VERSION + 1}`);
    expect(warning).toContain("https://h/bridge.js");
    expect(formatBridgeProtocolWarning(stale)).toContain("reported none");
  });
});
