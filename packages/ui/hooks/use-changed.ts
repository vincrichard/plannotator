import { useState } from "react";

// Reset local state in the same render when its owner changes. React retries
// the render before committing, so a new document never shows the old draft.
export const useChanged = (...keys: readonly unknown[]): boolean => {
  const [previous, setPrevious] = useState(keys);
  const changed =
    keys.length !== previous.length ||
    keys.some((key, index) => !Object.is(key, previous[index]));
  if (changed) {
    setPrevious(keys);
  }
  return changed;
};
