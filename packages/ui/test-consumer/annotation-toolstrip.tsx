import { AnnotationToolstrip } from "@plannotator/ui/components/annotation-toolstrip";
import type { AnnotationToolstripProps } from "@plannotator/ui/components/annotation-toolstrip";

/** Compile-only proof that the published subpath exposes the additive opt-out. */
export function PublishedAnnotationToolstripConsumer(
  props: Omit<AnnotationToolstripProps, "hideQuickLabel">
) {
  return <AnnotationToolstrip {...props} hideQuickLabel />;
}
