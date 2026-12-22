import { describe, expect, test } from "bun:test";

import { GUIDE_PAYLOAD_META_NAME } from "@plannotator/core/guide-format";
import { FIXTURE_V1_LOCAL } from "@plannotator/core/guide-format-fixtures";
import { GUIDE_VIEWER_MANIFEST } from "@plannotator/core/guide-viewer-manifest";

import { createdGuide } from "../share/core/test-response";
import worker, { viewerAssetHeaders, viewerKeyFromPath } from "./index";
import type { Env } from "./index";

/** Enough of R2Bucket for both bindings: /v1 reads (head/get with body) and the guide store (put/get text/delete). */
class FakeBucket {
  private objects: Record<string, string>;
  constructor(objects: Record<string, string> = {}) {
    this.objects = objects;
  }
  async head(key: string) {
    const body = await Promise.resolve(this.objects[key]);
    return body === undefined
      ? null
      : { key, size: body.length, httpEtag: `"${key}"` };
  }
  async get(key: string) {
    const body = await Promise.resolve(this.objects[key]);
    return body === undefined
      ? null
      : {
          key,
          size: body.length,
          httpEtag: `"${key}"`,
          body,
          text: async () => await Promise.resolve(body),
        };
  }
  async put(key: string, value: string) {
    this.objects[key] = value;
    return await Promise.resolve({ key });
  }
  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      Reflect.deleteProperty(this.objects, key);
    }
    await Promise.resolve();
  }
  keys(): string[] {
    return Object.keys(this.objects);
  }
}

const makeEnv = (
  overrides: Pick<Env, "GUIDE_CREATE_LIMITER"> = {}
): Env & { GUIDES: FakeBucket } => ({
  VIEWER: new FakeBucket({
    "v1/viewer.abc.js": "console.log(1)",
    "v1/fonts/inter.woff2": "F",
  }),
  GUIDES: new FakeBucket(),
  ASSETS: {
    fetch: async () =>
      await Promise.resolve(new Response("landing", { status: 200 })),
  },
  ...overrides,
});

/**
 * Stand-in for the Cloudflare rate limiting binding (`[[ratelimits]]`): the
 * first `allow` calls per key succeed, the rest do not. `keys` records every
 * call so a test can assert what the Worker keyed on and what it never asked
 * about at all.
 */
const fakeLimiter = (allow: number): RateLimit & { keys: string[] } => {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      await Promise.resolve();
      keys.push(key);
      const used = (seen.get(key) ?? 0) + 1;
      seen.set(key, used);
      return { success: used <= allow };
    },
  };
};

const env = makeEnv();
const call = async (path: string, init?: RequestInit, e: Env = env) =>
  await worker.fetch(new Request(`https://guides.show${path}`, init), e);

describe("guides.show worker", () => {
  test("serves /v1 assets from R2 as immutable, cross-origin-readable, typed", async () => {
    const res = await call("/v1/viewer.abc.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("console.log(1)");
    expect(res.headers.get("Content-Type")).toBe(
      "text/javascript; charset=utf-8"
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable"
    );
    // file:// documents send Origin: null — only a wildcard lets them load fonts/grammars/the worker.
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    );
    const font = await call("/v1/fonts/inter.woff2");
    expect(font.headers.get("Content-Type")).toBe("font/woff2");
    expect(viewerAssetHeaders("v1/x.bin").get("Content-Type")).toBe(
      "application/octet-stream"
    );
  });

  test("HEAD and OPTIONS work; other methods are refused", async () => {
    const callResponse = await call("/v1/viewer.abc.js", { method: "HEAD" });
    expect(callResponse.status).toBe(200);
    const callResponse2 = await call("/v1/viewer.abc.js", {
      method: "OPTIONS",
    });
    expect(callResponse2.status).toBe(204);
    const callResponse3 = await call("/v1/viewer.abc.js", { method: "POST" });
    expect(callResponse3.status).toBe(405);
  });

  test("missing assets are 404 with a short cache, never falling through to the landing page", async () => {
    const res = await call("/v1/viewer.nope.js");
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  test("rejects traversal and malformed keys", async () => {
    expect(viewerKeyFromPath("/v1/../secret")).toBeNull();
    expect(viewerKeyFromPath("/v1//x.js")).toBeNull();
    expect(viewerKeyFromPath("/v1/dir/")).toBeNull();
    expect(viewerKeyFromPath("/v1/ok/name-1.2_3.js")).toBe(
      "v1/ok/name-1.2_3.js"
    );
    // Dot segments are resolved by the URL parser before we see them (so they
    // simply leave /v1); anything percent-encoded or otherwise odd is refused.
    const callResponse = await call("/v1/a%5cb.js");
    expect(callResponse.status).toBe(400);
    const callResponse2 = await call("/v1/a%20b.js");
    expect(callResponse2.status).toBe(400);
  });

  test("unknown /api paths outside the share API answer 404 JSON without touching assets", async () => {
    const res = await call("/api/anything");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
  });
});

const postGuide = async (
  body: unknown,
  e: Env = env,
  headers: Record<string, string> = {}
) =>
  await call(
    "/api/g",
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers },
    },
    e
  );
