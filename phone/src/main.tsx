import "@fontsource/national-park/latin-400.css";
import "@fontsource/national-park/latin-600.css";
import "@fontsource/national-park/latin-800.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && import.meta.env.VITE_DEMO !== "1" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
