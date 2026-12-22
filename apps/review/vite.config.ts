import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

import { katexWoff2Only } from "../../build/katex-woff2-only";
import pkg from "../../package.json";
import { DEMO_FILE_CONTENTS } from "../../packages/review-editor/demo-data";

const demoFileContentPlugin = (): Plugin => ({
  name: "demo-file-content",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith("/api/file-content") !== true) {
        next();
        return;
      }
      const filePath = new URL(req.url, "http://localhost").searchParams.get(
        "path"
      );
      const entry =
        filePath !== null && filePath !== ""
          ? DEMO_FILE_CONTENTS[filePath]
          : undefined;
      if (!entry) {
        next();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          oldContent: entry.oldContent,
          newContent: entry.newContent,
        })
      );
    });
  },
});

export default defineConfig({
  server: {
    port: 3001,
    host: "0.0.0.0",
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    demoFileContentPlugin(),
    react(),
    tailwindcss(),
    katexWoff2Only(),
    viteSingleFile(),
  ],
  resolve: {
    alias: {
      // Drop the dead Oniguruma WASM (~622 KB base64, inlined twice here: main
      // thread + worker). See build/shiki-wasm-stub.ts. `resolve.alias` is
      // shared with the worker build below; `plugins` would not be.
      "shiki/wasm": path.resolve(
        import.meta.dirname,
        "../../build/shiki-wasm-stub.ts"
      ),
      "@": path.resolve(import.meta.dirname, "."),
      "@plannotator/shared": path.resolve(
        import.meta.dirname,
        "../../packages/shared"
      ),
      "@plannotator/ui": path.resolve(import.meta.dirname, "../../packages/ui"),
      "@plannotator/review-editor/styles": path.resolve(
        import.meta.dirname,
        "../../packages/review-editor/index.css"
      ),
      "@plannotator/review-editor/worker-pool": path.resolve(
        import.meta.dirname,
        "../../packages/review-editor/worker-pool.tsx"
      ),
      "@plannotator/review-editor": path.resolve(
        import.meta.dirname,
        "../../packages/review-editor/app.tsx"
      ),
    },
  },
  // The Pierre highlight worker (?worker&inline) contains a dynamic
  // import("shiki/wasm") branch (aliased to a stub above, but still a dynamic
  // import edge); iife (Vite's default worker format) can't code-split, so
  // emit the worker as ES with dynamic imports collapsed into the single
  // inlined bundle.
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  build: {
    target: "esnext",
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 100_000_000,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
