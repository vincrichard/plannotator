import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import { compress, decompress } from "@plannotator/core/compress";
import { decrypt, encrypt } from "@plannotator/core/crypto";
import { requireRecord } from "@plannotator/core/project";
import React, { useState, act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { ExportModal } from "../components/export-modal";
import { actAndFlush } from "../test-setup/act";
import {
  repeatWhile,
  pollFor,
  requestUrl,
  stubFetch,
  must,
} from "../test-setup/assert";
import { AnnotationType } from "../types";
import type { Annotation, ImageAttachment } from "../types";
import { readSharePayload } from "../utils/share-payload";
import { fromShareable, loadFromPasteId } from "../utils/sharing";
import type { SharePayload } from "../utils/sharing";
import { stringField, hasText } from "../utils/values";
import { useSharing } from "./use-sharing";

const hasDom = typeof document !== "undefined";
let originalFetch: typeof fetch;
let originalUrl: string;
let originalHistoryState: unknown;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  if (!hasDom) {
    return;
  }
  originalFetch = globalThis.fetch;
  originalUrl = window.location.href;
  originalHistoryState = window.history.state;
  window.location.href = "http://localhost/";
  window.history.replaceState({}, "", "/");
});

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
  window.location.href = originalUrl;
  window.history.replaceState(originalHistoryState, "", originalUrl);
});

type SharingResult = ReturnType<typeof useSharing>;

interface SharingControls {
  readonly setMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setAnnotations: React.Dispatch<React.SetStateAction<Annotation[]>>;
  readonly setAttachments: React.Dispatch<
    React.SetStateAction<ImageAttachment[]>
  >;
}

interface HarnessCapture {
  result: SharingResult | null;
  controls: SharingControls | null;
}

interface ModalOptions {
  sharingEnabled?: boolean;
  shortLinksSupported?: boolean;
}

const Harness = ({
  contentRevision,
  onResult,
  onControls,
  modal,
}: {
  contentRevision: number;
  onResult: (result: SharingResult) => void;
  onControls: (controls: SharingControls) => void;
  modal?: ModalOptions | undefined;
}) => {
  const [markdown, setMarkdown] = useState("");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [rawHtml, setRawHtml] = useState("");
  const [shareHtml, setShareHtml] = useState("");
  const [, setRenderAs] = useState<"markdown" | "html">("markdown");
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
    rawHtml || undefined,
    async () => await Promise.resolve(shareHtml || rawHtml),
    setRawHtml,
    setShareHtml,
    setRenderAs,
    contentRevision
  );

  onResult(result);
  onControls({ setMarkdown, setAnnotations, setAttachments });
  return modal ? (
    <ExportModal
      isOpen
      onClose={() => {}}
      shareUrl={result.shareUrl}
      shareUrlSize={result.shareUrlSize}
      shortShareUrl={result.shortShareUrl}
      isGeneratingShortUrl={result.isGeneratingShortUrl}
      shortUrlError={result.shortUrlError}
      onGenerateShortUrl={
        modal.shortLinksSupported === false
          ? undefined
          : result.generateShortUrl
      }
      sharingEnabled={modal.sharingEnabled}
      annotationsOutput=""
      annotationCount={annotations.length}
      markdown={markdown}
    />
  ) : null;
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  await repeatWhile(
    50,
    () => !condition(),
    async () => {
      await act(async () => {
        await delay(0);
      });
    }
  );
  expect(condition()).toBe(true);
};

const waitForSharedPayload = async (
  getShareUrl: () => string | undefined,
  predicate: (payload: SharePayload) => boolean
): Promise<SharePayload> => {
  const lastPayload: { current: SharePayload | null } = { current: null };
  const found = await pollFor(50, async (): Promise<SharePayload | null> => {
    const rawUrl = getShareUrl();
    const hashIndex = hasText(rawUrl) ? rawUrl.indexOf("#") : -1;
    if (hashIndex !== -1 && hasText(rawUrl)) {
      const hash = rawUrl.slice(hashIndex + 1);
      if (hash) {
        try {
          const payload = readSharePayload(await decompress(hash));
          lastPayload.current = payload;
          if (predicate(payload)) {
            return payload;
          }
        } catch {
          // Decompress can fail during mid-update or malformed hash
        }
      }
    }
    await act(async () => {
      await delay(0);
    });
    return null;
  });
  if (found) {
    return found;
  }
  expect(lastPayload.current ? predicate(lastPayload.current) : false).toBe(
    true
  );
  return must(lastPayload.current, "lastPayload");
};

