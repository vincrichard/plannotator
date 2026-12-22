import { isRecord } from "@plannotator/core/project";
import {
  useLayoutEffect,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
/**
 * Real-time external annotations via SSE with polling fallback.
 *
 * Primary transport: EventSource on /api/external-annotations/stream.
 * Fallback: version-gated GET polling if SSE fails (e.g., proxy environments).
 *
 * Generic over the annotation type — plan editor uses Annotation,
 * review editor uses CodeAnnotation. The hook is shape-agnostic;
 * it just serializes/deserializes JSON.
 *
 * Gated by an `enabled` option — callers pass their API-mode signal
 * to avoid SSE/polling in static or demo contexts where there is no server.
 */

import type { ExternalAnnotationEvent } from "../types";
import { hasText } from "../utils/values";

const POLL_INTERVAL_MS = 500;
const STREAM_URL = "/api/external-annotations/stream";
const SNAPSHOT_URL = "/api/external-annotations";

/**
 * Wire transport for external annotations. The hook owns the state machine
 * (reducer, fallback-once SSE→polling, version-scoping, optimistic mutation,
 * enabled gate); the transport owns ONLY the network/event wire.
 *
 * Default = Plannotator's SSE→polling behavior, verbatim. A host (Workspaces)
 * can implement the same contract over its own backend (e.g. Durable Objects).
 */
export interface ExternalAnnotationTransport<
  T extends { id: string; source?: string },
> {
  /** Open the live event stream. Returns an unsubscribe fn that tears it down. */
  subscribe: (
    onEvent: (event: ExternalAnnotationEvent<T>) => void,
    onError: () => void
  ) => () => void;
  /** Fetch a version-gated snapshot (-1 for the initial read). Null means unchanged (304). */
  getSnapshot: (
    since: number
  ) => Promise<{ annotations: T[]; version: number } | null>;
  add: (items: T[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
  update: (id: string, fields: Partial<T>) => Promise<void>;
  clear: (source?: string) => Promise<void>;
}

interface WireAnnotation {
  id: string;
  source?: string;
}

// Hosts own all fields beyond the common wire contract and register the
// transport for their document type before mounting the corresponding hook.
const isWireAnnotation = (item: unknown): item is WireAnnotation =>
  isRecord(item) &&
  typeof item.id === "string" &&
  (item.source === undefined || typeof item.source === "string");

const isAnnotationList = (value: unknown): value is WireAnnotation[] =>
  Array.isArray(value) && value.every(isWireAnnotation);

const readEvent = (
  value: unknown
): ExternalAnnotationEvent<WireAnnotation> | null => {
  if (!isRecord(value)) {
    return null;
  }
  const {
    type,
    annotations,
    ids,
    source,
    id,
    annotation,
    by,
    unsentAnnotations,
  } = value;
  switch (type) {
    case "snapshot":
    case "add": {
      return isAnnotationList(annotations) ? { type, annotations } : null;
    }
    case "remove": {
      return Array.isArray(ids) &&
        ids.every((item: unknown) => typeof item === "string")
        ? { type, ids }
        : null;
    }
    case "clear": {
      return typeof source === "string" ? { type, source } : { type };
    }
    case "update": {
      return typeof id === "string" && isWireAnnotation(annotation)
        ? { type, id, annotation }
        : null;
    }
    case "session-closed": {
      return {
        type,
        by: by === "session" ? "session" : "agent",
        unsentAnnotations:
          typeof unsentAnnotations === "number" ? unsentAnnotations : 0,
      };
    }
    default: {
      return null;
    }
  }
};

/**
 * Default transport — Plannotator's verbatim SSE→polling wire.
 * EventSource on /api/external-annotations/stream; GET snapshot honoring 304→null;
 * CRUD via DELETE/PATCH fetches (optimistic local mutation stays in the hook).
 */
const createDefaultTransport =
  (): ExternalAnnotationTransport<WireAnnotation> => ({
    subscribe(onEvent, onError) {
      const es = new EventSource(STREAM_URL);
      es.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (typeof event.data !== "string") {
          return;
        }
        try {
          const parsed = readEvent(JSON.parse(event.data));
          if (parsed) {
            onEvent(parsed);
          }
        } catch {
          // Ignore malformed events (e.g., heartbeat comments)
        }
      });
      es.addEventListener("error", onError);
      return () => {
        es.close();
      };
    },
    async getSnapshot(since) {
      const url = since >= 0 ? `${SNAPSHOT_URL}?since=${since}` : SNAPSHOT_URL;
      const res = await fetch(url);
      if (res.status === 304) {
        return null;
        // No changes
      }
      if (!res.ok) {
        return null;
      }
      const data: unknown = await res.json();
      // Skip (don't apply) on a malformed 200 — preserves existing annotations
      // and the version cursor instead of clearing them, matching the
      // pre-seam fetchSnapshot which only updated on well-formed payloads.
      if (
        !isRecord(data) ||
        !isAnnotationList(data.annotations) ||
        typeof data.version !== "number"
      ) {
        return null;
      }
      return { annotations: data.annotations, version: data.version };
    },
    async add(items) {
      await fetch(SNAPSHOT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ annotations: items }),
      });
    },
    async remove(id) {
      await fetch(`${SNAPSHOT_URL}?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    async update(id, fields) {
      await fetch(`${SNAPSHOT_URL}?id=${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
    },
    async clear(source) {
      const qs = hasText(source) ? `?source=${encodeURIComponent(source)}` : "";
      await fetch(`${SNAPSHOT_URL}${qs}`, { method: "DELETE" });
    },
  });

