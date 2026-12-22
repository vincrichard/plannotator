export const must = <T>(value: T | null | undefined, label = "value"): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

export const stubFetchFn = (
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => Response | ReturnType<typeof fetch>,
  original: typeof fetch = fetch
): typeof fetch =>
  Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      await impl(input, init),
    { preconnect: original.preconnect }
  );
const ignoreEvent = (): void => {
  /* No events in this stub. */
};
export const inertMediaListeners = {
  addListener: ignoreEvent,
  removeListener: ignoreEvent,
};
export const setNativeValue = (
  proto: HTMLTextAreaElement | HTMLInputElement,
  el: HTMLTextAreaElement | HTMLInputElement,
  value: string
): void => {
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (!descriptor?.set) {
    throw new Error("Missing native value setter");
  }
  descriptor.set.call(el, value);
};
const acceptEvent = () => true;

export class SilentEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly readyState = SilentEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  constructor(url: string | URL) {
    this.url = String(url);
  }
  addEventListener = ignoreEvent;
  close = ignoreEvent;
  dispatchEvent = acceptEvent;
  removeEventListener = ignoreEvent;
}

/** Set the browser flags before importing the editor in DOM tests. */
export const markAnnouncementsSeen = () => {
  for (const cookie of [
    "plannotator-look-feel-announcement-seen=2",
    "plannotator-announce-tui-herdr-seen=1",
    "plannotator-vim-mode-announcement-seen=2",
    "plannotator-plan-ai-announcement-seen=1",
  ]) {
    Reflect.set(document, "cookie", `${cookie}; path=/`);
  }
};
