import { afterEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import { requireRecord } from "@plannotator/core/project";
import React, { useCallback, useMemo, useState, act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { repeatWhile, requestUrl, stubFetch } from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation } from "../types";
import { stringField } from "../utils/values";
import { useSharing } from "./use-sharing";

const hasDom = typeof document !== "undefined";
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  if (!hasDom) {
    return;
  }
  act(() => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
});

type SharingResult = ReturnType<typeof useSharing>;

// The paste POST is only issued after compress + encrypt, which take several
// event-loop turns; invalidating before it exists leaves the request promise
// unresolvable (the resolver is captured per call) and the test hangs. How
// many turns that takes depends on what ran earlier in the same process.
const waitForPasteRequest = async (issued: () => boolean): Promise<void> => {
  await repeatWhile(
    50,
    () => !issued(),
    async () => {
      await delay(0);
    }
  );
  expect(issued()).toBe(true);
};

const Harness = ({
  revision,
  annotationText = "",
  onResult,
}: {
  revision: number;
  annotationText?: string;
  onResult: (result: SharingResult) => void;
}) => {
  const [markdown, setMarkdown] = useState("");
  const annotations = useMemo<Annotation[]>(
    () =>
      annotationText
        ? [
            {
              id: "annotation-1",
              blockId: "block-1",
              startOffset: 0,
              endOffset: 4,
              type: AnnotationType.COMMENT,
              text: annotationText,
              originalText: "Same",
              createdA: 1,
            },
          ]
        : [],
    [annotationText]
  );
  const setAnnotations = (() => {}) as Parameters<typeof useSharing>[4];
  const [attachments, setAttachments] = useState<
    Parameters<typeof useSharing>[2]
  >([]);
  const [rawHtml, setRawHtml] = useState("<h1>Same HTML</h1>");
  const [shareHtml, setShareHtml] = useState("");
  const [, setRenderAs] = useState<"markdown" | "html">("html");
  const result = useSharing(
    markdown,
    annotations,
    attachments,
    setMarkdown,
    setAnnotations,
    setAttachments,
    undefined,
    "https://share.example.test",
    "https://paste.example.test",
    rawHtml,
    async () => await Promise.resolve(shareHtml || rawHtml),
    setRawHtml,
    setShareHtml,
    setRenderAs,
    revision
  );
  onResult(result);
  return null;
};

