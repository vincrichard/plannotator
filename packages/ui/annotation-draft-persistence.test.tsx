/**
 * End-to-end draft persistence tests for direct edits (Phase 2a of #887).
 *
 * These run the REAL stack at both ends: the actual useAnnotationDraft hook
 * mounted in React on one side, and the actual saveDraft/loadDraft/deleteDraft
 * disk layer (packages/shared/draft.ts) on the other, joined by a fetch shim
 * that mirrors the servers' /api/draft pass-through handlers. Every test is a
 * full cycle — save → bytes on disk → reload in a fresh mount → restore — so
 * a serialization change, a guard regression, or a wire-format drift fails
 * here, not in a user's browser.
 *
 * Requires DOM_TESTS=1 (happy-dom preload). Run:
 *   DOM_TESTS=1 bun test annotationDraftPersistence
 */
import {
  describe,
  test,
  expect,
  beforeAll,
  afterAll,
  afterEach,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import React, { act } from "react";
import { createRoot } from "react-dom/client";

import {
  saveDraft,
  loadDraft,
  deleteDraft,
  contentHash,
  getDraftGeneration,
} from "../shared/draft";
import { useAnnotationDraft } from "./hooks/use-annotation-draft";
import type {
  DraftEditedDocument,
  DraftSavedFileChange,
} from "./hooks/use-annotation-draft";
import { actAndFlush } from "./test-setup/act";
import { requestUrl, stubFetch, at, must } from "./test-setup/assert";
import { AnnotationType } from "./types";
import type { Annotation } from "./types";

const hasDom = typeof document !== "undefined";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PLAN = `# Test Plan

* star bullet

the second step

\`\`\`ts
const a = 1;
\`\`\`
`;

// Deliberately gnarly: fence edits, trailing space, unicode, smart quotes.
// The round trip must be byte-identical or the Direct Edits diff lies.
const EDITED = `# Test Plan

* star bullet — edited

the second step

\`\`\`ts
const a = 2; // touched
\`\`\`

new paragraph with trailing space${" "}
and "smart" quotes…
`;

const ANNOTATION: Annotation = {
  id: "ann-1",
  blockId: "block-2",
  startOffset: 4,
  endOffset: 19,
  type: AnnotationType.COMMENT,
  text: "tighten this step",
  originalText: "the second step",
  createdA: 1_718_000_000_000,
  author: "tater",
};

const SOURCE_SAVE = {
  enabled: true,
  kind: "local-text-file",
  scope: "folder-file",
  path: "/repo/docs/a.md",
  basename: "a.md",
  language: "markdown",
  hash: "sha256:after",
  mtimeMs: 1_718_000_001_000,
  size: 6,
  eol: "lf",
} as const;

const SAVED_FILE_CHANGE: DraftSavedFileChange = {
  key: "file:/repo/docs/a.md",
  path: "/repo/docs/a.md",
  basename: "a.md",
  beforeText: "before\n",
  afterText: "after\n",
  beforeHash: "sha256:before",
  afterHash: "sha256:after",
  sourceSave: SOURCE_SAVE,
};

// Server-side draft key: contentHash of the as-submitted plan, exactly as
// packages/server/index.ts computes it.
const DRAFT_KEY = contentHash(PLAN);
// hook debounce is 500ms
const DEBOUNCE_WAIT_MS = 650;

// ---------------------------------------------------------------------------
// Real-disk fetch shim (mirrors the /api/draft handlers in all three servers)
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
let dataDir = "";
let prevDataDirEnv: string | undefined;

const installFetchShim = () => {
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.startsWith("/api/draft")) {
        const parsedUrl = new URL(url, "http://localhost");
        const method = init?.method ?? "GET";
        if (method === "GET") {
          const data = loadDraft(DRAFT_KEY);
          return await Promise.resolve(
            data
              ? Response.json(data, {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                })
              : Response.json(
                  {
                    found: false,
                    ...(getDraftGeneration(DRAFT_KEY) === null
                      ? {}
                      : { draftGeneration: getDraftGeneration(DRAFT_KEY) }),
                  },
                  {
                    status: 404,
                    headers: { "Content-Type": "application/json" },
                  }
                )
          );
        }
        if (method === "POST") {
          if (typeof init?.body !== "string") {
            throw new TypeError("Expected JSON body");
          }
          const payload: unknown = JSON.parse(init.body);
          if (!isRecord(payload)) {
            throw new TypeError("Expected a draft object");
          }
          saveDraft(DRAFT_KEY, payload);
          return await Promise.resolve(
            Response.json({ ok: true }, { status: 200 })
          );
        }
        if (method === "DELETE") {
          const rawGeneration = parsedUrl.searchParams.get("generation");
          const generation =
            rawGeneration === null ? undefined : Number(rawGeneration);
          deleteDraft(
            DRAFT_KEY,
            generation !== undefined &&
              Number.isFinite(generation) &&
              generation >= 0
              ? generation
              : undefined
          );
          return await Promise.resolve(
            Response.json({ ok: true }, { status: 200 })
          );
        }
      }
      return await Promise.resolve(new Response("Not found", { status: 404 }));
    }
  );
};

