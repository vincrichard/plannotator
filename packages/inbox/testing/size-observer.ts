import { noop } from "./helpers";

/** What a browser's ResizeObserver says of a box `width` wide, its content 1px narrower (the column's border). */
const resizeEntry = (target: Element, width: number): ResizeObserverEntry => ({
  target,
  contentRect: new DOMRect(0, 0, width - 1, 0),
  borderBoxSize: [{ inlineSize: width, blockSize: 0 }],
  contentBoxSize: [{ inlineSize: width - 1, blockSize: 0 }],
  devicePixelContentBoxSize: [{ inlineSize: width, blockSize: 0 }],
});

/** One element a stand-in ResizeObserver watches, and the way to say its width. */
export interface SizeWatch {
  target: Element;
  connected: boolean;
  report: (width: number) => void;
}

/** happy-dom lays nothing out: a ResizeObserver that reports only what the test says. */
export const sizeObserver = (onObserve: (watch: SizeWatch) => void) =>
  class StubResizeObserver implements ResizeObserver {
    private readonly onResize: ResizeObserverCallback;
    private readonly watches: SizeWatch[] = [];
    unobserve = noop;
    constructor(onResize: ResizeObserverCallback) {
      this.onResize = onResize;
    }
    observe(target: Element) {
      const watch: SizeWatch = {
        target,
        connected: true,
        report: (width) => {
          this.onResize([resizeEntry(target, width)], this);
        },
      };
      this.watches.push(watch);
      onObserve(watch);
    }
    disconnect() {
      for (const watch of this.watches.splice(0)) {
        watch.connected = false;
      }
    }
  };
