/**
 * External Annotations — Pi (node:http) server handler.
 *
 * Thin HTTP adapter over the shared annotation store. Mirrors the Bun
 * handler at packages/server/external-annotations.ts but uses node:http
 * IncomingMessage/ServerResponse + res.write() for SSE.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import {
  createAnnotationStore,
  transformPlanInput,
  transformReviewInput,
  serializeSSEEvent,
  HEARTBEAT_COMMENT,
  HEARTBEAT_INTERVAL_MS,
  validateReplyTarget,
  validateAnnotationPatch,
} from "../generated/external-annotation.ts";
import type {
  StorableAnnotation,
  ExternalAnnotationEvent,
} from "../generated/external-annotation.ts";
import { hasText } from "../values.ts";
import { json, parseBody } from "./helpers.ts";

// ---------------------------------------------------------------------------
// Route prefix
// ---------------------------------------------------------------------------

const BASE = "/api/external-annotations";
const STREAM = `${BASE}/stream`;

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export const createExternalAnnotationHandler = (mode: "plan" | "review") => {
  const store = createAnnotationStore<StorableAnnotation>();
  const subscribers = new Set<ServerResponse>();
  const transform = mode === "plan" ? transformPlanInput : transformReviewInput;

  const broadcast = (event: ExternalAnnotationEvent<StorableAnnotation>) => {
    const data = serializeSSEEvent(event);
    for (const res of subscribers) {
      try {
        res.write(data);
      } catch {
        // Response closed — clean up
        subscribers.delete(res);
      }
    }
  };

  // Wire store mutations → SSE broadcast
  store.onMutation(broadcast);

  const stream = (res: ServerResponse): void => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    // Disable idle timeout for SSE connections
    res.setTimeout(0);

    // Send current state as snapshot
    const snapshot: ExternalAnnotationEvent<StorableAnnotation> = {
      type: "snapshot",
      annotations: store.getAll(),
    };
    res.write(serializeSSEEvent(snapshot));

    subscribers.add(res);

    // Heartbeat to keep connection alive
    const heartbeatTimer = setInterval(() => {
      try {
        res.write(HEARTBEAT_COMMENT);
      } catch {
        clearInterval(heartbeatTimer);
        subscribers.delete(res);
      }
    }, HEARTBEAT_INTERVAL_MS);

    // Clean up on disconnect
    res.on("close", () => {
      clearInterval(heartbeatTimer);
      subscribers.delete(res);
    });
  };

  const list = (res: ServerResponse, url: URL): void => {
    if (url.searchParams.get("since") === String(store.version)) {
      res.writeHead(304);
      res.end();
      return;
    }
    json(res, { annotations: store.getAll(), version: store.version });
  };

  const add = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    try {
      const parsed = transform(await parseBody(req));
      if ("error" in parsed) {
        json(res, { error: parsed.error }, 400);
        return;
      }
      const created = store.add(parsed.annotations);
      json(res, { ids: created.map((a) => a.id) }, 201);
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
    }
  };

  const patchOne = async (
    req: IncomingMessage,
    res: ServerResponse,
    id: string | null
  ): Promise<void> => {
    if (!hasText(id)) {
      json(res, { error: "Missing ?id parameter" }, 400);
      return;
    }
    let body: unknown;
    try {
      body = await parseBody(req);
    } catch {
      json(res, { error: "Invalid JSON" }, 400);
      return;
    }
    // Field-level validation with the same validators POST applies:
    // unknown keys are dropped and a malformed structured value is a
    // 400, never a stored one the renderer then reads a property off
    // (`{"diagramAnchor": null}` used to blank the page).
    // Mirrors packages/server/external-annotations.ts.
    const patch = validateAnnotationPatch(mode, body);
    if ("error" in patch) {
      json(res, { error: patch.error }, 400);
      return;
    }
    // A reply must point at an existing, different annotation and must
    // not close a cycle: the export and the panel treat cycle members as
    // roots, but the invalid state should not be creatable in the first
    // place. (POST never carries inReplyTo, so PATCH is the only ingest.)
    if ("inReplyTo" in patch.fields) {
      const problem = validateReplyTarget(
        store.getAll(),
        id,
        patch.fields.inReplyTo
      );
      if (hasText(problem)) {
        json(res, { error: problem }, 400);
        return;
      }
    }
    const updated = store.update(id, patch.fields);
    if (!updated) {
      json(res, { error: "Not found" }, 404);
      return;
    }
    json(res, { annotation: updated });
  };

  /** By id, by source, or everything. */
  const remove = (res: ServerResponse, url: URL): void => {
    const id = url.searchParams.get("id");
    const source = url.searchParams.get("source");
    if (hasText(id)) {
      store.remove(id);
      json(res, { ok: true });
      return;
    }
    const removed = hasText(source)
      ? store.clearBySource(source)
      : store.clearAll();
    json(res, { ok: true, removed });
  };

  return {
    /** Send an event that is not a store mutation (session-closed) to every open stream. */
    broadcast,

    /** Push annotations directly into the store (bypasses HTTP, reuses same validation). */
    addAnnotations(body: unknown): { ids: string[] } | { error: string } {
      const parsed = transform(body);
      if ("error" in parsed) {
        return { error: parsed.error };
      }
      const created = store.add(parsed.annotations);
      return { ids: created.map((a) => a.id) };
    },

    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL
    ): Promise<boolean> {
      switch (`${req.method} ${url.pathname}`) {
        case `GET ${STREAM}`: {
          // The response stays open: SSE.
          stream(res);
          return true;
        }
        case `GET ${BASE}`: {
          // Snapshot (polling fallback)
          list(res, url);
          return true;
        }
        case `POST ${BASE}`: {
          await add(req, res);
          return true;
        }
        case `PATCH ${BASE}`: {
          await patchOne(req, res, url.searchParams.get("id"));
          return true;
        }
        case `DELETE ${BASE}`: {
          remove(res, url);
          return true;
        }
        default: {
          // Not handled — pass through
          return false;
        }
      }
    },
  };
};
