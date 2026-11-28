import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    outDir: "dist/client",
    assetsDir: "projects/course-assets",
    rollupOptions: {
      input: {
        index: resolve("index.html"),
        cs61a: resolve("projects/cs61a/index.html"),
        cs61b: resolve("projects/cs61b/index.html")
      }
    }
  },
  server: { host: "127.0.0.1", allowedHosts: ["terminal.local"] },
  plugins: [react()]
});
