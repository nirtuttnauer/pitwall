// Builds the page (src/) into dist/, which both server.js and the Tauri app serve.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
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
