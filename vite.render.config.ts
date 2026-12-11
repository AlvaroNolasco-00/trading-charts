import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

/**
 * Build of the headless render page (render.html) only, into dist-render/.
 * Served by server/render-service.ts to its own Chromium. Kept apart from the
 * app build so the app's CSP and chunking are untouched.
 */
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@propsim/types": path.resolve(__dirname, "./src/vendor/types.ts"),
    },
  },
  build: {
    outDir: "dist-render",
    emptyOutDir: true,
    rollupOptions: { input: path.resolve(__dirname, "render.html") },
  },
});