const installIncomingPaste = async (
  payload: SharePayload,
  pasteId: string
): Promise<{
  readonly incomingUrl: string;
  readonly getPasteResponse: Response;
}> => {
  const compressed = await compress(payload);
  const encrypted = await encrypt(compressed);
  window.location.href = `http://localhost/p/${pasteId}#key=${encrypted.key}`;
  return {
    incomingUrl: window.location.href,
    getPasteResponse: Response.json({ data: encrypted.ciphertext }),
  };
};

const mountHarness = async (
  contentRevision: number,
  capture: HarnessCapture,
  modal?: ModalOptions
): Promise<void> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  root = createRoot(el);
  await act(async () => {
    renderHarness(contentRevision, capture, modal);
    await delay(0);
  });
};

const renderHarness = (
  contentRevision: number,
  capture: HarnessCapture,
  modal?: ModalOptions
): void => {
  root?.render(
    <React.StrictMode>
      <Harness
        contentRevision={contentRevision}
        onResult={(result) => {
          capture.result = result;
        }}
        onControls={(controls) => {
          capture.controls = controls;
        }}
        modal={modal}
      />
    </React.StrictMode>
  );
};

const installPasteService = (initial: Record<string, string> = {}) => {
  const pastes = new Map(Object.entries(initial));
  const uploads: string[] = [];
  const rejectedMutations: string[] = [];
  // SAFETY: Only the in-memory paste endpoint is implemented, with real Request/Response bodies.
  globalThis.fetch = stubFetch(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (
      url.origin === "https://paste.example.test" &&
      url.pathname === "/api/paste" &&
      request.method === "POST"
    ) {
      const body = {
        data: stringField(requireRecord(await request.json()), "data"),
      };
      const id = `Local00${uploads.length + 1}`;
      uploads.push(body.data);
      pastes.set(id, body.data);
      return Response.json({ id }, { status: 201 });
    }
    if (request.method !== "GET") {
      rejectedMutations.push(`${request.method} ${request.url}`);
      return Response.json({ error: "Immutable paste" }, { status: 405 });
    }
    const id = /^\/api\/paste\/(?<part1>[A-Za-z0-9]+)$/u.exec(
      url.pathname
    )?.[1];
    const data =
      url.origin === "https://paste.example.test" && hasText(id)
        ? pastes.get(id)
        : undefined;
    return data === undefined
      ? Response.json({ error: "Unknown paste" }, { status: 404 })
      : Response.json({ data });
  });
  return { pastes, uploads, rejectedMutations };
};

