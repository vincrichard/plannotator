import type { FileHandle } from "node:fs/promises";

import {
  INBOX_ANNOTATION_CURRENT,
  isInboxTextKind,
  readInboxAttachmentKind,
} from "@plannotator/core/inbox-types";
/**
 * Plannotator Inbox: the routes for attachments, annotations and deleting
 * (step 2 of the Inbox plan), mounted at the end of the Inbox server's route
 * table (packages/server/inbox.ts) behind its Host, Origin and same-origin
 * guards.
 *
 * A file is reached ONLY by its attachment id: there is no route that takes a
 * path. The current file is read through its record with the rules in
 * packages/shared/inbox/attachments.ts; `?version=sent` reads the blob of
 * the bytes the agent sent. Raw bytes of a text kind always go out as
 * `text/plain` with a `sandbox` CSP and nosniff, so an attached HTML page
 * never runs on the Inbox's origin. An image goes out from its own route as
 * the type its bytes sniff as (never the name's, never the record's), for
 * `<img src>` only: an SVG drawn by `<img>` runs no script, and opened
 * directly the `sandbox` CSP still stops it. Any kind downloads from
 * `/download` as an attachment (`application/pdf` for a PDF,
 * `application/octet-stream` otherwise), streamed from one descriptor. Every
 * byte answer carries nosniff, a `sandbox` CSP and a same-origin CORP, and a
 * request another site makes is refused before anything is read. The
 * phone's door hands its requests to these same routes
 * (packages/server/inbox-devices.ts), so the checks and headers are one. HTML is drawn through annotate's own serving path: the
 * page with a `<base href>` at `/api/html-assets/<token>/` (one token per
 * folder, packages/server/html-assets.ts), whose answers carry the
 * `sandbox allow-scripts` CSP, inside Plannotator's sandboxed HtmlViewer, so
 * its relative images and frames load from the file's own folder and never
 * draw the Inbox inside itself (#1554).
 */
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import { hasValue } from "@plannotator/core/project";
import {
  checkServerSession,
  INBOX_SERVER_SESSION_MISMATCH_ERROR,
  serverSessionMismatchBody,
} from "@plannotator/core/server-session";
import {
  HTML_ASSET_DOCUMENT_CSP,
  refusesHiddenHtmlAssetPath,
} from "@plannotator/shared/html-assets";
import {
  inboxAttachmentState,
  isPdfHead,
  openInboxAttachmentVersion,
  readInboxAttachmentText,
} from "@plannotator/shared/inbox/attachments";
import {
  readInboxMarkup,
  writeInboxMarkup,
} from "@plannotator/shared/inbox/markups";
import { INBOX_MESSAGE_IMAGE_CSP } from "@plannotator/shared/inbox/message-images";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import {
  readImageDimensions,
  sniffImageContentType,
} from "@plannotator/shared/review-image";

import { createHtmlAssetRegistry } from "./html-assets";
import { firstResponse } from "./routes";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: JSON_HEADERS });

