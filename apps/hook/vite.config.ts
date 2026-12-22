import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

import { katexWoff2Only } from "../../build/katex-woff2-only";
import pkg from "../../package.json";
import { devMockApi } from "./dev-mock-api";

export default defineConfig({
  server: {
    port: 3000,
    host: "0.0.0.0",
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    react(),
    tailwindcss(),
    katexWoff2Only(),
    devMockApi(),
    viteSingleFile(),
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      // Drop the dead Oniguruma WASM (~622 KB base64). The plan editor reaches
      // Pierre's shared highlighter through CodeFilePopout and the fence
      // highlighter. See build/shiki-wasm-stub.ts.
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
      "@plannotator/editor/styles": path.resolve(
        import.meta.dirname,
        "../../packages/editor/index.css"
      ),
      "@plannotator/editor": path.resolve(
        import.meta.dirname,
        "../../packages/editor/app.tsx"
      ),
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
