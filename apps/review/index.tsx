import App from "@plannotator/review-editor";
import { ReviewWorkerPoolProvider } from "@plannotator/review-editor/worker-pool";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@plannotator/review-editor/styles";

const rootElement = document.querySelector("#root");
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = createRoot(rootElement);
root.render(
  <StrictMode>
    {/* Worker-pool syntax highlighting — tokenization off the main thread
        (diffshub parity). Pierre's CodeView/FileDiff pick the pool up from
        context automatically. */}
    <ReviewWorkerPoolProvider>
      <App />
    </ReviewWorkerPoolProvider>
  </StrictMode>
);
