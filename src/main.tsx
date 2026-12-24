import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import "./app/styles.css";
import "./app/provider.css";
import "./themes/themes.css";

// A file dropped past the message box must not replace the app with that file.
for (const name of ["dragover", "drop"]) window.addEventListener(name, event => event.preventDefault());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
