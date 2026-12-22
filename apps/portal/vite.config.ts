import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

import pkg from "../../package.json";
import { FAVICON_PNG_BYTES } from "../../packages/core/favicon";

const faviconPlugin = (): Plugin => ({
  name: "plannotator-favicon",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      if (pathname !== "/favicon.png") {
        next();
        return;
      }

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "no-cache");
      res.end(FAVICON_PNG_BYTES);
    });
  },
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "favicon.png",
      source: FAVICON_PNG_BYTES,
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
  plugins: [faviconPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      // Drop the dead Oniguruma WASM (~622 KB base64). See
      // build/shiki-wasm-stub.ts.
      "shiki/wasm": path.resolve(
        import.meta.dirname,
        "../../build/shiki-wasm-stub.ts"
      ),
      "@": path.resolve(import.meta.dirname, "."),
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
  },
});
