import { test, expect, mock, beforeEach, afterEach } from "bun:test";

import { required, hasValue } from "./project.ts";
import { urlToMarkdown } from "./url-to-markdown";

// Track fetch calls to verify headers and URL selection
let fetchCalls: { url: string; headers: Record<string, string> }[] = [];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  fetchCalls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/**
 * Create a mock fetch that responds based on the Accept header.
 * When Accept includes text/markdown, returns markdown with the right content-type.
 * Otherwise returns HTML.
 */
const mockFetchWithMarkdownSupport = (markdown: string) =>
  mock(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = { Accept: new Headers(init?.headers).get("accept") ?? "" };
    fetchCalls.push({
      url: url instanceof Request ? url.url : String(url),
      headers,
    });

    const accept = headers.Accept;
    if (accept.includes("text/markdown")) {
      return await Promise.resolve(
        new Response(markdown, {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "x-markdown-tokens": "42",
          },
        })
      );
    }
    return await Promise.resolve(
      new Response("<html><body><p>Hello</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    );
  });

test("content negotiation: uses markdown when server supports it", async () => {
  const md = "# Hello\n\nThis is markdown from the server.";
  globalThis.fetch = Object.assign(mockFetchWithMarkdownSupport(md), {
    preconnect: fetch.preconnect,
  });

  const result = await urlToMarkdown("https://example.com/page", {
    useJina: true,
  });

  expect(result.source).toBe("content-negotiation");
  expect(result.markdown).toBe(md);
  // Should only make one fetch (the content negotiation request)
  expect(fetchCalls).toHaveLength(1);
  expect(required(fetchCalls[0]).headers.Accept).toContain("text/markdown");
});

test("content negotiation: falls through to Jina when server returns HTML", async () => {
  // First call (content negotiation) returns HTML, second (Jina) returns markdown

  globalThis.fetch = Object.assign(
    mock(async (url: string | URL | Request, init?: RequestInit) => {
      const headers = {
        Accept: new Headers(init?.headers).get("accept") ?? "",
      };
      fetchCalls.push({
        url: url instanceof Request ? url.url : String(url),
        headers,
      });

      if (fetchCalls.length === 1) {
        // Content negotiation attempt — server doesn't support it
        return await Promise.resolve(
          new Response("<html><body>Hi</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          })
        );
      }
      // Jina Reader call
      return await Promise.resolve(
        new Response("# From Jina", {
          status: 200,
          headers: { "content-type": "text/plain" },
        })
      );
    }),
    { preconnect: fetch.preconnect }
  );

  const result = await urlToMarkdown("https://example.com/page", {
    useJina: true,
  });

  expect(result.source).toBe("jina");
  expect(result.markdown).toBe("# From Jina");
  // Content negotiation fetch + Jina fetch
  expect(fetchCalls.length).toBeGreaterThanOrEqual(2);
  expect(required(fetchCalls[1]).url).toContain("r.jina.ai");
});

test("content negotiation: skipped for local URLs", async () => {
  globalThis.fetch = Object.assign(
    mock(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = {
        Accept: new Headers(init?.headers).get("accept") ?? "",
      };
      fetchCalls.push({
        url: _url instanceof Request ? _url.url : String(_url),
        headers,
      });

      return await Promise.resolve(
        new Response("<html><body>Local</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      );
    }),
    { preconnect: fetch.preconnect }
  );

  const result = await urlToMarkdown("http://localhost:3000/readme", {
    useJina: false,
  });

  expect(result.source).toBe("fetch+turndown");
  // No content negotiation request should have been made
  // (first call should be the Turndown fetch, not a markdown request)
  for (const call of fetchCalls) {
    if (hasValue(call.headers.Accept)) {
      expect(call.headers.Accept).not.toContain("text/markdown");
    }
  }
});

test("content negotiation: handles server error gracefully", async () => {
  globalThis.fetch = Object.assign(
    mock(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = {
        Accept: new Headers(init?.headers).get("accept") ?? "",
      };
      fetchCalls.push({
        url: _url instanceof Request ? _url.url : String(_url),
        headers,
      });

      if (fetchCalls.length === 1) {
        // Content negotiation — server error
        return await Promise.resolve(new Response(null, { status: 500 }));
      }
      // Jina fallback
      return await Promise.resolve(
        new Response("# Jina fallback", {
          status: 200,
          headers: { "content-type": "text/plain" },
        })
      );
    }),
    { preconnect: fetch.preconnect }
  );

  const result = await urlToMarkdown("https://example.com/page", {
    useJina: true,
  });

  // Should fall through to Jina
  expect(result.source).toBe("jina");
});

test("raw .md URL: still takes priority over content negotiation", async () => {
  globalThis.fetch = Object.assign(
    mock(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = {
        Accept: new Headers(init?.headers).get("accept") ?? "",
      };
      fetchCalls.push({
        url: _url instanceof Request ? _url.url : String(_url),
        headers,
      });
      return await Promise.resolve(
        new Response("# Raw markdown file", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      );
    }),
    { preconnect: fetch.preconnect }
  );

  const result = await urlToMarkdown("https://example.com/README.md", {
    useJina: true,
  });

  expect(result.source).toBe("fetch-raw");
  expect(result.markdown).toBe("# Raw markdown file");
});