beforeAll(() => {
  if (!hasDom) {
    return;
  }
  dataDir = mkdtempSync(nodePath.join(tmpdir(), "plannotator-draft-test-"));
  prevDataDirEnv = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  installFetchShim();
});

afterAll(() => {
  if (!hasDom) {
    return;
  }
  globalThis.fetch = realFetch;
  if (prevDataDirEnv === undefined) {
    delete process.env.PLANNOTATOR_DATA_DIR;
  } else {
    process.env.PLANNOTATOR_DATA_DIR = prevDataDirEnv;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  if (!hasDom) {
    return;
  }
  deleteDraft(DRAFT_KEY);
});

// ---------------------------------------------------------------------------
// Hook harness
// ---------------------------------------------------------------------------

type HookOptions = Parameters<typeof useAnnotationDraft>[0];
type HookResult = ReturnType<typeof useAnnotationDraft>;

const options = (over: Partial<HookOptions> = {}): HookOptions => ({
  annotations: [],
  globalAttachments: [],
  isApiMode: true,
  isSharedSession: false,
  submitted: false,
  ...over,
});

const Harness = ({
  opts,
  resultRef,
}: {
  opts: HookOptions;
  resultRef: { current: HookResult | null };
}) => {
  const result = useAnnotationDraft(opts);
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return null;
};

interface Session {
  result: { readonly current: HookResult };
  rerender: (opts: HookOptions) => Promise<void>;
  unmount: () => Promise<void>;
}

const restoreFrom = (
  session: Session
): ReturnType<HookResult["restoreDraft"]> => {
  let restored: ReturnType<HookResult["restoreDraft"]> | undefined;
  act(() => {
    restored = session.result.current.restoreDraft();
  });
  return must(restored, "restored draft");
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const loadDiskDraft = (): Record<string, unknown> => {
  const raw: unknown = loadDraft(DRAFT_KEY);
  if (!isRecord(raw)) {
    throw new Error("Expected draft object on disk");
  }
  return raw;
};

const tick = async (ms: number) => {
  await act(async () => {
    await delay(ms);
  });
};

/** Mounts a fresh hook instance and flushes the on-mount draft GET. */
const mountSession = async (opts: HookOptions): Promise<Session> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<Harness opts={opts} resultRef={resultRef} />);
  });
  // let the GET .then chain settle (sets hasMountedRef)
  await tick(0);
  return {
    result: {
      get current(): HookResult {
        return must(resultRef.current, "hook result");
      },
    },
    rerender: async (next: HookOptions) => {
      await actAndFlush(() => {
        root.render(<Harness opts={next} resultRef={resultRef} />);
      });
    },
    unmount: async () => {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("direct-edit draft persistence", () => {
  test.skipIf(!hasDom)(
    "full lifecycle: edits + annotation persist to disk and survive a reload",
    async () => {
      // Session 1: an annotation exists and the user has direct edits.
      const s1 = await mountSession(
        options({
          annotations: [ANNOTATION],
          getEditedMarkdown: () => EDITED,
        })
      );
      act(() => {
        s1.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      await s1.unmount();

      // The bytes on disk are the contract between sessions.
      const onDisk = loadDiskDraft();
      expect(onDisk.annotations).toEqual([ANNOTATION]);
      expect(onDisk.editedMarkdown).toBe(EDITED);
      expect(typeof onDisk.ts).toBe("number");

      // Session 2: fresh page — no in-memory state, only the draft on disk.
      const s2 = await mountSession(options());
      expect(s2.result.current.draftBanner).toEqual({
        count: 1,
        timeAgo: "just now",
        hasEdits: true,
      });

      const restored = restoreFrom(s2);
      expect(restored.annotations).toEqual([ANNOTATION]);
      // byte-identical
      expect(restored.editedMarkdown).toBe(EDITED);
      expect(s2.result.current.draftBanner).toBeNull();
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "edits-only draft saves despite zero annotations and banners as edits",
    async () => {
      // Regression trap: the old all-empty skip guard would have dropped this.
      const s1 = await mountSession(
        options({ getEditedMarkdown: () => EDITED })
      );
      act(() => {
        s1.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      await s1.unmount();

      const onDisk = loadDiskDraft();
      expect(onDisk.annotations).toEqual([]);
      expect(onDisk.editedMarkdown).toBe(EDITED);

      const s2 = await mountSession(options());
      expect(s2.result.current.draftBanner).toEqual({
        count: 0,
        timeAgo: "just now",
        hasEdits: true,
      });
      const restored = restoreFrom(s2);
      expect(restored.editedMarkdown).toBe(EDITED);
      expect(restored.annotations).toEqual([]);
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "saved file changes persist and restore after a reload",
    async () => {
      const s1 = await mountSession(
        options({
          getSavedFileChanges: () => [SAVED_FILE_CHANGE],
        })
      );
      act(() => {
        s1.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      await s1.unmount();

      const onDisk = loadDiskDraft();
      expect(onDisk.savedFileChanges).toEqual([SAVED_FILE_CHANGE]);
      expect(onDisk.editedDocuments).toBeUndefined();

      const s2 = await mountSession(options());
      expect(s2.result.current.draftBanner).toEqual({
        count: 0,
        timeAgo: "just now",
        hasEdits: true,
      });

      const restored = restoreFrom(s2);
      expect(restored.savedFileChanges).toEqual([SAVED_FILE_CHANGE]);
      expect(restored.editedDocuments).toEqual([]);
      expect(restored.editedMarkdown).toBeNull();
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "dirty source drafts carry their already-saved edit context",
    async () => {
      const dirtyWithSavedChange: DraftEditedDocument = {
        key: SAVED_FILE_CHANGE.key,
        sourceSave: SOURCE_SAVE,
        sessionOpenText: SAVED_FILE_CHANGE.beforeText,
        diskBaseline: SAVED_FILE_CHANGE.afterText,
        currentText: "after\nmore unsaved work\n",
        savedChange: SAVED_FILE_CHANGE,
      };

      const s1 = await mountSession(
        options({
          getEditedDocuments: () => [dirtyWithSavedChange],
          getSavedFileChanges: () => [SAVED_FILE_CHANGE],
        })
      );
      act(() => {
        s1.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      await s1.unmount();

      const s2 = await mountSession(options());
      const restored = restoreFrom(s2);

      expect(restored.editedDocuments).toEqual([dirtyWithSavedChange]);
      expect(restored.savedFileChanges).toEqual([SAVED_FILE_CHANGE]);
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "bad saved-change metadata does not drop the dirty source draft",
    async () => {
      const dirtyDraft = {
        key: SAVED_FILE_CHANGE.key,
        sourceSave: SOURCE_SAVE,
        sessionOpenText: SAVED_FILE_CHANGE.beforeText,
        diskBaseline: SAVED_FILE_CHANGE.afterText,
        currentText: "after\nmore unsaved work\n",
        savedChange: { key: SAVED_FILE_CHANGE.key },
      };
      saveDraft(DRAFT_KEY, {
        annotations: [],
        globalAttachments: [],
        editedDocuments: [dirtyDraft],
        ts: Date.now(),
      });

      const session = await mountSession(options());
      const restored = restoreFrom(session);

      expect(restored.editedDocuments).toEqual([
        {
          key: dirtyDraft.key,
          sourceSave: SOURCE_SAVE,
          sessionOpenText: dirtyDraft.sessionOpenText,
          diskBaseline: dirtyDraft.diskBaseline,
          currentText: dirtyDraft.currentText,
        },
      ]);
      expect(restored.savedFileChanges).toEqual([]);
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "dirty source drafts restore older nested saved-change records from the document source",
    async () => {
      const { sourceSave: _sourceSave, ...olderSavedChange } =
        SAVED_FILE_CHANGE;
      const dirtyDraft = {
        key: SAVED_FILE_CHANGE.key,
        sourceSave: SOURCE_SAVE,
        sessionOpenText: SAVED_FILE_CHANGE.beforeText,
        diskBaseline: SAVED_FILE_CHANGE.afterText,
        currentText: "after\nmore unsaved work\n",
        savedChange: olderSavedChange,
      };
      saveDraft(DRAFT_KEY, {
        annotations: [],
        globalAttachments: [],
        editedDocuments: [dirtyDraft],
        ts: Date.now(),
      });

      const session = await mountSession(options());
      const restored = restoreFrom(session);

      expect(restored.editedDocuments).toEqual([
        {
          key: dirtyDraft.key,
          sourceSave: SOURCE_SAVE,
          sessionOpenText: dirtyDraft.sessionOpenText,
          diskBaseline: dirtyDraft.diskBaseline,
          currentText: dirtyDraft.currentText,
          savedChange: SAVED_FILE_CHANGE,
        },
      ]);
      expect(restored.savedFileChanges).toEqual([]);
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "discarding everything deletes the draft from disk",
    async () => {
      // The user committed edits, then discarded them (no annotations either).
      // A stale draft must not resurrect the discarded content on refresh.
      const edits: { value: string | null } = { value: EDITED };
      const session = await mountSession(
        options({ getEditedMarkdown: () => edits.value })
      );
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).not.toBeNull();

      // discard (App's handleDiscardEdits nulls the ref…)
      edits.value = null;
      act(() => {
        session.result.current.scheduleDraftSave();
        // …then schedules
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await session.unmount();

      const s2 = await mountSession(options());
      expect(s2.result.current.draftBanner).toBeNull();
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "clearing saved file changes deletes an edits-only draft",
    async () => {
      const saved: { value: DraftSavedFileChange[] } = {
        value: [SAVED_FILE_CHANGE],
      };
      const session = await mountSession(
        options({ getSavedFileChanges: () => saved.value })
      );
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).not.toBeNull();

      saved.value = [];
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "legacy tuple drafts still load, with no edits",
    async () => {
      saveDraft(DRAFT_KEY, {
        a: [["C", "orig text", "a comment", null]],
        ts: Date.now(),
      });

      const session = await mountSession(options());
      expect(session.result.current.draftBanner).toEqual({
        count: 1,
        timeAgo: "just now",
        hasEdits: false,
      });
      const restored = restoreFrom(session);
      expect(restored.editedMarkdown).toBeNull();
      expect(restored.annotations).toHaveLength(1);
      expect(at(restored.annotations, 0).originalText).toBe("orig text");
      expect(at(restored.annotations, 0).text).toBe("a comment");
      expect(at(restored.annotations, 0).type).toBe(AnnotationType.COMMENT);
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "closing the page flushes a pending save — no lost debounce window",
    async () => {
      // Tab close inside the 500ms debounce would silently drop the last
      // keystrokes; pagehide/visibilitychange must flush the pending save.
      const session = await mountSession(
        options({
          annotations: [ANNOTATION],
          getEditedMarkdown: () => EDITED,
        })
      );
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      // debounce hasn't elapsed
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await actAndFlush(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      // immediate — far inside the 500ms window
      await tick(0);
      const onDisk = loadDiskDraft();
      expect(onDisk.editedMarkdown).toBe(EDITED);
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "submitting cancels a pending save — no ghost draft after approve",
    async () => {
      // The server deletes the draft when handling approve/deny. A debounced
      // save landing after that would re-create it and ghost a "Draft
      // Recovered" banner into the NEXT session for this same plan.
      const session = await mountSession(
        options({
          annotations: [ANNOTATION],
          getEditedMarkdown: () => EDITED,
        })
      );
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      // Submit lands inside the debounce window.
      await session.rerender(
        options({
          annotations: [ANNOTATION],
          getEditedMarkdown: () => EDITED,
          submitted: true,
        })
      );
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "fresh session after a tombstone saves with a newer draft generation",
    async () => {
      deleteDraft(DRAFT_KEY, 2);

      const session = await mountSession(
        options({
          annotations: [ANNOTATION],
          getEditedMarkdown: () => EDITED,
        })
      );
      expect(session.result.current.getDraftGeneration()).toBeGreaterThan(2);
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);

      const onDisk = loadDiskDraft();
      expect(onDisk.draftGeneration).toBeGreaterThan(2);
      expect(onDisk.annotations).toEqual([ANNOTATION]);
      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "restored generated drafts continue saving with newer generations",
    async () => {
      const original = { ...ANNOTATION, text: "old note" };
      const updated = { ...ANNOTATION, text: "updated note" };
      deleteDraft(DRAFT_KEY, 2);
      saveDraft(DRAFT_KEY, {
        annotations: [original],
        globalAttachments: [],
        draftGeneration: 3,
        ts: Date.now(),
      });

      const session = await mountSession(options());
      expect(session.result.current.draftBanner).toEqual({
        count: 1,
        timeAgo: "just now",
        hasEdits: false,
      });
      act(() => {
        session.result.current.restoreDraft();
      });
      await session.rerender(options({ annotations: [updated] }));
      act(() => {
        session.result.current.scheduleDraftSave();
      });
      await tick(DEBOUNCE_WAIT_MS);

      const onDisk = loadDiskDraft();
      expect(onDisk.draftGeneration).toBeGreaterThan(3);
      expect(onDisk.annotations).toEqual([updated]);
      await session.unmount();
    }
  );
});
