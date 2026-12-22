import type { Block } from "../types";

// Nested markdown is grouped using the original block IDs, but it must not
// introduce additional annotation targets in the outer document.
export type RenderBlock = Block & { omitBlockId?: true };
export const anonymous = (block: Block): RenderBlock => ({
  ...block,
  omitBlockId: true,
});
export const renderedId = (block: RenderBlock): string | undefined =>
  block.omitBlockId ? undefined : block.id;
