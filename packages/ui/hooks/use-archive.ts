import { requireRecord, isRecord } from "@plannotator/core/project";
import type { ArchivedPlan } from "@plannotator/core/storage-types";
/**
 * Archive Hook
 *
 * Manages state and handlers for the archive browser — both standalone
 * archive mode and in-session browsing via the sidebar tab.
 */
import { useState, useRef, useMemo, useCallback } from "react";

import type { ViewerHandle } from "../components/viewer";
import type { Annotation } from "../types";
import { runWithCleanup } from "../utils/async";
import { copyTextToClipboard } from "../utils/clipboard";
import { getPlanSaveSettings } from "../utils/plan-save";
import { nonEmpty, hasText, stringField } from "../utils/values";
import type { UseLinkedDocReturn } from "./use-linked-doc";

export interface UseArchiveOptions {
  markdown: string;
  viewerRef: React.RefObject<ViewerHandle | null>;
  linkedDocHook: UseLinkedDocReturn;
  setMarkdown: (md: string) => void;
  setAnnotations: (anns: Annotation[]) => void;
  setSelectedAnnotationId: (id: string | null) => void;
  setSubmitted: (s: "approved" | "denied" | null) => void;
}

export interface UseArchiveReturn {
  /** Whether running in standalone archive mode */
  archiveMode: boolean;
  /** List of archived plans */
  plans: ArchivedPlan[];
  /** Currently selected archive filename */
  selectedFile: string | null;
  /** Whether the plan list is loading */
  isLoading: boolean;
  /** Info about the currently selected archive plan */
  currentInfo: {
    status: ArchivedPlan["status"];
    timestamp: string;
    title: string;
  } | null;
  /** Initialize archive state from /api/plan response */
  init: (plans: ArchivedPlan[]) => void;
  /** Select an archive plan to view */
  select: (filename: string) => Promise<void>;
  /** Lazy-fetch the plan list (for in-session mode) */
  fetchPlans: () => Promise<void>;
  /** Close the archive browser */
  done: () => Promise<void>;
  /** Copy plan content to clipboard (strips annotations) */
  copy: () => void;
  /** Clear the selected file (used by linked doc back) */
  clearSelection: () => void;
}

export const useArchive = (options: UseArchiveOptions): UseArchiveReturn => {
  const {
    markdown,
    viewerRef,
    linkedDocHook,
    setMarkdown,
    setAnnotations,
    setSelectedAnnotationId,
    setSubmitted,
  } = options;

  const [archiveMode, setArchiveMode] = useState(false);
  const [plans, setPlans] = useState<ArchivedPlan[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const hasFetched = useRef(false);

  const customPath = useMemo(
    () => nonEmpty(getPlanSaveSettings().customPath) ?? undefined,
    []
  );

  const currentInfo = useMemo(() => {
    if (!hasText(selectedFile)) {
      return null;
    }
    const plan = plans.find((p) => p.filename === selectedFile);
    return plan
      ? { status: plan.status, timestamp: plan.timestamp, title: plan.title }
      : null;
  }, [selectedFile, plans]);

  const init = useCallback((archivePlans: ArchivedPlan[]) => {
    setArchiveMode(true);
    setPlans(archivePlans);
    const [firstPlan] = archivePlans;
    if (firstPlan) {
      setSelectedFile(firstPlan.filename);
    }
  }, []);

  const select = useCallback(
    async (filename: string) => {
      try {
        const params = new URLSearchParams({ filename });
        if (hasText(customPath)) {
          params.set("customPath", customPath);
        }
        const res = await fetch(`/api/archive/plan?${params}`);
        if (!res.ok) {
          return;
        }
        const raw = requireRecord(await res.json());
        const data = {
          markdown: stringField(raw, "markdown"),
          filepath: stringField(raw, "filepath"),
        };

        if (archiveMode) {
          // Standalone: direct swap
          viewerRef.current?.clearAllHighlights();
          setMarkdown(data.markdown);
          setAnnotations([]);
          setSelectedAnnotationId(null);
        } else {
          // In-session: use linked doc overlay
          const buildUrl = (f: string) => {
            const p = new URLSearchParams({ filename: f });
            if (hasText(customPath)) {
              p.set("customPath", customPath);
            }
            return `/api/archive/plan?${p}`;
          };
          void linkedDocHook.open(filename, buildUrl, "archive");
        }
        setSelectedFile(filename);
      } catch {
        /* ignore */
      }
    },
    [
      archiveMode,
      customPath,
      viewerRef,
      setMarkdown,
      setAnnotations,
      setSelectedAnnotationId,
      linkedDocHook,
    ]
  );

  const fetchPlans = useCallback(async () => {
    if (hasFetched.current || isLoading) {
      return;
    }
    hasFetched.current = true;
    setIsLoading(true);
    await runWithCleanup(
      async () => {
        try {
          const params = new URLSearchParams();
          if (hasText(customPath)) {
            params.set("customPath", customPath);
          }
          const qs = params.toString();
          const res = await fetch(`/api/archive/plans${qs ? `?${qs}` : ""}`);
          if (!res.ok) {
            return;
          }
          const { plans: entries } = requireRecord(await res.json());
          if (!Array.isArray(entries) || !entries.every(isArchivedPlan)) {
            return;
          }
          const data = { plans: entries };
          setPlans(data.plans);
          // In standalone archive mode, auto-select and load the first plan
          // so the viewer reflects the customPath results, not stale server data
          const [firstPlan] = data.plans;
          if (archiveMode && firstPlan) {
            const first = firstPlan.filename;
            setSelectedFile(first);
            const fetchParams = new URLSearchParams({ filename: first });
            if (hasText(customPath)) {
              fetchParams.set("customPath", customPath);
            }
            const planRes = await fetch(`/api/archive/plan?${fetchParams}`);
            if (planRes.ok) {
              const planData = {
                markdown: stringField(
                  requireRecord(await planRes.json()),
                  "markdown"
                ),
              };
              setMarkdown(planData.markdown);
            }
          }
        } catch {
          hasFetched.current = false;
        }
      },
      () => {
        setIsLoading(false);
      }
    );
  }, [archiveMode, customPath, isLoading, setMarkdown]);

  const done = useCallback(async () => {
    try {
      await fetch("/api/done", { method: "POST" });
      setSubmitted("approved");
    } catch {
      /* ignore */
    }
  }, [setSubmitted]);

  const copy = useCallback(() => {
    void copyTextToClipboard(markdown);
  }, [markdown]);

  const clearSelection = useCallback(() => {
    setSelectedFile(null);
  }, []);

  return {
    archiveMode,
    plans,
    selectedFile,
    isLoading,
    currentInfo,
    init,
    select,
    fetchPlans,
    done,
    copy,
    clearSelection,
  };
};

const isArchivedPlan = (value: unknown): value is ArchivedPlan =>
  isRecord(value) &&
  typeof value.filename === "string" &&
  typeof value.title === "string" &&
  typeof value.date === "string" &&
  typeof value.timestamp === "string" &&
  typeof value.size === "number" &&
  (value.status === "approved" ||
    value.status === "denied" ||
    value.status === "unknown");
