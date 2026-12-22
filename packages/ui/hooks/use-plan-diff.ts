import { requireRecord, isRecord } from "@plannotator/core/project";
import {
  useLayoutEffect,
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef,
} from "react";

import { runWithCleanup } from "../utils/async";
/**
 * Plan Diff Hook
 *
 * Manages plan diff state: version fetching, diff computation, and version browsing.
 * Consumes the version history API endpoints.
 */
import { computePlanDiff } from "../utils/plan-diff-engine";
import type { PlanDiffBlock, PlanDiffStats } from "../utils/plan-diff-engine";
import { hasText, stringField } from "../utils/values";
import { useChanged } from "./use-changed";

export interface VersionInfo {
  version: number;
  totalVersions: number;
  project: string;
}

export interface VersionEntry {
  version: number;
  timestamp: string;
}

export interface UsePlanDiffReturn {
  /** The version we're comparing against */
  diffBaseVersion: number | null;
  /** Content of the base version */
  diffBasePlan: string | null;
  /** Computed diff blocks (null if no base plan to diff against) */
  diffBlocks: PlanDiffBlock[] | null;
  /** Computed diff stats (null if no diff) */
  diffStats: PlanDiffStats | null;
  /** Whether a previous version exists to diff against */
  hasPreviousVersion: boolean;
  /** Change the base version to diff against */
  selectBaseVersion: (version: number) => Promise<void>;
  /** All versions of the current plan */
  versions: VersionEntry[];
  /** Whether version list is loading */
  isLoadingVersions: boolean;
  /** Whether a version selection fetch is in progress */
  isSelectingVersion: boolean;
  /** Which version is currently being fetched (null if none) */
  fetchingVersion: number | null;
  /** Fetch the version list for the sidebar */
  fetchVersions: () => Promise<void>;
}

export interface PlanDiffFetchers {
  /** Fetch a specific version's plan content. Default → GET /api/plan/version?v=N */
  fetchVersion?: (
    version: number
  ) => Promise<{ plan: string; version: number }>;
  /** Fetch the version list. Default → GET /api/plan/versions */
  fetchVersions?: () => Promise<{
    project: string;
    slug: string;
    versions: VersionEntry[];
  }>;
}

const defaultFetchVersion = async (
  version: number
): Promise<{ plan: string; version: number }> => {
  const res = await fetch(`/api/plan/version?v=${version}`);
  if (!res.ok) {
    throw new Error(`Failed to load version ${version}.`);
  }
  const data = requireRecord(await res.json());
  if (typeof data.version !== "number") {
    throw new TypeError("Invalid version");
  }
  return { plan: stringField(data, "plan"), version: data.version };
};

const defaultFetchVersions = async (): Promise<{
  project: string;
  slug: string;
  versions: VersionEntry[];
}> => {
  const res = await fetch("/api/plan/versions");
  if (!res.ok) {
    throw new Error("Failed to load versions.");
  }
  const data = requireRecord(await res.json());
  const { versions } = data;
  if (
    !Array.isArray(versions) ||
    !versions.every(
      (entry: unknown): entry is VersionEntry =>
        isRecord(entry) &&
        typeof entry.version === "number" &&
        typeof entry.timestamp === "string"
    )
  ) {
    throw new TypeError("Invalid version list");
  }
  return {
    project: stringField(data, "project"),
    slug: stringField(data, "slug"),
    versions,
  };
};

