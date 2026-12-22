import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
/**
 * Path-keyed annotate drafts (packages/shared/annotate-draft.ts), driven over
 * HTTP against a real annotate server. Shared by the Bun suite
 * (annotate-draft.test.ts) and the Pi mirror
 * (apps/pi-extension/server/server-annotate-drafts.test.ts), so both runtimes
 * answer the same scenarios.
 *
 * Every test runs under a temp PLANNOTATOR_DATA_DIR; nothing touches the
 * real ~/.plannotator.
 */
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { hasValue } from "@plannotator/core/project";
import { z } from "zod";

import { fields, defined } from "./test-values";

const { join } = nodePath;

export interface DraftScenarioServer {
  url: string;
  stop: () => void;
}

export type StartDraftScenarioServer = (options: {
  markdown: string;
  filePath: string;
  mode?: "annotate" | "annotate-folder";
  folderPath?: string;
  /** Bearer token for /api/host/* (#1709); absent leaves host control off. */
  hostControlToken?: string;
}) => Promise<DraftScenarioServer>;

const HOST_TOKEN = "annotate-draft-scenarios-host-token-0123456789abcdef";

const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_ANNOTATE_HISTORY",
] as const;

const comment = (id: string, text = id) => ({
  id,
  blockId: "",
  startOffset: 0,
  endOffset: 4,
  type: "COMMENT",
  text,
  originalText: "Body",
  createdA: 1,
});

const draftBody = (generation: number, ids: string[]) => ({
  annotations: ids.map((id) => comment(id)),
  globalAttachments: [],
  draftGeneration: generation,
  ts: Date.now(),
});

const idsOf = (body: { annotations?: { id: string }[] }) =>
  (body.annotations ?? []).map((a) => a.id);

