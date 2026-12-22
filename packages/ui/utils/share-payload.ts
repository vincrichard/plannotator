import { isRecord } from "@plannotator/core/project";

import type { SharePayload, ShareableAnnotation } from "./sharing";

type SharedImage = NonNullable<SharePayload["g"]>[number];
const isImage = (item: unknown): item is SharedImage =>
  typeof item === "string" ||
  (Array.isArray(item) &&
    item.length === 2 &&
    item.every((part) => typeof part === "string"));
const images = (items: unknown): items is SharedImage[] =>
  Array.isArray(items) && items.every(isImage);
const nullableText = (item: unknown): item is string | null =>
  item === null || typeof item === "string";
const isAnnotation = (item: unknown): item is ShareableAnnotation => {
  if (!Array.isArray(item) || typeof item[1] !== "string") {
    return false;
  }
  const fields: readonly unknown[] = item;
  const [type, , textOrAuthor, authorOrImages, attachments, quickLabel] =
    fields;
  if (type === "C") {
    return (
      typeof textOrAuthor === "string" &&
      nullableText(authorOrImages) &&
      (attachments === undefined ||
        attachments === null ||
        images(attachments)) &&
      (quickLabel === undefined || quickLabel === null || quickLabel === 1)
    );
  }
  return (
    (type === "G" || type === "D") &&
    nullableText(textOrAuthor) &&
    (authorOrImages === undefined ||
      authorOrImages === null ||
      images(authorOrImages))
  );
};
export const readSharePayload = (input: unknown): SharePayload => {
  if (
    !isRecord(input) ||
    typeof input.p !== "string" ||
    !Array.isArray(input.a) ||
    !input.a.every(isAnnotation)
  ) {
    throw new TypeError("Invalid share payload");
  }
  const payload: SharePayload = { p: input.p, a: input.a };
  if (images(input.g)) {
    payload.g = input.g;
  }
  if (Array.isArray(input.d) && input.d.every(nullableText)) {
    payload.d = input.d;
  }
  if (Array.isArray(input.s) && input.s.every(nullableText)) {
    payload.s = input.s.map((source: string | null) => source ?? undefined);
  }
  if (typeof input.h === "string") {
    payload.h = input.h;
  }
  if (input.r === "html") {
    payload.r = input.r;
  }
  return payload;
};
