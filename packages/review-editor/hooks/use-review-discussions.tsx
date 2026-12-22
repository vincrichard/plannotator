import type { CodeAnnotation } from "@plannotator/ui/types";
import { createComposerDraftStore } from "@plannotator/ui/utils/composer-drafts";
import {
  withServerSession,
  noteServerSessionMismatch,
  currentServerSession,
} from "@plannotator/ui/utils/server-session";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import type {
  ReviewDiscussion,
  ReviewDiscussionAnchor,
  ReviewDiscussionsSnapshot,
} from "../../core/review-discussions";
import {
  readResponse,
  readObject,
  isDiscussionSnapshot,
} from "../utils/api-responses";
import { isOnDiff } from "../utils/patch-files";
import { isRecord, runAsync, hasNumber, hasText } from "../utils/values";
import { useOnChange } from "./use-on-change";

interface CreateQuestion {
  id: string;
  snapshotId?: string;
  anchor: ReviewDiscussionAnchor;
  text: string;
  codeContext?: string;
  guideContext?: string;
  /** Which of the patch's diffs of this file was asked about, when several commits change it. */
  fileOccurrence?: number;
}
const isMessage = (value: unknown): value is { id: string; text: string } =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.text === "string";
const isPair = (value: unknown): value is [string, unknown] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "string";
const parsePairs = (value: unknown): [string, unknown][] =>
  Array.isArray(value) ? value.filter(isPair) : [];
const parseQuestions = (raw: string): Record<string, CreateQuestion> => {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data)) {
    return {};
  }
  const entries = Object.entries(data).filter(
    (entry): entry is [string, CreateQuestion] =>
      isRecord(entry[1]) && isRecord(entry[1].anchor) && isMessage(entry[1])
  );
  return Object.fromEntries(entries);
};
const parseDrafts = (raw: string): Record<string, string> => {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(data).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
};
const disconnectedMessage =
  "Cannot reach this review. Unsent questions are kept in this tab. Check the connection or download saved questions before reopening.";
const endedMessage =
  "This review has ended. Your question was not sent. Keep this tab open to copy unsent text, or download saved questions before starting another review.";
const markerPrefix = "discussion-marker-";
export const discussionIdFromMarker = (id: string) =>
  id.startsWith(markerPrefix) ? id.slice(markerPrefix.length) : null;

