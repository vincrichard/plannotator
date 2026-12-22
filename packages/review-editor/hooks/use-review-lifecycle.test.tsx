import { afterEach, describe, expect, spyOn, test } from "bun:test";

import {
  setDraftRequestHeaders,
  getDraftTransport,
  stageCodeDraftRecovery,
} from "@plannotator/ui/hooks/use-annotation-draft";
import { useComposerDraftState } from "@plannotator/ui/hooks/use-composer-draft-state";
import { restoreComposerDrafts } from "@plannotator/ui/utils/composer-drafts";
import {
  adoptServerSession,
  __resetServerSessionForTests,
} from "@plannotator/ui/utils/server-session";
import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  asyncStub,
  requestUrl,
  requestObject,
  expectText,
  expectRecord,
  must,
  act,
} from "../testing/helpers";
import { useAnnotationToolbar } from "./use-annotation-toolbar";
import { useReviewDiscussionState } from "./use-review-discussions";
import { useReviewLifecycle } from "./use-review-lifecycle";

let root: Root | undefined;
let host: HTMLElement;
let lifecycle: ReturnType<typeof useReviewLifecycle>;
let discussion: ReturnType<typeof useReviewDiscussionState>;
let field: ReturnType<typeof useComposerDraftState<string>>;
let toolbar: ReturnType<typeof useAnnotationToolbar>;
const originalFetch = globalThis.fetch;
const range = { start: 1, end: 1, side: "additions" as const };
const noop = () => {};
const Composer = () => {
  const currentToolbar = useAnnotationToolbar({
    filePath: "a.ts",
    patch: "@@ -1 +1 @@\n-a\n+b",
    isFocused: true,
    onLineSelection: noop,
    onAddAnnotation: noop,
    onEditAnnotation: noop,
  });
  useLayoutEffect(() => {
    toolbar = currentToolbar;
  });
  return null;
};
const Harness = () => {
  const currentField = useComposerDraftState("general-note-test", "");
  useLayoutEffect(() => {
    field = currentField;
  });
  const currentLifecycle = useReviewLifecycle();
  useLayoutEffect(() => {
    lifecycle = currentLifecycle;
  });
  const currentDiscussion = useReviewDiscussionState(
    "snapshot",
    currentLifecycle.ready ? currentLifecycle.review?.id : undefined
  );
  useLayoutEffect(() => {
    discussion = currentDiscussion;
  });
  return currentLifecycle.ready ? <Composer /> : null;
};
const mount = async (nonce: string, id = "logical-review") => {
  adoptServerSession(nonce);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    must(root).render(<Harness />);
  });
  await act(async () => {
    await lifecycle.load({ id, frozen: true });
  });
};
const unmount = async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = undefined;
  host?.remove();
};
const settle = async () => {
  await act(async () => {
    await Bun.sleep(320);
  });
};
afterEach(async () => {
  await unmount();
  globalThis.fetch = originalFetch;
  restoreComposerDrafts({});
  sessionStorage.clear();
  localStorage.clear();
  __resetServerSessionForTests();
  setDraftRequestHeaders();
});

