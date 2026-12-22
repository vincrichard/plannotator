export class CodeAction {
  title: string;
  kind?: { value: string };
  command?: { command: string; title: string };

  constructor(title: string, kind?: { value: string }) {
    this.title = title;
    if (kind !== undefined) {
      this.kind = kind;
    }
  }
}
