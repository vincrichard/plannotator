import React, { useMemo } from "react";

import { useMathRenderer } from "../../hooks/use-math-renderer";
import type { Block } from "../../types";
import { normalizeMathTex, renderMathToHtml } from "../../utils/math";
import { mathMarkup } from "../../utils/math-markup";
import { renderedId } from "../../utils/render-block";

// Kept as re-exports: InlineMarkdown and older consumers import them from here.
export { normalizeMathTex, renderMathToHtml } from "../../utils/math";

interface MathBlockProps {
  block: Block;
}

export const MathBlock: React.FC<MathBlockProps> = ({ block }) => {
  const tex = normalizeMathTex(block.content);
  const renderer = useMathRenderer();
  const content = useMemo(
    () => mathMarkup(renderMathToHtml(tex, true, renderer), tex),
    [tex, renderer]
  );

  return (
    <div
      className="math-block math-annotatable text-foreground my-5 overflow-x-auto py-2"
      data-block-id={renderedId(block)}
      data-block-type="math"
      data-math-tex={tex}
      data-math-display="true"
      aria-label={tex}
    >
      {content}
    </div>
  );
};