describe.if(typeof document !== "undefined")("durable review UI", () => {
  test("unfinished composer and discussion retries survive restart with a fresh transport nonce, then clear after submission", async () => {
    let saved: Record<string, unknown> = {};
    let revision = 0;
    const accepted = new Set<string>();
    const writes: string[] = [];
    let loseResponse = true;
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request, options?: RequestInit) => {
        const url = requestUrl(input);
        const body =
          options?.body === undefined ? {} : requestObject(options.body);
        if (url.endsWith("/drafts")) {
          if (options?.method === "PUT") {
            expect(body.revision).toBe(revision);
            revision += 1;
            saved = structuredClone(expectRecord(body.drafts));
            writes.push(expectText(body.serverSession));
          }
          return Response.json({ drafts: saved, revision });
        }
        if (url.endsWith("/messages")) {
          accepted.add(expectText(body.id));
          if (loseResponse) {
            loseResponse = false;
            throw new Error("Lost acceptance response");
          }
          return Response.json({ ok: true });
        }
        return Response.json({ supported: true, available: true, threads: [] });
      }),
      { preconnect: originalFetch.preconnect }
    );
    await mount("before-suspension");
    await act(() => {
      toolbar.openLineAnnotation(range);
    });
    await act(() => {
      field[1]("Unfinished general note");
      toolbar.setCommentText("Unfinished comment");
      toolbar.setSuggestedCode("replacement");
      discussion.setDraft("thread", "Unfinished question");
    });
    const editing = {
      id: "saved-comment",
      type: "comment" as const,
      text: "Original comment",
      createdAt: 1,
      filePath: "a.ts",
      lineStart: 2,
      lineEnd: 2,
      side: "new" as const,
    };
    await act(() => {
      toolbar.startEdit(editing);
    });
    await act(() => {
      toolbar.setCommentText("Unfinished edit");
    });
    await act(async () => {
      try {
        await discussion.send("thread", "Unfinished question");
      } catch {
        /* Rejection is expected in this recovery scenario. */
      }
    });
    await settle();
    await unmount();
    // A reopened tab has neither the old module Maps nor sessionStorage.
    restoreComposerDrafts({});
    sessionStorage.clear();
    localStorage.clear();
    await mount("after-resume");
    expect(discussion.drafts.thread).toBe("Unfinished question");
    expect(field[0]).toBe("Unfinished general note");
    await act(() => {
      toolbar.openLineAnnotation(range);
    });
    expect(toolbar.commentText).toBe("Unfinished comment");
    expect(toolbar.suggestedCode).toBe("replacement");
    await act(() => {
      toolbar.startEdit(editing);
    });
    expect(toolbar.commentText).toBe("Unfinished edit");
    await act(() => {
      toolbar.handleSubmitAnnotation();
    });
    await act(() => {
      toolbar.openLineAnnotation(range);
    });
    await act(async () => {
      await discussion.send("thread", discussion.drafts.thread ?? "");
      toolbar.handleSubmitAnnotation();
      discussion.setDraft("thread", "");
    });
    expect(accepted.size).toBe(1);
    await settle();
    expect(writes).toContain("after-resume");
    await unmount();
    restoreComposerDrafts({});
    sessionStorage.clear();
    localStorage.clear();
    await mount("third-transport");
    await act(() => {
      toolbar.openLineAnnotation(range);
    });
    expect(toolbar.commentText).toBe("");
    expect(discussion.drafts.thread).toBe("");
  });

  test("polls and synthetic input cannot prolong the review; trusted input is throttled and refresh is explicit", async () => {
    const requests: string[] = [];
    const add = spyOn(window, "addEventListener");
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request) => {
        requests.push(requestUrl(input));
        return Response.json(
          requestUrl(input).endsWith("/drafts")
            ? { drafts: {}, revision: 0 }
            : { supported: true, available: true, threads: [] }
        );
      }),
      { preconnect: originalFetch.preconnect }
    );
    try {
      await mount("transport");
      const [, listener] = must(
        add.mock.calls.find((call) => call[0] === "wheel")
      );
      if (typeof listener !== "function") {
        throw new TypeError("Missing wheel listener");
      }
      const activity = (trusted: boolean) => {
        const event = new Event("wheel");
        Object.defineProperty(event, "isTrusted", { value: trusted });
        listener.call(window, event);
      };
      activity(false);
      window.dispatchEvent(new Event("scroll"));
      expect(requests.filter((url) => url.endsWith("/activity"))).toHaveLength(
        0
      );
      activity(true);
      activity(true);
      expect(requests.filter((url) => url.endsWith("/activity"))).toHaveLength(
        1
      );
      expect(lifecycle.review?.frozen).toBe(true);
      expect(requests.some((url) => url.endsWith("/refresh"))).toBe(false);
      let updated = false;
      await act(async () => {
        await lifecycle.refresh(
          asyncStub(() => {
            updated = true;
            return true;
          })
        );
      });
      expect(updated).toBe(true);
      expect(lifecycle.review?.frozen).toBe(false);
    } finally {
      add.mockRestore();
    }
  });
  test("failed draft save blocks refresh and keeps the browser backup for retry", async () => {
    const requests: string[] = [];
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request, options?: RequestInit) => {
        const url = requestUrl(input);
        requests.push(url);
        if (url.endsWith("/drafts")) {
          return options?.method === "PUT"
            ? new Response("offline", { status: 503 })
            : Response.json({ drafts: {}, revision: 0 });
        }
        return Response.json({ supported: true, available: true, threads: [] });
      }),
      { preconnect: originalFetch.preconnect }
    );
    await mount("transport");
    await act(() => {
      field[1]("Do not lose this");
    });
    await act(async () => {
      await lifecycle.refresh(
        asyncStub(() => {
          throw new Error("Must not refresh");
        })
      );
    });
    expect(requests.some((url) => url.endsWith("/refresh"))).toBe(false);
    expect(lifecycle.review?.frozen).toBe(true);
    expect(lifecycle.error).toBeTruthy();
    expect(localStorage.getItem("review-composers:logical-review")).toContain(
      "Do not lose this"
    );
  });

  test("browser recovery preserves other-device edits and asks before replacing a conflicting field", async () => {
    const before = {
      fields: [
        ["general-note-test", "Original"],
        ["other-note", "Old other note"],
      ],
    };
    const local = {
      fields: [
        ["general-note-test", "Browser edit"],
        ["other-note", "Old other note"],
      ],
    };
    const remote = {
      fields: [
        ["general-note-test", "Device edit"],
        ["other-note", "New other note"],
      ],
    };
    localStorage.setItem(
      "review-composers:logical-review",
      JSON.stringify({ base: before, drafts: local })
    );
    let saved: Record<string, unknown> | undefined;
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request, options?: RequestInit) => {
        if (requestUrl(input).endsWith("/drafts")) {
          if (options?.method === "PUT") {
            const body = requestObject(options.body);
            expect(body.revision).toBe(7);
            saved = expectRecord(body.drafts);
            return Response.json({ revision: 8 });
          }
          return Response.json({ drafts: remote, revision: 7 });
        }
        return Response.json({ supported: true, available: true, threads: [] });
      }),
      { preconnect: originalFetch.preconnect }
    );
    await mount("new-transport");
    expect(lifecycle.ready).toBe(false);
    expect(lifecycle.recovery).toBeTruthy();
    expect(saved).toBeUndefined();
    await act(() => {
      lifecycle.recover(true);
    });
    expect(field[0]).toBe("Browser edit");
    await settle();
    expect(saved?.fields).toEqual([
      ["general-note-test", "Browser edit"],
      ["other-note", "New other note"],
    ]);
  });

  test("annotation draft writes and deletes carry the resumed nonce", async () => {
    const headers: (HeadersInit | undefined)[] = [];
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request, options?: RequestInit) => {
        if (requestUrl(input).startsWith("/api/draft") && options) {
          headers.push(options.headers);
        }
        return Response.json(
          requestUrl(input).endsWith("/drafts")
            ? { drafts: {}, revision: 0 }
            : { supported: true, available: true, threads: [] }
        );
      }),
      { preconnect: originalFetch.preconnect }
    );
    await mount("resumed-nonce");
    await getDraftTransport().save(
      { codeAnnotations: [], draftGeneration: 1 },
      { keepalive: false }
    );
    await getDraftTransport().remove(2, { keepalive: false });
    expect(
      headers.map((value) => new Headers(value).get("X-Plannotator-Session"))
    ).toEqual(["resumed-nonce", "resumed-nonce"]);
  });

  test("refresh waits for a pending save and for edits typed while that save is in flight", async () => {
    const { promise: gate, resolve: resolvegate } =
      Promise.withResolvers<undefined>();
    const release: () => void = resolvegate;
    const order: string[] = [];
    let writes = 0;
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, options?: RequestInit) => {
        const url = requestUrl(input);
        if (url.endsWith("/drafts")) {
          if (!options) {
            return Response.json({ drafts: {}, revision: 0 });
          }
          const body = requestObject(options.body);
          const { fields } = expectRecord(body.drafts);
          if (!Array.isArray(fields)) {
            throw new TypeError("Expected draft fields");
          }
          const pair: unknown = fields.find(
            (entry: unknown) =>
              Array.isArray(entry) && entry[0] === "general-note-test"
          );
          if (!Array.isArray(pair)) {
            throw new TypeError("Expected general note");
          }
          const text = expectText(pair[1]);
          order.push(text);
          writes += 1;
          if (writes === 1) {
            await gate;
          }
          return Response.json({ revision: writes });
        }
        if (url.endsWith("/refresh")) {
          order.push("refresh");
        }
        return Response.json({ supported: true, available: true, threads: [] });
      },
      { preconnect: originalFetch.preconnect }
    );
    await mount("transport");
    await act(() => {
      field[1]("first edit");
    });
    await settle();
    await act(() => {
      field[1]("later edit");
    });
    let refreshing: Promise<void>;
    await act(() => {
      refreshing = lifecycle.refresh(
        asyncStub(() => {
          order.push("update");
          return true;
        })
      );
    });
    expect(order).toEqual(["first edit"]);
    await act(async () => {
      release();
      await refreshing;
    });
    expect(order).toEqual(["first edit", "later edit", "refresh", "update"]);
  });

  test("a comment staged before autosave survives a rejected old-session write and merges other-device comments on resume", async () => {
    let resumed = false;
    const original = { id: "original", text: "Before" };
    globalThis.fetch = Object.assign(
      asyncStub((input: string | URL | Request, options?: RequestInit) => {
        const url = requestUrl(input);
        if (url.endsWith("/drafts")) {
          return options
            ? new Response("suspended", { status: 409 })
            : Response.json({ drafts: {}, revision: 0 });
        }
        if (url === "/api/draft") {
          if (options?.method === "POST") {
            return Response.json({ code: "session_mismatch" }, { status: 409 });
          }
          return Response.json({
            codeAnnotations: resumed
              ? [
                  { id: "original", text: "Other device edit" },
                  { id: "other", text: "Other device comment" },
                ]
              : [original],
            draftGeneration: 2,
          });
        }
        return Response.json({ supported: true, available: true, threads: [] });
      }),
      { preconnect: originalFetch.preconnect }
    );
    await mount("old-session");
    await getDraftTransport().load();
    const pending = {
      codeAnnotations: [original, { id: "added", text: "Just added" }],
      draftGeneration: 3,
    };
    await act(() => {
      stageCodeDraftRecovery(pending);
    });
    await act(() => {
      expect(
        getDraftTransport().save(pending, { keepalive: false })
      ).rejects.toThrow("session changed");
    });
    await unmount();
    restoreComposerDrafts({});
    sessionStorage.clear();
    __resetServerSessionForTests();
    resumed = true;
    await mount("new-session");
    const restored = await getDraftTransport().load();
    expect(restored.data).toMatchObject({
      codeAnnotations: [
        { id: "original", text: "Other device edit" },
        { id: "other", text: "Other device comment" },
        { id: "added", text: "Just added" },
      ],
    });
  });
});
