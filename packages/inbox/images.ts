/**
 * Images in a message (#1813). A message body is drawn by ui's
 * Viewer with `imageBaseDir` set to `inboxMessageImageBase(message.id)`, and
 * the window installs `inboxImageSrcResolver` (configurePlannotatorUI), which
 * turns that marker plus the src as written into the Inbox's own route:
 * `/api/inbox/messages/<id>/image?path=<src>`. The server reads the image
 * from the message's project only when the message's body shows it
 * (packages/shared/inbox/message-images.ts). There is no route that takes a
 * bare path.
 *
 * Remote `http(s)` images are left as written: the window's CSP (`img-src
 * 'self' data: blob:`) does not load them.
 */
import type { ImageSrcResolver } from "@plannotator/ui/configure";

import { hasText } from "./values";

const MESSAGE_BASE_PREFIX = "inbox-message:";
/** `<data dir>/inbox/markups/<sha256>.<ext>`, the path a marked-up image comment carries. */
const INBOX_MARKUP_PATH_RE =
  /[\\/]inbox[\\/]markups[\\/](?<name>[0-9a-f]{64}\.(?:png|jpg|webp))$/u;
const MESSAGE_ID_RE = /^msg_[0-9A-Za-z]+$/u;

/** The `imageBaseDir` a message body is drawn with. */
export const inboxMessageImageBase = (messageId: string): string =>
  `${MESSAGE_BASE_PREFIX}${messageId}`;

/** The URL an image in a message loads from. */
export const inboxMessageImageUrl = (messageId: string, src: string): string =>
  `/api/inbox/messages/${encodeURIComponent(messageId)}/image?path=${encodeURIComponent(src)}`;

/**
 * The window's image resolver. Outside a message body there is no image
 * route in the Inbox, so any other local path keeps ui's default URL, which
 * the Inbox answers with a 404 as it always has.
 */
export const inboxImageSrcResolver: ImageSrcResolver = (path, base) => {
  if (/^https?:\/\//iu.test(path)) {
    return path;
  }
  // A marked-up image the person drew on an image attachment: kept in the
  // Inbox's data dir, shown back by its file name only.
  const markup = INBOX_MARKUP_PATH_RE.exec(path);
  if (markup) {
    return `/api/inbox/markups/${markup.groups?.name}`;
  }
  if (base?.startsWith(MESSAGE_BASE_PREFIX) === true) {
    const id = base.slice(MESSAGE_BASE_PREFIX.length);
    if (MESSAGE_ID_RE.test(id)) {
      return inboxMessageImageUrl(id, path);
    }
  }
  let url = `/api/image?path=${encodeURIComponent(path)}`;
  if (hasText(base) && !path.startsWith("/")) {
    url += `&base=${encodeURIComponent(base)}`;
  }
  return url;
};

/** Taller than this (in CSS pixels), an image in a message is cropped to its top (inbox.css `[data-ib-tall]`). */
export const TALL_MESSAGE_IMAGE_PX = 480;

/**
 * Mark a loaded image in a message body that would draw taller than the crop
 * (a phone screenshot of 390 by 4000): the window crops it from the top, as
 * the attachment gallery does, keeping its own width (`--ib-nw`). A click
 * still opens it whole. An image that fits is never marked.
 */
export const markTallImage = (img: HTMLImageElement): void => {
  const { naturalWidth: width, naturalHeight: height } = img;
  if (width <= 0 || height <= 0) {
    return;
  }
  if (height <= TALL_MESSAGE_IMAGE_PX || height <= width * 1.5) {
    delete img.dataset.ibTall;
    return;
  }
  img.dataset.ibTall = "";
  img.style.setProperty("--ib-nw", `${width}px`);
};
