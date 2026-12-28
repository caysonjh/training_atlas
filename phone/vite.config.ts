import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { offline } from "./build/offline";

export default defineConfig({
  base: "./",
  plugins: [react(), offline()],
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 1400 },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