describe.if(hasDom)("useSharing request invalidation", () => {
  test("discards an in-flight short link when rendered HTML refreshes without changing text", async () => {
    let resolvePaste: ((response: Response) => void) | null = null;
    globalThis.fetch = stubFetch(async () => {
      const pending = Promise.withResolvers<Response>();
      resolvePaste = pending.resolve;
      return await pending.promise;
    });

    const latest: { current: SharingResult | null } = { current: null };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await actAndFlush(() => {
      root?.render(
        <Harness
          revision={0}
          onResult={(result) => {
            latest.current = result;
          }}
        />
      );
    });

    let pendingShortUrl: Promise<string | null> | null = null;
    await act(async () => {
      pendingShortUrl = latest.current?.generateShortUrl() ?? null;
      await waitForPasteRequest(() => resolvePaste !== null);
    });
    expect(latest.current?.isGeneratingShortUrl).toBe(true);

    await actAndFlush(() => {
      root?.render(
        <Harness
          revision={1}
          onResult={(result) => {
            latest.current = result;
          }}
        />
      );
    });
    expect(latest.current?.isGeneratingShortUrl).toBe(false);
    expect(latest.current?.shortShareUrl).toBe("");

    await act(async () => {
      resolvePaste?.(Response.json({ id: "stale1" }));
      expect(await pendingShortUrl).toBeNull();
    });
    expect(latest.current?.shortShareUrl).toBe("");
  });

  test("discards an in-flight short link when annotations change", async () => {
    let resolvePaste: ((response: Response) => void) | null = null;
    globalThis.fetch = stubFetch(async () => {
      const pending = Promise.withResolvers<Response>();
      resolvePaste = pending.resolve;
      return await pending.promise;
    });

    const latest: { current: SharingResult | null } = { current: null };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await actAndFlush(() => {
      root?.render(
        <Harness
          revision={0}
          onResult={(result) => {
            latest.current = result;
          }}
        />
      );
    });

    let pendingShortUrl: Promise<string | null> | null = null;
    await act(async () => {
      pendingShortUrl = latest.current?.generateShortUrl() ?? null;
      await waitForPasteRequest(() => resolvePaste !== null);
    });

    await actAndFlush(() => {
      root?.render(
        <Harness
          revision={0}
          annotationText="Current feedback"
          onResult={(result) => {
            latest.current = result;
          }}
        />
      );
    });

    await act(async () => {
      resolvePaste?.(Response.json({ id: "stale2" }));
      expect(await pendingShortUrl).toBeNull();
    });
    expect(latest.current?.shortShareUrl).toBe("");
  });

  // Guards the failure where the resolver's own success invalidated the
  // request: App's resolveRawHtmlForShare caches the portable HTML via
  // setShareHtml and is memoized on shareHtml, so its identity changes
  // mid-request. With the resolver in the request-context deps, the first
  // short-link generation on an HTML session discarded its own paste result
  // and the loading flag never cleared.
  test("keeps a short link whose resolver cached portable HTML mid-request", async () => {
    let resolvePaste: ((response: Response) => void) | null = null;
    globalThis.fetch = stubFetch(async (input: RequestInfo | URL) => {
      if (requestUrl(input).includes("/api/share-html")) {
        return Response.json({ shareHtml: "<h1>Portable</h1>" });
      }
      const pending = Promise.withResolvers<Response>();
      resolvePaste = pending.resolve;
      return await pending.promise;
    });

    const CachingResolverHarness = ({
      onResult,
    }: {
      onResult: (result: SharingResult) => void;
    }) => {
      const [markdown, setMarkdown] = useState("");
      // Stable identity: a fresh [] per render would invalidate the request
      // context on its own and mask what this test isolates.
      const annotations = useMemo<Annotation[]>(() => [], []);
      const setAnnotations = (() => {}) as Parameters<typeof useSharing>[4];
      const [attachments, setAttachments] = useState<
        Parameters<typeof useSharing>[2]
      >([]);
      const [rawHtml, setRawHtml] = useState("<h1>Doc</h1>");
      const [shareHtml, setShareHtml] = useState("");
      const [, setRenderAs] = useState<"markdown" | "html">("html");
      // Mirrors app.tsx resolveRawHtmlForShare: memoized on shareHtml, sets it on success.
      const resolveRawHtmlForShare = useCallback(async (): Promise<
        string | null
      > => {
        if (shareHtml) {
          return shareHtml;
        }
        const res = await fetch("/api/share-html");
        const html = stringField(requireRecord(await res.json()), "shareHtml");
        setShareHtml(html);
        return html;
      }, [shareHtml]);
      const result = useSharing(
        markdown,
        annotations,
        attachments,
        setMarkdown,
        setAnnotations,
        setAttachments,
        undefined,
        "https://share.example.test",
        "https://paste.example.test",
        rawHtml,
        resolveRawHtmlForShare,
        setRawHtml,
        setShareHtml,
        setRenderAs,
        0
      );
      onResult(result);
      return null;
    };

    const latest: { current: SharingResult | null } = { current: null };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await actAndFlush(() => {
      root?.render(
        <CachingResolverHarness
          onResult={(result) => {
            latest.current = result;
          }}
        />
      );
    });

    // Kick off the click and let the share-html fetch, setShareHtml, and the
    // resulting re-render land while the paste POST is still on the wire —
    // the ordering a real network round-trip always produces.
    let pendingShortUrl: Promise<string | null> = Promise.resolve(null);
    await act(async () => {
      pendingShortUrl =
        latest.current?.generateShortUrl() ?? Promise.resolve(null);
      await waitForPasteRequest(() => resolvePaste !== null);
    });

    let shortUrl: string | null = null;
    await act(async () => {
      resolvePaste?.(Response.json({ id: "ok123" }));
      shortUrl = await pendingShortUrl;
    });

    expect(shortUrl).not.toBeNull();
    expect(latest.current?.isGeneratingShortUrl).toBe(false);
  });
});
