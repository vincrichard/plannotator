import type { DiffTokenEventBaseProps } from "@pierre/diffs";
import type { CodeNavRequest } from "@plannotator/shared/code-nav";

import { detectLanguage } from "./detect-language";
import { stitchTokenIdentifier } from "./stitch-token-identifier";

export const buildCodeNavRequest = (
  props: DiffTokenEventBaseProps,
  filePath: string
): CodeNavRequest => {
  const language = detectLanguage(filePath);
  return {
    symbol: props.tokenText,
    filePath,
    line: props.lineNumber,
    charStart: props.lineCharStart,
    side: props.side === "additions" ? "new" : "old",
    ...(language === undefined ? {} : { language }),
  };
};

/**
 * The hover variant. Cmd+click resolves the token the user aimed at; hover has
 * no such aim, so it stitches the fragmented spans back into one identifier
 * first and declines (null) for anything that is not a symbol worth searching.
 */
export const buildTokenHoverRequest = (
  props: DiffTokenEventBaseProps,
  filePath: string
): CodeNavRequest | null => {
  const stitched = stitchTokenIdentifier(props.tokenElement);
  if (!stitched) {
    return null;
  }
  return {
    ...buildCodeNavRequest(props, filePath),
    symbol: stitched.symbol,
    charStart: stitched.charStart,
  };
};
