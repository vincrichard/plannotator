import { SurfaceApp } from "@plannotator/inbox/surface/surface-app";
import React from "react";
import ReactDOM from "react-dom/client";

import "./surface.css";

const rootElement = document.querySelector("#root");
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <SurfaceApp />
  </React.StrictMode>
);
