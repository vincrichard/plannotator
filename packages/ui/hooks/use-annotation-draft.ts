import { requireRecord, isRecord } from "@plannotator/core/project";
import type { SourceSaveCapability } from "@plannotator/core/source-save";
import {
  useLayoutEffect,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";

import type { Annotation, CodeAnnotation, ImageAttachment } from "../types";
/**
 * Auto-save annotation drafts to the server.
 *
 * Stores full Annotation[] objects directly (preserving all fields
 * including `source`, `id`, offsets, and meta). On mount, checks for
 * an existing draft and exposes banner state for the UI to offer restoration.
 *
 * Direct edits persist alongside annotations: the host supplies a
 * `getEditedMarkdown` getter (the live editor buffer or last committed edit,
 * null when none) and calls `scheduleDraftSave()` on edit activity. The
 * getter is read at save time, not reactively, so per-keystroke saves don't
 * require pushing the full document through React state.
 *
 * Backward compatible: loads old tuple-serialized drafts via fromShareable().
 */
import { createComposerDraftStore } from "../utils/composer-drafts";
import {
  isAnnotation,
  isCodeAnnotation,
  isAttachment,
  isEditableSource,
  readList,
} from "../utils/draft-payload";
import { noteServerSessionMismatch } from "../utils/server-session";
import { readSharePayload } from "../utils/share-payload";
import { fromShareable, parseShareableImages } from "../utils/sharing";
import type { ShareableAnnotation } from "../utils/sharing";
import type { CallbackResult } from "../utils/values";
import { requireValue } from "../utils/values";

const DEBOUNCE_MS = 500;

/**
 * Transport for persisting annotation/edit drafts. The default reproduces
 * Plannotator's `/api/draft` server protocol verbatim. A host (e.g. Workspaces)
 * may override it to persist drafts through its own backend.
 *
 * CONTRACT — a host overriding this MUST preserve the 3-party generation
 * protocol or ghost drafts resurrect:
 *  - `save` must be best-effort on page close (the default uses `keepalive`
 *    with a retry-without-keepalive on failure, gated by a generation match).
 *  - `remove(generation)` is a generation-gated TOMBSTONE: the host's store
 *    must reject any later `save` whose `draftGeneration` is <= the deleted
 *    generation (delete-on-submit + tombstoning). The hook pre-increments
 *    `draftGeneration` and threads `getDraftGeneration()` out to the host,
 *    which sends it on approve/deny/feedback/exit so the server deletes the
 *    draft with the right generation. Drop this and a debounced save landing
 *    after submit re-creates a draft the server just deleted.
 *  - `load` returns the raw stored body (or null) plus the generation the
 *    store reports when there is NO draft (the default reads `draftGeneration`
 *    from the 404 body) so the client can resume past a tombstone.
 *  - `save` MAY resolve `{ staleGeneration }` when the store refused the body
 *    as stale (the default reads it from a `409 { draftGeneration }` that is
 *    not marked `decided: true`, which
 *    annotate servers answer when the file's path copy was deleted or moved
 *    ahead by another session). The hook then raises its counter above that
 *    generation and saves again, once. Resolving nothing keeps the old
 *    behavior, so a host transport that never refuses needs no change.
 */
export interface DraftTransport {
  /** GET the draft. `data` is the raw stored body (null if none). `generation`
      is the store's reported generation when there is no draft (null otherwise). */
  load: () => Promise<{ data: unknown; generation: number | null }>;
  /** Persist the draft body. `keepalive` requests best-effort delivery on close.
      Resolves `{ staleGeneration }` when the store refused the body as stale. */
  save: (
    body: object,
    opts: { keepalive: boolean }
  ) => Promise<CallbackResult<DraftSaveRefused>>;
  /** Generation-gated tombstone delete. */
  remove: (generation: number, opts: { keepalive: boolean }) => Promise<void>;
}

/** A save the store refused as stale: the highest generation it knows. */
export interface DraftSaveRefused {
  staleGeneration: number;
}

/**
 * Default transport — Plannotator's `/api/draft` fetches, moved verbatim.
 * `save` rejects on failure (the keepalive retry stays in the hook so its
 * generation-match gate is preserved); `remove` always resolves.
 */
const pendingCodeDraft = createComposerDraftStore<{
  base: Record<string, unknown>;
  body: Record<string, unknown>;
}>("annotations");
let codeDraftBaseline: Record<string, unknown> = {};
/** Stage before debounce: suspension may reject the eventual old-session request. */
export const stageCodeDraftRecovery = (body: object): void => {
  if (draftRequestHeaders) {
    pendingCodeDraft.set("pending", {
      base: codeDraftBaseline,
      body: requireRecord(body),
    });
  }
};

const byId = (value: unknown) => {
  const index = new Map<string, unknown>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isRecord(item) && typeof item.id === "string") {
        index.set(item.id, item);
      }
    }
  }
  return index;
};

