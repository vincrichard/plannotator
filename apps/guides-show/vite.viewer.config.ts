import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { GUIDE_SNAPSHOT_VERSION } from "../../packages/core/guide-format";
import { viewerManifestPlugin } from "./build/manifest-plugin";
import { readOnlyStubsPlugin } from "./build/read-only-stubs-plugin";

/**
 * The portable Guided Review viewer — a MULTI-FILE build (never single-file):
 *   - `viewer.<hash>.js` / `viewer.<hash>.css`: what an exported HTML pins,
 *   - one chunk per Shiki grammar/theme (Rollup splits Shiki's lazy loaders
 *     automatically once dynamic imports are not inlined — see the Phase 2
 *     spike in adr/implementation/portable-guided-reviews.md),
 *   - the highlight worker as its own file, fetched at runtime,
 *   - fonts as files.
 * `base: './'` keeps every reference relative, so the tree can be served from
 * any origin/prefix; the exported HTML pins the absolute entry URLs.
 */
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [
    readOnlyStubsPlugin(),
    react(),
    tailwindcss(),
    viewerManifestPlugin({ version: GUIDE_SNAPSHOT_VERSION }),
  ],
  server: { port: 3011 },
  resolve: {
    alias: {
      "guide-highlight-worker?worker&url":
        "@pierre/diffs/worker/worker.js?worker&url",
      // Same as apps/review: drop the dead Oniguruma WASM. resolve.alias is
      // shared with the worker build; plugins would not be.
      "shiki/wasm": path.resolve(
        import.meta.dirname,
        "../../build/shiki-wasm-stub.ts"
      ),
      // Read-only hosts never render the annotation composer, comment popover
      // or reviewer identity — stub them at build time so their dependency
      // tails (markdown/sanitizer, base-ui dialogs, the username wordlist)
      // stay out of the CDN entry. The app's own import graph is untouched.
      "katex/dist/katex.min.css": path.resolve(
        import.meta.dirname,
        "viewer/stubs/empty.css"
      ),
    },
  },
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "worker.[hash].js",
      },
    },
  },
  build: {
    target: "esnext",
    outDir: path.resolve(import.meta.dirname, "dist/viewer"),
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: { viewer: path.resolve(import.meta.dirname, "viewer/main.tsx") },
      output: {
        inlineDynamicImports: false,
        entryFileNames: "viewer.[hash].js",
        chunkFileNames: "chunks/[name].[hash].js",
        assetFileNames: (info) => {
          const name = info.names?.[0] ?? "asset";
          if (name.endsWith(".css")) {
            return "viewer.[hash].css";
          }
          if (/\.(?<fontExtension>woff2?|ttf|otf)$/u.test(name)) {
            return "fonts/[name].[hash][extname]";
          }
          return "assets/[name].[hash][extname]";
        },
      },
    },
  },
});
