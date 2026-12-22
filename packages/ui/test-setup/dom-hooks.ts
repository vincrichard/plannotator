// The highlighter reads window when its module loads. DOM-less runs skip
// these suites, but Bun still imports each suite to discover the tests.
const missingDom = (): never => {
  throw new Error("This hook requires DOM_TESTS=1");
};
const hooks =
  typeof document === "undefined"
    ? null
    : await import("../hooks/use-annotation-highlighter");
export const useAnnotationHighlighter =
  hooks?.useAnnotationHighlighter ?? missingDom;