const createShortLinkButton = (): HTMLButtonElement | undefined =>
  // Deliberately select the user-facing action, not the surrounding explanatory copy.
  [...(host?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent?.trim() === "Create short link"
  );

const displayedShortUrl = (): string =>
  host?.querySelector<HTMLInputElement>("input[readonly]")?.value ?? "";

describe.if(hasDom)("useSharing short URL lifecycle", () => {
  test("offers an explicit replacement for an edited small incoming encrypted snapshot", async () => {
    const originalPayload: SharePayload = {
      p: "# Shared plan\n\nOriginal document",
      a: [["C", "Original document", "Initial feedback", null]],
    };
    const incoming = await installIncomingPaste(originalPayload, "AbCd1234");
    const { data: originalCiphertext } = {
      data: stringField(
        requireRecord(await incoming.getPasteResponse.json()),
        "data"
      ),
    };
    const service = installPasteService({ AbCd1234: originalCiphertext });
    const capture: HarnessCapture = { result: null, controls: null };
    const modal: ModalOptions = {};
    await mountHarness(0, capture, modal);
    await waitFor(() => capture.result?.isLoadingShared === false);
    await waitForSharedPayload(
      () => capture.result?.shareUrl,
      (payload) => payload.p === originalPayload.p
    );

    expect(displayedShortUrl()).toBe(incoming.incomingUrl);
    expect(service.uploads).toEqual([]);
    const hydratedShareUrl = must(capture.result, "result").shareUrl;
    expect(hydratedShareUrl.length).toBeLessThan(2048);
    await actAndFlush(() => {
      renderHarness(0, capture, modal);
    });
    expect(displayedShortUrl()).toBe(incoming.incomingUrl);
    expect(service.uploads).toEqual([]);

    const editedMarkdown = "# Shared plan\n\nEdited document";
    const expectEditedDocument = (payload: SharePayload): void => {
      expect(payload.p).toBe(editedMarkdown);
      const annotations = fromShareable(payload.a);
      expect(annotations).toHaveLength(1);
      expect(annotations[0]).toMatchObject({
        type: AnnotationType.COMMENT,
        originalText: "Original document",
        text: "Updated feedback",
      });
    };
    await actAndFlush(() => {
      const controls = must(capture.controls, "controls");
      controls.setMarkdown(editedMarkdown);
      controls.setAnnotations((current) =>
        current.map((annotation) => ({
          ...annotation,
          text: "Updated feedback",
        }))
      );
    });
    expect(displayedShortUrl()).toBe("");
    await waitForSharedPayload(
      () => capture.result?.shareUrl,
      (payload) => payload.p === editedMarkdown
    );
    const fullUrl = must(host?.querySelector("textarea"), "textarea").value;
    expect(fullUrl.length).toBeLessThan(2048);
    expectEditedDocument(
      readSharePayload(await decompress(new URL(fullUrl).hash.slice(1)))
    );
    expect(createShortLinkButton()).toBeDefined();
    expect(service.uploads).toEqual([]);

    await actAndFlush(() => {
      renderHarness(0, capture, modal);
    });
    expect(service.uploads).toEqual([]);
    await actAndFlush(() => {
      must(createShortLinkButton(), "create short link button").click();
    });
    await waitFor(() => displayedShortUrl() !== "");
    const newUrl = new URL(displayedShortUrl());
    expect(newUrl.href).not.toBe(incoming.incomingUrl);
    expect(newUrl.pathname).toBe("/p/Local001");
    expect(service.uploads).toHaveLength(1);
    const newCiphertext = must(service.pastes.get("Local001"), "newCiphertext");
    expect(newCiphertext).not.toBe(originalCiphertext);
    const newKey = must(
      new URLSearchParams(newUrl.hash.slice(1)).get("key"),
      "newKey"
    );
    expectEditedDocument(
      readSharePayload(await decompress(await decrypt(newCiphertext, newKey)))
    );

    const originalKey = must(
      new URLSearchParams(new URL(incoming.incomingUrl).hash.slice(1)).get(
        "key"
      ),
      "originalKey"
    );
    expect(
      await loadFromPasteId(
        "AbCd1234",
        "https://paste.example.test",
        originalKey
      )
    ).toEqual(originalPayload);
    expect(service.pastes.get("AbCd1234")).toBe(originalCiphertext);
    expect(service.rejectedMutations).toEqual([]);
    expect(service.uploads).toHaveLength(1);
  });

  test("offers short-link creation for a fresh small plan without uploading until clicked", async () => {
    const service = installPasteService();
    const capture: HarnessCapture = { result: null, controls: null };
    const modal: ModalOptions = {};
    await mountHarness(0, capture, modal);
    await waitFor(
      () =>
        capture.result?.isLoadingShared === false &&
        Boolean(capture.result?.shareUrl)
    );
    const emptyPlanUrl = must(capture.result, "result").shareUrl;
    await actAndFlush(() => {
      must(capture.controls, "controls").setMarkdown("# Fresh small plan");
    });
    await waitFor(
      () =>
        Boolean(capture.result?.shareUrl) &&
        capture.result?.shareUrl !== emptyPlanUrl
    );
    expect(capture.result?.isSharedSession).toBe(false);
    expect(displayedShortUrl()).toBe("");
    const fullUrl = must(host?.querySelector("textarea"), "textarea").value;
    expect(fullUrl.length).toBeLessThan(2048);
    expect(await decompress(new URL(fullUrl).hash.slice(1))).toEqual({
      p: "# Fresh small plan",
      a: [],
    });
    expect(createShortLinkButton()).toBeDefined();
    await actAndFlush(() => {
      renderHarness(0, capture, modal);
    });
    expect(service.uploads).toEqual([]);

    await actAndFlush(() => {
      must(createShortLinkButton(), "create short link button").click();
    });
    await waitFor(() => displayedShortUrl() !== "");
    expect(service.uploads).toHaveLength(1);
    const url = new URL(displayedShortUrl());
    const key = must(
      new URLSearchParams(url.hash.slice(1)).get("key"),
      "short url key"
    );
    expect(
      await loadFromPasteId(
        must(url.pathname.split("/").pop(), "paste id"),
        "https://paste.example.test",
        key
      )
    ).toEqual({ p: "# Fresh small plan", a: [] });
    expect(service.rejectedMutations).toEqual([]);
  });

  test("does not expose creation when sharing is disabled or short links are unsupported", async () => {
    const service = installPasteService();
    const capture: HarnessCapture = { result: null, controls: null };
    await mountHarness(0, capture, { sharingEnabled: false });
    await waitFor(
      () =>
        capture.result?.isLoadingShared === false &&
        Boolean(capture.result?.shareUrl)
    );
    const emptyPlanUrl = must(capture.result, "result").shareUrl;
    await actAndFlush(() => {
      must(capture.controls, "controls").setMarkdown("# Private plan");
    });
    await waitFor(
      () =>
        Boolean(capture.result?.shareUrl) &&
        capture.result?.shareUrl !== emptyPlanUrl
    );
    expect(createShortLinkButton()).toBeUndefined();

    await actAndFlush(() => {
      renderHarness(0, capture, { shortLinksSupported: false });
    });
    // Full URL sharing still works on a surface that has no paste-generation callback.
    const fullUrl = must(host?.querySelector("textarea"), "textarea").value;
    expect(await decompress(new URL(fullUrl).hash.slice(1))).toEqual({
      p: "# Private plan",
      a: [],
    });
    expect(createShortLinkButton()).toBeUndefined();
    expect(service.uploads).toEqual([]);
    expect(service.rejectedMutations).toEqual([]);
  });

  test("preserves an incoming short URL through hydration, then invalidates immutable snapshots after material edits", async () => {
    const payload: SharePayload = {
      p: "# Shared plan\n\nOriginal document",
      a: [["C", "Original document", "Initial feedback", null]],
      g: [["data:image/png;base64,aW5pdGlhbA==", "initial.png"]],
    };
    const incoming = await installIncomingPaste(payload, "AbCd1234");
    let postCount = 0;
    // SAFETY: This boundary fake implements the fetch calls exercised by useSharing and returns real Response values.
    globalThis.fetch = stubFetch(async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/api/paste/AbCd1234")) {
        return await Promise.resolve(incoming.getPasteResponse.clone());
      }
      if (url.endsWith("/api/paste") && init?.method === "POST") {
        postCount += 1;
        return await Promise.resolve(
          Response.json({ id: `Local00${postCount}` }, { status: 201 })
        );
      }
      return await Promise.resolve(
        Response.json({ error: "Unexpected request" }, { status: 500 })
      );
    });

    const capture: HarnessCapture = {
      result: null,
      controls: null,
    };
    await mountHarness(0, capture);
    await waitFor(() => capture.result?.isLoadingShared === false);

    expect(capture.result?.shortShareUrl).toBe(incoming.incomingUrl);
    expect(capture.result?.isSharedSession).toBe(true);
    await waitForSharedPayload(
      () => capture.result?.shareUrl,
      (p) => p.p === payload.p && p.a.length === 1
    );

    await actAndFlush(() => {
      capture.controls?.setAnnotations((current) => [
        ...current,
        {
          id: "teammate-annotation",
          blockId: "block-1",
          startOffset: 0,
          endOffset: 8,
          type: AnnotationType.COMMENT,
          originalText: "Original",
          text: "Teammate feedback",
          createdA: 2,
        },
      ]);
    });
    expect(capture.result?.shortShareUrl).toBe("");
    expect(postCount).toBe(0);

    const annotatedSharePayload = await waitForSharedPayload(
      () => capture.result?.shareUrl,
      (p) => p.a.length === 2
    );
    expect(annotatedSharePayload.a).toHaveLength(2);

    const firstLocalUrlRef: { current: string | null } = { current: null };
    await act(async () => {
      firstLocalUrlRef.current =
        (await capture.result?.generateShortUrl()) ?? null;
    });
    const firstLocalUrl = must(firstLocalUrlRef.current, "firstLocalUrl");
    expect(firstLocalUrl).toContain("/p/Local001#key=");
    expect(capture.result?.shortShareUrl).toBe(firstLocalUrl);

    await act(async () => {
      renderHarness(0, capture);
      await delay(0);
    });
    expect(capture.result?.shortShareUrl).toBe(firstLocalUrl);

    await actAndFlush(() => {
      capture.controls?.setAttachments((current) => [
        ...current,
        {
          path: "data:image/png;base64,bmV3",
          name: "new.png",
        },
      ]);
    });
    expect(capture.result?.shortShareUrl).toBe("");
    expect(postCount).toBe(1);

    await act(async () => {
      await capture.result?.generateShortUrl();
    });
    expect(capture.result?.shortShareUrl).toContain("/p/Local002#key=");

    await actAndFlush(() => {
      capture.controls?.setMarkdown("# Shared plan\n\nEdited document");
    });
    expect(capture.result?.shortShareUrl).toBe("");
    expect(postCount).toBe(2);
  });

  test("clears a failed short-link error only after the represented content changes", async () => {
    let postCount = 0;
    // SAFETY: This boundary fake implements the paste POST exercised by useSharing.
    globalThis.fetch = stubFetch(async (_input, init) => {
      if (init?.method === "POST") {
        postCount += 1;
        if (postCount === 1) {
          return await Promise.resolve(
            Response.json({ id: "LocalSuccess" }, { status: 201 })
          );
        }
        return await Promise.resolve(
          Response.json({ error: "Unavailable" }, { status: 503 })
        );
      }
      return await Promise.resolve(
        Response.json({ error: "Unexpected request" }, { status: 500 })
      );
    });

    const capture: HarnessCapture = {
      result: null,
      controls: null,
    };
    await mountHarness(0, capture);

    await actAndFlush(() => {
      capture.controls?.setMarkdown("# Local plan\n\nOriginal content");
    });
    await waitFor(() => Boolean(capture.result?.shareUrl));

    const initialShortUrlRef: { current: string | null } = { current: null };
    await act(async () => {
      initialShortUrlRef.current =
        (await capture.result?.generateShortUrl()) ?? null;
    });
    const initialShortUrl = must(initialShortUrlRef.current, "initialShortUrl");
    expect(initialShortUrl).toContain("/p/LocalSuccess#key=");
    expect(capture.result?.shortShareUrl).toBe(initialShortUrl);

    await act(async () => {
      expect(await capture.result?.generateShortUrl()).toBeNull();
    });
    expect(postCount).toBe(2);
    expect(capture.result?.shortShareUrl).toBe("");
    expect(capture.result?.shortUrlError).toBe("Short URL service unavailable");

    await act(async () => {
      renderHarness(0, capture);
      await delay(0);
    });
    expect(capture.result?.shortUrlError).toBe("Short URL service unavailable");

    await actAndFlush(() => {
      capture.controls?.setMarkdown("# Local plan\n\nEdited content");
    });
    expect(capture.result?.shortShareUrl).toBe("");
    expect(capture.result?.shortUrlError).toBe("");
    expect(postCount).toBe(2);
  });

  test("invalidates a hydrated HTML short URL when the portable content revision changes", async () => {
    const payload: SharePayload = {
      p: "",
      a: [],
      h: "<!doctype html><html><body><h1>Shared HTML</h1></body></html>",
      r: "html",
    };
    const incoming = await installIncomingPaste(payload, "Html1234");
    // SAFETY: This boundary fake implements the single paste fetch exercised by the hydrated HTML share.
    globalThis.fetch = stubFetch(async (input) => {
      if (requestUrl(input).endsWith("/api/paste/Html1234")) {
        return await Promise.resolve(incoming.getPasteResponse.clone());
      }
      return await Promise.resolve(
        Response.json({ error: "Unexpected request" }, { status: 500 })
      );
    });

    const capture: HarnessCapture = {
      result: null,
      controls: null,
    };
    await mountHarness(0, capture);
    await waitFor(() => capture.result?.isLoadingShared === false);
    expect(capture.result?.shortShareUrl).toBe(incoming.incomingUrl);
    expect(capture.result?.shareUrl).toBe("");

    await act(async () => {
      renderHarness(1, capture);
      await delay(0);
    });
    expect(capture.result?.shortShareUrl).toBe("");
    expect(capture.result?.shareUrl).toBe("");
  });
});