const durableDiscussionDrafts = createComposerDraftStore<string>("discussions");
export const useReviewDiscussionState = (
  snapshotId?: string,
  logicalReviewId?: string
) => {
  const [state, setState] = useState<ReviewDiscussionsSnapshot>({
    supported: false,
    available: false,
    snapshotId: snapshotId ?? "",
    version: 0,
    threads: [],
  });
  const [error, setError] = useState<string>();
  const storageKey = `review-discussion-drafts:${logicalReviewId ?? `${location.pathname}:${currentServerSession() ?? "loading"}`}`;
  const readDraft = useCallback(
    (suffix = "") => {
      if (!hasText(logicalReviewId)) {
        return sessionStorage.getItem(storageKey + suffix);
      }
      const entries = [...durableDiscussionDrafts]
        .filter(([key]) => key.startsWith(`${suffix}/`))
        .map(([key, value]) => {
          const item: unknown = JSON.parse(value);
          return [key.slice(suffix.length + 1), item];
        });
      return JSON.stringify(
        suffix === ":messages" ? entries : Object.fromEntries(entries)
      );
    },
    [logicalReviewId, storageKey]
  );
  const writeDraft = useCallback(
    (suffix: string, value: string) => {
      if (hasText(logicalReviewId)) {
        const parsed: unknown = JSON.parse(value);
        const entries: [string, unknown][] =
          suffix === ":messages"
            ? parsePairs(parsed)
            : Object.entries(isRecord(parsed) ? parsed : {});
        const keys = new Set(entries.map(([key]) => `${suffix}/${key}`));
        for (const key of durableDiscussionDrafts.keys()) {
          if (key.startsWith(`${suffix}/`) && !keys.has(key)) {
            durableDiscussionDrafts.delete(key);
          }
        }
        for (const [key, item] of entries) {
          durableDiscussionDrafts.set(`${suffix}/${key}`, JSON.stringify(item));
        }
      }
      try {
        sessionStorage.setItem(storageKey + suffix, value);
      } catch {
        /* Keep in-memory drafts. */
      }
    },
    [logicalReviewId, storageKey]
  );
  const [disconnected, setDisconnected] = useState(false);
  const [ended, setEnded] = useState(false);
  const endedRef = useRef(false);
  const markEnded = useCallback(() => {
    endedRef.current = true;
    setEnded(true);
    setError(endedMessage);
  }, []);
  const [failedQuestions, setFailedQuestions] = useState<
    Record<string, CreateQuestion>
  >(() => {
    try {
      return parseQuestions(readDraft(":pending") ?? "{}");
    } catch {
      return {};
    }
  });
  const saveFailedQuestions = useCallback(
    (
      update: (
        previous: Record<string, CreateQuestion>
      ) => Record<string, CreateQuestion>
    ) => {
      setFailedQuestions((previous) => {
        const next = update(previous);
        try {
          writeDraft(":pending", JSON.stringify(next));
        } catch {
          /* Keep the in-memory copy. */
        }
        return next;
      });
    },
    [writeDraft]
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    try {
      return parseDrafts(readDraft() ?? "{}");
    } catch {
      return {};
    }
  });
  useOnChange(storageKey, () => {
    try {
      setDrafts(parseDrafts(readDraft() ?? "{}"));
    } catch {
      setDrafts({});
    }
    try {
      setFailedQuestions(parseQuestions(readDraft(":pending") ?? "{}"));
    } catch {
      setFailedQuestions({});
    }
  });
  const [expandedThreads, setExpandedThreads] = useState<
    Record<string, boolean>
  >({});
  const setThreadExpanded = useCallback((id: string, expanded: boolean) => {
    setExpandedThreads((previous) => ({ ...previous, [id]: expanded }));
  }, []);
  const [seen, setSeen] = useState<Record<string, number>>({});
  const revision = useRef(0);
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    const before = revision.current;
    const response = await fetch("/api/review-discussions").catch(() => {
      if (mounted.current) {
        setDisconnected(true);
      }
      throw new Error(disconnectedMessage);
    });
    if (response.status === 410) {
      if (mounted.current) {
        markEnded();
      }
      return;
    }
    if (response.status === 404) {
      return;
    }
    if (!response.ok) {
      if (mounted.current) {
        setDisconnected(true);
      }
      throw new Error(disconnectedMessage);
    }
    if (mounted.current) {
      setDisconnected(false);
    }
    const next = await readResponse(response, isDiscussionSnapshot);
    if (mounted.current && before === revision.current) {
      setState((previous) =>
        (next.version ?? 0) < (previous.version ?? 0) ||
        JSON.stringify(previous) === JSON.stringify(next)
          ? previous
          : next
      );
    }
  }, [markEnded]);
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await refresh();
      } catch {
        if (!cancelled) {
          setDisconnected(true);
        }
      }
      if (!cancelled && !endedRef.current) {
        timer = setTimeout(runAsync(poll), 1000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [refresh]);
  const request = useCallback(
    async (path: string, method: string, body: object) => {
      if (endedRef.current) {
        throw new Error(endedMessage);
      }
      revision.current += 1;
      setError(undefined);
      const response = await fetch(`/api/review-discussions${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(withServerSession(body)),
      }).catch(() => {
        setDisconnected(true);
        throw new Error(disconnectedMessage);
      });
      if (response.status === 410) {
        markEnded();
        throw new Error(endedMessage);
      }
      if (await noteServerSessionMismatch(response)) {
        throw new Error(
          "This address now belongs to a different review. Your question was not sent. Copy it before reloading."
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          "Review access was lost. Your question is kept; reopen the original private access link."
        );
      }
      const result = await readObject(response).catch(() => {
        throw new Error(disconnectedMessage);
      });
      if (
        response.status === 409 &&
        result.error === "This review has ended."
      ) {
        markEnded();
        throw new Error(endedMessage);
      }
      if (!response.ok) {
        throw new Error(
          typeof result.error === "string"
            ? result.error
            : "Could not save discussion"
        );
      }
      revision.current += 1;
      try {
        await refresh();
      } catch {
        /* The mutation succeeded; polling will recover its snapshot. */
      }
      return result;
    },
    [refresh, markEnded]
  );
  const create = useCallback(
    async (
      anchor: ReviewDiscussionAnchor,
      text: string,
      codeContext?: string,
      guideContext?: string,
      retry?: CreateQuestion,
      fileOccurrence?: number
    ) => {
      const question: CreateQuestion = retry ??
        Object.values(failedQuestions).find(
          (previous) =>
            previous.snapshotId === snapshotId &&
            previous.text === text &&
            previous.codeContext === codeContext &&
            previous.guideContext === guideContext &&
            previous.fileOccurrence === fileOccurrence &&
            JSON.stringify(previous.anchor) === JSON.stringify(anchor)
        ) ?? {
          id: crypto.randomUUID(),
          ...(snapshotId === undefined ? {} : { snapshotId }),
          anchor,
          text,
          ...(codeContext === undefined ? {} : { codeContext }),
          ...(guideContext === undefined ? {} : { guideContext }),
          ...(fileOccurrence === undefined ? {} : { fileOccurrence }),
        };
      saveFailedQuestions((previous) => ({
        ...previous,
        [question.id]: question,
      }));
      try {
        await request("", "POST", question);
        setThreadExpanded(question.id, false);
        saveFailedQuestions((previous) => {
          const next = { ...previous };
          Reflect.deleteProperty(next, question.id);
          return next;
        });
        return true;
      } catch (error_) {
        saveFailedQuestions((previous) => ({
          ...previous,
          [question.id]: question,
        }));
        setError(error_ instanceof Error ? error_.message : String(error_));
        return false;
      }
    },
    [
      snapshotId,
      request,
      setThreadExpanded,
      failedQuestions,
      saveFailedQuestions,
    ]
  );
  const pendingMessages = useMemo(() => {
    try {
      return new Map<string, { id: string; text: string }>(
        parsePairs(JSON.parse(readDraft(":messages") ?? "[]")).filter(
          (pair): pair is [string, { id: string; text: string }] =>
            isMessage(pair[1])
        )
      );
    } catch {
      return new Map<string, { id: string; text: string }>();
    }
  }, [readDraft]);
  const send = useCallback(
    async (id: string, text: string) => {
      const persist = () => {
        try {
          writeDraft(":messages", JSON.stringify([...pendingMessages]));
        } catch {
          /* Keep the in-memory retry identity. */
        }
      };
      let message = pendingMessages.get(id);
      if (!message || typeof message.id !== "string" || message.text !== text) {
        message = { id: crypto.randomUUID(), text };
        storePendingMessage(pendingMessages, id, message);
      }
      persist();
      await request(`/${encodeURIComponent(id)}/messages`, "POST", message);
      setThreadExpanded(id, false);
      if (pendingMessages.get(id) === message) {
        clearPendingMessage(pendingMessages, id);
        persist();
      }
    },
    [request, pendingMessages, writeDraft, setThreadExpanded]
  );
  const update = useCallback(
    async (
      id: string,
      action: "resolve" | "reopen" | "convert" | "keep-waiting" | "cancel",
      text?: string
    ) => {
      const messageId =
        action === "keep-waiting" || action === "cancel"
          ? state.threads.find((thread) => thread.id === id)?.messages.at(-1)
              ?.id
          : undefined;
      return await request(`/${encodeURIComponent(id)}`, "PATCH", {
        action,
        text,
        messageId,
      });
    },
    [request, state.threads]
  );
  const setDraft = useCallback(
    (id: string, text: string) => {
      setDrafts((previous) => {
        const next = { ...previous, [id]: text };
        try {
          writeDraft("", JSON.stringify(next));
        } catch {
          /* Keep the in-memory draft when storage is unavailable. */
        }
        return next;
      });
    },
    [writeDraft]
  );
  const markRead = useCallback((thread: ReviewDiscussion) => {
    setSeen((previous) =>
      previous[thread.id] === thread.updatedAt
        ? previous
        : { ...previous, [thread.id]: thread.updatedAt }
    );
  }, []);
  const markers = useMemo<CodeAnnotation[]>(
    () =>
      state.threads
        .filter(
          (thread) =>
            thread.status !== "converted" &&
            thread.status !== "resolved" &&
            (thread.anchor.scope ?? "line") === "line" &&
            thread.snapshotId === snapshotId
        )
        .map((thread) => ({
          ...thread.anchor,
          id: markerPrefix + thread.id,
          type: "comment",
          text: `${thread.status}:${thread.updatedAt}`,
          createdAt: thread.createdAt,
        })),
    [state.threads, snapshotId]
  );
  return {
    ...state,
    snapshotId,
    markers,
    error: error ?? (disconnected ? disconnectedMessage : undefined),
    ended,
    disconnected,
    connectionError: (() => {
      if (ended) {
        return endedMessage;
      }

      return disconnected ? disconnectedMessage : undefined;
    })(),
    failedQuestions,
    create,
    send,
    update,
    drafts,
    setDraft,
    seen,
    markRead,
    expandedThreads,
    setThreadExpanded,
  };
};
export type ReviewDiscussions = ReturnType<typeof useReviewDiscussionState> & {
  conversionReady: boolean;
  conversionUnavailableReason?: string;
};
const Context = createContext<ReviewDiscussions | null>(null);
export const ReviewDiscussionsProvider = Context.Provider;
export const useReviewDiscussions = () => useContext(Context);
export const useDiscussionAnnotations = (
  annotations: CodeAnnotation[],
  filePath?: string,
  fileOccurrence?: number
) => {
  const discussion = useReviewDiscussions();
  return useMemo(
    () =>
      hasNumber(discussion?.markers.length)
        ? [
            ...annotations,
            ...discussion.markers.filter(
              (marker) =>
                !hasText(filePath) ||
                (marker.filePath === filePath &&
                  isOnDiff(marker, fileOccurrence))
            ),
          ]
        : annotations,
    [annotations, discussion, filePath, fileOccurrence]
  );
};

/** Draft restoration must not replace a change request already recovered from a discussion. */
export const mergeDiscussionComments = (
  restored: CodeAnnotation[],
  current: CodeAnnotation[],
  threads: ReviewDiscussion[]
): CodeAnnotation[] => {
  const converted = new Set(
    threads.flatMap((thread) =>
      thread.annotation ? [thread.annotation.id] : []
    )
  );
  const retained = current.filter((annotation) => converted.has(annotation.id));
  const ids = new Set(retained.map((annotation) => annotation.id));
  return [
    ...restored.filter((annotation) => !ids.has(annotation.id)),
    ...retained,
  ];
};

/** Recover converted comments only after the reviewer settles the saved draft. */
export const useDiscussionCommentRecovery = ({
  threads,
  annotations,
  ready,
  addAnnotations,
}: {
  threads: ReviewDiscussion[];
  annotations: RefObject<CodeAnnotation[]>;
  ready: boolean;
  addAnnotations: (annotations: CodeAnnotation[]) => void;
}) => {
  const recoveredIds = useRef(new Set<string>());
  useEffect(() => {
    if (!ready) {
      return;
    }
    const recovered = threads.flatMap((thread) => {
      const { annotation } = thread;
      if (
        thread.status !== "converted" ||
        !annotation ||
        thread.conversionSaved === true ||
        recoveredIds.current.has(thread.id)
      ) {
        return [];
      }
      recoveredIds.current.add(thread.id);
      return annotations.current.some(
        (existing) => existing.id === annotation.id
      )
        ? []
        : [annotation];
    });
    addAnnotations(recovered);
  }, [threads, annotations, ready, addAnnotations]);
};

const clearPendingMessage = <T,>(messages: Map<string, T>, id: string) => {
  messages.delete(id);
};
const storePendingMessage = <T,>(
  messages: Map<string, T>,
  id: string,
  message: T
) => {
  messages.set(id, message);
};
