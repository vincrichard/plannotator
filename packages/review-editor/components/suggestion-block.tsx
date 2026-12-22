import React from "react";

import { hasText } from "../utils/values";
import { HighlightedCode } from "./highlighted-code";
import { SuggestionDiff } from "./suggestion-diff";

/** Suggestion display with header + diff or highlighted code */
export const SuggestionBlock: React.FC<{
  code: string;
  originalCode?: string | undefined;
  language?: string | undefined;
  compact?: boolean | undefined;
}> = ({ code, originalCode, language, compact }) => (
  <div className={`suggestion-block${compact === true ? " compact" : ""}`}>
    <div className="suggestion-block-header">
      <svg
        className="h-3 w-3"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M4 6h16M4 12h16m-7 6h7"
        />
      </svg>
      Suggestion
    </div>
    {hasText(originalCode) ? (
      <SuggestionDiff original={originalCode} suggested={code} />
    ) : (
      <pre className="suggestion-block-code">
        <HighlightedCode code={code} language={language} />
      </pre>
    )}
  </div>
);
