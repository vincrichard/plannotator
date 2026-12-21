import { InboxApp } from "@plannotator/inbox";
import React from "react";
import ReactDOM from "react-dom/client";

import "./index.css";

const rootElement = document.querySelector("#root");
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <InboxApp />
  </React.StrictMode>
);
