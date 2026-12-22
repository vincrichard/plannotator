import { describe, expect, test } from "bun:test";

import { inOrder } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import { decompress } from "@plannotator/shared/compress";
import { decrypt } from "@plannotator/shared/crypto";
import { parseGuideSnapshot } from "@plannotator/shared/guide-format";
import {
  FIXTURE_V1_PR,
  FIXTURE_V1_FOCUSED,
} from "@plannotator/shared/guide-format-fixtures";
import { GUIDE_VIEWER_MANIFEST } from "@plannotator/shared/guide-viewer-manifest";
import { z } from "zod";

import { fields, defined } from "../test-values";
import { GuideShareError, shareGuide, unshareGuide } from "./guide-share";

const SERVICE = "https://guides.example.test";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake guide host: records the request, answers with `respond`. */
const fakeService = (
  respond: (req: Captured) => Response | Promise<Response>
) => {
  const calls: Captured[] = [];
  const doFetch: typeof fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of new Headers(init?.headers)) {
        headers[k.toLowerCase()] = v;
      }
      const rawBody = typeof init?.body === "string" ? init.body : undefined;
      const call: Captured = {
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? "GET",
        headers,
        body: hasValue(rawBody) ? JSON.parse(rawBody) : undefined,
      };
      calls.push(call);
      return await respond(call);
    },
    { preconnect: fetch.preconnect }
  );
  return { calls, fetch: doFetch };
};

const created = (extra: Record<string, unknown> = {}) =>
  Response.json(
    {
      id: "AbCdEfGhIjKlMnOpQrStUv",
      url: `${SERVICE}/g/AbCdEfGhIjKlMnOpQrStUv`,
      deleteToken: "tok-1",
      ...extra,
    },
    { status: 201 }
  );

