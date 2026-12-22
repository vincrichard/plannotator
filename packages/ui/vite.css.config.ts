import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: {
    alias: {
      "@plannotator/ui": path.resolve(import.meta.dirname, "."),
      // Keep KaTeX (and its ~1.1MB of math fonts, which lib mode would inline
      // as data URIs) out of the published styles.css. Hosts that render math
      // load katex/dist/katex.min.css themselves — see build-stubs/ and HANDOFF.md.
      "katex/dist/katex.min.css": path.resolve(
        import.meta.dirname,
        "build-stubs/katex-css-stub.css"
      ),
    },
  },
  build: {
    lib: {
      entry: path.resolve(import.meta.dirname, "styles-entry.css"),
      formats: ["es"],
      fileName: () => "styles.js",
    },
    outDir: ".",
    cssCodeSplit: true,
    rollupOptions: { output: { assetFileNames: "styles.css" } },
    emptyOutDir: false,
  },
});