const recoveredCodeDraft = (remote: unknown) => {
  codeDraftBaseline = isRecord(remote) ? remote : {};
  const pending = draftRequestHeaders && pendingCodeDraft.get("pending");
  if (!pending) {
    return remote;
  }
  const result = { ...codeDraftBaseline, ...pending.body };
  for (const field of [
    "codeAnnotations",
    "descriptionAnnotations",
    "commentAnnotations",
  ]) {
    const before = byId(pending.base[field]);
    const local = byId(pending.body[field]);
    const latest = byId(codeDraftBaseline[field]);
    for (const id of new Set([...before.keys(), ...local.keys()])) {
      if (JSON.stringify(before.get(id)) === JSON.stringify(local.get(id))) {
        continue;
      }
      if (local.has(id)) {
        latest.set(id, local.get(id));
      } else {
        latest.delete(id);
      }
    }
    result[field] = [...latest.values()];
  }
  result.draftGeneration = Math.max(
    Number(codeDraftBaseline.draftGeneration) || 0,
    Number(pending.body.draftGeneration) || 0
  );
  return result;
};

let draftRequestHeaders: (() => Record<string, string>) | undefined;
/** Optional session guard for a host resuming the same logical review on a new transport. */
export const setDraftRequestHeaders = (
  headers?: () => Record<string, string>
): void => {
  draftRequestHeaders = headers;
};

const defaultDraftTransport: DraftTransport = {
  async load() {
    const res = await fetch(
      "/api/draft",
      draftRequestHeaders ? { signal: AbortSignal.timeout(10_000) } : undefined
    );
    if (draftRequestHeaders && !res.ok && res.status !== 404) {
      throw new Error("Saved comments could not be loaded");
    }
    const data = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const generation = readDraftGeneration(
        isRecord(data) ? data.draftGeneration : undefined
      );
      return { data: recoveredCodeDraft(null), generation };
    }
    return { data: recoveredCodeDraft(data), generation: null };
  },
  async save(body, { keepalive }): Promise<CallbackResult<DraftSaveRefused>> {
    if (draftRequestHeaders && !pendingCodeDraft.has("pending")) {
      stageCodeDraftRecovery(body);
    }
    const pending = pendingCodeDraft.get("pending");
    const payload = JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      ...draftRequestHeaders?.(),
    };
    const res = await fetch("/api/draft", {
      method: "POST",
      headers,
      body: payload,
      keepalive,
    });
    if (draftRequestHeaders) {
      if (await noteServerSessionMismatch(res)) {
        throw new Error(
          "Review session changed; unsaved comments are kept for recovery"
        );
      }
      if (!res.ok) {
        throw new Error(
          "Could not save comments; unsaved comments are kept for recovery"
        );
      }
      codeDraftBaseline = requireRecord(body);
      if (pendingCodeDraft.get("pending") === pending) {
        pendingCodeDraft.delete("pending");
      }
      return;
    }
    if (res.status !== 409) {
      return;
    }
    const refusal: unknown = await res.json().catch(() => null);
    const data = isRecord(refusal) ? refusal : null;
    // The review was decided: saving again would put back comments that
    // were just sent, so a decided refusal is never retried.
    if (data?.decided === true) {
      return;
    }
    const staleGeneration = readDraftGeneration(data?.draftGeneration);
    if (staleGeneration === null) {
      return;
    }
    return { staleGeneration };
  },
  async remove(generation, { keepalive }) {
    const pending = pendingCodeDraft.get("pending");
    const res = await fetch(`/api/draft?generation=${generation}`, {
      method: "DELETE",
      keepalive,
      ...(draftRequestHeaders && { headers: draftRequestHeaders() }),
    }).catch((error: unknown) => {
      if (draftRequestHeaders) {
        throw error;
      }
      return null;
    });
    if (!draftRequestHeaders || !res) {
      return;
    }
    if ((await noteServerSessionMismatch(res)) || !res.ok) {
      throw new Error(
        "Could not clear saved comments; reload to recover changes"
      );
    }
    codeDraftBaseline = {};
    if (pendingCodeDraft.get("pending") === pending) {
      pendingCodeDraft.delete("pending");
    }
  },
};

