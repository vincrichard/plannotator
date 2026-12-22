import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { CodeAnnotation } from "@plannotator/ui/types";
import {
  adoptServerSession,
  __resetServerSessionForTests,
} from "@plannotator/ui/utils/server-session";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type {
  ReviewDiscussion,
  ReviewDiscussionComment,
} from "../../core/review-discussions";
import { QuestionBadge } from "../components/file-row-bits";
import { must } from "../testing/helpers";
import {
  ReviewDiscussionsProvider,
  useReviewDiscussionState,
  useDiscussionCommentRecovery,
  mergeDiscussionComments,
} from "./use-review-discussions";

let root: Root | undefined;
let host: HTMLElement | undefined;
let originalFetch: typeof fetch;
let discussions: ReturnType<typeof useReviewDiscussionState>;
const anchor = {
  filePath: "unchanged.ts",
  lineStart: 12,
  lineEnd: 14,
  side: "old" as const,
};
const Harness = ({ snapshot }: { snapshot: string }) => {
  discussions = useReviewDiscussionState(snapshot);
  return (
    <ReviewDiscussionsProvider
      value={{ ...discussions, conversionReady: true }}
    >
      <div data-file="unchanged.ts">
        <QuestionBadge filePath="unchanged.ts" />
      </div>
      <div data-file="other.ts">
        <QuestionBadge filePath="other.ts" />
      </div>
    </ReviewDiscussionsProvider>
  );
};
async function render(
  handler: (url: string, options?: RequestInit) => Promise<Response>
) {
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (url: string | URL | Request, options?: RequestInit) =>
      handler(String(url), options),
    { preconnect: originalFetch.preconnect }
  );
  adoptServerSession("discussion-test");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<Harness snapshot="snapshot-one" />);
  });
}
afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = undefined;
  host?.remove();
  host = undefined;
  if (originalFetch) {
    globalThis.fetch = originalFetch;
  }
  if (typeof sessionStorage !== "undefined") {
    sessionStorage.clear();
  }
  __resetServerSessionForTests();
});
describe.if(typeof document !== "undefined")("review discussions", () => {
  test("accepted follow-ups collapse while failed sends keep the thread and draft open", async () => {
    let fail = true;
    await render(async (_url, options) =>
      options && fail
        ? Response.json({ error: "Try again" }, { status: 503 })
        : Response.json({ supported: true, available: true, threads: [] })
    );
    await act(async () => {
      discussions.setThreadExpanded("one", true);
      discussions.setDraft("one", "Keep this question");
    });
    await act(async () => {
      await expect(
        discussions.send("one", "Keep this question")
      ).rejects.toThrow("Try again");
    });
    expect(discussions.expandedThreads.one).toBe(true);
    expect(discussions.drafts.one).toBe("Keep this question");
    fail = false;
    await act(async () => {
      await discussions.send("one", "Keep this question");
    });
    expect(discussions.expandedThreads.one).toBe(false);
    await act(async () => {
      discussions.setThreadExpanded("one", true);
    });
    expect(discussions.expandedThreads.one).toBe(true);
  });
  test("conversion recovery waits for draft resolution, preserves edits and does not resurrect deleted comments", async () => {
    const annotation: ReviewDiscussionComment = {
      ...anchor,
      id: "discussion-one",
      type: "comment",
      text: "Change it",
      createdAt: 1,
    };
    const thread: ReviewDiscussion = {
      id: "one",
      snapshotId: "snapshot-one",
      anchor,
      messages: [],
      status: "converted",
      createdAt: 1,
      updatedAt: 2,
      annotation,
    };
    const edited = {
      ...annotation,
      id: "discussion-edited",
      text: "Reviewer edited this request",
    };
    const annotations: { current: CodeAnnotation[] } = { current: [edited] };
    const threads: ReviewDiscussion[] = [
      thread,
      {
        ...thread,
        id: "edited",
        annotation: { ...edited, text: "Older request" },
      },
      {
        ...thread,
        id: "saved",
        conversionSaved: true,
        annotation: { ...annotation, id: "already-saved" },
      },
    ];
    const addAnnotations = (recovered: CodeAnnotation[]) => {
      annotations.current = [...annotations.current, ...recovered];
    };
    const Recovery = ({
      ready,
      threads,
    }: {
      ready: boolean;
      threads: ReviewDiscussion[];
    }) => {
      useDiscussionCommentRecovery({
        ready,
        threads,
        annotations,
        addAnnotations,
      });
      return null;
    };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<Recovery ready={false} threads={threads} />);
    });
    expect(annotations.current).toEqual([edited]);
    await act(async () => {
      root!.render(<Recovery ready threads={threads} />);
    });
    expect(annotations.current).toEqual([edited, annotation]);
    await act(async () => {
      root!.render(<Recovery ready threads={structuredClone(threads)} />);
    });
    expect(annotations.current).toEqual([edited, annotation]);
    annotations.current = [];
    await act(async () => {
      root!.render(<Recovery ready threads={structuredClone(threads)} />);
    });
    expect(annotations.current).toEqual([]);
  });

  test("keeps questions separate, binds inline markers to their snapshot and original side, persists drafts", async () => {
    const thread: ReviewDiscussion = {
      id: "one",
      snapshotId: "snapshot-one",
      anchor,
      messages: [{ id: "q", role: "user", text: "Why?", createdAt: 1 }],
      status: "answered",
      createdAt: 1,
      updatedAt: 2,
    };
    await render(async () =>
      Response.json({
        supported: true,
        available: true,
        threads: [
          thread,
          { ...thread, id: "other-snapshot", snapshotId: "snapshot-two" },
          { ...thread, id: "converted", status: "converted" },
          { ...thread, id: "resolved", status: "resolved" },
        ],
      })
    );
    expect(discussions.markers).toHaveLength(1);
    expect(discussions.markers[0]).toMatchObject({
      ...anchor,
      id: "discussion-marker-one",
    });
    await act(async () => {
      discussions.setDraft("one", "Unsent follow-up");
    });
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host!);
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    expect(discussions.drafts.one).toBe("Unsent follow-up");
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-two" />);
    });
    expect(discussions.markers[0]?.id).toBe("discussion-marker-other-snapshot");
  });

  test("file question badges count unresolved threads, not messages, and follow resolution and snapshot changes", async () => {
    const thread: ReviewDiscussion = {
      id: "one",
      snapshotId: "snapshot-one",
      anchor,
      messages: [
        { id: "q", role: "user", text: "Why?", createdAt: 1 },
        { id: "answer", role: "assistant", text: "Because…", createdAt: 2 },
        { id: "follow-up", role: "user", text: "And?", createdAt: 3 },
      ],
      status: "answered",
      createdAt: 1,
      updatedAt: 3,
    };
    let threads: ReviewDiscussion[] = [
      thread,
      { ...thread, id: "running", status: "answering" },
      {
        ...thread,
        id: "failed",
        status: "error",
        anchor: { ...anchor, filePath: "other.ts" },
      },
      { ...thread, id: "old", snapshotId: "snapshot-two" },
      { ...thread, id: "resolved", status: "resolved" },
      { ...thread, id: "converted", status: "converted" },
    ];
    await render(async (_url, options) => {
      if (options) {
        threads = threads.map((t) =>
          _url.endsWith(`/${t.id}`)
            ? {
                ...t,
                status:
                  JSON.parse(String(options.body)).action === "resolve"
                    ? "resolved"
                    : "converted",
              }
            : t
        );
      }
      return Response.json({ supported: true, available: true, threads });
    });
    expect(
      host!.querySelector(
        '[data-file="unchanged.ts"] [aria-label^="2 unresolved questions:"]'
      )
    ).not.toBeNull();
    expect(
      host!.querySelector(
        '[data-file="other.ts"] [aria-label^="1 unresolved question:"]'
      )
    ).not.toBeNull();
    expect(
      host!
        .querySelector('[data-file="unchanged.ts"] span[aria-label]')!
        .classList.contains("text-orange-600")
    ).toBe(true);
    expect(
      host!
        .querySelector('[data-file="unchanged.ts"] span[aria-label]')!
        .getAttribute("title")
    ).toContain("1 answered, 1 answering");
    await act(async () => {
      await discussions.update("one", "resolve");
    });
    expect(
      host!
        .querySelector('[data-file="unchanged.ts"] span[aria-label]')!
        .classList.contains("text-muted-foreground")
    ).toBe(true);
    expect(
      host!.querySelector(
        '[data-file="unchanged.ts"] [aria-label^="1 unresolved question:"]'
      )
    ).not.toBeNull();
    await act(async () => {
      await discussions.update("running", "convert", "Change it");
    });
    expect(host!.querySelector('[data-file="unchanged.ts"]')!.textContent).toBe(
      ""
    );
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-two" />);
    });
    expect(
      host!.querySelector(
        '[data-file="unchanged.ts"] [aria-label^="1 unresolved question:"]'
      )
    ).not.toBeNull();
    expect(host!.querySelector('[data-file="other.ts"]')!.textContent).toBe("");
  });

  test("plain-text ended responses retain unsent questions and follow-ups across remounts", async () => {
    let ended = false;
    await render(async (_url, options) => {
      if (options || ended) {
        ended = true;
        return new Response("Review has ended", { status: 410 });
      }
      return Response.json({ supported: true, available: true, threads: [] });
    });
    await act(async () => {
      discussions.setDraft("existing-thread", "Unsent follow-up");
    });
    await act(async () => {
      expect(await discussions.create(anchor, "Unsent initial question")).toBe(
        false
      );
    });
    expect(discussions.ended).toBe(true);
    expect(discussions.error).toContain("This review has ended");
    expect(Object.values(discussions.failedQuestions)[0]).toMatchObject({
      anchor,
      text: "Unsent initial question",
    });
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host!);
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    expect(discussions.drafts["existing-thread"]).toBe("Unsent follow-up");
    expect(Object.values(discussions.failedQuestions)[0]?.text).toBe(
      "Unsent initial question"
    );
  });

  test("a network interruption preserves the question without declaring the review ended", async () => {
    await render(async (_url, options) => {
      if (options) {
        throw new TypeError("Failed to fetch");
      }
      return Response.json({ supported: true, available: true, threads: [] });
    });
    await act(async () => {
      expect(await discussions.create(anchor, "Keep this question")).toBe(
        false
      );
    });
    expect(discussions.ended).toBe(false);
    expect(discussions.connectionError).toContain("Cannot reach this review");
    expect(Object.values(discussions.failedQuestions)[0]?.text).toBe(
      "Keep this question"
    );
  });

  test("reloading after a lost response does not repeat accepted follow-up work", async () => {
    const bodies: Record<string, unknown>[] = [];
    const accepted = new Set<unknown>();
    let fail = true;
    await render(async (_url, options) => {
      if (!options) {
        return Response.json({ supported: true, available: true, threads: [] });
      }
      const body = JSON.parse(String(options.body));
      bodies.push(body);
      // The server deduplicates by message ID before starting another answer.
      accepted.add(body.id);
      if (fail) {
        fail = false;
        throw new Error("Connection lost after acceptance");
      }
      return Response.json({ ok: true });
    });
    await act(async () => {
      discussions.setDraft("thread", "Follow up");
    });
    await act(async () => {
      try {
        await discussions.send("thread", "Follow up");
      } catch {}
    });
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host!);
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    await act(async () => {
      await discussions.send("thread", must(discussions.drafts.thread));
    });
    expect(accepted.size).toBe(1);
    expect(bodies[0]?.id).toBe(bodies[1]?.id);
    expect(bodies[1]?.serverSession).toBe("discussion-test");
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host!);
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    await act(async () => {
      await discussions.send("thread", "Follow up");
    });
    expect(accepted.size).toBe(2);
    expect(bodies[2]?.id).not.toBe(bodies[1]?.id);
  });

  test("edited retries get their own identity and remain scoped to the review session", async () => {
    const bodies: { id: string; text: string }[] = [];
    await render(async (_url, options) => {
      if (!options) {
        return Response.json({ supported: true, available: true, threads: [] });
      }
      bodies.push(JSON.parse(String(options.body)));
      throw new Error("Response lost");
    });
    const send = async (text: string) => {
      await act(async () => {
        try {
          await discussions.send("thread", text);
        } catch {}
      });
    };
    await send("First question");
    await send("Edited question");
    expect(bodies[0]?.id).not.toBe(bodies[1]?.id);
    adoptServerSession("different-review");
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-two" />);
    });
    await send("Edited question");
    expect(bodies[2]?.id).not.toBe(bodies[1]?.id);
    adoptServerSession("discussion-test");
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    await send("Edited question");
    expect(bodies[3]?.id).toBe(bodies[1]?.id);
  });

  test("retries keep their in-memory identity when browser storage is unavailable", async () => {
    const bodies: { id: string }[] = [];
    const read = spyOn(sessionStorage, "getItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    const write = spyOn(sessionStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    try {
      await render(async (_url, options) => {
        if (!options) {
          return Response.json({
            supported: true,
            available: true,
            threads: [],
          });
        }
        bodies.push(JSON.parse(String(options.body)));
        if (bodies.length === 1) {
          throw new Error("Response lost");
        }
        return Response.json({ ok: true });
      });
      await act(async () => {
        try {
          await discussions.send("thread", "Follow up");
        } catch {}
      });
      await act(async () => {
        await discussions.send("thread", "Follow up");
      });
      expect(bodies[0]?.id).toBe(bodies[1]?.id);
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  test("a late acknowledgement does not discard a newer failed follow-up identity", async () => {
    const bodies: { id: string; text: string }[] = [];
    let acknowledge!: () => void;
    const response = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    await render(async (_url, options) => {
      if (!options) {
        return Response.json({ supported: true, available: true, threads: [] });
      }
      bodies.push(JSON.parse(String(options.body)));
      if (bodies.length === 1) {
        await response;
      } else if (bodies.length === 2) {
        throw new Error("Response lost");
      }
      return Response.json({ ok: true });
    });
    let first!: Promise<void>;
    await act(async () => {
      first = discussions.send("thread", "First question");
    });
    await act(async () => {
      try {
        await discussions.send("thread", "Edited question");
      } catch {}
    });
    await act(async () => {
      acknowledge();
      await first;
    });
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host!);
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    await act(async () => {
      await discussions.send("thread", "Edited question");
    });
    expect(bodies[2]?.id).toBe(bodies[1]?.id);
    expect(bodies[2]?.id).not.toBe(bodies[0]?.id);
  });

  test("retrying a guided question after a lost response preserves its identity and context", async () => {
    const bodies: Record<string, unknown>[] = [];
    await render(async (_url, options) => {
      if (!options) {
        return Response.json({ supported: true, available: true, threads: [] });
      }
      bodies.push(JSON.parse(String(options.body)));
      if (bodies.length === 1) {
        throw new Error("Response lost");
      }
      return Response.json({ ok: true });
    });
    await act(async () => {
      expect(
        await discussions.create(
          anchor,
          "Question",
          "12 - | -old",
          "Section: Shutdown"
        )
      ).toBe(false);
    });
    const pending = must(Object.values(discussions.failedQuestions)[0]);
    await act(async () => {
      expect(
        await discussions.create(
          pending.anchor,
          pending.text,
          pending.codeContext,
          pending.guideContext,
          pending
        )
      ).toBe(true);
    });
    expect(bodies[1]?.id).toBe(bodies[0]?.id);
    expect(bodies[1]?.guideContext).toBe("Section: Shutdown");
    expect(bodies[1]?.codeContext).toBe("12 - | -old");
    expect(discussions.expandedThreads[String(bodies[0]?.id)]).toBe(false);
    expect(Object.keys(discussions.failedQuestions)).toHaveLength(0);
  });

  test("poll recovery clears a connection notice but preserves a failed question error", async () => {
    let online = false;
    let poll: () => void = () => {};
    await render(async (_url, options) => {
      if (options) {
        throw new Error("Lost send response");
      }
      poll();
      if (!online) {
        throw new Error("Connection lost");
      }
      return Response.json({ supported: true, available: true, threads: [] });
    });
    expect(discussions.disconnected).toBe(true);
    expect(discussions.error).toBeTruthy();
    online = true;
    await act(async () => {
      await new Promise<void>((resolve) => {
        poll = resolve;
      });
    });
    expect(discussions.disconnected).toBe(false);
    expect(discussions.error).toBeUndefined();
    await act(async () => {
      expect(await discussions.create(anchor, "Retry this question")).toBe(
        false
      );
    });
    const { error } = discussions;
    expect(error).toBeTruthy();
    await act(async () => {
      await new Promise<void>((resolve) => {
        poll = resolve;
      });
    });
    expect(discussions.disconnected).toBe(false);
    expect(discussions.error).toBe(error);
    expect(
      Object.values(discussions.failedQuestions).map(
        (question) => question.text
      )
    ).toEqual(["Retry this question"]);
  });

  test("a later successful question does not discard a different failed question", async () => {
    await render(async (_url, options) => {
      if (!options) {
        return Response.json({ supported: true, available: true, threads: [] });
      }
      const body = JSON.parse(String(options.body));
      return body.text === "First question"
        ? Response.json({ error: "Try again" }, { status: 503 })
        : Response.json({ ok: true });
    });
    await act(async () => {
      await discussions.create(anchor, "First question");
    });
    await act(async () => {
      await discussions.create(anchor, "Second question");
    });
    expect(
      Object.values(discussions.failedQuestions).map(
        (question) => question.text
      )
    ).toEqual(["First question"]);
  });

  test("successful creation remains successful if the snapshot refresh fails", async () => {
    let posted = false;
    await render(async (_url, options) => {
      if (options) {
        posted = true;
        return Response.json({ ok: true });
      }
      if (posted) {
        throw new Error("Temporary polling outage");
      }
      return Response.json({ supported: true, available: true, threads: [] });
    });
    await act(async () => {
      expect(await discussions.create(anchor, "Question")).toBe(true);
    });
    expect(Object.keys(discussions.failedQuestions)).toHaveLength(0);
    const id = must(Object.keys(discussions.expandedThreads)[0]);
    expect(discussions.expandedThreads[id]).toBe(false);
    await act(async () => {
      discussions.setThreadExpanded(id, false);
    });
    await act(async () => {
      root!.render(<Harness snapshot="snapshot-one" />);
    });
    expect(discussions.expandedThreads[id]).toBe(false);
  });
});

test("restoring an older draft retains an already-converted edited request without duplicating it", () => {
  const annotation = {
    ...anchor,
    id: "discussion-one",
    type: "comment" as const,
    text: "Final instruction",
    createdAt: 1,
  };
  const thread: ReviewDiscussion = {
    id: "one",
    snapshotId: "snapshot-one",
    anchor,
    messages: [],
    status: "converted",
    createdAt: 1,
    updatedAt: 2,
    annotation,
  };
  const ordinary = { ...annotation, id: "ordinary", text: "Existing feedback" };
  const edited = { ...annotation, text: "Edited instruction" };
  expect(
    mergeDiscussionComments([ordinary, annotation], [edited], [thread])
  ).toEqual([ordinary, edited]);
});
