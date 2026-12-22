// Editor annotations from VS Code extension (ephemeral, in-memory only)
export interface EditorAnnotation {
  id: string;
  // workspace-relative (e.g., "src/auth.ts")
  filePath: string;
  selectedText: string;
  // 1-based
  lineStart: number;
  // 1-based
  lineEnd: number;
  comment?: string;
  createdAt: number;
}
