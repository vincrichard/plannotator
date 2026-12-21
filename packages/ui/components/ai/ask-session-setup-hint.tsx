import React from "react";

/**
 * The muted line under an Ask AI provider bar that says how to get "Ask this
 * session" (text from askSessionSetupHint). Renders nothing without text.
 */
export const AskSessionSetupHint: React.FC<{
  text?: string | null | undefined;
}> = ({ text }) =>
  text ? (
    <div
      className="text-muted-foreground/70 -mt-1 px-2 pb-1.5 text-[10px]"
      data-ai-ask-session-setup-hint
    >
      {text}
    </div>
  ) : null;