// The hook never sends add requests. Only the host that owns the transport
// knows the full shape of a patch.
declare abstract class AnnotationWriter {
  abstract update(id: string, fields: Partial<WireAnnotation>): Promise<void>;
}

interface ActiveTransport extends Pick<
  ExternalAnnotationTransport<WireAnnotation>,
  "subscribe" | "remove" | "clear" | "getSnapshot"
> {
  update: AnnotationWriter["update"];
}

let externalAnnotationTransport: ActiveTransport = createDefaultTransport();

/** Override the external-annotation wire transport. Call once at app startup. */
export const setExternalAnnotationTransport = <
  T extends { id: string; source?: string },
>(
  transport: ExternalAnnotationTransport<T>
): void => {
  externalAnnotationTransport = transport;
};

/** Reset to the default (Plannotator SSE→polling) transport. Mainly for tests. */
export const resetExternalAnnotationTransport = (): void => {
  externalAnnotationTransport = createDefaultTransport();
};

interface UseExternalAnnotationsReturn<T> {
  externalAnnotations: T[];
  updateExternalAnnotation: (id: string, updates: Partial<T>) => Promise<void>;
  deleteExternalAnnotation: (id: string) => Promise<void>;
  clearExternalAnnotations: (source?: string) => Promise<void>;
}

/** The agent session that opened this review closed it (`session-closed` on the stream). */
export interface ExternalSessionClosed {
  unsentAnnotations: number;
  /**
   * Who closed it: the agent (`POST /api/host/close`), or `"session"` when plan
   * mode or the agent session itself ended. Anything else reads as `"agent"`.
   */
  by?: "agent" | "session";
}

export function useExternalAnnotations<
  T extends { id: string; source?: string },
