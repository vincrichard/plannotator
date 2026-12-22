import { afterEach, describe, expect, test, setSystemTime } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import type { PatchBacking } from "./patch-backing";
import { requireRecord, required, hasValue } from "./project.ts";
import { createReviewDiscussions } from "./review-discussions";
import { fromCallback, inOrder } from "./single-flight";

const roots: string[] = [];
afterEach(() => {
  setSystemTime();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});
const setup = (provider: "codex" | "claude" | "opencode" = "codex") => {
  const root = mkdtempSync(
    nodePath.join(tmpdir(), "plannotator-discussion-test-")
  );
  roots.push(root);
  let snapshotId = "review-one";
  let decided = false;
  const calls: {
    prompt: string;
    signal: AbortSignal;
    complete: (text: string) => void;
    activity: () => void;
    sessionId?: string | undefined;
  }[] = [];
  const options = {
    file: nodePath.join(root, "threads.json"),
    serverSession: "review-session",
    provider,
    getSnapshotId: () => snapshotId,
    getContext: (): {
      snapshotId: string;
      patch: string;
      cwd: string;
      patchBacking?: PatchBacking;
    } => ({
      snapshotId,
      patch:
        "diff --git a/other.ts b/other.ts\n--- a/other.ts\n+++ b/other.ts\n@@ -12,3 +12 @@\n-removed code\n-old next\n-old last\n+new",
      cwd: root,
    }),
    isDecided: () => decided,
    getUnavailableReason: (): string | undefined => undefined,
    createAgent: ({
      sessionId,
      onSessionId,
    }: {
      sessionId?: string | undefined;
      onSessionId: (id: string) => void;
    }) => ({
      answer: async (
        prompt: string,
        signal: AbortSignal,
        onActivity?: () => void
      ) =>
        await fromCallback<{ sessionId: string; text: string }>((resolve) => {
          onSessionId(sessionId ?? "private-fork");
          calls.push({
            prompt,
            signal,
            sessionId,
            activity: () => onActivity?.(),
            complete: (text) => {
              resolve({ sessionId: "private-fork", text });
            },
          });
        }),
      dispose() {},
    }),
  };
  const store = createReviewDiscussions(options);
  const request = async (
    method: string,
    path = "",
    body?: unknown,
    headers = {}
  ) =>
    await store.handle(
      new Request(`http://localhost:1234/api/review-discussions${path}`, {
        method,
        headers: { "content-type": "application/json", ...headers },
        ...(hasValue(body)
          ? {
              body: JSON.stringify({
                serverSession: "review-session",
                ...body,
              }),
            }
          : {}),
      })
    );
  const question = {
    id: "question-1",
    snapshotId,
    anchor: { filePath: "other.ts", lineStart: 12, lineEnd: 14, side: "old" },
    text: "Why remove this?",
    codeContext: "removed code",
  };
  return {
    store,
    request,
    question,
    calls,
    options,
    setSnapshot: (value: string) => {
      snapshotId = value;
    },
    decide: () => {
      decided = true;
    },
  };
};
const settle = async () => {
  await Bun.sleep(0);
};

