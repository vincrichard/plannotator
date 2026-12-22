import { isRecord } from "@plannotator/core/project";
import type {
  SourceSaveCapability,
  SourceSaveDisabledReason,
} from "@plannotator/core/source-save";

import { AnnotationType } from "../types";
import type {
  Annotation,
  CodeAnnotation,
  CommentAnnotation,
  ImageAttachment,
} from "../types";

export const readList = <T>(
  items: unknown,
  valid: (item: unknown) => item is T
): T[] => (Array.isArray(items) ? items.filter(valid) : []);
export const isAttachment = (item: unknown): item is ImageAttachment =>
  isRecord(item) &&
  typeof item.name === "string" &&
  typeof item.path === "string";
export const isAnnotation = (item: unknown): item is Annotation =>
  isRecord(item) &&
  typeof item.id === "string" &&
  typeof item.blockId === "string" &&
  typeof item.startOffset === "number" &&
  typeof item.endOffset === "number" &&
  typeof item.originalText === "string" &&
  typeof item.createdA === "number" &&
  Object.values(AnnotationType).some((kind) => kind === item.type);
export const isCodeAnnotation = (item: unknown): item is CodeAnnotation =>
  isRecord(item) &&
  typeof item.id === "string" &&
  typeof item.filePath === "string" &&
  typeof item.lineStart === "number" &&
  typeof item.lineEnd === "number" &&
  typeof item.createdAt === "number" &&
  (item.side === "old" || item.side === "new") &&
  (item.type === "comment" ||
    item.type === "suggestion" ||
    item.type === "concern");
export const isCommentAnnotation = (item: unknown): item is CommentAnnotation =>
  isRecord(item) &&
  typeof item.id === "string" &&
  typeof item.commentId === "string" &&
  typeof item.commentAuthor === "string" &&
  typeof item.commentBody === "string" &&
  typeof item.text === "string" &&
  typeof item.createdAt === "number";
export const isEditableSource = (
  value: unknown
): value is Extract<SourceSaveCapability, { enabled: true }> => {
  if (!isRecord(value) || value.enabled !== true) {
    return false;
  }
  const { scope, eol, language } = value;
  return (
    value.kind === "local-text-file" &&
    (scope === "single-file" || scope === "folder-file") &&
    (language === "text" || language === "markdown" || language === "mdx") &&
    typeof value.path === "string" &&
    typeof value.basename === "string" &&
    typeof value.hash === "string" &&
    typeof value.mtimeMs === "number" &&
    typeof value.size === "number" &&
    (eol === "lf" || eol === "crlf" || eol === "mixed" || eol === "none")
  );
};
const disabledReasons = new Set<string>([
  "not-annotate-mode",
  "not-local-file",
  "unsupported-extension",
  "converted-source",
  "html-render",
  "folder-mode",
  "message-mode",
  "shared-session",
  "missing-file",
  "unreadable-file",
] satisfies SourceSaveDisabledReason[]);
export const isSaveCapability = (item: unknown): item is SourceSaveCapability =>
  isEditableSource(item) ||
  (isRecord(item) &&
    item.enabled === false &&
    typeof item.reason === "string" &&
    disabledReasons.has(item.reason));
