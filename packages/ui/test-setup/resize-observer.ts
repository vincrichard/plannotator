export class FakeResizeObserver implements ResizeObserver {
  static readonly instances: FakeResizeObserver[] = [];

  private readonly observed = new Set<Element>();

  private readonly notifyResize: ResizeObserverCallback;
  constructor(notifyResize: ResizeObserverCallback) {
    this.notifyResize = notifyResize;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }

  emit(target: Element, width: number): void {
    if (!this.observed.has(target)) {
      return;
    }
    const entry: ResizeObserverEntry = {
      target,
      contentRect: new DOMRectReadOnly(0, 0, width, 0),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    };
    this.notifyResize([entry], this);
  }

  static emitWidth(target: Element, width: number): void {
    for (const observer of FakeResizeObserver.instances) {
      observer.emit(target, width);
    }
  }
}
