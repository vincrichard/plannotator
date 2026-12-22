import type {
  Annotation,
  ArtifactAnnotationAnchor,
  ArtifactAnnotationMeta,
  CommentAnnotation,
} from "@plannotator/ui/types";
import { AnnotationType } from "@plannotator/ui/types";

/** Format a non-negative media timestamp as M:SS or H:MM:SS. */
const two = (value: number): string => String(value).padStart(2, "0");

export const formatArtifactTimestamp = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  return hours > 0
    ? `${hours}:${two(minutes)}:${two(secs)}`
    : `${minutes}:${two(secs)}`;
};

/** Describe an artifact annotation anchor for review output and note chrome. */
export const artifactAnchorLabel = (
  anchor: ArtifactAnnotationAnchor
): string => {
  switch (anchor.kind) {
    case "document": {
      return anchor.originalText ? "Selected text" : "Document note";
    }
    case "image": {
      return `Pin at ${Math.round(anchor.x * 100)}%, ${Math.round(anchor.y * 100)}%`;
    }
    case "video": {
      return `Video at ${formatArtifactTimestamp(anchor.timestamp)}`;
    }
    case "page": {
      return "Whole artifact";
    }
    default: {
      throw new Error("Unexpected artifact kind");
    }
  }
};

/** Preserve a document annotation's durable text offsets as an artifact anchor. */
export const documentAnchorFromAnnotation = (
  annotation: Annotation
): ArtifactAnnotationAnchor => ({
  kind: "document",
  originalText: annotation.originalText,
  blockId: annotation.blockId,
  startOffset: annotation.startOffset,
  endOffset: annotation.endOffset,
  ...(annotation.startMeta === undefined
    ? {}
    : { startMeta: annotation.startMeta }),
  ...(annotation.endMeta === undefined ? {} : { endMeta: annotation.endMeta }),
});

/** Project comment-backed artifact notes into the shared document highlighter shape. */
export const commentAnnotationAsDocument = (
  annotation: CommentAnnotation
): Annotation | null => {
  const anchor = annotation.artifact?.anchor;
  if (anchor?.kind !== "document") {
    return null;
  }
  return {
    id: annotation.id,
    blockId: anchor.blockId,
    startOffset: anchor.startOffset,
    endOffset: anchor.endOffset,
    type: AnnotationType.COMMENT,
    text: annotation.text,
    originalText: anchor.originalText,
    createdA: annotation.createdAt,
    author: annotation.commentAuthor,
    ...(annotation.prUrl === undefined ? {} : { prUrl: annotation.prUrl }),
    ...(annotation.artifact === undefined
      ? {}
      : { artifact: annotation.artifact }),
    ...(anchor.startMeta === undefined ? {} : { startMeta: anchor.startMeta }),
    ...(anchor.endMeta === undefined ? {} : { endMeta: anchor.endMeta }),
  };
};

/** Return the most useful quoted context for an artifact annotation, when available. */
export const artifactAnnotationQuote = (
  meta: ArtifactAnnotationMeta
): string | undefined =>
  meta.anchor.kind === "document" && meta.anchor.originalText
    ? meta.anchor.originalText
    : artifactAnchorLabel(meta.anchor);
