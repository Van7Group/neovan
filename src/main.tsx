import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { describe, record } from "./app/diagnostics";
import "./app/styles.css";
import "./app/provider.css";
import "./themes/themes.css";

// A file dropped past the message box must not replace the app with that file.
for (const name of ["dragover", "drop"]) window.addEventListener(name, event => event.preventDefault());
// Failures nobody handled leave a trace in the report for help.
window.addEventListener("error", event => record("window", describe(event.error ?? event.message)));
window.addEventListener("unhandledrejection", event => record("window", describe(event.reason)));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