let draftTransport: DraftTransport = defaultDraftTransport;

/** Read the active draft transport at call time (so a late override is honored). */
export const getDraftTransport = (): DraftTransport => draftTransport;

/** Override the draft transport. Call once at app startup. */
export const setDraftTransport = (t: DraftTransport): void => {
  draftTransport = t;
};

/** Reset to the default `/api/draft` transport. Mainly for tests. */
export const resetDraftTransport = (): void => {
  draftTransport = defaultDraftTransport;
};

type DraftSourceSaveCapability = Extract<
  SourceSaveCapability,
  { enabled: true }
>;

export interface DraftEditedDocument {
  key: string;
  sourceSave: DraftSourceSaveCapability;
  sessionOpenText: string;
  diskBaseline: string;
  currentText: string;
  savedChange?: DraftSavedFileChange | undefined;
}

export interface DraftSavedFileChange {
  key: string;
  path: string;
  basename: string;
  beforeText: string;
  afterText: string;
  beforeHash?: string | undefined;
  afterHash?: string | undefined;
  sourceSave: DraftSourceSaveCapability;
}

/** New format: full objects. */
interface DraftData {
  annotations: Annotation[];
  codeAnnotations?: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  /** Direct-edit document text. Present only when it differs from the
      as-submitted baseline ('' is a real value: a committed emptied doc). */
  editedMarkdown?: string;
  /** Source-backed direct edits for folder/single-file annotate sessions. */
  editedDocuments?: DraftEditedDocument[];
  /** Source-backed edits that were already saved to disk but not sent yet. */
  savedFileChanges?: DraftSavedFileChange[];
  /** Client-side generation used to ignore stale saves after a draft delete. */
  draftGeneration?: number;
  ts: number;
}

/** Old format: compact tuples (for backward compat on load). */
interface LegacyDraftData {
  a: ShareableAnnotation[];
  g?: NonNullable<Parameters<typeof parseShareableImages>[0]>;
  d?: (string | null)[];
  ts: number;
}

const isLegacyDraft = (
  data: DraftData | LegacyDraftData
): data is LegacyDraftData => "a" in data;

const parseDraftEditedDocument = (
  value: unknown
): DraftEditedDocument | null => {
  if (!isRecord(value)) {
    return null;
  }
  const doc = value;
  const { sourceSave } = doc;
  if (!(
    typeof doc.key === "string" &&
    typeof doc.sessionOpenText === "string" &&
    typeof doc.diskBaseline === "string" &&
    typeof doc.currentText === "string" &&
    isDraftSourceSaveCapability(sourceSave)
  )) {
    return null;
  }
  const savedChange = parseDraftSavedFileChange(doc.savedChange, sourceSave);
  return {
    key: doc.key,
    sourceSave,
    sessionOpenText: doc.sessionOpenText,
    diskBaseline: doc.diskBaseline,
    currentText: doc.currentText,
    ...(savedChange ? { savedChange } : {}),
  };
};

const isDraftSavedFileChange = (
  value: unknown
): value is DraftSavedFileChange => parseDraftSavedFileChange(value) !== null;

