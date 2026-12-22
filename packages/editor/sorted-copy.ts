// The editor also runs in ES2022 hosts without Array.prototype.toSorted.
export const sortedCopy = <T>(
  items: Iterable<T>,
  compare?: (left: T, right: T) => number
): T[] => {
  const copy = [...items];
  copy.sort(compare);
  return copy;
};