describe("shareGuide", () => {
  test("focused guides fail before any upload until the hosted viewer supports them", async () => {
    const svc = fakeService(() => created());
    for await (const mode of inOrder(["encrypted", "plain"] as const)) {
      expect(
        shareGuide(FIXTURE_V1_FOCUSED, {
          serviceUrl: SERVICE,
          mode,
          viewer: GUIDE_VIEWER_MANIFEST,
          fetch: svc.fetch,
        })
      ).rejects.toThrow("Download the portable guide instead");
    }
    expect(svc.calls).toHaveLength(0);
  });

  test("encrypted (default): posts ciphertext + viewer pin, url carries #key=, and the key decrypts back to the snapshot", async () => {
    const svc = fakeService(() => created());
    const res = await shareGuide(FIXTURE_V1_PR, {
      serviceUrl: SERVICE,
      mode: "encrypted",
      viewer: GUIDE_VIEWER_MANIFEST,
      fetch: svc.fetch,
    });
    expect(svc.calls.length).toBe(1);
    const [call] = svc.calls;
    expect(defined(call).url).toBe(`${SERVICE}/api/g`);
    expect(defined(call).method).toBe("POST");
    expect(defined(call).headers["content-type"]).toBe("application/json");
    const body = z
      .looseObject({
        mode: z.string(),
        data: z.string(),
        viewer: z.record(z.string(), z.unknown()),
        ttlSeconds: z.number().optional(),
      })
      .parse(defined(call).body);
    expect(body.mode).toBe("encrypted");
    expect(body.ttlSeconds).toBeUndefined();
    // The viewer pin is the manifest exactly, and never a base URL (the host uses its own /v1/).
    expect(body.viewer).toEqual(
      z.record(z.string(), z.unknown()).parse(GUIDE_VIEWER_MANIFEST)
    );
    expect("baseUrl" in body.viewer).toBe(false);
    // The host sees ciphertext only: nothing about the guide is in the clear.
    expect(body.data).not.toContain(FIXTURE_V1_PR.guide.title);
    expect(body.data).toMatch(/^[A-Za-z0-9_-]+$/u);

    expect(res.id).toBe("AbCdEfGhIjKlMnOpQrStUv");
    expect(res.deleteToken).toBe("tok-1");
    expect(res.expiresAt).toBeUndefined();
    expect(res.bytes).toBe(body.data.length);
    const fragment = new URL(res.url).hash.slice(1);
    const key = new URLSearchParams(fragment).get("key");
    expect(res.url.startsWith(`${SERVICE}/g/AbCdEfGhIjKlMnOpQrStUv#key=`)).toBe(
      true
    );
    expect(key).toBeTruthy();
    // The viewer's decode path: decrypt → decompress → parse.
    const restored = parseGuideSnapshot(
      await decompress(await decrypt(body.data, defined(key)))
    );
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value).toEqual(FIXTURE_V1_PR);
    }
  });

  test("plain: sends the snapshot JSON, forwards ttlSeconds, url has no key, expiresAt is passed through", async () => {
    const svc = fakeService(() =>
      created({ expiresAt: "2026-08-22T00:00:00.000Z" })
    );
    const res = await shareGuide(FIXTURE_V1_PR, {
      serviceUrl: SERVICE,
      mode: "plain",
      ttlSeconds: 604_800,
      viewer: GUIDE_VIEWER_MANIFEST,
      fetch: svc.fetch,
    });
    const body = z
      .looseObject({
        mode: z.string(),
        data: z.string(),
        ttlSeconds: z.number().optional(),
      })
      .parse(defined(svc.calls[0]).body);
    expect(body.mode).toBe("plain");
    expect(body.ttlSeconds).toBe(604_800);
    expect(JSON.parse(body.data)).toEqual(FIXTURE_V1_PR);
    expect(res.url).toBe(`${SERVICE}/g/AbCdEfGhIjKlMnOpQrStUv`);
    expect(res.expiresAt).toBe("2026-08-22T00:00:00.000Z");
    expect(res.bytes).toBe(new TextEncoder().encode(body.data).byteLength);
  });

  test("errors are GuideShareError with the host's status and a usable message", async () => {
    const attempt = async (respond: () => Response) =>
      await shareGuide(FIXTURE_V1_PR, {
        serviceUrl: SERVICE,
        mode: "plain",
        viewer: GUIDE_VIEWER_MANIFEST,
        fetch: fakeService(respond).fetch,
      });

    const tooLarge = await attempt(() =>
      Response.json(
        { error: "too large", maxBytes: 25 * 1024 * 1024 },
        { status: 413 }
      )
    ).catch((error: unknown) => error);
    expect(tooLarge).toBeInstanceOf(GuideShareError);
    expect(fields(tooLarge).status).toBe(413);
    expect(fields(tooLarge).message).toContain("25 MB");

    const bad = await attempt(() =>
      Response.json(
        {
          error: "invalid guide",
          path: "$.guide.title",
          message: "must be a string",
        },
        { status: 400 }
      )
    ).catch((error: unknown) => error);
    expect(fields(bad).status).toBe(400);
    expect(fields(bad).message).toContain("invalid guide");
    expect(fields(bad).message).toContain("$.guide.title");

    const down = await attempt(
      () =>
        new Response("<html>gateway</html>", {
          status: 502,
          statusText: "Bad Gateway",
        })
    ).catch((error: unknown) => error);
    expect(fields(down).status).toBe(502);
    expect(fields(down).message).toContain("Bad Gateway");

    const partial = await attempt(() =>
      Response.json({ id: "x" }, { status: 201 })
    ).catch((error: unknown) => error);
    expect(partial).toBeInstanceOf(GuideShareError);
    expect(fields(partial).message).toContain("incomplete");

    const unreachable = await shareGuide(FIXTURE_V1_PR, {
      serviceUrl: SERVICE,
      mode: "plain",
      viewer: GUIDE_VIEWER_MANIFEST,
      fetch: Object.assign(
        async () => await Promise.reject(new TypeError("fetch failed")),
        { preconnect: fetch.preconnect }
      ),
    }).catch((error: unknown) => error);
    expect(unreachable).toBeInstanceOf(GuideShareError);
    expect(fields(unreachable).status).toBeUndefined();
    expect(fields(unreachable).message).toContain(SERVICE);
    expect(fields(unreachable).message).toContain("fetch failed");
  });
});

describe("unshareGuide", () => {
  test("DELETEs with the bearer token and resolves on 204", async () => {
    const svc = fakeService(() => new Response(null, { status: 204 }));
    await unshareGuide("AbCdEfGhIjKlMnOpQrStUv", "tok-1", {
      serviceUrl: SERVICE,
      fetch: svc.fetch,
    });
    expect(defined(svc.calls[0]).method).toBe("DELETE");
    expect(defined(svc.calls[0]).url).toBe(
      `${SERVICE}/api/g/AbCdEfGhIjKlMnOpQrStUv`
    );
    expect(defined(svc.calls[0]).headers.authorization).toBe("Bearer tok-1");
  });
});