const parseDraftSavedFileChange = (
  value: unknown,
  fallbackSourceSave?: DraftSourceSaveCapability
): DraftSavedFileChange | null => {
  if (!isRecord(value)) {
    return null;
  }
  const change = value;
  if (!(
    typeof change.key === "string" &&
    typeof change.path === "string" &&
    typeof change.basename === "string" &&
    typeof change.beforeText === "string" &&
    typeof change.afterText === "string" &&
    (change.beforeHash === undefined ||
      typeof change.beforeHash === "string") &&
    (change.afterHash === undefined || typeof change.afterHash === "string")
  )) {
    return null;
  }
  const sourceSave = isDraftSourceSaveCapability(change.sourceSave)
    ? change.sourceSave
    : fallbackSourceSave;
  if (!sourceSave) {
    return null;
  }
  return {
    key: change.key,
    path: change.path,
    basename: change.basename,
    beforeText: change.beforeText,
    afterText: change.afterText,
    ...(change.beforeHash === undefined
      ? {}
      : { beforeHash: change.beforeHash }),
    ...(change.afterHash === undefined ? {} : { afterHash: change.afterHash }),
    sourceSave,
  };
};

const isDraftSourceSaveCapability = isEditableSource;

const readDraftGeneration = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;

const formatTimeAgo = (ts: number): string => {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) {
    return "just now";
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
};

interface UseAnnotationDraftOptions {
  annotations: Annotation[];
  codeAnnotations?: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  /** Current direct-edit text (live buffer or last commit), or null when the
      document matches the as-submitted baseline. Read at save time. */
  getEditedMarkdown?: () => string | null;
  /** Current dirty source-backed documents. Read at save time. */
  getEditedDocuments?: () => DraftEditedDocument[];
  /** Current saved source-backed edits. Read at save time. */
  getSavedFileChanges?: () => DraftSavedFileChange[];
  isApiMode: boolean;
  isSharedSession: boolean;
  submitted: boolean;
}

interface RestoredDraft {
  annotations: Annotation[];
  codeAnnotations: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  editedMarkdown: string | null;
  editedDocuments: DraftEditedDocument[];
  savedFileChanges: DraftSavedFileChange[];
}

interface UseAnnotationDraftResult {
  draftBanner: { count: number; timeAgo: string; hasEdits: boolean } | null;
  restoreDraft: () => RestoredDraft;
  /** Debounced save trigger for changes the reactive deps can't see
      (editor keystrokes, edit commit/discard). Stable identity. */
  scheduleDraftSave: () => void;
  scheduleDraftSaveAfterSubmitFailure: () => void;
  getDraftGeneration: () => number;
  dismissDraft: () => void;
  /** Send a pending (debounced) save now, if there is one. For a session
      that ends WITHOUT a decision body (the agent closed it): the comment
      typed just before must still reach the kept draft. */
  flushPendingSave: () => void;
}

