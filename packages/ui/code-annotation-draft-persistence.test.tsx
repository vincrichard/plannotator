/**
 * Draft persistence tests for the code-review annotation autosave
 * (useCodeAnnotationDraft), exercising the REAL stack: the actual hook mounted
 * in React on one side, the actual saveDraft/loadDraft/deleteDraft disk layer
 * (packages/shared/draft.ts) on the other, joined by a fetch shim that mirrors
 * the review server's /api/draft pass-through handlers.
 *
 * Regression guard for #948: deleting every annotation must remove the draft
 * from disk (not leave a stale one that the recovery banner re-offers on
 * refresh). Also guards that a fresh, unengaged session never deletes an
 * unrestored draft sitting on disk at mount.
 *
 * Requires DOM_TESTS=1 (happy-dom preload). Run:
 *   DOM_TESTS=1 bun test codeAnnotationDraftPersistence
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
  getDraftGeneration,
} from "../shared/draft";
import {
  resetDraftTransport,
  setDraftTransport,
} from "./hooks/use-annotation-draft";
import { useCodeAnnotationDraft } from "./hooks/use-code-annotation-draft";
import { actAndFlush } from "./test-setup/act";
import { requestUrl, stubFetch, must } from "./test-setup/assert";
import type { CodeAnnotation } from "./types";

const hasDom = typeof document !== "undefined";

const DRAFT_KEY = "code-annotation-draft-test";
// hook debounce is 500ms
const DEBOUNCE_WAIT_MS = 650;

interface SavedDraftShape {
  autoViewSuppressed?: string[];
  codeAnnotations?: { id: string }[];
  draftGeneration?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readSavedDraft = (key: string): SavedDraftShape | null => {
  const raw = loadDraft(key);
  if (!isRecord(raw)) {
    return null;
  }
  const out: SavedDraftShape = {};
  if (Array.isArray(raw.codeAnnotations)) {
    out.codeAnnotations = raw.codeAnnotations.filter(
      (item): item is { id: string } =>
        isRecord(item) && typeof item.id === "string"
    );
  }
  if (Array.isArray(raw.autoViewSuppressed)) {
    out.autoViewSuppressed = raw.autoViewSuppressed.filter(
      (item): item is string => typeof item === "string"
    );
  }
  if (typeof raw.draftGeneration === "number") {
    out.draftGeneration = raw.draftGeneration;
  }
  return out;
};

const ANNOTATION: CodeAnnotation = {
  id: "a1",
  filePath: "src/index.ts",
  lineStart: 10,
  lineEnd: 10,
  side: "new",
  type: "comment",
  text: "fix this",
  createdAt: 1,
  originalCode: "const x = 1;",
};

// ---------------------------------------------------------------------------
// Real-disk fetch shim (mirrors the review server's /api/draft handlers)
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
let dataDir = "";
let prevDataDirEnv: string | undefined;
// Records every /api/draft request so tests can assert on what the hook actually
// sent (e.g. that an external-annotation clear issued no DELETE).
const draftCalls: { method: string; url: string }[] = [];

const installFetchShim = () => {
  globalThis.fetch = stubFetch(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.startsWith("/api/draft")) {
        const parsedUrl = new URL(url, "http://localhost");
        const method = init?.method ?? "GET";
        draftCalls.push({ method, url });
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
  dataDir = mkdtempSync(
    nodePath.join(tmpdir(), "plannotator-code-draft-test-")
  );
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
  draftCalls.length = 0;
});

// ---------------------------------------------------------------------------
// Hook harness (the review hook is reactive — it autosaves on prop change)
// ---------------------------------------------------------------------------

type HookOptions = Parameters<typeof useCodeAnnotationDraft>[0];
type HookResult = ReturnType<typeof useCodeAnnotationDraft>;

const options = (over: Partial<HookOptions> = {}): HookOptions => ({
  annotations: [],
  viewedFiles: new Set<string>(),
  isApiMode: true,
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
  const result = useCodeAnnotationDraft(opts);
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

const tick = async (ms: number) => {
  await act(async () => {
    await delay(ms);
  });
};

const mountSession = async (opts: HookOptions): Promise<Session> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<Harness opts={opts} resultRef={resultRef} />);
  });
  // let the on-mount GET .then chain settle (sets hasMountedRef)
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

describe("code-review annotation draft persistence", () => {
  test.skipIf(!hasDom)(
    "a viewed-only draft is offered if independent progress becomes unavailable after loading",
    async () => {
      saveDraft(DRAFT_KEY, {
        viewedFiles: ["a.ts"],
        autoViewSuppressed: ["b.ts"],
        ts: Date.now(),
      });
      const s = await mountSession(options({ persistViewedFiles: false }));
      expect(s.result.current.draftBanner).toBeNull();
      await s.rerender(options({ persistViewedFiles: true }));
      expect(s.result.current.draftBanner?.viewedCount).toBe(1);
      const restoredRef: {
        current: ReturnType<HookResult["restoreDraft"]> | null;
      } = { current: null };
      await actAndFlush(() => {
        restoredRef.current = s.result.current.restoreDraft();
      });
      const restored = must(restoredRef.current, "restored");
      expect(restored.viewedFiles).toEqual(["a.ts"]);
      expect(restored.autoViewSuppressed).toEqual(["b.ts"]);
      await s.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "independent progress never restores legacy viewed marks or puts them in annotation drafts",
    async () => {
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        viewedFiles: ["stale.ts"],
        autoViewSuppressed: ["stale.ts"],
        ts: Date.now(),
      });
      const s = await mountSession(options({ persistViewedFiles: false }));
      expect(s.result.current.draftBanner?.viewedCount).toBe(0);
      const restoredRef: {
        current: ReturnType<HookResult["restoreDraft"]> | null;
      } = { current: null };
      await actAndFlush(() => {
        restoredRef.current = s.result.current.restoreDraft();
      });
      const restored = must(restoredRef.current, "restored");
      expect(restored.annotations).toHaveLength(1);
      expect(restored.viewedFiles).toEqual([]);
      expect(restored.autoViewSuppressed).toEqual([]);
      await s.rerender(
        options({
          persistViewedFiles: false,
          annotations: [ANNOTATION],
          viewedFiles: new Set(["fresh.ts"]),
        })
      );
      await tick(DEBOUNCE_WAIT_MS);
      const saved = loadDraft(DRAFT_KEY);
      expect(saved).toMatchObject({
        codeAnnotations: [ANNOTATION],
      });
      expect(saved).not.toHaveProperty("viewedFiles");
      await s.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "deleting every annotation removes the draft so it does not resurrect (#948)",
    async () => {
      // Session 1: mount empty (lets the on-mount GET settle so hasMountedRef is
      // set), then the user adds an annotation -> it autosaves to disk.
      const s1 = await mountSession(options());
      await s1.rerender(options({ annotations: [ANNOTATION] }));
      await tick(DEBOUNCE_WAIT_MS);
      const afterSave = must(readSavedDraft(DRAFT_KEY), "afterSave");
      expect(afterSave.codeAnnotations).toHaveLength(1);

      // User deletes the last annotation -> list empty. Pre-fix the autosave
      // skipped, leaving the stale draft on disk; now it must delete it.
      await s1.rerender(options({ annotations: [] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await s1.unmount();

      // Session 2: fresh page -> no draft on disk -> no recovery banner.
      const s2 = await mountSession(options());
      expect(s2.result.current.draftBanner).toBeNull();
      await s2.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "external (source-tagged) annotation churn does not arm engagement or delete the draft",
    async () => {
      // External-tool annotations (SSE-sourced) arrive via allAnnotations without
      // user action. They must NOT count as "the user had content", or clearing
      // them would fire a tombstone delete. (Regression guard for the engagement
      // signal being keyed on user-authored annotations only.)
      const EXTERNAL = {
        ...ANNOTATION,
        id: "ext1",
        source: "eslint",
      };

      const s = await mountSession(options());
      // External annotation appears, then disappears — pure external churn.
      await s.rerender(options({ annotations: [EXTERNAL] }));
      await tick(DEBOUNCE_WAIT_MS);
      await s.rerender(options({ annotations: [] }));
      await tick(DEBOUNCE_WAIT_MS);

      // Engagement is keyed on user-authored annotations, so the external clear must
      // NOT have issued an empty-state DELETE. (If external annotations armed the
      // flag, a draft holding real user work in an interleaved session could be
      // wiped.) Assert directly on the wire: no DELETE was sent.
      expect(draftCalls.filter((c) => c.method === "DELETE")).toHaveLength(0);
      await s.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "a fresh, unengaged session does not delete an unrestored draft on disk",
    async () => {
      // A draft from a previous session sits on disk.
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        viewedFiles: [],
        draftGeneration: 1,
        ts: Date.now(),
      });

      // Mount fresh: the user has NOT restored, so annotations are empty. The
      // empty-state autosave must NOT fire a delete (the guard keys on having had
      // annotations this session, which we haven't).
      const s = await mountSession(options());
      expect(s.result.current.draftBanner).toEqual({
        count: 1,
        viewedCount: 0,
        timeAgo: "just now",
      });

      // Re-render still-empty (new Set identity) to actually run the autosave
      // effect through the guard path, then wait past the debounce.
      await s.rerender(options({ viewedFiles: new Set<string>() }));
      await tick(DEBOUNCE_WAIT_MS);

      // The unrestored draft survives — the banner can still offer it.
      const stillThere = must(readSavedDraft(DRAFT_KEY), "stillThere");
      expect(stillThere.codeAnnotations).toHaveLength(1);
      await s.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "auto-view suppression round-trips, and an older draft without it restores empty",
    async () => {
      // Guards the "come back to this" contract across a reload: a file the
      // reviewer un-viewed must still be off-limits to auto-view after the draft
      // comes back. The second half guards backward compatibility — a draft
      // written before the field must restore, not throw or resurrect state.
      const s1 = await mountSession(options());
      await s1.rerender(
        options({
          annotations: [ANNOTATION],
          viewedFiles: new Set(["src/a.ts"]),
          autoViewSuppressed: new Set(["src/b.ts"]),
        })
      );
      await tick(DEBOUNCE_WAIT_MS);
      const saved = must(readSavedDraft(DRAFT_KEY), "saved");
      expect(saved.autoViewSuppressed).toEqual(["src/b.ts"]);
      await s1.unmount();

      const s2 = await mountSession(options());
      // restoreDraft clears the banner, so it is a state update like any other.
      let restoredSuppressed: string[] = [];
      await actAndFlush(() => {
        restoredSuppressed =
          s2.result.current.restoreDraft().autoViewSuppressed;
      });
      expect(restoredSuppressed).toEqual(["src/b.ts"]);
      await s2.unmount();

      // A draft written by a build that predates the field.
      deleteDraft(DRAFT_KEY);
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        viewedFiles: ["src/a.ts"],
        draftGeneration: 1,
        ts: Date.now(),
      });
      const s3 = await mountSession(options());
      let restored = {
        viewedFiles: [] as string[],
        autoViewSuppressed: [] as string[],
      };
      await actAndFlush(() => {
        restored = s3.result.current.restoreDraft();
      });
      expect(restored.viewedFiles).toEqual(["src/a.ts"]);
      expect(restored.autoViewSuppressed).toEqual([]);
      await s3.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "suppression alone does not keep an otherwise empty draft alive",
    async () => {
      // Deliberate edge (#948 semantics stay untouched): the un-view set is not
      // content. A session with nothing but suppression is still empty and still
      // tombstones, so clear-everything keeps meaning what it means today.
      const s = await mountSession(options());
      await s.rerender(options({ annotations: [ANNOTATION] }));
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).not.toBeNull();

      await s.rerender(
        options({ annotations: [], autoViewSuppressed: new Set(["src/b.ts"]) })
      );
      await tick(DEBOUNCE_WAIT_MS);
      expect(loadDraft(DRAFT_KEY)).toBeNull();
      await s.unmount();
    }
  );
});

describe("PR draft served for a changed patch (#1590)", () => {
  test.skipIf(!hasDom)(
    "restoreDraft reports the server patchChanged flag so the host re-checks anchors; absent means false",
    async () => {
      // The review server adds patchChanged when it serves a PR draft through
      // the target key for a different patch. Losing it on the way through the
      // hook would restore stale line comments as if nothing had moved.
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        draftGeneration: 1,
        ts: Date.now(),
        patchChanged: true,
      });
      const s = await mountSession(options());
      expect(s.result.current.draftBanner).not.toBeNull();
      const restoredRef: {
        current: ReturnType<HookResult["restoreDraft"]> | null;
      } = { current: null };
      await actAndFlush(() => {
        restoredRef.current = s.result.current.restoreDraft();
      });
      const restored = must(restoredRef.current, "restored");
      expect(restored.patchChanged).toBe(true);
      expect(restored.annotations).toHaveLength(1);
      await s.unmount();

      deleteDraft(DRAFT_KEY);
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        draftGeneration: 1,
        ts: Date.now(),
      });
      const s2 = await mountSession(options());
      const plainRef: {
        current: ReturnType<HookResult["restoreDraft"]> | null;
      } = { current: null };
      await actAndFlush(() => {
        plainRef.current = s2.result.current.restoreDraft();
      });
      expect(must(plainRef.current, "plain").patchChanged).toBe(false);
      await s2.unmount();
    }
  );
});

const diskIds = () =>
  (readSavedDraft(DRAFT_KEY)?.codeAnnotations ?? []).map((a) => a.id);

const mountHost = async (
  initial: CodeAnnotation[],
  extra: Partial<HookOptions> = {}
): Promise<Host> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  const control: {
    setAnnotations?: React.Dispatch<React.SetStateAction<CodeAnnotation[]>>;
    setViewed?: React.Dispatch<React.SetStateAction<Set<string>>>;
    annotations: CodeAnnotation[];
  } = { annotations: initial };
  const MergingHost = () => {
    const [annotations, setAnnotations] =
      React.useState<CodeAnnotation[]>(initial);
    const [viewedFiles, setViewedFiles] = React.useState<Set<string>>(
      new Set()
    );
    const result = useCodeAnnotationDraft(
      options({
        annotations,
        viewedFiles,
        onDraftTargetMerge: (items) => {
          setAnnotations((prev) => [...prev, ...items.annotations]);
        },
        ...extra,
      })
    );
    React.useLayoutEffect(() => {
      control.setAnnotations = setAnnotations;
      control.setViewed = setViewedFiles;
      control.annotations = annotations;
      resultRef.current = result;
    }, [annotations, result]);
    return null;
  };
  const root = createRoot(host);
  await actAndFlush(() => {
    root.render(<MergingHost />);
  });
  await tick(0);
  return {
    result: {
      get current(): HookResult {
        return must(resultRef.current, "hook result");
      },
    },
    ids: () => control.annotations.map((a) => a.id),
    setAnnotations: async (next) => {
      await actAndFlush(() => {
        must(control.setAnnotations, "setAnnotations")(next);
      });
    },
    setViewed: async (next) => {
      await actAndFlush(() => {
        must(control.setViewed, "setViewed")(next);
      });
    },
    adopt: async (state) => {
      await actAndFlush(() => {
        must(resultRef.current, "hook result").adoptDraftTarget(state);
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

const ann = (id: string) => ({ ...ANNOTATION, id });

// A host that behaves like the review App: it owns the annotation list,
// appends whatever the hook auto-merges after a switch, and can be edited.
interface Host {
  result: { readonly current: HookResult };
  ids: () => string[];
  setAnnotations: (next: CodeAnnotation[]) => Promise<void>;
  setViewed: (next: Set<string>) => Promise<void>;
  adopt: (state: {
    found: boolean;
    draftGeneration: number | null;
  }) => Promise<void>;
  unmount: () => Promise<void>;
}

// A transport whose loads resolve only when the test says so, so a slow
// B load can be made to land after the switch to C.
const deferredTransport = () => {
  const loads: ((v: { data: unknown; generation: number | null }) => void)[] =
    [];
  const saves: { codeAnnotations?: { id: string }[] }[] = [];
  setDraftTransport({
    load: async () => {
      const pending = Promise.withResolvers<{
        data: unknown;
        generation: number | null;
      }>();
      loads.push(pending.resolve);
      return await pending.promise;
    },
    save: async (body) => {
      saves.push(body);
      await Promise.resolve();
    },
    remove: async () => {},
  });
  return { loads, saves };
};

// A transport whose target loads follow a script: each entry answers one
// load call ('fail' rejects, 'hang' never settles, otherwise resolves).
const scriptedTransport = (script: ("fail" | "hang" | { data: unknown })[]) => {
  const saves: { codeAnnotations?: { id: string }[] }[] = [];
  let calls = 0;
  setDraftTransport({
    load: async () => {
      calls += 1;
      if (calls === 1) {
        return await Promise.resolve({ data: null, generation: null });
        // page-load GET
      }
      const step = script.shift() ?? "fail";
      if (step === "fail") {
        return await Promise.reject(new Error("offline"));
      }
      if (step === "hang") {
        return await Promise.withResolvers<never>().promise;
      }
      return await Promise.resolve({ data: step.data, generation: null });
    },
    save: async (body) => {
      saves.push(body);
      await Promise.resolve();
    },
    remove: async () => {},
  });
  return { saves, loadCalls: () => calls - 1 };
};

describe("in-place switch onto another draft target (#1590)", () => {
  test.skipIf(!hasDom)(
    "adopting the target floor lets the next autosave land past an old tombstone",
    async () => {
      const h = await mountHost([]);
      // The target just switched onto was submitted at generation 40 earlier.
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ANNOTATION],
        draftGeneration: 39,
        ts: Date.now(),
      });
      deleteDraft(DRAFT_KEY, 40);
      await h.adopt({ found: false, draftGeneration: 40 });
      await h.setAnnotations([ann("new-after-switch")]);
      await tick(DEBOUNCE_WAIT_MS);
      const saved = must(readSavedDraft(DRAFT_KEY), "saved");
      expect(diskIds()).toEqual(["new-after-switch"]);
      expect(saved.draftGeneration).toBeGreaterThan(40);
      await h.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "no edit: the switch merges the target's unsent items into the session and saves both, with no blocking banner",
    async () => {
      const h = await mountHost([ann("mine")]);
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ann("waiting-on-b")],
        draftGeneration: 12,
        ts: Date.now(),
      });
      await h.adopt({ found: true, draftGeneration: 12 });
      // the switch replaces viewed files
      await h.setViewed(new Set(["src/b.ts"]));
      await tick(DEBOUNCE_WAIT_MS);
      expect(h.ids()).toEqual(["mine", "waiting-on-b"]);
      expect(diskIds()).toEqual(["mine", "waiting-on-b"]);
      expect(h.result.current.draftBanner).toBeNull();
      // Nothing is left waiting: later edits keep saving.
      await h.setAnnotations([ann("mine"), ann("waiting-on-b"), ann("later")]);
      await tick(DEBOUNCE_WAIT_MS);
      expect(diskIds()).toEqual(["mine", "waiting-on-b", "later"]);
      await h.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "an emptied session does not delete the target's draft; its items are merged in instead",
    async () => {
      const h = await mountHost([]);
      await h.setAnnotations([ann("mine")]);
      // engaged, then emptied
      await h.setAnnotations([]);
      await tick(DEBOUNCE_WAIT_MS);
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ann("waiting-on-b")],
        draftGeneration: 20,
        ts: Date.now(),
      });
      await h.adopt({ found: true, draftGeneration: 20 });
      await h.setViewed(new Set());
      await tick(DEBOUNCE_WAIT_MS);
      expect(h.ids()).toEqual(["waiting-on-b"]);
      expect(diskIds()).toEqual(["waiting-on-b"]);
      await h.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "a comment deleted this session is not merged back from a target saved before the delete",
    async () => {
      const h = await mountHost([ann("keep"), ann("x")]);
      // x deleted
      await h.setAnnotations([ann("keep")]);
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ann("keep"), ann("x"), ann("y")],
        draftGeneration: 30,
        ts: Date.now(),
      });
      await h.adopt({ found: true, draftGeneration: 30 });
      await tick(0);
      expect(h.ids()).toEqual(["keep", "y"]);
      await h.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "switching back onto a target holding only this session's own items merges nothing",
    async () => {
      let merges = 0;
      const s = await mountSession(
        options({
          annotations: [ann("mine")],
          onDraftTargetMerge: () => {
            merges += 1;
          },
        })
      );
      saveDraft(DRAFT_KEY, {
        codeAnnotations: [ann("mine")],
        draftGeneration: 3,
        ts: Date.now(),
      });
      await actAndFlush(() => {
        s.result.current.adoptDraftTarget({ found: true, draftGeneration: 3 });
      });
      await tick(0);
      expect(merges).toBe(0);
      expect(s.result.current.draftBanner).toBeNull();
      await s.unmount();
    }
  );

  describe("switching again while the previous target's load is still in flight", () => {
    afterEach(() => {
      resetDraftTransport();
    });

    test.skipIf(!hasDom)(
      "A→B(draft, slow)→C(no draft): nothing stale is merged, and C keeps saving",
      async () => {
        const t = deferredTransport();
        const h = await mountHost([ann("mine")]);
        // the page-load GET
        t.loads.shift()?.({ data: null, generation: null });
        await tick(0);
        // B: load in flight
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(["b.ts"]));
        // C
        await h.adopt({ found: false, draftGeneration: null });
        await h.setAnnotations([ann("mine"), ann("on-c")]);
        await tick(DEBOUNCE_WAIT_MS);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
          "on-c",
        ]);
        // B's load finally lands: ignored.
        await actAndFlush(() => {
          t.loads.shift()?.({
            data: {
              codeAnnotations: [ann("stale-b")],
              draftGeneration: 5,
              ts: 1,
            },
            generation: null,
          });
        });
        await tick(0);
        expect(h.ids()).toEqual(["mine", "on-c"]);
        expect(h.result.current.draftBanner).toBeNull();
        await h.unmount();
      }
    );

    test.skipIf(!hasDom)(
      "A→B(draft, slow)→C(draft): only C's items merge; B resolving late is ignored",
      async () => {
        const t = deferredTransport();
        const h = await mountHost([ann("mine")]);
        t.loads.shift()?.({ data: null, generation: null });
        await tick(0);
        // B
        await h.adopt({ found: true, draftGeneration: 5 });
        // C
        await h.adopt({ found: true, draftGeneration: 7 });
        const bLoad = must(t.loads.shift(), "bLoad");
        const cLoad = must(t.loads.shift(), "cLoad");
        await actAndFlush(() => {
          cLoad({
            data: { codeAnnotations: [ann("on-c")], draftGeneration: 7, ts: 1 },
            generation: null,
          });
        });
        await actAndFlush(() => {
          bLoad({
            data: {
              codeAnnotations: [ann("stale-b")],
              draftGeneration: 5,
              ts: 1,
            },
            generation: null,
          });
        });
        await tick(DEBOUNCE_WAIT_MS);
        expect(h.ids()).toEqual(["mine", "on-c"]);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
          "on-c",
        ]);
        await h.unmount();
      }
    );
    const bDraft = {
      data: {
        codeAnnotations: [{ ...ANNOTATION, id: "waiting-on-b" }],
        draftGeneration: 5,
        ts: 1,
      },
    };

    test.skipIf(!hasDom)(
      "a failed read is retried once; when the retry succeeds the draft merges and saving resumes",
      async () => {
        const t = scriptedTransport(["fail", bDraft]);
        const h = await mountHost([ann("mine")]);
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(["b.ts"]));
        await tick(DEBOUNCE_WAIT_MS);
        expect(t.loadCalls()).toBe(2);
        expect(h.ids()).toEqual(["mine", "waiting-on-b"]);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
          "waiting-on-b",
        ]);
        await h.unmount();
      }
    );

    test.skipIf(!hasDom)(
      "a hung read times out into the same retry path instead of pausing autosave",
      async () => {
        const t = scriptedTransport(["hang", bDraft]);
        const h = await mountHost([ann("mine")], { targetLoadTimeoutMs: 50 });
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(["b.ts"]));
        // the 50ms timeout fires; the retry reads B and merges
        await tick(100);
        await tick(DEBOUNCE_WAIT_MS);
        expect(h.ids()).toEqual(["mine", "waiting-on-b"]);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
          "waiting-on-b",
        ]);
        await h.unmount();
      }
    );

    test.skipIf(!hasDom)(
      "when both attempts fail the unread draft is never overwritten; the next change retries the read and saves once it succeeds",
      async () => {
        // Initial read: two failures. The switch's own save attempt re-reads:
        // two more failures. The next edit's save attempt re-reads: success.
        const t = scriptedTransport(["fail", "fail", "fail", "fail", bDraft]);
        const h = await mountHost([ann("mine")]);
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(["b.ts"]));
        await tick(DEBOUNCE_WAIT_MS);
        // nothing written over B's unread draft
        expect(t.saves).toEqual([]);
        // The reviewer keeps working: the next save attempt re-reads B first.
        await h.setAnnotations([ann("mine"), ann("later")]);
        // this save attempt re-reads B and merges
        await tick(DEBOUNCE_WAIT_MS);
        // then the merged state is saved
        await tick(DEBOUNCE_WAIT_MS);
        expect(h.ids()).toEqual(["mine", "later", "waiting-on-b"]);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
          "later",
          "waiting-on-b",
        ]);
        await h.unmount();
      }
    );

    test.skipIf(!hasDom)(
      "an unreadable target does not block the session: switching on resumes saving under the next target",
      async () => {
        const t = scriptedTransport(["fail", "fail"]);
        const h = await mountHost([ann("mine")]);
        await h.adopt({ found: true, draftGeneration: 5 });
        await h.setViewed(new Set(["b.ts"]));
        await tick(DEBOUNCE_WAIT_MS);
        expect(t.saves).toEqual([]);
        // on to C
        await h.adopt({ found: false, draftGeneration: null });
        await tick(DEBOUNCE_WAIT_MS);
        expect(t.saves.at(-1)?.codeAnnotations?.map((a) => a.id)).toEqual([
          "mine",
        ]);
        await h.unmount();
      }
    );
  });
});

test.skipIf(!hasDom)(
  "automatic discussion recovery waits for the initial draft and its restore decision",
  async () => {
    const pending = Promise.withResolvers<{
      data: unknown;
      generation: number;
    }>();
    const saves: { codeAnnotations?: { id: string }[] }[] = [];
    setDraftTransport({
      load: async () => await pending.promise,
      save: async (data) => {
        saves.push(data);
        await Promise.resolve();
      },
      remove: async () => {},
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const control: { result?: HookResult; restore?: () => void } = {};
    const converted = { ...ANNOTATION, id: "discussion-converted" };
    const RecoveryHost = () => {
      const [annotations, setAnnotations] = React.useState<CodeAnnotation[]>(
        []
      );
      const result = useCodeAnnotationDraft(options({ annotations }));
      const ready = result.initialDraftChecked && !result.draftBanner;
      const [wasReady, setWasReady] = React.useState(false);
      if (ready !== wasReady) {
        setWasReady(ready);
        if (ready && !annotations.some((item) => item.id === converted.id)) {
          setAnnotations([...annotations, converted]);
        }
      }
      React.useLayoutEffect(() => {
        control.result = result;
        control.restore = () => {
          setAnnotations(result.restoreDraft().annotations);
        };
      });
      return null;
    };
    try {
      await actAndFlush(() => {
        root.render(<RecoveryHost />);
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(must(control.result).initialDraftChecked).toBe(false);
      expect(saves).toHaveLength(0);
      await actAndFlush(() => {
        pending.resolve({
          data: { codeAnnotations: [ANNOTATION], ts: Date.now() },
          generation: 0,
        });
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(must(control.result).draftBanner?.count).toBe(1);
      expect(saves).toHaveLength(0);
      await actAndFlush(() => {
        must(control.restore)();
      });
      await tick(DEBOUNCE_WAIT_MS);
      expect(
        saves.at(-1)?.codeAnnotations?.map((annotation) => annotation.id)
      ).toEqual([ANNOTATION.id, converted.id]);
    } finally {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
      resetDraftTransport();
    }
  }
);
