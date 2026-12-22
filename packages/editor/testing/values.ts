// Inspect JSON at the same boundary a tool client or server would see.
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const record = (value: unknown): Record<string, unknown> => {
  if (!isObject(value)) {
    throw new TypeError("Expected a JSON object");
  }
  return value;
};

export const rows = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a JSON array");
  }
  return value.map(record);
};

export const row = (value: unknown, index = 0) => record(rows(value)[index]);

export const stringValue = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("Expected a string");
  }
  return value;
};

export const numberValue = (value: unknown): number => {
  if (typeof value !== "number") {
    throw new TypeError("Expected a number");
  }
  return value;
};

export const jsonObject = (body: unknown) =>
  record(JSON.parse(stringValue(body)));

interface EditorView {
  state: { doc: { toString: () => string } };
  dispatch: (spec: unknown) => void;
}

const isEditorView = (view: unknown): view is EditorView =>
  isObject(view) &&
  typeof view.dispatch === "function" &&
  isObject(view.state) &&
  isObject(view.state.doc) &&
  typeof view.state.doc.toString === "function";

export const editorViewFor = (content: HTMLElement): EditorView => {
  const element = record(content);
  for (const key of ["cmTile", "cmView"]) {
    const tile = element[key];
    if (isObject(tile) && isEditorView(tile.view)) {
      return tile.view;
    }
  }
  throw new Error("EditorView not found from CodeMirror DOM back-reference");
};
