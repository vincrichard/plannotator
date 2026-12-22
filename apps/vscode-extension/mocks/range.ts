import type { Position } from "./vscode";

export class Range {
  start: Position;
  end: Position;
  isEmpty: boolean;
  constructor(
    startLine: number | Position,
    startChar?: number | Position,
    endLine?: number,
    endChar?: number
  ) {
    if (typeof startLine === "object") {
      this.start = startLine;
      this.end =
        typeof startChar === "object" ? startChar : { line: 0, character: 0 };
    } else {
      this.start = {
        line: startLine,
        character: typeof startChar === "number" ? startChar : 0,
      };
      this.end = { line: endLine ?? 0, character: endChar ?? 0 };
    }
    this.isEmpty =
      this.start.line === this.end.line &&
      this.start.character === this.end.character;
  }
  isEqual(other: Range) {
    return (
      this.start.line === other.start.line &&
      this.start.character === other.start.character &&
      this.end.line === other.end.line &&
      this.end.character === other.end.character
    );
  }
}
