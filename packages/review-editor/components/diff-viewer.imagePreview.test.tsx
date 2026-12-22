/**
 * Before/After image preview in the single-file view (#1598).
 *
 * Regressions guarded:
 *  - a session without the capability advert (static patch, old server, guide
 *    hosts) must issue NO image request and keep the plain notice;
 *  - only the sides that exist are requested (an addition has no Before);
 *  - a file the server cannot show as an image falls back to the notice;
 *  - identical bytes read as "Contents unchanged", not as a change;
 *  - a card unmounted mid-fetch aborts its request (no fetch storm on scroll);
 *  - nothing is fetched until the card is near the viewport.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * isolated diff-renderer step.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { requestUrl, stubFetchFn, must, act } from "../testing/helpers";

const { resolveSyntaxTheme: realResolveSyntaxTheme } =
  await import("@plannotator/ui/utils/syntax-theme");

void mock.module("../worker-pool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

void mock.module("../hooks/use-pierre-theme", () => ({
  buildLineBgOverrides: () => "",
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: "light", css: "" }),
}));

void mock.module("./toolbar-host", () => ({
  ToolbarHost: React.forwardRef(() => null),
}));

const { DiffViewer } = await import("./diff-viewer");
const { resetReviewImageCache } = await import("../utils/review-image");

const hasDom = typeof document !== "undefined";

const MODIFIED = [
  "diff --git a/assets/logo.png b/assets/logo.png",
  "index 1111111111aa..2222222222bb 100644",
  "Binary files a/assets/logo.png and b/assets/logo.png differ",
  "",
].join("\n");

const ADDED = [
  "diff --git a/assets/new.png b/assets/new.png",
  "new file mode 100644",
  "index 000000000000..2222222222bb",
  "Binary files /dev/null and b/assets/new.png differ",
  "",
].join("\n");

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);

type Responder = (side: string) => Response | Promise<Response>;

const image = (bytes: Uint8Array<ArrayBuffer>) =>
  new Response(bytes, {
    headers: {
      "content-type": "image/png",
      "x-image-width": "4",
      "x-image-height": "3",
    },
  });

describe.if(hasDom)("image preview in the single-file view (DOM)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.IntersectionObserver;
  let imageRequests: { url: string; signal?: AbortSignal | null }[] = [];
  let intersect: (() => void) | null = null;

  /** An IntersectionObserver the test drives; `autoIntersect` fires on observe. */
  const installObserver = (autoIntersect: boolean) => {
    globalThis.IntersectionObserver = class implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
      readonly scrollMargin = "0px";
      private readonly notify: IntersectionObserverCallback;
      private readonly pending: IntersectionObserverEntry[] = [];
      constructor(notify: IntersectionObserverCallback) {
        this.notify = notify;
      }
      observe(target: Element) {
        intersect = () => {
          const box = target.getBoundingClientRect();
          this.notify(
            [
              {
                target,
                isIntersecting: true,
                boundingClientRect: box,
                intersectionRect: box,
                intersectionRatio: 1,
                rootBounds: null,
                time: performance.now(),
              },
            ],
            this
          );
        };
        if (autoIntersect) {
          intersect();
        }
      }
      disconnect() {
        this.pending.length = 0;
      }
      unobserve() {
        this.disconnect();
      }
      takeRecords() {
        return this.pending.splice(0);
      }
    };
  };

  const installFetch = (respond: Responder) => {
    globalThis.fetch = stubFetchFn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);
        if (url.startsWith("/api/review-image")) {
          imageRequests.push({
            url,
            ...(init?.signal === undefined ? {} : { signal: init.signal }),
          });
          return await respond(
            new URL(url, "http://x").searchParams.get("side") ?? ""
          );
        }
        return Response.json(
          { oldContent: null, newContent: null },
          {
            headers: { "content-type": "application/json" },
          }
        );
      }
    );
  };

  const render = async (
    patch: string,
    filePath: string,
    available: boolean
  ) => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      must(root).render(
        <DiffViewer
          patch={patch}
          filePath={filePath}
          status={patch === ADDED ? "added" : "modified"}
          reviewSnapshotId="snap-1"
          imagePreviewAvailable={available}
          diffStyle="unified"
          annotations={[]}
          selectedAnnotationId={null}
          scrollTargetAnnotation={null}
          pendingSelection={null}
          onLineSelection={() => {}}
          onAddAnnotation={() => {}}
          onAddFileComment={() => {}}
          onEditAnnotation={() => {}}
          onSelectAnnotation={() => {}}
          onDeleteAnnotation={() => {}}
        />
      );
      await Bun.sleep(40);
    });
    return host;
  };

  beforeEach(() => {
    imageRequests = [];
    intersect = null;
    resetReviewImageCache();
    installObserver(true);
  });

  afterEach(async () => {
    if (root) {
      await act(() => {
        must(root).unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalObserver;
  });

  test("with the advert, a changed image renders Before and After instead of the notice", async () => {
    installFetch((side) => image(side === "old" ? PNG_A : PNG_B));
    const el = await render(MODIFIED, "assets/logo.png", true);
    expect(el.querySelector("[data-image-diff-preview]")).not.toBeNull();
    expect(el.querySelector("[data-binary-file-notice]")).toBeNull();
    expect(el.querySelectorAll("[data-image-side] img").length).toBe(2);
    expect(
      imageRequests.map((r) =>
        new URL(r.url, "http://x").searchParams.get("snapshot")
      )
    ).toEqual(["snap-1", "snap-1"]);
  });

  test("without the advert nothing is requested and the notice stays", async () => {
    installFetch((side) => image(side === "old" ? PNG_A : PNG_B));
    const el = await render(MODIFIED, "assets/logo.png", false);
    expect(el.querySelector("[data-binary-file-notice]")).not.toBeNull();
    expect(el.querySelector("[data-image-diff-preview]")).toBeNull();
    expect(imageRequests).toHaveLength(0);
  });

  test("an added image requests only its After side", async () => {
    installFetch(() => image(PNG_B));
    const el = await render(ADDED, "assets/new.png", true);
    expect(
      imageRequests.map((r) =>
        new URL(r.url, "http://x").searchParams.get("side")
      )
    ).toEqual(["new"]);
    expect(el.querySelectorAll("[data-image-side]").length).toBe(1);
  });

  test("a file the server cannot show as an image falls back to the plain notice", async () => {
    installFetch(() =>
      Response.json(
        { reason: "not-image", error: "x" },
        {
          status: 415,
          headers: { "content-type": "application/json" },
        }
      )
    );
    const el = await render(MODIFIED, "assets/logo.png", true);
    expect(el.querySelector("[data-binary-file-notice]")).not.toBeNull();
    expect(el.querySelector("[data-image-diff-preview]")).toBeNull();
  });

  test("identical bytes on both sides read as unchanged, in one pane", async () => {
    installFetch(() => image(PNG_A));
    const el = await render(MODIFIED, "assets/logo.png", true);
    expect(el.querySelector("[data-image-unchanged]")).not.toBeNull();
    expect(el.querySelectorAll("[data-image-side]").length).toBe(1);
  });

  test("unmounting mid-fetch aborts the requests", async () => {
    installFetch(async () => await Promise.withResolvers<Response>().promise);
    await render(MODIFIED, "assets/logo.png", true);
    expect(imageRequests).toHaveLength(2);
    await act(() => {
      must(root).unmount();
    });
    root = null;
    expect(imageRequests.every((r) => r.signal?.aborted === true)).toBe(true);
  });

  test("nothing is fetched until the card is near the viewport", async () => {
    installObserver(false);
    installFetch(() => image(PNG_A));
    await render(MODIFIED, "assets/logo.png", true);
    expect(imageRequests).toHaveLength(0);
    await act(async () => {
      must(intersect)();
      await Bun.sleep(20);
    });
    expect(imageRequests).toHaveLength(2);
  });
});
