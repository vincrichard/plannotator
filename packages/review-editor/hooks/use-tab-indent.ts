import { useCallback } from "react";

import { instanceOrNull } from "../utils/values";

/**
 * Returns an onKeyDown handler that inserts two spaces on Tab press in a textarea.
 * Pass the state setter for the textarea value.
 */
export const useTabIndent = (
  setValue: (updater: (prev: string) => string) => void
) =>
  useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== "Tab") {
        return;
      }

      e.preventDefault();
      const target = instanceOrNull(e.target, HTMLTextAreaElement);
      if (!target) {
        return;
      }
      const start = target.selectionStart;
      const end = target.selectionEnd;

      setValue((prev) => `${prev.slice(0, start)}  ${prev.slice(end)}`);
      requestAnimationFrame(() => {
        target.selectionEnd = start + 2;
        target.selectionStart = target.selectionEnd;
      });
    },
    [setValue]
  );