const added = (path: string, count: number, text: (line: number) => string) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, i) => `+${text(i + 1)}\n`).join("")}`;

const mail = (path: string, message: string) =>
  `From ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: ${message}\n\n- ${message}\n---\n ${path} | 2 +-\n\ndiff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${path} before\n+${path} after\n-- \n2.43.0\n\n`;

describe("review discussions", () => {
  test("saved discussions can resolve, reopen and convert while new agent requests remain unavailable", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    required(f.calls[0]).complete("Saved answer");
    await settle();
    f.options.getUnavailableReason = () =>
      "Refresh the saved review before asking the agent.";
    expect(f.store.snapshot().available).toBe(false);
    expect(
      required(await f.request("PATCH", "/question-1", { action: "resolve" }))
        .status
    ).toBe(200);
    expect(required(f.store.snapshot().threads[0]).status).toBe("resolved");
    expect(
      required(await f.request("PATCH", "/question-1", { action: "reopen" }))
        .status
    ).toBe(200);
    expect(
      required(
        await f.request("POST", "/question-1/messages", {
          id: "follow-up",
          text: "More?",
        })
      ).status
    ).toBe(503);
    expect(
      required(await f.request("POST", "", { ...f.question, id: "question-2" }))
        .status
    ).toBe(503);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "resolve",
          serverSession: "old-browser",
        })
      ).status
    ).toBe(409);
    expect(
      required(
        await f.request(
          "PATCH",
          "/question-1",
          { action: "resolve" },
          { Origin: "https://other.test" }
        )
      ).status
    ).toBe(403);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "convert",
          text: "Keep this request",
        })
      ).status
    ).toBe(200);
    expect(required(f.store.snapshot().threads[0]).annotation?.text).toBe(
      "Keep this request"
    );
    expect(f.calls).toHaveLength(1);
    f.decide();
    expect(
      required(await f.request("PATCH", "/question-1", { action: "resolve" }))
        .status
    ).toBe(409);
    f.store.dispose();
  });

  for (const provider of ["codex", "claude", "opencode"] as const) {
    test(`${provider} receives selected lines and guide context without the repository diff`, async () => {
      const f = setup(provider);
      const original = f.options.getContext();
      f.options.getContext = () => ({
        ...original,
        patch: `${
          original.patch
        }\ndiff --git a/huge.ts b/huge.ts\n--- a/huge.ts\n+++ b/huge.ts\n@@ -0,0 +1,10000 @@\n${"+UNRELATED_CONTEXT\n".repeat(
          10_000
        )}`,
      });
      await f.request("POST", "", {
        ...f.question,
        guideContext:
          "Guide: lifecycle\nSection: Shutdown\nBlock: Close the worker",
      });
      const { prompt } = required(f.calls[0]);
      expect(prompt).toContain("other.ts:12-14 (old)");
      expect(prompt).toContain("12 - | -removed code");
      expect(prompt).toContain("- 12 | +new");
      expect(prompt).toContain("Why remove this?");
      expect(prompt).toContain("Section: Shutdown");
      expect(prompt).toContain("```draft");
      expect(prompt).toContain("Copy draft");
      expect(prompt).toContain("fenced mermaid blocks");
      expect(prompt).not.toContain("UNRELATED_CONTEXT");
      expect(prompt).not.toContain("huge.ts");
      expect(Buffer.byteLength(JSON.stringify({ text: prompt }))).toBeLessThan(
        2000
      );
      f.store.dispose();
    });
  }

  describe("a caller-supplied patch", () => {
    const anchor = {
      filePath: "big.ts",
      lineStart: 4000,
      lineEnd: 4000,
      side: "new",
    };
    const patch =
      added("big.ts", 8000, (line) => `const row${line} = ${line};`) +
      added("other-file.ts", 1, () => "OTHER_FILE");
    const promptFor = async (
      patchBacking: PatchBacking | undefined,
      body: object = {},
      extraPatch = ""
    ) => {
      const f = setup();
      f.options.getContext = () => ({
        snapshotId: "review-one",
        patch: patch + extraPatch,
        cwd: "/launch",
        ...(patchBacking ? { patchBacking } : {}),
      });
      expect(
        required(
          await f.request("POST", "", {
            ...f.question,
            anchor,
            codeContext: undefined,
            ...body,
          })
        ).status
      ).toBe(201);
      f.store.dispose();
      return required(f.calls[0]).prompt;
    };

    test("with nothing behind it, the fork gets the patch around the question and is told not to trust its directory", async () => {
      const prompt = await promptFor({ kind: "none" });
      expect(prompt).toContain(
        "Files on disk in the current directory are NOT the reviewed code"
      );
      expect(prompt).toContain("+const row4000 = 4000;");
      // Further than the selected excerpt reaches, but nowhere near the whole file.
      expect(prompt).toContain("+const row3950 = 3950;");
      expect(prompt).toContain("+const row4050 = 4050;");
      expect(prompt).not.toContain("row1 = 1;");
      expect(prompt).not.toContain("OTHER_FILE");
      expect(prompt.length).toBeLessThan(18_000);
    });

    test("with a verified checkout, the fork learns its root and that the patch may not be applied there", async () => {
      const prompt = await promptFor({ kind: "checkout", root: "/work/repo" });
      expect(prompt).toContain("/work/repo");
      expect(prompt).toContain("may not be applied to the working tree");
      expect(prompt).not.toContain("NOT the reviewed code");
    });

    test("names the other files the patch changes, within a limit, and no excerpt that is not there", async () => {
      const backing = { kind: "checkout", root: "/work/repo" } as const;
      const about = await promptFor(backing);
      expect(about).toContain("- other-file.ts");
      expect(about).not.toContain("- big.ts");
      expect(about).toContain("differs from the patch below");

      const outside = {
        anchor: {
          filePath: "unchanged.ts",
          lineStart: 3,
          lineEnd: 3,
          side: "new",
        },
        codeContext: "3 | big()",
      };
      await inOrder([false, true], async (none) => {
        const prompt = await promptFor(
          none ? { kind: "none" } : backing,
          outside
        );
        expect(prompt).toContain("3 | big()");
        expect(prompt).toContain("- big.ts\n- other-file.ts");
        expect(prompt).not.toContain("patch below");
        expect(prompt).not.toContain("Patch under review");
      });
      const crowd = await promptFor(
        backing,
        {},
        Array.from({ length: 3000 }, (_, i) =>
          added(`packages/deep/folder/file-${i}.ts`, 1, () => "x")
        ).join("")
      );
      expect(crowd).toMatch(/- and \d+ more/u);
      expect(crowd).toContain("+const row4000 = 4000;");
      expect(crowd.length).toBeLessThan(20_000);
    });

    test("code outside the hunks reaches the agent as the browser read it", async () => {
      const prompt = await promptFor(
        { kind: "checkout", root: "/work/repo" },
        {
          anchor: {
            ...anchor,
            filePath: "other-file.ts",
            lineStart: 17,
            lineEnd: 17,
          },
          codeContext: "line | reviewed file\n17 | widget(22);",
        }
      );
      expect(prompt).toContain("17 | widget(22);");
    });

    test("a selection that leaves its hunk is quoted whole, as the browser read it", async () => {
      const small =
        "diff --git a/s.ts b/s.ts\n--- a/s.ts\n+++ b/s.ts\n@@ -5,2 +5,2 @@\n five\n-six\n+SIX\n";
      const whole = "line | reviewed file\n6 | SIX\n7 | seven\n17 | seventeen";
      const ask = async (lineEnd: number, codeContext?: string) =>
        await promptFor(
          { kind: "checkout", root: "/work/repo" },
          {
            anchor: { filePath: "s.ts", lineStart: 6, lineEnd, side: "new" },
            codeContext,
          },
          small
        );
      expect(await ask(17, whole)).toContain(whole);
      // Inside the hunk the patch itself is quoted, and it is better than nothing when the browser sent nothing.
      expect(await ask(6, whole)).not.toContain("reviewed file");
      expect(await ask(17)).toContain("- 6 | +SIX");
      // A hunk quoted in the next commit's message does not put the rest of the selection inside this one.
      const quoted = `${small}-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n@@ -6,12 +6,12 @@\n-wrong\n+unrelated\n`;
      expect(
        await promptFor(
          { kind: "checkout", root: "/work/repo" },
          {
            anchor: {
              filePath: "s.ts",
              lineStart: 6,
              lineEnd: 17,
              side: "new",
            },
            codeContext: whole,
          },
          quoted
        )
      ).toContain(whole);
    });

    test("a file changed by two commits is quoted from the one asked about, else from the last", async () => {
      const twice = ["first", "second"]
        .map(
          (text) =>
            `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+${text}\n`
        )
        .join("");
      const at = { filePath: "a.ts", lineStart: 1, lineEnd: 1, side: "new" };
      const last = await promptFor({ kind: "none" }, { anchor: at }, twice);
      expect(last).toContain("+second");
      expect(last).not.toContain("+first");
      const first = await promptFor(
        { kind: "none" },
        { anchor: at, codeContext: "old new | diff\n1 - | -old\n- 1 | +first" },
        twice
      );
      expect(first).toContain("+first");
      expect(first).not.toContain("+second");
    });

    test("when both commits show the line asked about the same way, the browser says which diff it was", async () => {
      const rows = Array.from({ length: 9 }, (_, i) => ` row ${i + 2}\n`).join(
        ""
      );
      const twice = ["first", "second"]
        .map(
          (text) =>
            `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,10 +1,10 @@\n-old\n+${text}\n${rows}`
        )
        .join("");
      const body = {
        anchor: { filePath: "a.ts", lineStart: 8, lineEnd: 8, side: "new" },
        codeContext:
          "old new | diff\n5 5 |  row 5\n6 6 |  row 6\n7 7 |  row 7\n8 8 |  row 8\n9 9 |  row 9\n10 10 |  row 10",
      };
      await inOrder(
        [
          [0, "+first", "+second"],
          [1, "+second", "+first"],
        ] as const,
        async ([fileOccurrence, own, other]) => {
          const prompt = await promptFor(
            { kind: "none" },
            { ...body, fileOccurrence },
            twice
          );
          expect(prompt).toContain(own);
          expect(prompt).not.toContain(other);
        }
      );
    });

    test("a discussion remembers which of a file's diffs it is on, across a retry, a restart and a conversion", async () => {
      const twice = ["first", "second"]
        .map(
          (text) =>
            `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+${text}\n`
        )
        .join("");
      const f = setup();
      const original = f.options.getContext();
      f.options.getContext = () => ({
        ...original,
        patch: twice + original.patch,
        patchBacking: { kind: "none" },
      });
      const at = { filePath: "a.ts", lineStart: 1, lineEnd: 1, side: "new" };
      const ask = async (id: string, extra = {}) =>
        await f.request("POST", "", {
          ...f.question,
          id,
          anchor: at,
          codeContext: undefined,
          ...extra,
        });
      expect(required(await ask("said", { fileOccurrence: 0 })).status).toBe(
        201
      );
      expect(
        required(
          await ask("quoted", {
            codeContext: "old new | diff\n1 - | -old\n- 1 | +first",
          })
        ).status
      ).toBe(201);
      // No such diff.
      expect(required(await ask("last", { fileOccurrence: 7 })).status).toBe(
        201
      );
      expect(
        required(await f.request("POST", "", { ...f.question, id: "only" }))
          .status
      ).toBe(201);
      const occurrences = () =>
        f.store
          .snapshot()
          .threads.map((thread) => [thread.id, thread.anchor.fileOccurrence]);
      const expected = [
        ["said", 0],
        ["quoted", 0],
        ["last", 1],
        ["only", undefined],
      ];
      expect(occurrences()).toEqual(expected);
      // The same request again is the same question; about another diff it is not.
      expect(required(await ask("said", { fileOccurrence: 0 })).status).toBe(
        200
      );
      expect(required(await ask("said", { fileOccurrence: 1 })).status).toBe(
        409
      );
      expect(
        createReviewDiscussions(f.options)
          .snapshot()
          .threads.map((thread) => thread.anchor.fileOccurrence)
      ).toEqual([0, 0, 1, undefined]);
      expect(
        required(
          await f.request("PATCH", "/said", {
            action: "convert",
            text: "Change it",
          })
        ).status
      ).toBe(200);
      expect(
        required(f.store.snapshot().threads[0]).annotation?.fileOccurrence
      ).toBe(0);
      f.store.dispose();
    });

    test("nothing of the next commit or mail is quoted as the file's code", async () => {
      const text =
        mail("a.ts", "first message") + mail("b.ts", "second message");
      const f = setup();
      f.options.getContext = () => ({
        snapshotId: "review-one",
        patch: text,
        cwd: "/launch",
        patchBacking: { kind: "none" },
      });
      const about = { filePath: "a.ts", lineStart: 1, lineEnd: 1, side: "new" };
      expect(
        required(
          await f.request("POST", "", {
            ...f.question,
            anchor: about,
            codeContext: undefined,
          })
        ).status
      ).toBe(201);
      f.store.dispose();
      const { prompt } = required(f.calls[0]);
      expect(prompt).toContain("+a.ts after");
      for (const other of ["second message", "2.43.0", "b.ts |"]) {
        expect(prompt).not.toContain(other);
      }
    });

    test("a question about the whole review carries the patch, and a repository review carries neither note nor patch", async () => {
      const general = {
        filePath: "",
        lineStart: 0,
        lineEnd: 0,
        side: "new",
        scope: "general",
      };
      expect(await promptFor({ kind: "none" }, { anchor: general })).toContain(
        "+const row1 = 1;"
      );
      const ordinary = await promptFor(undefined, { anchor: general });
      expect(ordinary).not.toContain("caller-supplied patch");
      expect(ordinary).not.toContain("row1 = 1;");
    });
  });

  test("retrying a stored legacy question drops its whole patch but keeps the captured selection", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    f.store.dispose();
    const saved = requireRecord(
      JSON.parse(readFileSync(f.options.file, "utf-8"))
    );
    firstThread(saved).context =
      `Snapshot: review-one\nSelected code from the review:\nremoved code\nReviewed patch (truncated):\n${"UNRELATED_CONTEXT".repeat(
        15_000
      )}`;
    writeFileSync(f.options.file, JSON.stringify(saved));
    const restored = createReviewDiscussions(f.options);
    await restored.handle(
      new Request(
        "http://localhost/api/review-discussions/question-1/messages",
        {
          method: "POST",
          body: JSON.stringify({
            serverSession: "review-session",
            id: "retry",
            text: "Try again",
          }),
        }
      )
    );
    expect(required(f.calls[1]).prompt).toContain("removed code");
    expect(required(f.calls[1]).prompt).toContain("Snapshot: review-one");
    expect(required(f.calls[1]).prompt).not.toContain("UNRELATED_CONTEXT");
    restored.dispose();
  });

  test("agent openers persist without running a model; the first reply supplies the opener and captured review to a new fork", async () => {
    const f = setup();
    const opening = {
      ...f.question,
      role: "assistant",
      text: "This removal loses the retry guard.",
    };
    expect(required(await f.request("POST", "", opening)).status).toBe(201);
    expect(f.calls).toHaveLength(0);
    expect(f.store.snapshot().threads[0]).toMatchObject({
      status: "answered",
      messages: [{ role: "assistant", text: opening.text }],
    });
    expect(required(await f.request("POST", "", opening)).status).toBe(200);
    expect(
      required(await f.request("POST", "", { ...opening, role: "user" })).status
    ).toBe(409);
    expect(f.store.snapshot().threads).toHaveLength(1);
    f.store.dispose();
    const restored = createReviewDiscussions(f.options);
    expect(
      required(required(restored.snapshot().threads[0]).messages[0]).role
    ).toBe("assistant");
    f.setSnapshot("later-review");
    const reply = async (id: string, text: string) =>
      await restored.handle(
        new Request(
          "http://localhost:1234/api/review-discussions/question-1/messages",
          {
            method: "POST",
            body: JSON.stringify({ serverSession: "review-session", id, text }),
          }
        )
      );
    expect(
      required(await reply("reply-one", "Can you explain the risk?")).status
    ).toBe(200);
    expect(f.calls).toHaveLength(1);
    expect(required(f.calls[0]).sessionId).toBeUndefined();
    expect(required(f.calls[0]).prompt).toContain(opening.text);
    expect(required(f.calls[0]).prompt).toContain("removed code");
    expect(required(f.calls[0]).prompt).toContain("12 - | -removed code");
    expect(required(f.calls[0]).prompt).toContain("Snapshot: review-one");
    expect(required(f.calls[0]).prompt).toContain("Can you explain the risk?");
    required(f.calls[0]).complete(
      "The retry guard handled transient failures."
    );
    await settle();
    await reply("reply-two", "Explain further");
    expect(required(f.calls[1]).sessionId).toBe("private-fork");
    expect(required(f.calls[1]).prompt).not.toContain("Reviewed patch");
    required(f.calls[1]).complete("Second explanation");
    await settle();
    expect(
      required(restored.snapshot().threads[0]).messages.map((m) => m.role)
    ).toEqual(["assistant", "user", "assistant", "user", "assistant"]);
    restored.dispose();
  });

  test("agent-opened line, file and general threads resolve or convert without an answer", async () => {
    const f = setup();
    await inOrder(["line", "file", "general"], async (scope) => {
      const anchor = {
        ...f.question.anchor,
        scope,
        ...(scope === "general"
          ? { filePath: "", lineStart: 0, lineEnd: 0 }
          : {}),
      };
      const opening = {
        ...f.question,
        id: scope,
        role: "assistant",
        anchor,
        text: "Agent finding, not a reviewer instruction",
      };
      expect(required(await f.request("POST", "", opening)).status).toBe(201);
      await f.request("PATCH", `/${scope}`, { action: "resolve" });
      expect(
        f.store.snapshot().threads.find((t) => t.id === scope)?.status
      ).toBe("resolved");
      await f.request("PATCH", `/${scope}`, { action: "reopen" });
      const result = conversion(
        await required(
          await f.request("PATCH", `/${scope}`, {
            action: "convert",
            text: "Please keep the retry guard.",
          })
        ).json()
      );
      expect(result.annotation).toMatchObject({
        ...anchor,
        type: "comment",
        text: "Please keep the retry guard.",
      });
      expect(JSON.stringify(result.annotation)).not.toContain(opening.text);
    });
    expect(f.calls).toHaveLength(0);
    f.store.dispose();
  });

  test("agent openings preserve role validation, session, snapshot and origin checks", async () => {
    const f = setup();
    await inOrder(["system", null, 1, {}], async (role) => {
      expect(
        required(await f.request("POST", "", { ...f.question, role })).status
      ).toBe(400);
    });
    const opening = { ...f.question, role: "assistant" };
    expect(
      required(
        await f.request("POST", "", opening, {
          origin: "https://attacker.test",
        })
      ).status
    ).toBe(403);
    expect(
      required(
        await f.request("POST", "", { ...opening, serverSession: "other" })
      ).status
    ).toBe(409);
    expect(
      required(await f.request("POST", "", { ...opening, snapshotId: "other" }))
        .status
    ).toBe(409);
    expect(
      required(
        await f.request("POST", "", {
          ...opening,
          anchor: { ...opening.anchor, filePath: "../secret" },
        })
      ).status
    ).toBe(400);
    f.decide();
    expect(required(await f.request("POST", "", opening)).status).toBe(409);
    expect(f.store.snapshot().threads).toHaveLength(0);
    expect(f.calls).toHaveLength(0);
    f.store.dispose();
  });

  test("answers are final-only, anchored, private and persisted; follow-ups resume the same fork", async () => {
    const f = setup();
    expect(required(await f.request("POST", "", f.question)).status).toBe(201);
    const waiting: unknown = await required(await f.request("GET")).json();
    expect(firstThread(waiting).status).toBe("answering");
    expect(
      Object.values(requireRecord(firstThread(waiting).messages)).map(
        (m) => requireRecord(m).role
      )
    ).toEqual(["user"]);
    expect(JSON.stringify(waiting)).not.toContain("private-fork");
    expect(required(f.calls[0]).prompt).toContain("other.ts:12-14 (old)");
    expect(required(f.calls[0]).prompt).toContain("removed code");
    required(f.calls[0]).complete("Final explanation");
    await settle();
    expect(required(f.store.snapshot().threads[0]).messages.at(-1)?.text).toBe(
      "Final explanation"
    );
    expect(
      firstThread(JSON.parse(readFileSync(f.options.file, "utf-8"))).forkId
    ).toBe("private-fork");
    expect(
      required(
        await f.request("POST", "/question-1/messages", {
          id: "followup",
          text: "What about errors?",
        })
      ).status
    ).toBe(200);
    expect(required(f.calls[1]).sessionId).toBe("private-fork");
    expect(required(f.calls[1]).prompt).not.toContain("Reviewed patch");
    expect(required(f.calls[1]).prompt).toContain("other.ts:12-14 (old)");
    required(f.calls[1]).complete("Follow-up answer");
    await settle();
    const restored = createReviewDiscussions(f.options);
    expect(required(restored.snapshot().threads[0]).messages).toHaveLength(4);
    restored.dispose();
    f.store.dispose();
  });

  test("network retries do not fork twice; another thread can answer independently", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    await f.request("POST", "", f.question);
    expect(f.calls).toHaveLength(1);
    expect(
      required(
        await f.request("POST", "", {
          ...f.question,
          text: "Different question",
        })
      ).status
    ).toBe(409);
    expect(
      required(
        await f.request("POST", "/question-1/messages", {
          id: "next",
          text: "too early",
        })
      ).status
    ).toBe(409);
    await f.request("POST", "", {
      ...f.question,
      id: "question-2",
      anchor: { ...f.question.anchor, filePath: "another.ts", side: "new" },
    });
    expect(f.calls).toHaveLength(2);
    required(f.calls[1]).complete("Second finished first");
    await settle();
    expect(required(f.store.snapshot().threads[0]).status).toBe("answering");
    expect(required(f.store.snapshot().threads[1]).status).toBe("answered");
    f.store.dispose();
  });

  test("silent answers keep running; waiting acknowledges silence, cancel ignores late output and stale actions", async () => {
    const f = setup();
    const start = Date.now();
    setSystemTime(start);
    await f.request("POST", "", f.question);
    const messageId = required(
      required(f.store.snapshot().threads[0]).messages[0]
    ).id;
    expect(required(f.store.snapshot().threads[0]).activity).toEqual({
      startedAt: start,
    });
    setSystemTime(start + 1000);
    required(f.calls[0]).activity();
    const { version } = f.store.snapshot();
    required(f.calls[0]).activity();
    expect(f.store.snapshot().version).toBe(version);
    setSystemTime(start + 20 * 60_000);
    expect(required(f.store.snapshot().threads[0]).status).toBe("answering");
    expect(required(f.calls[0]).signal.aborted).toBe(false);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "keep-waiting",
          messageId,
        })
      ).status
    ).toBe(200);
    expect(required(f.store.snapshot().threads[0]).activity).toEqual({
      startedAt: start,
      lastActivityAt: start + 1000,
      waitRequestedAt: start + 20 * 60_000,
    });
    expect(f.calls).toHaveLength(1);
    expect(
      required(
        await f.request(
          "PATCH",
          "/question-1",
          { action: "cancel", messageId },
          { origin: "https://attacker.test" }
        )
      ).status
    ).toBe(403);
    expect(required(f.calls[0]).signal.aborted).toBe(false);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "cancel",
          messageId,
        })
      ).status
    ).toBe(200);
    expect(required(f.calls[0]).signal.aborted).toBe(true);
    await f.request("POST", "/question-1/messages", {
      id: "followup",
      text: "Try again",
    });
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "cancel",
          messageId,
        })
      ).status
    ).toBe(409);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "keep-waiting",
          messageId,
        })
      ).status
    ).toBe(409);
    required(f.calls[0]).activity();
    required(f.calls[0]).complete("Late cancelled answer");
    await settle();
    expect(required(f.calls[1]).signal.aborted).toBe(false);
    expect(required(f.store.snapshot().threads[0]).messages).toHaveLength(2);
    expect(required(f.store.snapshot().threads[0]).activity).toEqual({
      startedAt: start + 20 * 60_000,
    });
    required(f.calls[1]).complete("New answer");
    await settle();
    expect(required(f.store.snapshot().threads[0]).status).toBe("answered");
    f.store.dispose();
  });

  test("resolve cancels only its own fork and ignores late answers", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    await f.request("POST", "", { ...f.question, id: "other" });
    expect(
      required(await f.request("PATCH", "/question-1", { action: "resolve" }))
        .status
    ).toBe(200);
    expect(required(f.calls[0]).signal.aborted).toBe(true);
    expect(required(f.calls[1]).signal.aborted).toBe(false);
    required(f.calls[0]).complete("Late answer");
    await settle();
    expect(required(f.store.snapshot().threads[0]).messages).toHaveLength(1);
    expect(
      required(await f.request("PATCH", "/question-1", { action: "reopen" }))
        .status
    ).toBe(200);
    expect(required(f.store.snapshot().threads[0]).status).toBe("answered");
    f.store.dispose();
  });

  test("conversion retains old-side location and recovery copy until ordinary draft saves it", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    required(f.calls[0]).complete("Answer not a change request");
    await settle();
    const response = conversion(
      await required(
        await f.request("PATCH", "/question-1", {
          action: "convert",
          text: "Preserve the error branch.",
        })
      ).json()
    );
    expect(response.annotation).toMatchObject({
      filePath: "other.ts",
      lineStart: 12,
      lineEnd: 14,
      side: "old",
      type: "comment",
      text: "Preserve the error branch.",
    });
    expect(JSON.stringify(response.annotation)).not.toContain(
      "Answer not a change request"
    );
    const retry = conversion(
      await required(
        await f.request("PATCH", "/question-1", {
          action: "convert",
          text: "Preserve the error branch.",
        })
      ).json()
    );
    expect(retry.annotation.id).toBe(response.annotation.id);
    expect(required(f.store.snapshot().threads[0]).conversionSaved).toBe(false);
    f.store.acknowledgeConversions({ codeAnnotations: [response.annotation] });
    expect(required(f.store.snapshot().threads[0]).conversionSaved).toBe(true);
    expect(
      required(
        await f.request("POST", "/question-1/messages", {
          id: "no",
          text: "followup",
        })
      ).status
    ).toBe(409);
    f.store.dispose();
  });

  test("snapshot changes cannot retarget questions or converted comments", async () => {
    const f = setup();
    await f.request("POST", "", f.question);
    f.setSnapshot("different-review");
    expect(
      required(await f.request("POST", "", { ...f.question, id: "wrong" }))
        .status
    ).toBe(409);
    expect(
      required(
        await f.request("PATCH", "/question-1", {
          action: "convert",
          text: "Change it",
        })
      ).status
    ).toBe(409);
    expect(required(f.store.snapshot().threads[0]).anchor.filePath).toBe(
      "other.ts"
    );
    f.store.dispose();
  });

  test("cross-origin, stale sessions, invalid anchors and ended reviews cannot launch agents", async () => {
    const f = setup();
    expect(
      required(
        await f.request("POST", "", f.question, {
          origin: "https://attacker.test",
        })
      ).status
    ).toBe(403);
    expect(
      required(
        await f.request("POST", "", {
          ...f.question,
          serverSession: "old-session",
        })
      ).status
    ).toBe(409);
    expect(
      required(
        await f.request("POST", "", {
          ...f.question,
          anchor: { ...f.question.anchor, side: "both" },
        })
      ).status
    ).toBe(400);
    expect(
      required(
        await f.request("POST", "", {
          ...f.question,
          anchor: { ...f.question.anchor, lineStart: -1 },
        })
      ).status
    ).toBe(400);
    expect(
      required(
        await f.request("POST", "", {
          ...f.question,
          anchor: { ...f.question.anchor, filePath: "../secret" },
        })
      ).status
    ).toBe(400);
    f.decide();
    expect(required(await f.request("POST", "", f.question)).status).toBe(409);
    expect(f.calls).toHaveLength(0);
    f.store.dispose();
  });

  test("unavailable parent does not fall back to an unrelated agent and interrupted state is recoverable", async () => {
    const f = setup();
    const { provider: _provider, ...noProvider } = f.options;
    const unavailable = createReviewDiscussions({
      ...noProvider,
      unavailableReason: "Missing explicit parent",
    });
    const response = required(
      await unavailable.handle(
        new Request("http://localhost:1234/api/review-discussions", {
          method: "POST",
          body: JSON.stringify(f.question),
        })
      )
    );
    expect(response.status).toBe(503);
    expect(f.calls).toHaveLength(0);
    await f.request("POST", "", f.question);
    f.store.dispose();
    const restored = createReviewDiscussions(f.options);
    expect(required(restored.snapshot().threads[0]).status).toBe("error");
    expect(
      required(required(restored.snapshot().threads[0]).messages[0]).text
    ).toBe(f.question.text);
    restored.dispose();
    unavailable.dispose();
  });
});

const firstThread = (body: unknown) =>
  requireRecord(requireRecord(requireRecord(body).threads)[0]);
const conversion = (body: unknown) => ({
  annotation: requireRecord(requireRecord(body).annotation),
});
