import type { CommentAskAIContext } from "@plannotator/ui/components/comment-popover";
import type { AIQuestion } from "@plannotator/ui/types";

import { hasText } from "./has-text";

/**
 * The Ask AI question scope for a composer's context. One mapping for both
 * Ask AI paths (the agent terminal, and the side chat / Ask this session).
 *
 * A selection's source lines ride only when they name lines of the file the
 * agent reads: a converted HTML/URL source renders converted markdown, whose
 * lines do not exist in the original, so it sends none (#1731).
 */
export const askScopeFromContext = (
  context: CommentAskAIContext | undefined,
  options: { documentPath: string; sourceConverted: boolean }
): AIQuestion["scope"] =>
  context && {
    kind: context.kind,
    ...(context.label === undefined ? {} : { label: context.label }),
    ...(context.text === undefined ? {} : { text: context.text }),
    sourcePath: context.sourcePath ?? options.documentPath,
    ...(hasText(context.detail) ? { detail: context.detail } : {}),
    ...(context.lineStart !== null &&
    context.lineStart !== undefined &&
    !options.sourceConverted
      ? {
          lineStart: context.lineStart,
          lineEnd: context.lineEnd ?? context.lineStart,
        }
      : {}),
  };
