/**
 * The surface (PLAN step S1): one self-contained HTML file a native shell
 * loads, mounting only Plannotator's viewers (packages/inbox/surface). Built
 * beside the window into dist/ (build:hook copies it to
 * apps/hook/dist/surface.html), with the window's plugins and aliases.
 */
import path from "node:path";

import { defineConfig, mergeConfig } from "vite";

import windowConfig from "./vite.config";

export default mergeConfig(
  windowConfig,
  defineConfig({
    resolve: {
      alias: [
        {
          find: /^@plannotator\/inbox\/(?<modulePath>.+)$/u,
          replacement: path.resolve(
            import.meta.dirname,
            "../../packages/inbox/$1"
          ),
        },
      ],
    },
    build: {
      emptyOutDir: false,
      rollupOptions: {
        input: path.resolve(import.meta.dirname, "surface.html"),
      },
    },
  })
);