export const defineAnnotateDraftScenarios = (
  runtime: string,
  start: StartDraftScenarioServer
): void => {
  describe(`${runtime} annotate drafts follow the file`, () => {
    const saved: Partial<
      Record<(typeof ENV_KEYS)[number], string | undefined>
    > = {};
    let root = "";
    let docDir = "";
    const servers: DraftScenarioServer[] = [];

    beforeEach(() => {
      for (const key of ENV_KEYS) {
        saved[key] = process.env[key];
      }
      root = realpathSync(
        mkdtempSync(join(tmpdir(), "plannotator-annotate-draft-"))
      );
      process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
      delete process.env.PLANNOTATOR_PORT;
      process.env.PLANNOTATOR_REMOTE = "0";
      process.env.PLANNOTATOR_AI = "disabled";
      process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
      docDir = join(root, "docs");
      mkdirSync(docDir, { recursive: true });
    });

    afterEach(() => {
      for (const server of servers.splice(0)) {
        server.stop();
      }
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = defined(saved[key]);
        }
      }
      rmSync(root, { recursive: true, force: true });
    });

    /** Write the file with this text and open it alone. */
    const openFile = async (
      name: string,
      text: string,
      hostControlToken?: string
    ): Promise<DraftScenarioServer> => {
      const filePath = join(docDir, name);
      writeFileSync(filePath, text);
      const server = await start({
        markdown: text,
        filePath,
        ...(hasValue(hostControlToken) ? { hostControlToken } : {}),
      });
      servers.push(server);
      return server;
    };

    const openFolder = async (): Promise<DraftScenarioServer> => {
      const server = await start({
        markdown: "",
        filePath: docDir,
        mode: "annotate-folder",
        folderPath: docDir,
      });
      servers.push(server);
      return server;
    };

    const close = (server: DraftScenarioServer): void => {
      server.stop();
      servers.splice(servers.indexOf(server), 1);
    };

    const post = async (
      server: DraftScenarioServer,
      path: string,
      body: unknown
    ) =>
      await fetch(`${server.url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    const saveDocuments = async (
      server: DraftScenarioServer,
      documents: { path: string; annotations: unknown[] }[]
    ) => await post(server, "/api/draft/document", { documents });

    test("a comment comes back after the file is edited and the review reopened", async () => {
      const first = await openFile("notes.md", "# Notes\n\nBody v1\n");
      const response = await post(first, "/api/draft", draftBody(1, ["c1"]));
      expect(response.ok).toBe(true);
      close(first);

      const reopened = await openFile(
        "notes.md",
        "# Notes\n\nBody v2, edited by the agent\n"
      );
      const res = await fetch(`${reopened.url}/api/draft`);
      expect(res.status).toBe(200);
      const draft = fields(await res.json());
      expect(idsOf(draft)).toEqual(["c1"]);
      // Server bookkeeping never reaches the client.
      expect(draft).not.toHaveProperty("patchKey");
      expect(draft).not.toHaveProperty("patchKeys");
      expect(draft).not.toHaveProperty("patchChanged");
    });

    test("the content copy wins unless the path copy is strictly newer", async () => {
      const onA = await openFile("plan.md", "# Plan\n\nText A\n");
      await post(onA, "/api/draft", draftBody(3, ["a"]));
      close(onA);
      const onB = await openFile("plan.md", "# Plan\n\nText B\n");
      await post(onB, "/api/draft", draftBody(5, ["b"]));
      close(onB);

      // Back to text A: its own copy (generation 3) is older than the path
      // copy written on B (generation 5), so the newer comments win.
      const backOnA = await openFile("plan.md", "# Plan\n\nText A\n");
      const response2 = await fetch(`${backOnA.url}/api/draft`);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await response2.json())
        )
      ).toEqual(["b"]);
      await post(backOnA, "/api/draft", draftBody(6, ["a2"]));
      close(backOnA);

      // Text B's own copy is now the older one.
      const backOnB = await openFile("plan.md", "# Plan\n\nText B\n");
      const response3 = await fetch(`${backOnB.url}/api/draft`);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await response3.json())
        )
      ).toEqual(["a2"]);
    });

    test("a decision clears the draft under both keys and its tombstone guards both", async () => {
      const first = await openFile("spec.md", "# Spec\n\nv1\n");
      await post(first, "/api/draft", draftBody(1, ["c1"]));
      const response4 = await post(first, "/api/feedback", {
        feedback: "fix it",
        annotations: [comment("c1")],
        draftGeneration: 2,
      });
      expect(response4.ok).toBe(true);
      close(first);

      // Neither the edited file nor the unchanged one gets the submitted comments back.
      const edited = await openFile("spec.md", "# Spec\n\nv2\n");
      const missing = await fetch(`${edited.url}/api/draft`);
      expect(missing.status).toBe(404);
      const payload = fields(await missing.json());
      expect(payload.draftGeneration).toBeGreaterThanOrEqual(2);
      // A stale tab's save at or below the decision's generation is refused
      // and reported; a newer one lands.
      const stale = await post(edited, "/api/draft", draftBody(2, ["ghost"]));
      expect(stale.status).toBe(409);
      // The refusal names the generation to save above (the client adopts it).
      const refusal = fields(await stale.json());
      expect(refusal.ok).toBe(false);
      expect(refusal.draftGeneration).toBeGreaterThanOrEqual(2);
      const response5 = await fetch(`${edited.url}/api/draft`);
      expect(response5.status).toBe(404);
      const response6 = await post(
        edited,
        "/api/draft",
        draftBody(3, ["fresh"])
      );
      expect(response6.ok).toBe(true);
      close(edited);

      const unchanged = await openFile("spec.md", "# Spec\n\nv1\n");
      const response7 = await fetch(`${unchanged.url}/api/draft`);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await response7.json())
        )
      ).toEqual(["fresh"]);
    });

    test("after the decision a save is refused as decided, even above the tombstone", async () => {
      const session = await openFile("decided.md", "# Decided\n\nv1\n");
      await post(session, "/api/draft", draftBody(5, ["sent"]));
      const response8 = await post(session, "/api/feedback", {
        feedback: "x",
        annotations: [comment("sent")],
        draftGeneration: 6,
      });
      expect(response8.ok).toBe(true);

      // A second tab of the same review saves at a generation the tombstone
      // would let through.
      const late = await post(session, "/api/draft", draftBody(7, ["sent"]));
      expect(late.status).toBe(409);
      const payload2 = fields(await late.json());
      expect(payload2.decided).toBe(true);
      close(session);

      // The sent comments do not come back, on the same text or an edited one.
      const same = await openFile("decided.md", "# Decided\n\nv1\n");
      const response9 = await fetch(`${same.url}/api/draft`);
      expect(response9.status).toBe(404);
      close(same);
      const edited = await openFile("decided.md", "# Decided\n\nv2\n");
      const response10 = await fetch(`${edited.url}/api/draft`);
      expect(response10.status).toBe(404);
    });

    test("an agent close keeps the draft, its path copy and document copies, and a late save completes it", async () => {
      const linked = join(docDir, "linked.md");
      writeFileSync(linked, "# Linked\n");
      const session = await openFile("kept.md", "# Kept\n\nv1\n", HOST_TOKEN);
      await post(session, "/api/draft", draftBody(3, ["kept"]));
      await saveDocuments(session, [
        { path: linked, annotations: [comment("kept-linked")] },
      ]);

      const closed = await fetch(`${session.url}/api/host/close`, {
        method: "POST",
        headers: { Authorization: `Bearer ${HOST_TOKEN}` },
      });
      expect(closed.status).toBe(200);
      // The session draft and the linked document's copy both count.
      expect(await closed.json()).toEqual({ unsentAnnotations: 2 });

      // The tab's debounced save for a comment typed just before the close
      // arrives after it, and lands: an agent close deletes nothing, so the
      // kept draft must be complete. Same for a document copy.
      const response11 = await post(
        session,
        "/api/draft",
        draftBody(4, ["kept", "typed-at-close"])
      );
      expect(response11.ok).toBe(true);
      const response12 = await saveDocuments(session, [
        {
          path: linked,
          annotations: [comment("kept-linked"), comment("linked-at-close")],
        },
      ]);
      expect(response12.ok).toBe(true);
      // The closed tab's "everything removed" DELETE deletes nothing.
      await fetch(`${session.url}/api/draft?generation=11`, {
        method: "DELETE",
      });
      close(session);

      // The next session, after the agent edited the file, gets the comments back.
      const reopened = await openFile("kept.md", "# Kept\n\nv2, edited\n");
      const response13 = await fetch(`${reopened.url}/api/draft`);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await response13.json())
        )
      ).toEqual(["kept", "typed-at-close"]);
      const linkedCopy = await fetch(
        `${reopened.url}/api/draft/document?path=${encodeURIComponent(linked)}`
      );
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await linkedCopy.json())
        )
      ).toEqual(["kept-linked", "linked-at-close"]);
    });

    test("the reviewer's Close clears the path copy too", async () => {
      const first = await openFile("close.md", "# Close\n\nv1\n");
      await post(first, "/api/draft", draftBody(1, ["c1"]));
      const response14 = await fetch(`${first.url}/api/exit?generation=2`, {
        method: "POST",
      });
      expect(response14.ok).toBe(true);
      close(first);
      const reopened = await openFile("close.md", "# Close\n\nv2\n");
      const response15 = await fetch(`${reopened.url}/api/draft`);
      expect(response15.status).toBe(404);
    });

    test("local-file and folder sessions advertise document copies", async () => {
      const file = await openFile("advert.md", "# Advert\n");
      const response16 = await fetch(`${file.url}/api/plan`);
      const payload3 = fields(await response16.json());
      expect(payload3.documentDrafts).toBe(true);
      const folder = await openFolder();
      const response17 = await fetch(`${folder.url}/api/plan`);
      const payload4 = fields(await response17.json());
      expect(payload4.documentDrafts).toBe(true);
    });

    test("a URL session has neither a path copy nor document copies", async () => {
      const server = await start({
        markdown: "# Page\n",
        filePath: "https://example.invalid/page",
      });
      servers.push(server);
      const response18 = await fetch(`${server.url}/api/plan`);
      const payload5 = fields(await response18.json());
      expect(payload5.documentDrafts).toBeUndefined();
      const response19 = await fetch(
        `${server.url}/api/draft/document?path=${encodeURIComponent(join(docDir, "x.md"))}`
      );
      expect(response19.status).toBe(404);
    });

    test("a file's comments follow it from a folder session into a session on the file alone", async () => {
      const filePath = join(docDir, "a.md");
      writeFileSync(filePath, "# A\n\nBody\n");
      const folder = await openFolder();
      const res = await saveDocuments(folder, [
        { path: filePath, annotations: [comment("from-folder")] },
      ]);
      expect(res.ok).toBe(true);
      close(folder);

      const alone = await openFile("a.md", "# A\n\nBody, edited\n");
      const response20 = await fetch(`${alone.url}/api/draft`);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await response20.json())
        )
      ).toEqual(["from-folder"]);
    });

    test("a file's comments follow it from a single-file session into a folder", async () => {
      const alone = await openFile("b.md", "# B\n\nBody\n");
      await post(alone, "/api/draft", draftBody(1, ["from-file"]));
      close(alone);

      const folder = await openFolder();
      const res = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(join(docDir, "b.md"))}`
      );
      expect(res.status).toBe(200);
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await res.json())
        )
      ).toEqual(["from-file"]);
    });

    test("a folder decision clears the files it covered and refuses later writes", async () => {
      const covered = join(docDir, "covered.md");
      const untouched = join(docDir, "untouched.md");
      writeFileSync(covered, "# C\n");
      writeFileSync(untouched, "# U\n");

      // An earlier session left comments on a file this session never opens.
      const earlier = await openFolder();
      await saveDocuments(earlier, [
        { path: untouched, annotations: [comment("keep")] },
      ]);
      close(earlier);

      const folder = await openFolder();
      await saveDocuments(folder, [
        { path: covered, annotations: [comment("sent")] },
      ]);
      const response21 = await post(folder, "/api/feedback", {
        feedback: "x",
        annotations: [comment("sent")],
      });
      expect(response21.ok).toBe(true);
      const response22 = await saveDocuments(folder, [
        { path: covered, annotations: [comment("late")] },
      ]);
      expect(response22.status).toBe(409);
      close(folder);

      const next = await openFolder();
      const response23 = await fetch(
        `${next.url}/api/draft/document?path=${encodeURIComponent(covered)}`
      );
      expect(response23.status).toBe(404);
      const kept = await fetch(
        `${next.url}/api/draft/document?path=${encodeURIComponent(untouched)}`
      );
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await kept.json())
        )
      ).toEqual(["keep"]);
    });

    test("sending a document with no comments clears its copy", async () => {
      const filePath = join(docDir, "cleared.md");
      writeFileSync(filePath, "# Cleared\n");
      const folder = await openFolder();
      await saveDocuments(folder, [
        { path: filePath, annotations: [comment("gone")] },
      ]);
      await saveDocuments(folder, [{ path: filePath, annotations: [] }]);
      const response24 = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(filePath)}`
      );
      expect(response24.status).toBe(404);
    });

    test("paths outside the session, and a single-file session's own file, are refused", async () => {
      const outside = join(root, "elsewhere.md");
      writeFileSync(outside, "# Elsewhere\n");
      const folder = await openFolder();
      const response25 = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(outside)}`
      );
      expect(response25.status).toBe(403);
      const inside = join(docDir, "inside.md");
      writeFileSync(inside, "# Inside\n");
      const res = await saveDocuments(folder, [
        { path: outside, annotations: [comment("x")] },
        { path: inside, annotations: [comment("y")] },
      ]);
      const body = fields(await res.json());
      expect(body.rejected).toEqual([outside]);
      expect(body.written).toBe(1);

      const alone = await openFile("own.md", "# Own\n");
      const own = await saveDocuments(alone, [
        { path: join(docDir, "own.md"), annotations: [comment("z")] },
      ]);
      const payload6 = fields(await own.json());
      expect(payload6.rejected).toEqual([join(docDir, "own.md")]);
      // A symlink alias of the session's own file is the same file.
      const alias = join(docDir, "own-alias.md");
      symlinkSync(join(docDir, "own.md"), alias);
      const response26 = await fetch(
        `${alone.url}/api/draft/document?path=${encodeURIComponent(alias)}`
      );
      expect(response26.status).toBe(403);
    });

    test("only existing regular files get a copy, keyed by their real path", async () => {
      const folder = await openFolder();
      const missing = join(docDir, "missing.md");
      const subdir = join(docDir, "sub");
      mkdirSync(subdir);
      const response27 = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(missing)}`
      );
      expect(response27.status).toBe(400);
      const response28 = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(subdir)}`
      );
      expect(response28.status).toBe(400);
      const response29 = await saveDocuments(folder, [
        { path: missing, annotations: [comment("m")] },
      ]);
      const refused = fields(await response29.json());
      expect(refused.rejected).toEqual([missing]);

      const real = join(docDir, "real.md");
      const alias = join(docDir, "alias.md");
      writeFileSync(real, "# Real\n");
      symlinkSync(real, alias);
      await saveDocuments(folder, [
        { path: alias, annotations: [comment("via-alias")] },
      ]);
      const res = await fetch(
        `${folder.url}/api/draft/document?path=${encodeURIComponent(real)}`
      );
      expect(
        idsOf(
          z
            .looseObject({
              annotations: z
                .array(z.object({ id: z.string() }))
                .optional()
                .default([]),
            })
            .parse(await res.json())
        )
      ).toEqual(["via-alias"]);
    });
  });
};