export const usePlanDiff = (
  currentPlan: string,
  initialPreviousPlan: string | null,
  versionInfo: VersionInfo | null,
  fetchers?: PlanDiffFetchers,
  /**
   * Identity of the document `initialPreviousPlan`/`versionInfo` belong to
   * (e.g. a folder/linked document's filepath). When this changes between
   * renders, the diff-base state below switches to that document's own
   * remembered base selection (if this document was visited earlier in the
   * session — see baseSelectionsByDocKeyRef below) or, the first time a
   * document is seen, seeds from its `initialPreviousPlan`/`versionInfo` —
   * either way, never keeping whatever the previously active document had
   * selected, since that would silently keep diffing the new document's text
   * against the old document's base plan. Omit (or keep it referentially
   * stable, as the root document does for the life of a session) to preserve
   * exactly today's one-time-hydration behavior via the two sync effects
   * below.
   */
  docKey?: string | null
): UsePlanDiffReturn => {
  const resolveFetchers = () => {
    const fetchVersionImpl = fetchers?.fetchVersion ?? defaultFetchVersion;
    const fetchVersionsImpl = fetchers?.fetchVersions ?? defaultFetchVersions;
    return { fetchVersionImpl, fetchVersionsImpl };
  };
  const { fetchVersionImpl, fetchVersionsImpl } = resolveFetchers();
  const [diffBasePlan, setDiffBasePlan] = useState<string | null>(
    initialPreviousPlan
  );
  const [diffBaseVersion, setDiffBaseVersion] = useState<number | null>(
    versionInfo && versionInfo.version > 1 ? versionInfo.version - 1 : null
  );
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [isLoadingVersions, setIsLoadingVersions] = useState(false);
  const [isSelectingVersion, setIsSelectingVersion] = useState(false);
  const [fetchingVersion, setFetchingVersion] = useState<number | null>(null);

  // Sync diffBasePlan when initialPreviousPlan arrives after mount (API response)
  if (useChanged(initialPreviousPlan) && hasText(initialPreviousPlan)) {
    setDiffBasePlan((current) => current ?? initialPreviousPlan);
  }

  // Sync diffBaseVersion when versionInfo arrives after mount
  if (
    useChanged(
      versionInfo?.version,
      versionInfo?.project,
      versionInfo?.totalVersions
    ) &&
    versionInfo &&
    versionInfo.version > 1
  ) {
    setDiffBaseVersion((current) => current ?? versionInfo.version - 1);
  }

  // Remember each document's diff-base selection across navigation, keyed by
  // docKey (including `null`/`undefined`) — so returning to a previously
  // visited document (e.g. the root doc after a linked-doc detour) restores
  // whatever base version the user had picked there instead of re-seeding
  // defaults. A plain ref (not state) since writing it must never itself
  // trigger a render — it's only read/written from inside the docKey-change
  // effect below. Never shared across keys: each key's entry is only ever
  // populated from that same key's own state at the moment it stops being
  // active.
  const baseSelectionsByDocKeyRef = useRef(
    new Map<
      string | null | undefined,
      { diffBasePlan: string | null; diffBaseVersion: number | null }
    >()
  );

  // Reset (or restore) diff-base state whenever the active document identity
  // changes (e.g. folder/linked-doc navigation). docKey is undefined/stable
  // for a session with no per-doc identity (the root document), so this
  // never fires there and the sync effects above keep owning its one-time
  // hydration — byte-identical to before this seam existed.
  const docSwitchInputsRef = useRef({
    diffBasePlan,
    diffBaseVersion,
    initialPreviousPlan,
    versionInfo,
  });
  useLayoutEffect(() => {
    docSwitchInputsRef.current = {
      diffBasePlan,
      diffBaseVersion,
      initialPreviousPlan,
      versionInfo,
    };
  });
  const prevDocKeyRef = useRef(docKey);
  useEffect(() => {
    if (prevDocKeyRef.current === docKey) {
      return;
    }

    const {
      diffBasePlan: currentDiffBasePlan,
      diffBaseVersion: currentDiffBaseVersion,
      initialPreviousPlan: currentInitialPreviousPlan,
      versionInfo: currentVersionInfo,
    } = docSwitchInputsRef.current;

    // Persist the outgoing document's current selection before switching, so
    // coming back to it later (even after other documents were visited in
    // between) restores it rather than re-seeding defaults.
    baseSelectionsByDocKeyRef.current.set(prevDocKeyRef.current, {
      diffBasePlan: currentDiffBasePlan,
      diffBaseVersion: currentDiffBaseVersion,
    });
    prevDocKeyRef.current = docKey;

    const remembered = baseSelectionsByDocKeyRef.current.get(docKey);
    if (remembered) {
      setDiffBasePlan(remembered.diffBasePlan);
      setDiffBaseVersion(remembered.diffBaseVersion);
    } else {
      setDiffBasePlan(currentInitialPreviousPlan);
      setDiffBaseVersion(
        currentVersionInfo && currentVersionInfo.version > 1
          ? currentVersionInfo.version - 1
          : null
      );
    }
    setVersions([]);
    setIsLoadingVersions(false);
    setIsSelectingVersion(false);
    setFetchingVersion(null);
    // Only the identity change (docKey) should trigger this reset — the sync
    // effects above already handle initialPreviousPlan/versionInfo arriving
    // late for a stable identity, and re-running this on every value change
    // would fight version selection (selectBaseVersion intentionally leaves
    // docKey unchanged while it swaps diffBasePlan/diffBaseVersion).
  }, [docKey]);

  const hasPreviousVersion =
    versionInfo !== null &&
    versionInfo.totalVersions > 1 &&
    diffBasePlan !== null;

  // Compute diff whenever currentPlan or diffBasePlan changes
  const diffResult = useMemo(() => {
    if (!hasText(diffBasePlan)) {
      return null;
    }
    return computePlanDiff(diffBasePlan, currentPlan);
  }, [currentPlan, diffBasePlan]);

  const diffBlocks = diffResult?.blocks ?? null;
  const diffStats = diffResult?.stats ?? null;

  const selectBaseVersion = useCallback(
    async (version: number) => {
      setIsSelectingVersion(true);
      setFetchingVersion(version);
      await runWithCleanup(
        async () => {
          try {
            const data = await fetchVersionImpl(version);
            setDiffBasePlan(data.plan);
            setDiffBaseVersion(version);
          } catch {
            showVersionError(version);
          }
        },
        () => {
          setIsSelectingVersion(false);
          setFetchingVersion(null);
        }
      );
    },
    [fetchVersionImpl]
  );

  const fetchVersions = useCallback(async () => {
    setIsLoadingVersions(true);
    await runWithCleanup(
      async () => {
        try {
          const data = await fetchVersionsImpl();
          setVersions(data.versions);
        } catch {
          // Failed to fetch versions
        }
      },
      () => {
        setIsLoadingVersions(false);
      }
    );
  }, [fetchVersionsImpl]);

  return {
    diffBaseVersion,
    diffBasePlan,
    diffBlocks,
    diffStats,
    hasPreviousVersion,
    selectBaseVersion,
    versions,
    isLoadingVersions,
    isSelectingVersion,
    fetchingVersion,
    fetchVersions,
  };
};

const showVersionError = (version: number) => {
  const dialog = document.createElement("dialog");
  dialog.className =
    "bg-card text-foreground border-border m-auto rounded-lg border p-5 shadow-lg";
  dialog.setAttribute("aria-label", "Version unavailable");
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "mt-4 block rounded border px-3 py-1";
  dismiss.textContent = "OK";
  dismiss.addEventListener("click", () => {
    dialog.close();
  });
  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
    },
    { once: true }
  );
  dialog.append(`Failed to load version ${version}.`, dismiss);
  document.body.append(dialog);
  dialog.showModal();
};
