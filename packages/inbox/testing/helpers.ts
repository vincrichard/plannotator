/** Shared by the Inbox window's tests: checked lookups, JSON guards and browser stand-ins. */

/** True under DOM_TESTS=1 (happy-dom); DOM tests skip themselves otherwise. */
export const hasDom = typeof document !== "undefined";

/** Stands in for a component whose module needs a DOM, in a run without one (its tests are skipped). */
export const NoDom = (): null => null;

export const must = <T>(value: T | null | undefined, label = "value"): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
};

export const mustHtml = (value: unknown, label = "element"): HTMLElement => {
  if (!(value instanceof HTMLElement)) {
    throw new TypeError(`Expected ${label} to be an HTMLElement`);
  }
  return value;
};

/** The focused element, when it is an HTML one. */
export const focused = (): HTMLElement | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

/** `el.querySelector(selector)`, which must find something. */
export const find = (el: ParentNode, selector: string): HTMLElement =>
  must(el.querySelector<HTMLElement>(selector), selector);

/** `find`, for an element whose own fields the test reads (`disabled`, `value`, `src`). */
export const findAs = <E extends Element>(
  el: ParentNode,
  selector: string,
  kind: new () => E
): E => {
  const found = find(el, selector);
  if (!(found instanceof kind)) {
    throw new TypeError(`Expected ${selector} to be a ${kind.name}`);
  }
  return found;
};

export const noop = (): void => {
  // A handler whose calls the test does not look at.
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Checks one JSON value's shape. */
export type Guard<T> = (value: unknown) => value is T;

export const isText = (value: unknown): value is string =>
  typeof value === "string";
export const isTextRecord = (value: unknown): value is Record<string, string> =>
  isObject(value) && Object.values(value).every(isText);

export const isNumber = (value: unknown): value is number =>
  typeof value === "number";
export const isFlag = (value: unknown): value is boolean =>
  typeof value === "boolean";
export const isUnknown = (_value: unknown): _value is unknown => true;

export const listOf =
  <T>(guard: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every(guard);

export const optional =
  <T>(guard: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || guard(value);

export const nullable =
  <T>(guard: Guard<T>): Guard<T | null> =>
  (value): value is T | null =>
    value === null || guard(value);

/** An object whose named fields pass their guards; other fields are let through. */
export const shapeOf =
  <T extends object>(fields: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> =>
  (value): value is T =>
    isObject(value) &&
    Object.entries<(field: unknown) => boolean>(fields).every(([key, guard]) =>
      guard(value[key])
    );

/** Parse JSON the test then reads typed; anything else fails the test here. */
export const parseJson = <T>(text: string, guard: Guard<T>): T => {
  const value: unknown = JSON.parse(text);
  if (!guard(value)) {
    throw new TypeError(`Unexpected JSON: ${text.slice(0, 300)}`);
  }
  return value;
};

export const parseObject = (text: string): Record<string, unknown> =>
  parseJson(text, isObject);

/** The address a stubbed fetch was called with. */
export const urlOf = (input: RequestInfo | URL): string => {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
};

/** The text a stubbed fetch was sent; the window only ever sends strings. */
export const bodyText = (init: RequestInit | undefined): string | undefined =>
  typeof init?.body === "string" && init.body !== "" ? init.body : undefined;

/** The JSON object a stubbed fetch was sent, `{}` for none. */
export const bodyJson = (
  init: RequestInit | undefined
): Record<string, unknown> => parseObject(bodyText(init) ?? "{}");

export const stubFetch = (
  impl: (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Response | Promise<Response>
): typeof fetch =>
  Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) =>
      await impl(input, init),
    { preconnect: globalThis.fetch.preconnect }
  );

/** Reads or replaces a global whose stand-in is not the full browser type. */
export const readGlobal = (name: string): unknown =>
  Reflect.get(globalThis, name);
export const setGlobal = (name: string, value: unknown): void => {
  Reflect.set(globalThis, name, value);
};

/** An event stream that never says anything: the tests make the window read again themselves. */
export class SilentEventSource {
  addEventListener = noop;
  close = noop;
}

/** Older listener names a `MediaQueryList` still has to carry. */
const inertMediaListeners = { addListener: noop, removeListener: noop };

/** A `matchMedia` whose answers the test decides, with no change events. */
export const mediaAnswers =
  (matches: (query: string) => boolean): typeof window.matchMedia =>
  (query) => ({
    media: query,
    matches: matches(query),
    onchange: null,
    addEventListener: noop,
    removeEventListener: noop,
    ...inertMediaListeners,
    dispatchEvent: () => false,
  });

/** Move happy-dom's page to `url` (about:blank keeps no readable cookies). */
export const setPageUrl = (url: string): void => {
  const page = readGlobal("happyDOM");
  if (!isObject(page) || typeof page.setURL !== "function") {
    throw new TypeError("Expected happy-dom's window");
  }
  Reflect.apply(page.setURL, page, [url]);
};

/** Type into a controlled field the way a browser does: React tracks the instance's own value setter. */
export const setFieldValue = (
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void => {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = must(Object.getOwnPropertyDescriptor(proto, "value"));
  if (!descriptor.set) {
    throw new TypeError("Expected a settable value");
  }
  descriptor.set.call(field, value);
};

/** Type into a controlled field, with the input event React listens for. */
export const typeInto = (
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void => {
  setFieldValue(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

/**
 * Put a property on a browser object for a while; the returned function puts
 * back what was there (or takes the property away again).
 */
export const stubProperty = (
  target: object,
  key: string,
  descriptor: PropertyDescriptor
): (() => void) => {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  return () => {
    if (saved) {
      Object.defineProperty(target, key, saved);
    } else {
      Reflect.deleteProperty(target, key);
    }
  };
};

/** The element another names (`aria-labelledby`, `aria-controls`), or null. */
export const elementNamed = (id: string | null): HTMLElement | null =>
  id === null || id === ""
    ? null
    : document.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
