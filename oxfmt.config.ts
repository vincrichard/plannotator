import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  overrides: [
    {
      // VS Code reads `extensionKind` as an order of preference, and sorting it
      // would move the extension from the remote host to the local one.
      files: ["apps/vscode-extension/package.json"],
      options: { sortPackageJson: false },
    },
  ],
});
