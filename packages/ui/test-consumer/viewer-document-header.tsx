import { Viewer } from "@plannotator/ui/components/viewer";
import type {
  ViewerAnnotationHeaderConfig,
  ViewerProps,
} from "@plannotator/ui/components/viewer";

const annotationHeader: ViewerAnnotationHeaderConfig = {
  onInputMethodChange: () => {
    /* No action required. */
  },
  onModeChange: () => {
    /* No action required. */
  },
  hideQuickLabel: true,
};

/** Compile-only proof of the published Viewer-owned document-header API. */
export const PublishedViewerDocumentHeaderConsumer = (props: ViewerProps) => (
  <Viewer
    {...props}
    annotationHeader={annotationHeader}
    stickyActions={false}
  />
);