describe("guides.show worker: shared guides", () => {
  // Only the wiring is asserted here: the R2 store is bound, the bundled
  // GUIDE_VIEWER_MANIFEST is the fallback pin, and the share routes are
  // dispatched on this origin. Route semantics live in share/core/handler.test.ts.
  test("share routes run over the GUIDES bucket with the bundled manifest as the fallback pin", async () => {
    const e = makeEnv();
    const created = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      e
    );
    expect(created.status).toBe(201);
    const {
      id,
      url,
      deleteToken,
    }: {
      id: string;
      url: string;
      deleteToken: string;
    } = await createdGuide(created);
    expect(url).toBe(`https://guides.show/g/${id}`);
    const callResponse = await call(`/g/${id}`, undefined, e);
    const html = await callResponse.text();
    expect(html).toContain(
      `src="https://guides.show/v1/${GUIDE_VIEWER_MANIFEST.js}"`
    );
    const callResponse2 = await call(
      `/api/g/${id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${deleteToken}` },
      },
      e
    );
    expect(callResponse2.status).toBe(204);
    expect(e.GUIDES.keys()).toEqual([]);
    const callResponse3 = await call(`/g/${id}`, undefined, e);
    expect(callResponse3.status).toBe(404);

    // An uploaded pin (the real manifest shape) is accepted and ciphertext survives R2 as text.
    const enc = await postGuide(
      {
        mode: "encrypted",
        data: "c2VjcmV0LWNpcGhlcnRleHQ",
        viewer: GUIDE_VIEWER_MANIFEST,
      },
      e
    );
    expect(enc.status).toBe(201);
    const { id: encId }: { id: string } = await createdGuide(enc);
    const callResponse4 = await call(`/g/${encId}`, undefined, e);
    expect(await callResponse4.text()).toContain(
      `<meta name="${GUIDE_PAYLOAD_META_NAME}" content="/api/g/${encId}">`
    );
    const body = await call(`/api/g/${encId}`, undefined, e);
    expect(body.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(await body.text()).toBe("c2VjcmV0LWNpcGhlcnRleHQ");
  });

  test("creation is rate limited per client IP: 429 with Retry-After once the budget is spent", async () => {
    const limiter = fakeLimiter(2);
    const e = makeEnv({ GUIDE_CREATE_LIMITER: limiter });
    const create = async () =>
      await postGuide(
        { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
        e,
        {
          "CF-Connecting-IP": "203.0.113.7",
        }
      );
    const createResponse = await create();
    expect(createResponse.status).toBe(201);
    const createResponse2 = await create();
    expect(createResponse2.status).toBe(201);
    const refused = await create();
    expect(refused.status).toBe(429);
    // 60 = the `simple.period` wrangler.toml declares for the limiter.
    expect(refused.headers.get("Retry-After")).toBe("60");
    // The uploader is a cross-origin client like any other caller of /api/g.
    expect(refused.headers.get("Access-Control-Allow-Origin")).toBe("*");
    // Keyed by the caller, not globally: a different IP still has its budget.
    expect(limiter.keys).toEqual(["203.0.113.7", "203.0.113.7", "203.0.113.7"]);
    const postGuideResult = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      e,
      { "CF-Connecting-IP": "198.51.100.9" }
    );
    expect(postGuideResult.status).toBe(201);
    // Nothing was stored for the refused create.
    expect(e.GUIDES.keys().filter((k) => !k.endsWith(".meta"))).toHaveLength(3);
  });

  test("only creation is limited, and an unresolvable limit never blocks one", async () => {
    const spent = fakeLimiter(0);
    const e = makeEnv({ GUIDE_CREATE_LIMITER: spent });
    const ip = { "CF-Connecting-IP": "203.0.113.7" };
    // Seed a guide through an env whose limiter is out of the way.
    const seedEnv = makeEnv();
    const created = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      seedEnv
    );
    const {
      id,
      deleteToken,
    }: {
      id: string;
      deleteToken: string;
    } = await createdGuide(created);
    const readEnv = { ...seedEnv, GUIDE_CREATE_LIMITER: spent } as Env;
    // Reads carry no cost, delete already needs the capability token, preflight
    // is not a write, and the viewer assets are static.
    const callResponse = await call(`/g/${id}`, undefined, readEnv);
    expect(callResponse.status).toBe(200);
    const callResponse2 = await call(`/api/g/${id}`, { headers: ip }, readEnv);
    expect(callResponse2.status).toBe(200);
    const callResponse3 = await call(
      "/api/g",
      { method: "OPTIONS", headers: ip },
      readEnv
    );
    expect(callResponse3.status).toBe(204);
    const callResponse4 = await call(
      "/v1/viewer.abc.js",
      { headers: ip },
      readEnv
    );
    expect(callResponse4.status).toBe(200);
    const callResponse5 = await call(
      `/api/g/${id}`,
      {
        method: "DELETE",
        headers: { ...ip, Authorization: `Bearer ${deleteToken}` },
      },
      readEnv
    );
    expect(callResponse5.status).toBe(204);
    expect(spent.keys).toEqual([]);

    // Nothing in front of the Worker to key on: no header, no limiting.
    const postGuideResult = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      e
    );
    expect(postGuideResult.status).toBe(201);
    // No binding at all (self-host, `wrangler dev`, local stand-in).
    const postGuideResult2 = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      makeEnv(),
      ip
    );
    expect(postGuideResult2.status).toBe(201);
    // A limiter that throws is a broken brake, not a closed door.
    const broken = makeEnv({
      GUIDE_CREATE_LIMITER: {
        limit: async () => {
          await Promise.resolve();
          throw new Error("binding unavailable");
        },
      },
    });
    const postGuideResult3 = await postGuide(
      { mode: "plain", data: JSON.stringify(FIXTURE_V1_LOCAL) },
      broken,
      ip
    );
    expect(postGuideResult3.status).toBe(201);
  });

  test("CORS preflight on /api/g* and 404 pages for unknown or reserved guide paths", async () => {
    const preflight = await call("/api/g", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toBe(
      "POST, GET, DELETE, OPTIONS"
    );
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toBe(
      "Content-Type, Authorization"
    );
    const callResponse = await call("/api/g/whatever", { method: "OPTIONS" });
    expect(callResponse.status).toBe(204);
    await Promise.all(
      ["/g", "/g/", "/g/nope"].map(async (path) => {
        const res = await call(path);
        expect(res.status).toBe(404);
        expect(res.headers.get("Content-Type")).toBe(
          "text/html; charset=utf-8"
        );
        expect(await res.text()).toContain('class="pgr-fallback"');
      })
    );
    // The landing page and /v1 are untouched by the share routes.
    const callResponse2 = await call("/");
    expect(await callResponse2.text()).toBe("landing");
    const callResponse3 = await call("/v1/viewer.abc.js");
    expect(callResponse3.status).toBe(200);
  });
});
