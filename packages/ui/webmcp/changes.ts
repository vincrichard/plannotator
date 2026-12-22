import { AnnotationChangeTracker } from "./annotation-change-tracker";

export * from "./annotation-change-tracker";
/**
 * Per-path trackers for folder and linked-doc sessions, each with its own
 * read watermark so `newSinceLastRead` is per document.
 */
export class ChangeTrackerSet {
  private readonly trackers = new Map<string, AnnotationChangeTracker>();

  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  forPath(path: string): AnnotationChangeTracker {
    let tracker = this.trackers.get(path);
    if (!tracker) {
      tracker = new AnnotationChangeTracker(this.now);
      this.trackers.set(path, tracker);
    }
    return tracker;
  }

  has(path: string): boolean {
    return this.trackers.has(path);
  }

  paths(): string[] {
    return [...this.trackers.keys()];
  }
}
