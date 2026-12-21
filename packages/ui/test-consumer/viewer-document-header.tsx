import { Viewer } from "@plannotator/ui/components/viewer";
import type {
  ViewerAnnotationHeaderConfig,
  ViewerProps,
} from "@plannotator/ui/components/viewer";

const annotationHeader: ViewerAnnotationHeaderConfig = {
  onInputMethodChange: () => {},
  onModeChange: () => {},
  hideQuickLabel: true,
};

/** Compile-only proof of the published Viewer-owned document-header API. */
export function PublishedViewerDocumentHeaderConsumer(props: ViewerProps) {
  return (
    <Viewer
      {...props}
      annotationHeader={annotationHeader}
      stickyActions={false}
    />
  );
}