>(options?: {
  enabled?: boolean;
  /**
   * The stream reported that the agent closed this review
   * (`POST /api/host/close`). Only the SSE stream carries it; the polling
   * fallback does not.
   */
  onSessionClosed?: (event: ExternalSessionClosed) => void;
}): UseExternalAnnotationsReturn<T>;
export function useExternalAnnotations(options?: {
  enabled?: boolean;
  onSessionClosed?: (event: ExternalSessionClosed) => void;
}): UseExternalAnnotationsReturn<WireAnnotation> {
  const enabled = options?.enabled ?? true;
  const onSessionClosedRef = useRef(options?.onSessionClosed);
  useLayoutEffect(() => {
    onSessionClosedRef.current = options?.onSessionClosed;
  });
  const [annotations, setAnnotations] = useState<WireAnnotation[]>([]);
  // Zero is a valid empty-store version; -1 requests the initial full snapshot.
  const versionRef = useRef(-1);
  const fallbackRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const receivedSnapshotRef = useRef(false);
  // Holds the active transport, shared by subscribe/poll AND the CRUD callbacks so
  // reads and writes never split across backends. (Re-)captured from the module
  // global when the effect runs on enable (below), so a host that installs a
  // transport before enabling annotations is honored, not the stale default.
  const transportRef = useRef(externalAnnotationTransport);

  useEffect((): (() => void) | undefined => {
    if (!enabled) {
      return undefined;
    }
    let cancelled = false;
    versionRef.current = -1;

    // Reset fallback state on (re-)enable so a false→true toggle re-attempts SSE
    // instead of inheriting a stale "already fell back" flag and silently stalling.
    fallbackRef.current = false;
    receivedSnapshotRef.current = false;

    // Capture the active transport at (re-)enable so a late host override is used.
    transportRef.current = externalAnnotationTransport;
    const transport = transportRef.current;

    // --- Reducer (applies snapshot|add|remove|clear|update), verbatim ---
    const applyEvent = (parsed: ExternalAnnotationEvent<WireAnnotation>) => {
      switch (parsed.type) {
        case "snapshot": {
          receivedSnapshotRef.current = true;
          setAnnotations(parsed.annotations);
          break;
        }
        case "add": {
          setAnnotations((prev) => [...prev, ...parsed.annotations]);
          break;
        }
        case "remove": {
          setAnnotations((prev) =>
            prev.filter((a) => !parsed.ids.includes(a.id))
          );
          break;
        }
        case "clear": {
          setAnnotations((prev) =>
            hasText(parsed.source)
              ? prev.filter((a) => a.source !== parsed.source)
              : []
          );
          break;
        }
        case "update": {
          const { annotation } = parsed;
          if (isWireAnnotation(annotation)) {
            setAnnotations((prev) =>
              prev.map((a) => (a.id === parsed.id ? annotation : a))
            );
          }
          break;
        }
        case "session-closed": {
          onSessionClosedRef.current?.({
            unsentAnnotations:
              typeof parsed.unsentAnnotations === "number"
                ? parsed.unsentAnnotations
                : 0,
            by: parsed.by === "session" ? "session" : "agent",
          });
          break;
        }
        default: {
          break;
        }
      }
    };

    // --- Polling fallback ---
    const startPolling = () => {
      if (cancelled) {
        return;
      }

      // Initial fetch
      void fetchSnapshot();

      pollTimerRef.current = setInterval(() => {
        if (cancelled) {
          return;
        }
        void fetchSnapshot();
      }, POLL_INTERVAL_MS);
    };

    const fetchSnapshot = async () => {
      try {
        const snap = await transport.getSnapshot(versionRef.current);
        if (cancelled || snap === null) {
          return;
          // No changes (304) or unavailable
        }
        setAnnotations(snap.annotations);
        versionRef.current = snap.version;
      } catch {
        // Silent — next poll will retry
      }
    };

    // A host may signal an error before subscribe returns its disposer.
    const stream: { unsubscribe: (() => void) | undefined } = {
      unsubscribe: undefined,
    };
    const unsubscribe = transport.subscribe(
      (parsed) => {
        if (!cancelled) {
          applyEvent(parsed);
        }
      },
      () => {
        if (
          !cancelled &&
          !receivedSnapshotRef.current &&
          !fallbackRef.current
        ) {
          fallbackRef.current = true;
          stream.unsubscribe?.();
          startPolling();
        }
      }
    );
    stream.unsubscribe = unsubscribe;
    if (fallbackRef.current) {
      stream.unsubscribe();
    }

    return () => {
      cancelled = true;
      stream.unsubscribe?.();
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [enabled]);

  const deleteExternalAnnotation = useCallback(async (id: string) => {
    // Optimistic update
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
    try {
      await transportRef.current.remove(id);
    } catch {
      // SSE will reconcile on next event
    }
  }, []);

  const clearExternalAnnotations = useCallback(async (source?: string) => {
    // Optimistic update
    setAnnotations((prev) =>
      hasText(source) ? prev.filter((a) => a.source !== source) : []
    );
    try {
      await transportRef.current.clear(source);
    } catch {
      // SSE will reconcile on next event
    }
  }, []);

  const updateExternalAnnotation = useCallback(
    async (id: string, updates: Partial<WireAnnotation>) => {
      setAnnotations((prev) =>
        prev.map((a) => (a.id === id ? { ...a, ...updates } : a))
      );
      try {
        await transportRef.current.update(id, updates);
      } catch {
        // SSE will reconcile on next event
      }
    },
    []
  );

  return {
    externalAnnotations: annotations,
    updateExternalAnnotation,
    deleteExternalAnnotation,
    clearExternalAnnotations,
  };
}