export const useAnnotationDraft = ({
  annotations,
  codeAnnotations = [],
  globalAttachments,
  getEditedMarkdown,
  getEditedDocuments,
  getSavedFileChanges,
  isApiMode,
  isSharedSession,
  submitted,
}: UseAnnotationDraftOptions): UseAnnotationDraftResult => {
  const [draftBanner, setDraftBanner] = useState<{
    count: number;
    timeAgo: string;
    hasEdits: boolean;
  } | null>(null);
  const draftDataRef = useRef<RestoredDraft | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasMountedRef = useRef(false);
  const draftGenerationRef = useRef(0);

  // Latest-values ref so the stable scheduleDraftSave reads current data when
  // the debounce fires, without re-creating callbacks per keystroke.
  const latestRef = useRef({
    annotations,
    codeAnnotations,
    globalAttachments,
    getEditedMarkdown,
    getEditedDocuments,
    getSavedFileChanges,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      annotations,
      codeAnnotations,
      globalAttachments,
      getEditedMarkdown,
      getEditedDocuments,
      getSavedFileChanges,
    };
  });
  const canPersist = isApiMode && !isSharedSession && !submitted;
  const canPersistRef = useRef(canPersist);
  useLayoutEffect(() => {
    canPersistRef.current = canPersist;
  });

  // Load draft on mount
  useEffect(() => {
    if (!isApiMode || isSharedSession) {
      return;
    }

    (async () => {
      const data: DraftData | LegacyDraftData | null = await getDraftTransport()
        .load()
        .then(({ data: storedDraft, generation }) => {
          if (generation !== null) {
            draftGenerationRef.current = Math.max(
              draftGenerationRef.current,
              generation
            );
          }
          return readPlanDraft(storedDraft);
        });

      if (!data) {
        hasMountedRef.current = true;
        return;
      }

      let restoredAnnotations: Annotation[];
      let restoredCodeAnnotations: CodeAnnotation[] = [];
      let restoredGlobal: ImageAttachment[];

      if (isLegacyDraft(data)) {
        // Old tuple format — deserialize via fromShareable
        restoredAnnotations =
          data.a.length > 0 ? fromShareable(data.a, data.d) : [];
        restoredGlobal = data.g ? (parseShareableImages(data.g) ?? []) : [];
      } else if (Array.isArray(data.annotations)) {
        // New direct-object format
        const generation = readDraftGeneration(data.draftGeneration);
        if (generation !== null) {
          draftGenerationRef.current = Math.max(
            draftGenerationRef.current,
            generation
          );
        }
        restoredAnnotations = data.annotations;
        restoredCodeAnnotations = Array.isArray(data.codeAnnotations)
          ? data.codeAnnotations
          : [];
        restoredGlobal = Array.isArray(data.globalAttachments)
          ? data.globalAttachments
          : [];
      } else if (
        Array.isArray(data.codeAnnotations) &&
        data.codeAnnotations.length > 0
      ) {
        const generation = readDraftGeneration(data.draftGeneration);
        if (generation !== null) {
          draftGenerationRef.current = Math.max(
            draftGenerationRef.current,
            generation
          );
        }
        restoredAnnotations = [];
        restoredCodeAnnotations = requireValue(data.codeAnnotations);
        restoredGlobal = Array.isArray(data.globalAttachments)
          ? data.globalAttachments
          : [];
      } else {
        hasMountedRef.current = true;
        return;
      }

      const readEdits = () => {
        const restoredEdited =
          !isLegacyDraft(data) && typeof data.editedMarkdown === "string"
            ? data.editedMarkdown
            : null;
        const restoredEditedDocuments =
          !isLegacyDraft(data) && Array.isArray(data.editedDocuments)
            ? data.editedDocuments
                .map(parseDraftEditedDocument)
                .filter((doc): doc is DraftEditedDocument => doc !== null)
            : [];
        const restoredSavedFileChanges =
          !isLegacyDraft(data) && Array.isArray(data.savedFileChanges)
            ? data.savedFileChanges.filter(isDraftSavedFileChange)
            : [];

        return {
          restoredEdited,
          restoredEditedDocuments,
          restoredSavedFileChanges,
        };
      };
      const {
        restoredEdited,
        restoredEditedDocuments,
        restoredSavedFileChanges,
      } = readEdits();
      const totalCount =
        restoredAnnotations.length +
        restoredCodeAnnotations.length +
        restoredGlobal.length;
      const offerRecovery = () => {
        if (
          totalCount > 0 ||
          restoredEdited !== null ||
          restoredEditedDocuments.length > 0 ||
          restoredSavedFileChanges.length > 0
        ) {
          draftDataRef.current = {
            annotations: restoredAnnotations,
            codeAnnotations: restoredCodeAnnotations,
            globalAttachments: restoredGlobal,
            editedMarkdown: restoredEdited,
            editedDocuments: restoredEditedDocuments,
            savedFileChanges: restoredSavedFileChanges,
          };
          setDraftBanner({
            count: totalCount,
            timeAgo: formatTimeAgo(data.ts || 0),
            hasEdits:
              restoredEdited !== null ||
              restoredEditedDocuments.length > 0 ||
              restoredSavedFileChanges.length > 0,
          });
        }
      };
      offerRecovery();
      hasMountedRef.current = true;
    })().catch(() => {
      hasMountedRef.current = true;
    });
  }, [isApiMode, isSharedSession]);

  const persistNow = useCallback(function persist(
    keepalive: boolean,
    retried = false
  ): void {
    // Re-check: the session may have been submitted while the debounce was
    // pending — a save landing after submit would resurrect a draft the
    // server just deleted, ghosting it into the next session for this plan.
    if (!canPersistRef.current) {
      return;
    }
    const {
      annotations: currentAnnotations,
      codeAnnotations: currentCodeAnnotations,
      globalAttachments: currentGlobalAttachments,
      getEditedMarkdown: currentGetEditedMarkdown,
      getEditedDocuments: currentGetEditedDocuments,
      getSavedFileChanges: currentGetSavedFileChanges,
    } = latestRef.current;
    const editedMarkdown = currentGetEditedMarkdown?.() ?? null;
    const editedDocuments = currentGetEditedDocuments?.() ?? [];
    const savedFileChanges = currentGetSavedFileChanges?.() ?? [];

    if (
      currentAnnotations.length === 0 &&
      currentCodeAnnotations.length === 0 &&
      currentGlobalAttachments.length === 0 &&
      editedMarkdown === null &&
      editedDocuments.length === 0 &&
      savedFileChanges.length === 0
    ) {
      // Everything was cleared (last annotation removed, edits discarded).
      // A stale draft left on disk would offer back content the user
      // explicitly threw away.
      const deletedGeneration = draftGenerationRef.current + 1;
      draftGenerationRef.current = deletedGeneration;
      getDraftTransport()
        .remove(deletedGeneration, { keepalive })
        .catch(() => {
          /* No action required. */
        });
      return;
    }

    const draftGeneration = draftGenerationRef.current + 1;
    draftGenerationRef.current = draftGeneration;
    const payload: DraftData = {
      annotations: currentAnnotations,
      codeAnnotations: currentCodeAnnotations,
      globalAttachments: currentGlobalAttachments,
      ...(editedMarkdown === null ? {} : { editedMarkdown }),
      ...(editedDocuments.length > 0 ? { editedDocuments } : {}),
      ...(savedFileChanges.length > 0 ? { savedFileChanges } : {}),
      draftGeneration,
      ts: Date.now(),
    };

    // The transport moves the POST behind the seam; the keepalive retry-on-failure
    // gate stays in the hook verbatim so a host transport that resolves/rejects on
    // failure still won't resurrect a superseded save.
    // A refused (stale) save means the store moved past this tab's counter:
    // another session on the same file decided or saved ahead of it. Adopt
    // the store's generation and save again, so the reviewer's comments are
    // not silently left unsaved. Only while this is still the latest save,
    // and only once per save.
    const retryIfRefused = (result: CallbackResult<DraftSaveRefused>) => {
      if (!result || retried) {
        return;
      }
      if (
        !canPersistRef.current ||
        draftGenerationRef.current !== draftGeneration
      ) {
        return;
      }
      draftGenerationRef.current = Math.max(
        draftGenerationRef.current,
        result.staleGeneration
      );
      persist(false, true);
    };

    const save = async () => {
      let response: CallbackResult<DraftSaveRefused>;
      try {
        response = await getDraftTransport().save(payload, { keepalive });
      } catch {
        if (
          !keepalive ||
          !canPersistRef.current ||
          draftGenerationRef.current !== draftGeneration
        ) {
          return;
        }
        response = await getDraftTransport().save(payload, {
          keepalive: false,
        });
      }
      retryIfRefused(response);
    };
    save().catch(() => {
      /* Best effort when the page closes. */
    });
  }, []);

  const scheduleDraftSave = useCallback(() => {
    if (!canPersistRef.current || !hasMountedRef.current) {
      return;
    }
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      persistNow(false);
    }, DEBOUNCE_MS);
  }, [persistNow]);

  const scheduleDraftSaveAfterSubmitFailure = useCallback(() => {
    setTimeout(() => {
      scheduleDraftSave();
    }, 0);
  }, [scheduleDraftSave]);

  const getDraftGeneration = useCallback(
    () => draftGenerationRef.current + 1,
    []
  );

  const flushPendingSave = useCallback(() => {
    if (timerRef.current === null) {
      return;
    }
    clearTimeout(timerRef.current);
    timerRef.current = null;
    persistNow(false);
  }, [persistNow]);

  // Flush a pending save when the page is backgrounded or closed — otherwise
  // the last debounce window of typing is lost on tab close, and reopening
  // the (still-running) session would restore a draft missing those
  // keystrokes. Only fires when a save is actually pending.
  useEffect(() => {
    const flush = () => {
      if (timerRef.current === null) {
        return;
      }
      clearTimeout(timerRef.current);
      timerRef.current = null;
      persistNow(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [persistNow]);

  // Debounced auto-save on content changes. The submitted/isSubmitting gate is
  // read inside the effect, but it is deliberately not a trigger: when a submit
  // attempt finishes and flips the gate back open, we should not recreate a
  // draft that was just deleted unless the user actually changes feedback again.
  useEffect(() => {
    const { current } = latestRef;
    if (
      isApiMode &&
      !isSharedSession &&
      current.annotations === annotations &&
      current.codeAnnotations === codeAnnotations &&
      current.globalAttachments === globalAttachments
    ) {
      scheduleDraftSave();
    }
  }, [
    annotations,
    codeAnnotations,
    globalAttachments,
    scheduleDraftSave,
    isApiMode,
    isSharedSession,
  ]);

  // Clear any pending save on unmount.
  useEffect(
    () => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    },
    []
  );

  const restoreDraft = useCallback((): RestoredDraft => {
    const data = draftDataRef.current;
    setDraftBanner(null);
    draftDataRef.current = null;

    if (!data) {
      return {
        annotations: [],
        codeAnnotations: [],
        globalAttachments: [],
        editedMarkdown: null,
        editedDocuments: [],
        savedFileChanges: [],
      };
    }

    return data;
  }, []);

  const dismissDraft = useCallback(() => {
    const deletedGeneration = draftGenerationRef.current + 1;
    draftGenerationRef.current = deletedGeneration;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setDraftBanner(null);
    draftDataRef.current = null;

    getDraftTransport()
      .remove(deletedGeneration, { keepalive: false })
      .catch(() => {
        /* No action required. */
      });
  }, []);

  return {
    draftBanner,
    restoreDraft,
    scheduleDraftSave,
    scheduleDraftSaveAfterSubmitFailure,
    getDraftGeneration,
    dismissDraft,
    flushPendingSave,
  };
};

const readPlanDraft = (value: unknown): DraftData | LegacyDraftData | null => {
  if (!isRecord(value)) {
    return null;
  }
  const ts = typeof value.ts === "number" ? value.ts : 0;
  if (Array.isArray(value.a)) {
    const { a, g, d } = readSharePayload({ ...value, p: "" });
    return { a, ts, ...(g ? { g } : {}), ...(d ? { d } : {}) };
  }
  if (
    !Array.isArray(value.annotations) &&
    !Array.isArray(value.codeAnnotations)
  ) {
    return null;
  }
  return {
    ts,
    annotations: readList(value.annotations, isAnnotation),
    globalAttachments: readList(value.globalAttachments, isAttachment),
    codeAnnotations: readList(value.codeAnnotations, isCodeAnnotation),
    editedDocuments: readList(
      value.editedDocuments,
      (entry): entry is DraftEditedDocument =>
        parseDraftEditedDocument(entry) !== null
    ),
    savedFileChanges: readList(value.savedFileChanges, isDraftSavedFileChange),
    ...(typeof value.editedMarkdown === "string"
      ? { editedMarkdown: value.editedMarkdown }
      : {}),
    ...(typeof value.draftGeneration === "number"
      ? { draftGeneration: value.draftGeneration }
      : {}),
  };
};
