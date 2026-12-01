// Builds the page (src/) into dist/, which both server.js and the Tauri app serve.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const src = fileURLToPath(new URL("./src", import.meta.url));

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  root: src,
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": src } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 1200, // one local bundle; nothing is fetched over a network
    rollupOptions: { input: { index: `${src}/index.html`, panel: `${src}/panel.html` } },
  },
  server: { port: 5173, strictPort: true, proxy: { "/api": "http://localhost:4377" } },
});
