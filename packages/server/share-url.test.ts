import { describe, expect, mock, test } from "bun:test";

import { decompress } from "@plannotator/shared/compress";
import { z } from "zod";

import { generateRemoteShareUrl, writeRemoteShareLink } from "./share-url";
import { textValue, defined } from "./test-values";

describe("generateRemoteShareUrl", () => {
  test("keeps markdown remote shares hash-based", async () => {
    const url = await generateRemoteShareUrl(
      "# Plan",
      "https://share.example.test"
    );
    expect(url.startsWith("https://share.example.test/#")).toBe(true);

    const payload = z
      .looseObject({ p: z.string(), a: z.unknown().array() })
      .parse(await decompress(defined(url.split("#")[1])));
    expect(payload).toEqual({ p: "# Plan", a: [] });
  });

  test("uses encrypted paste links for raw HTML remote shares", async () => {
    const fetchImpl = Object.assign(
      mock(async (url: string | URL | Request, init?: RequestInit) => {
        expect(url instanceof Request ? url.url : String(url)).toBe(
          "https://paste.example.test/api/paste"
        );
        expect(init?.method).toBe("POST");
        expect(init?.headers).toEqual({ "Content-Type": "application/json" });
        const body = z
          .looseObject({ data: z.string() })
          .parse(JSON.parse(textValue(init?.body)));
        expect(typeof body.data).toBe("string");
        return await Promise.resolve(Response.json({ id: "abc123" }));
      }),
      { preconnect: fetch.preconnect }
    );

    const url = await generateRemoteShareUrl("", "https://share.example.test", {
      rawHtml: "<!doctype html><h1>Hello</h1>",
      pasteApiUrl: "https://paste.example.test",
      fetchImpl,
    });

    expect(url).toMatch(
      /^https:\/\/share\.example\.test\/p\/abc123#key=[A-Za-z0-9_-]+&paste=/u
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("warns instead of silently dropping raw HTML remote share failures", async () => {
    const fetchImpl = Object.assign(
      mock(
        async () =>
          await Promise.resolve(
            Response.json(
              { error: "Payload too large (max 5 MB encrypted)" },
              { status: 413 }
            )
          )
      ),
      { preconnect: fetch.preconnect }
    );
    const originalWrite = Object.getOwnPropertyDescriptor(
      process.stderr,
      "write"
    );
    let stderr = "";
    process.stderr.write = (chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    };

    try {
      await writeRemoteShareLink(
        "",
        "https://share.example.test",
        "annotate",
        "HTML document only",
        {
          rawHtml: "<!doctype html><h1>Hello</h1>",
          pasteApiUrl: "https://paste.example.test",
          fetchImpl,
        }
      );
    } finally {
      if (originalWrite) {
        Object.defineProperty(process.stderr, "write", originalWrite);
      } else {
        Reflect.deleteProperty(process.stderr, "write");
      }
    }

    expect(stderr).toContain(
      "Warning: could not create remote share link for HTML document only."
    );
    expect(stderr).toContain("Payload too large (max 5 MB encrypted)");
    expect(stderr).toContain("HTML sharing uses the paste service");
  });
});