/** Headers every byte answer carries: never sniffed, never run, never read by another site. */
const BYTE_GUARD_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** `filename` (an ASCII fallback) and `filename*` (the real name, percent-encoded) for Content-Disposition. */
export const contentDisposition = (
  type: "inline" | "attachment",
  name: string
): string => {
  const ascii =
    name.replaceAll(/[^\u0020-\u007E]/gu, "_").replaceAll(/["\\]/gu, "_") ||
    "file";
  const encoded = encodeURIComponent(name).replaceAll(
    /['()*]/gu,
    (c) => `%${(c.codePointAt(0) ?? Number.NaN).toString(16).toUpperCase()}`
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

/** A file handle as a response body, read in 1 MiB chunks and closed at its end or when the reader goes away. */
const handleStream = (handle: FileHandle): ReadableStream<Uint8Array> => {
  let position = 0;
  let closed = false;
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    void handle.close().catch(() => {
      /* Nothing to do. */
    });
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        const { bytesRead } = await handle.read(
          buffer,
          0,
          buffer.length,
          position
        );
        if (bytesRead === 0) {
          close();
          controller.close();
          return;
        }
        position += bytesRead;
        controller.enqueue(buffer.subarray(0, bytesRead));
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    cancel() {
      close();
    },
  });
};

/**
 * The asset paths the Inbox never serves from an attached HTML page's folder
 * (which may be a home folder): any segment starting with `.` (`.docker`,
 * `.ssh`, `.plannotator`) and the dotenv family. The same rule an annotate
 * folder session's widened asset root applies (`refusesHiddenHtmlAssetPath`).
 */
export const inboxRefusesAssetPath = refusesHiddenHtmlAssetPath;

/** A nested document in an attached page runs scripts but reaches no network. */
export const INBOX_HTML_DOCUMENT_CSP = `${HTML_ASSET_DOCUMENT_CSP}; connect-src 'none'`;

/** A request another site (or another localhost port) made: refused before anything is read. */
const crossSite = (req: Request): boolean => {
  const site = req.headers.get("sec-fetch-site");
  return site === "cross-site" || site === "same-site";
};

const CROSS_SITE_BODY = {
  error: "Cross-origin requests are not accepted.",
  code: "cross_origin",
};

const notText = (attachment: InboxAttachment): InboxError =>
  new InboxError(
    "attachment_not_text",
    `${attachment.name} is not a text file; it opens from its image or download route.`
  );

export interface InboxAttachmentRoutesContext {
  store: InboxStore;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
}

type Version = "current" | "sent";

const versionOf = (url: URL): Version => {
  const value = url.searchParams.get("version");
  if (value === null || value === "" || value === "current") {
    return "current";
  }
  if (value === "sent") {
    return "sent";
  }
  throw new InboxError("validation_error", 'version: "current" or "sent".', {
    field: "version",
  });
};

/** One version's whole text (a text kind), or the reason it cannot be read: missing, changed, or too large to read whole (413). */
const readVersion = async (
  store: InboxStore,
  attachment: InboxAttachment,
  version: Version
): Promise<Buffer> => {
  const read = await readInboxAttachmentText(store.dir, attachment, version);
  if (!read.ok) {
    throw new InboxError(read.code, read.message);
  }
  return read.bytes;
};

export const createInboxAttachmentRoutes = (
  context: InboxAttachmentRoutesContext
) => {
  const { store, serverSession } = context;
  const htmlAssets = createHtmlAssetRegistry({
    refuseAssetPath: inboxRefusesAssetPath,
    documentCsp: INBOX_HTML_DOCUMENT_CSP,
  });

  const guardedBody = async (
    req: Request
  ): Promise<Record<string, unknown> | Response> => {
    const body = await context.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") {
      return json(
        serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR),
        409
      );
    }
    return body;
  };

  const attachmentOf = (id: string) => {
    const hit = store.attachment(id);
    if (!hit) {
      throw new InboxError("attachment_not_found", `No attachment ${id}.`);
    }
    return hit;
  };

  /** Answers a request on one of these routes, or null when the path is not one of them. */
  return async function handle(
    req: Request,
    url: URL
  ): Promise<Response | null> {
    const path = url.pathname;

    const assets = await htmlAssets.handle(req, url);
    if (assets) {
      return assets;
    }
    const handleThread = async (): Promise<Response | null> => {
      const threadAttachments =
        /^\/api\/inbox\/threads\/(?<capture1>[A-Za-z0-9_]+)\/attachments$/u.exec(
          path
        );
      if (hasValue(threadAttachments?.[1])) {
        if (req.method !== "GET") {
          return json({ error: "Use GET." }, 405);
        }
        if (crossSite(req)) {
          return json(CROSS_SITE_BODY, 403);
        }
        const [, threadId] = threadAttachments;
        if (!store.thread(threadId)) {
          throw new InboxError("thread_not_found", `No thread ${threadId}.`);
        }
        return json({
          serverSession,
          // A changed large file is judged by its stat here and hashed when it is opened.
          attachments: await Promise.all(
            store.threadAttachments(threadId).map(
              async ({ attachment, message }) =>
                await inboxAttachmentState(attachment, message.id, {
                  hash: "small",
                })
            )
          ),
          annotations: store.pendingAnnotations(threadId),
        });
      }
      return null;
    };

    const handleView = async (): Promise<Response | null> => {
      const view =
        /^\/api\/inbox\/attachments\/(?<capture1>att_[A-Za-z0-9]+)\/view$/u.exec(
          path
        );
      if (hasValue(view?.[1])) {
        if (req.method !== "GET") {
          return json({ error: "Use GET." }, 405);
        }
        if (crossSite(req)) {
          return json(CROSS_SITE_BODY, 403);
        }
        const { attachment, message } = attachmentOf(view[1]);
        if (!isInboxTextKind(attachment.kind)) {
          throw notText(attachment);
        }
        const version = versionOf(url);
        const result = await readVersion(store, attachment, version);
        const text = result.toString("utf-8");
        return json({
          serverSession,
          attachment: await inboxAttachmentState(attachment, message.id),
          version:
            version === "sent"
              ? attachment.sent_sha256
              : INBOX_ANNOTATION_CURRENT,
          text,
          // The page as annotate serves it: a <base href> at its own folder's asset route.
          html:
            attachment.kind === "html"
              ? htmlAssets.rewriteHtml(text, attachment.path)
              : null,
        });
      }
      return null;
    };

    const handleRaw = async (): Promise<Response | null> => {
      const raw =
        /^\/api\/inbox\/attachments\/(?<capture1>att_[A-Za-z0-9]+)$/u.exec(
          path
        );
      if (hasValue(raw?.[1])) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          return json({ error: "Use GET." }, 405);
        }
        if (crossSite(req)) {
          return json(CROSS_SITE_BODY, 403);
        }
        const { attachment } = attachmentOf(raw[1]);
        // A binary kind is never streamed as text: it has the image and download routes.
        if (!isInboxTextKind(attachment.kind)) {
          throw notText(attachment);
        }
        const bytes = await readVersion(store, attachment, versionOf(url));
        return new Response(
          req.method === "HEAD" ? null : new Uint8Array(bytes),
          {
            headers: {
              ...BYTE_GUARD_HEADERS,
              // Always text: an attached page is never rendered on this origin.
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Security-Policy": "sandbox",
              "Content-Disposition": contentDisposition(
                "inline",
                attachment.name
              ),
              "Cache-Control": "no-store",
            },
          }
        );
      }
      return null;
    };

    const handleBytes = async (): Promise<Response | null> => {
      const bytesRoute =
        /^\/api\/inbox\/attachments\/(?<capture1>att_[A-Za-z0-9]+)\/(?<capture2>image|download)$/u.exec(
          path
        );

      const attachmentId = bytesRoute?.[1];
      if (hasValue(attachmentId) && hasValue(bytesRoute?.[2])) {
        const serveBytes = async () => {
          if (req.method !== "GET" && req.method !== "HEAD") {
            return json({ error: "Use GET." }, 405);
          }
          if (crossSite(req)) {
            return json(CROSS_SITE_BODY, 403);
          }
          const { attachment } = attachmentOf(attachmentId);
          const route = bytesRoute?.[2] === "image" ? "image" : "download";
          const kind = readInboxAttachmentKind(attachment.kind);
          if (route === "image" && kind !== "image") {
            throw new InboxError(
              "attachment_not_image",
              `${attachment.name} is not an image; download it instead.`
            );
          }
          // The image route's ETag is the hash; a download needs none, so a large file is not read twice.
          const opened = await openInboxAttachmentVersion(
            store.dir,
            attachment,
            versionOf(url),
            { hash: route === "image" ? "always" : "none" }
          );
          if (!opened.ok) {
            throw new InboxError(opened.code, opened.message);
          }
          let contentType: string;
          const extra: Record<string, string> = {};
          if (route === "image") {
            // The type of the bytes served, sniffed now: never the record's, never the name's.
            const sniffed = sniffImageContentType(opened.head);
            if (!hasValue(sniffed)) {
              await opened.handle.close().catch(() => {
                /* Nothing to do. */
              });
              throw new InboxError(
                "attachment_not_image",
                `${attachment.name} is no longer an image.`
              );
            }
            contentType = sniffed;
            const dims = readImageDimensions(opened.head, sniffed);
            if (dims) {
              extra["X-Image-Width"] = String(dims.width);
              extra["X-Image-Height"] = String(dims.height);
            }
          } else {
            contentType =
              kind === "pdf" && isPdfHead(opened.head)
                ? "application/pdf"
                : "application/octet-stream";
          }
          const etag = hasValue(opened.sha256) ? `"${opened.sha256}"` : null;
          const buildHeaders = (): Record<string, string> => ({
            ...BYTE_GUARD_HEADERS,
            ...extra,
            "Content-Type": contentType,
            "Content-Security-Policy":
              route === "image" ? INBOX_MESSAGE_IMAGE_CSP : "sandbox",
            "Content-Disposition": contentDisposition(
              route === "image" ? "inline" : "attachment",
              attachment.name
            ),
            "Cache-Control":
              route === "image" ? "private, no-cache" : "no-store",
            ...(hasValue(etag) ? { ETag: etag } : {}),
          });
          const headers: Record<string, string> = buildHeaders();
          if (req.method === "HEAD") {
            await opened.handle.close().catch(() => {
              /* Nothing to do. */
            });
            return new Response(null, {
              headers: { ...headers, "Content-Length": String(opened.size) },
            });
          }
          if (
            route === "image" &&
            hasValue(etag) &&
            req.headers.get("if-none-match") === etag
          ) {
            await opened.handle.close().catch(() => {
              /* Nothing to do. */
            });
            return new Response(null, { status: 304, headers });
          }
          return new Response(handleStream(opened.handle), {
            headers: { ...headers, "Content-Length": String(opened.size) },
          });
        };
        return await serveBytes();
      }
      return null;
    };

    const handleMarkup = async (): Promise<Response | null> => {
      // The person's marked-up images (a comment drawn on an image attachment).
      if (path === "/api/inbox/markups") {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        // The body is the image itself, so the stale-tab guard rides the query.
        const session = url.searchParams.get("serverSession");
        if (
          session !== null &&
          checkServerSession({ serverSession: session }, serverSession) ===
            "mismatch"
        ) {
          return json(
            serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR),
            409
          );
        }
        const markup = writeInboxMarkup(
          store.dir,
          new Uint8Array(await req.arrayBuffer())
        );
        return json({
          path: markup.path,
          name: markup.name,
          url: `/api/inbox/markups/${markup.name}`,
        });
      }
      return null;
    };

    const handleMarkupFile = (): Response | null => {
      const markupFile =
        /^\/api\/inbox\/markups\/(?<capture1>[0-9a-f]{64}\.(?:png|jpg|webp))$/u.exec(
          path
        );
      if (hasValue(markupFile?.[1])) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          return json({ error: "Use GET." }, 405);
        }
        if (crossSite(req)) {
          return json(CROSS_SITE_BODY, 403);
        }
        const markup = readInboxMarkup(store.dir, markupFile[1]);
        if (!markup) {
          return json(
            { error: "No such markup.", code: "markup_not_found" },
            404
          );
        }
        return new Response(
          req.method === "HEAD" ? null : new Uint8Array(markup.bytes),
          {
            headers: {
              ...BYTE_GUARD_HEADERS,
              "Content-Type": markup.contentType,
              "Content-Security-Policy": INBOX_MESSAGE_IMAGE_CSP,
              "Content-Length": String(markup.bytes.length),
              "Cache-Control": "private, max-age=31536000, immutable",
            },
          }
        );
      }
      return null;
    };

    const handleAnnotations = async (): Promise<Response | null> => {
      if (path === "/api/inbox/annotations") {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        const body = await guardedBody(req);
        if (body instanceof Response) {
          return body;
        }
        const record = store.saveAnnotation({
          attachment_id:
            typeof body.attachment_id === "string" ? body.attachment_id : "",
          version: body.version,
          annotation: body.annotation,
        });
        return json({ annotation: record });
      }

      // A comment on the diff of the guided review a message carries: the review
      // app's line comment, kept with the attachments' annotations (removed by
      // the same remove route, sent with the reply the same way).
      const guideAnnotation =
        /^\/api\/inbox\/messages\/(?<capture1>[A-Za-z0-9_]+)\/guide\/annotations$/u.exec(
          path
        );
      if (hasValue(guideAnnotation?.[1])) {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        const body = await guardedBody(req);
        if (body instanceof Response) {
          return body;
        }
        return json({
          annotation: store.saveGuideAnnotation(
            guideAnnotation[1],
            body.annotation
          ),
        });
      }
      return null;
    };

    const handleRemoval = async (): Promise<Response | null> => {
      const remove =
        /^\/api\/inbox\/annotations\/(?<capture1>[A-Za-z0-9_.:-]+)\/remove$/u.exec(
          path
        );
      if (hasValue(remove?.[1])) {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        const body = await guardedBody(req);
        if (body instanceof Response) {
          return body;
        }
        return json({ annotation: store.removeAnnotation(remove[1]) });
      }

      const deleteThread =
        /^\/api\/inbox\/threads\/(?<capture1>[A-Za-z0-9_]+)\/delete$/u.exec(
          path
        );
      if (hasValue(deleteThread?.[1])) {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        const body = await guardedBody(req);
        if (body instanceof Response) {
          return body;
        }
        store.deleteThread(deleteThread[1]);
        return json({ ok: true, store: store.diskUsage() });
      }

      const deleteProject =
        /^\/api\/inbox\/projects\/(?<capture1>prj_[A-Za-z0-9]+)\/delete$/u.exec(
          path
        );
      if (hasValue(deleteProject?.[1])) {
        if (req.method !== "POST") {
          return json({ error: "Use POST." }, 405);
        }
        const body = await guardedBody(req);
        if (body instanceof Response) {
          return body;
        }
        store.deleteProject(deleteProject[1]);
        return json({ ok: true, store: store.diskUsage() });
      }
      return null;
    };
    const routed = await firstResponse([
      handleThread,
      handleView,
      handleRaw,
      handleBytes,
      handleMarkup,
      handleMarkupFile,
      handleAnnotations,
      handleRemoval,
    ]);
    if (routed) {
      return routed;
    }

    return null;
  };
};
