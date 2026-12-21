export type { DiffFile, DiffFileStatus } from "./types";
export { parseDiffToFiles } from "./diff-parser";
export { renderInlineMarkdown } from "./render-inline-markdown";
export { renderMarkdownProse } from "./render-markdown-prose";
export {
  GuideHostProvider,
  useGuideHost,
  type GuideHostValue,
  type GuideDiffRendererProps,
  type GuideDiffRendererContext,
  type GuideRevealTarget,
  type GuideActiveSearchMatch,
} from "./host";
export { GuideView, resolveGuideSectionFiles } from "./guide-view";
export { GuideSectionCard } from "./guide-section-card";
export { GuideFileCard, estimateDiffHeight } from "./guide-file-card";
export {
  GuideViewportProvider,
  useGuideFileWindow,
  GUIDE_MAX_MOUNTED_CODE_VIEWS,
} from "./guide-viewport-manager";
export { GuideSectionSkeleton } from "./guide-skeleton";
export { GuideViewer, type GuideViewerProps } from "./guide-viewer";
