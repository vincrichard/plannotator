import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import type { ReviewDiscussion } from "../../core/review-discussions";
import {
  ReviewDiscussionsProvider,
  useReviewDiscussionState,
} from "../hooks/use-review-discussions";
import {
  repeatWhile,
  asyncStub,
  requestObject,
  must,
  act,
} from "../testing/helpers";
import { DiscussionResponse } from "./discussion-response";
import { ReviewDiscussionThread } from "./review-discussion-thread";

const thread: ReviewDiscussion = {
  id: "question-one",
  snapshotId: "snapshot",
  anchor: { filePath: "example.ts", lineStart: 4, lineEnd: 4, side: "old" },
  messages: [
    {
      id: "message-one",
      role: "user",
      text: "Use the earlier guard",
      createdAt: 1,
    },
  ],
  status: "answered",
  createdAt: 1,
  updatedAt: 2,
};
let root: Root | undefined;
let host: HTMLElement | undefined;
let originalFetch: typeof fetch | undefined;
const Harness = ({
  ready,
  currentThread,
}: {
  ready: boolean;
  currentThread?: ReviewDiscussion;
}) => {
  const discussions = useReviewDiscussionState("snapshot");
  return (
    <ReviewDiscussionsProvider
      value={{
        ...discussions,
        conversionReady: ready,
        conversionUnavailableReason: "Restore saved comments first",
      }}
    >
      <ReviewDiscussionThread
        thread={currentThread ?? discussions.threads[0] ?? thread}
      />
    </ReviewDiscussionsProvider>
  );
};
afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = undefined;
  host?.remove();
  host = undefined;
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
  }
});
describe.if(typeof document !== "undefined")("discussion conversion", () => {
  test("responses render headings, tables, blockquotes and reference links", async () => {
    const response =
      "# Result\n\n| Change | Status |\n| --- | --- |\n| **Guard** | Kept |\n\n> Retain failures.\n\nSee [details][ref].\n\n[ref]: https://example.com/details";
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(() => {
      must(root).render(<DiscussionResponse text={response} />);
    });
    expect(host.querySelector("h1")?.textContent).toBe("Result");
    expect(host.querySelectorAll("th")).toHaveLength(2);
    expect(host.querySelector("td strong")?.textContent).toBe("Guard");
    expect(host.querySelector("blockquote")?.textContent).toContain(
      "Retain failures."
    );
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/details"
    );
  });
  test("a fence that names its language is syntax-coloured; an untagged one stays plain", async () => {
    const response =
      "```python\ndef f():\n    return 1\n```\n\n```\nplain = 1\n```";
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(() => {
      must(root).render(<DiscussionResponse text={response} />);
    });
    const [python, plain] = [...host.querySelectorAll("pre code")];
    if (!python || !plain) {
      throw new Error("Expected two code blocks");
    }
    await repeatWhile(
      50,
      () => !python.querySelector('span[style*="color"]'),
      async () => {
        await act(async () => {
          await Bun.sleep(100);
        });
      }
    );
    expect(python.querySelector('span[style*="color"]')).not.toBeNull();
    expect(python.textContent).toBe("def f():\n    return 1");
    expect(plain.querySelector("span")).toBeNull();
  });
  test("response and draft copy buttons preserve Markdown, nested fences and indentation without copying explanations", async () => {
    const copied: string[] = [];
    const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: asyncStub((text: string) => {
          copied.push(text);
        }),
      },
    });
    try {
      const draft =
        "**Proposed reply**\n\n- Keep this list\n  - Nested item\n\n```go\n  run()\n```\n<script>literal text</script>";
      const response = `Here is the reply.\n\n\`\`\`\`draft\n${draft}\n\`\`\`\`\n\nAnother option:\n\n\`\`\`draft\nSecond draft\n\`\`\`\n\nExplanation stays outside.`;
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(() => {
        must(root).render(<DiscussionResponse text={response} />);
      });
      const button = (label: string) =>
        must(
          [...must(host).querySelectorAll("button")].find(
            (node) => node.textContent === label
          )
        );
      expect(host.querySelectorAll("pre")).toHaveLength(2);
      expect(must(host.querySelector("pre")).textContent).toBe(draft);
      expect(host.querySelector("script")).toBeNull();
      await act(() => {
        button("Copy response").click();
      });
      await act(() => {
        button("Copy draft").click();
      });
      await act(() => {
        button("Copy draft").click();
      });
      expect(copied).toEqual([response, draft, "Second draft"]);
    } finally {
      if (previous) {
        Object.defineProperty(navigator, "clipboard", previous);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });
  test("folds history per new question while keeping its pending and completed answer visible", async () => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      asyncStub(() =>
        Response.json({ supported: true, available: true, threads: [] })
      ),
      { preconnect: originalFetch.preconnect }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const messages = [
      ...thread.messages,
      {
        id: "answer-one",
        role: "assistant" as const,
        text: "First answer",
        createdAt: 2,
      },
    ];
    const render = async () => {
      await act(() => {
        must(root).render(
          <Harness
            ready
            currentThread={{ ...thread, messages: [...messages] }}
          />
        );
      });
    };
    await render();
    await act(() => {
      must(
        must(host).querySelector<HTMLButtonElement>("button[aria-expanded]")
      ).click();
    });
    expect(host.querySelector("details")).toBeNull();
    messages.push({
      id: "question-two",
      role: "user",
      text: "Second question",
      createdAt: 3,
    });
    await render();
    const history = must(host.querySelector("details"));
    expect(history.open).toBe(false);
    expect(history.textContent).toContain("First answer");
    expect(history.textContent).not.toContain("Second question");
    expect(
      must(host.querySelector("button[aria-expanded]")).textContent
    ).toContain("Second question");
    history.open = true;
    messages.push({
      id: "answer-two",
      role: "assistant",
      text: "Second answer",
      createdAt: 4,
    });
    await render();
    expect(must(host.querySelector("details")).open).toBe(true);
    expect(must(host.querySelector("details")).textContent).not.toContain(
      "Second answer"
    );
    messages.push({
      id: "question-three",
      role: "user",
      text: "Third question",
      createdAt: 5,
    });
    await render();
    expect(must(host.querySelector("details")).open).toBe(false);
    expect(must(host.querySelector("details")).textContent).toContain(
      "Second answer"
    );
    expect(must(host.querySelector("details")).textContent).not.toContain(
      "Third question"
    );
  });

  test("quiet answers can keep waiting without inventing activity, then cancel while retaining the question", async () => {
    originalFetch = globalThis.fetch;
    const startedAt = Date.now() - 20 * 60_000;
    let current: ReviewDiscussion = {
      ...thread,
      status: "answering",
      activity: { startedAt, lastActivityAt: startedAt },
    };
    const mutations: Record<string, unknown>[] = [];
    globalThis.fetch = Object.assign(
      asyncStub((_url: string | URL | Request, options?: RequestInit) => {
        if (options) {
          const body = requestObject(options.body);
          mutations.push(body);
          current =
            body.action === "keep-waiting"
              ? {
                  ...current,
                  activity: {
                    ...must(current.activity),
                    waitRequestedAt: Date.now(),
                  },
                }
              : { ...current, status: "error", error: "Answer cancelled" };
        }
        return Response.json({
          supported: true,
          available: true,
          version: mutations.length,
          threads: [current],
        });
      }),
      { preconnect: originalFetch.preconnect }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(() => {
      must(root).render(<Harness ready />);
    });
    await act(() => {
      must(
        must(host).querySelector<HTMLButtonElement>("button[aria-expanded]")
      ).click();
    });
    const button = (label: string) =>
      [...must(host).querySelectorAll("button")].find(
        (item) => item.textContent === label
      );
    // These action labels and the quiet state are deliberate user controls.
    expect(host.textContent).toContain("No activity received");
    expect(must(button("Send question")).disabled).toBe(true);
    await act(() => {
      must(button("Keep waiting")).click();
    });
    expect(button("Keep waiting")).toBeUndefined();
    expect(must(current.activity).lastActivityAt).toBe(startedAt);
    expect(current.status).toBe("answering");
    await act(() => {
      must(button("Cancel answer")).click();
    });
    expect(mutations.map((m) => [m.action, m.messageId])).toEqual([
      ["keep-waiting", "message-one"],
      ["cancel", "message-one"],
    ]);
    expect(button("Cancel answer")).toBeUndefined();
    expect(host.textContent).toContain("Answer cancelled");
    expect(current.messages).toEqual(thread.messages);
  });

  test("cannot drop a thread while ordinary drafts are unreadable or awaiting restoration", async () => {
    originalFetch = globalThis.fetch;
    const mutations: unknown[] = [];
    globalThis.fetch = Object.assign(
      asyncStub((_url: string | URL | Request, options?: RequestInit) => {
        if (options) {
          mutations.push(requestObject(options.body));
        }
        return Response.json({
          supported: true,
          available: true,
          threads: [thread],
        });
      }),
      { preconnect: originalFetch.preconnect }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const render = async (ready: boolean) => {
      await act(() => {
        must(root).render(<Harness ready={ready} />);
      });
    };
    const button = (text: string) =>
      must(
        [...must(host).querySelectorAll("button")].find(
          (item) => item.textContent === text
        )
      );
    await render(false);
    await act(() => {
      must(
        must(host).querySelector<HTMLButtonElement>("button[aria-expanded]")
      ).click();
    });
    expect(button("Request change").disabled).toBe(true);
    await act(() => {
      button("Request change").click();
    });
    expect(mutations).toHaveLength(0);
    expect(host.textContent).toContain("Restore saved comments first");
    await render(true);
    await act(() => {
      button("Request change").click();
    });
    expect(button("Save change request").disabled).toBe(false);
    // Readiness may change while the conversion composer is already open.
    await render(false);
    expect(button("Save change request").disabled).toBe(true);
    await render(true);
    await act(() => {
      button("Save change request").click();
    });
    expect(mutations).toEqual([
      { action: "convert", text: "Use the earlier guard" },
    ]);
  });
});
