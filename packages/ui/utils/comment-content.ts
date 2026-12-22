import type { ImageAttachment } from "../types";

export const hasUnsavedCommentContent = (
  text: string,
  images: readonly ImageAttachment[] = []
): boolean => text.trim().length > 0 || images.length > 0;
