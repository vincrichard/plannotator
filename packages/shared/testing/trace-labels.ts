import type { InboxStore } from "../inbox/store";
import { hasValue, required } from "../project.ts";
/** The labels a trace uses: m1, m2, … for messages in the order they were written; t1, t2, … for threads. */
export class TraceLabels {
  private readonly toId = new Map<string, string>();
  private readonly toLabel = new Map<string, string>();
  private messages = 0;
  private threads = 0;

  name(id: string, store: InboxStore): string {
    const known = this.toLabel.get(id);
    if (hasValue(known)) {
      return known;
    }
    const label = `m${(this.messages += 1)}`;
    this.toLabel.set(id, label);
    this.toId.set(label, id);
    if (required(store.message(id)).thread_id === id) {
      const thread = `t${(this.threads += 1)}`;
      this.toLabel.set(`thread:${id}`, thread);
      this.toId.set(thread, id);
    }
    return label;
  }

  label(id: string): string {
    return required(this.toLabel.get(id));
  }

  threadLabel(threadId: string): string {
    return required(this.toLabel.get(`thread:${threadId}`));
  }

  id(label: string): string {
    const id = this.toId.get(label);
    if (!hasValue(id)) {
      throw new Error(`the trace names ${label} before it exists`);
    }
    return id;
  }
}
