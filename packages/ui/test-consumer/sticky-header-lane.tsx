import { StickyHeaderLane } from "@plannotator/ui/components/sticky-header-lane";
import type {
  StickyHeaderLaneProps,
  StickyHeaderLaneVisibility,
} from "@plannotator/ui/components/sticky-header-lane";

/** Compile-only proof that the published subpath exposes both host seams. */
export const PublishedStickyHeaderLaneConsumer = (
  props: Omit<StickyHeaderLaneProps, "visibility" | "sticky">
) => {
  const visibility: StickyHeaderLaneVisibility = "always";
  return <StickyHeaderLane {...props} visibility={visibility} sticky={false} />;
};
