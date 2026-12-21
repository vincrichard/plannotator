import React from "react";

import { fileBasename } from "../utils/file-name";

/**
 * Compact chip showing a file's name (basename) with the full path on hover.
 * Shared label for file-scoped annotations across the comment banner, sidebar,
 * and AI tab so the "which file" marker stays visually consistent everywhere.
 */
export const FileNameChip: React.FC<{ path: string }> = ({ path }) => (
  <span
    className="bg-primary/10 text-primary max-w-[180px] truncate rounded px-1.5 py-0.5 font-mono text-[10px]"
    title={path}
  >
    {fileBasename(path)}
  </span>
);
