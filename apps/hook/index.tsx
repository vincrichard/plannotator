import App from "@plannotator/editor";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@plannotator/editor/styles";

const rootElement = document.querySelector("#root");
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = createRoot(rootElement);
root.render(
  <StrictMode>
    <App />
  </StrictMode>
);
