import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// API target for the dev proxy. Override with QF_API_PROXY when the API runs on another port.
const apiTarget = process.env.QF_API_PROXY ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
    },
  },
  worker: { format: "es" },
  // Unit tests for the pure modules (npm test). No DOM is needed for them.
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    // Monaco, recharts and @xyflow are only reachable through dynamic imports, so Rollup already
    // splits them into on-demand chunks. Do not add manualChunks for them: that hoists shared
    // helpers into those chunks and makes the entry load ~3 MB eagerly.
    chunkSizeWarningLimit: 4000,
  },
});
