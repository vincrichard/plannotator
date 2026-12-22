/**
 * DiffFileTree: the embeddable read-only diff tree (DOM_TESTS=1).
 *
 * Guards the host-facing contract: selection is controlled and reported by
 * path, the keyboard walks files in tree order the way the review does (and
 * only while focus is in the tree), folders open/close with ARIA state, the
 * selected file's folders open themselves, and a host re-rendering with an
 * equal file list does not reset what the reader collapsed.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";

import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import { must } from "../test-setup/assert";
import { elementData } from "../utils/values";
import { DiffFileTree } from "./diff-file-tree";
import type { DiffFileTreeFile, DiffFileTreeProps } from "./diff-file-tree";

const hasDom = typeof document !== "undefined";

const FILES: DiffFileTreeFile[] = [
  {
    path: "src/components/deep/Widget.tsx",
    status: "modified",
    additions: 1,
    deletions: 0,
  },
  {
    path: "src/components/Button.tsx",
    status: "added",
    additions: 2,
    deletions: 0,
  },
  { path: "src/index.ts", status: "deleted", additions: 0, deletions: 4 },
  {
    path: "README.md",
    status: "renamed",
    oldPath: "README.old",
    additions: 0,
    deletions: 0,
  },
];
// Tree order: src/{components/{deep/Widget, Button}, index.ts}, README.md
const ORDER: readonly [string, string, string, string] = [
  "src/components/deep/Widget.tsx",
  "src/components/Button.tsx",
  "src/index.ts",
  "README.md",
];

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    const r = root;
    await actAndFlush(() => {
      r.unmount();
    });
  }
  host?.remove();
  root = null;
  host = null;
});

const Harness = (
  props: Partial<DiffFileTreeProps> & {
    initial?: string | null;
    onSelectSpy?: (p: string) => void;
  }
) => {
  const [selected, setSelected] = useState<string | null>(
    props.initial ?? null
  );
  return (
    <DiffFileTree
      files={props.files ?? FILES}
      selectedPath={selected}
      onSelect={(p) => {
        props.onSelectSpy?.(p);
        setSelected(p);
      }}
      {...(props.defaultExpanded === undefined
        ? {}
        : { defaultExpanded: props.defaultExpanded })}
    />
  );
};

const mount = async (element: React.ReactElement): Promise<void> => {
  const el = document.createElement("div");
  host = el;
  document.body.append(el);
  const r = createRoot(el);
  root = r;
  await actAndFlush(() => {
    r.render(element);
  });
};

const tree = () =>
  must(document.querySelector<HTMLElement>('[role="tree"]'), "tree");
const row = (path: string) =>
  document.querySelector<HTMLButtonElement>(
    `[role="treeitem"][data-path="${path}"]`
  );
const mustRow = (path: string) => must(row(path), `row ${path}`);
const selectedPath = () =>
  elementData(document.querySelector('[role="treeitem"][aria-selected="true"]'))
    .path ?? null;

const key = async (
  k: string,
  target: EventTarget = document.activeElement ?? tree()
): Promise<void> => {
  await actAndFlush(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })
    );
  });
};

describe.if(hasDom)("DiffFileTree", () => {
  test("renders merged folders with ARIA levels and reports clicks by path", async () => {
    const spy = mock((_p: string) => {});
    await mount(<Harness onSelectSpy={spy} />);
    expect(row("src/components/deep")?.getAttribute("aria-level")).toBe("3");
    expect(row("src/components/deep")?.getAttribute("aria-expanded")).toBe(
      "true"
    );
    expect(row("README.md")?.getAttribute("aria-level")).toBe("1");

    await actAndFlush(() => {
      mustRow("src/index.ts").click();
    });
    expect(spy).toHaveBeenCalledWith("src/index.ts");
    expect(selectedPath()).toBe("src/index.ts");
    expect(mustRow("src/index.ts").className).toContain("active");
  });

  test("j/k and arrows walk files in tree order; Home/End jump; focus follows", async () => {
    await mount(<Harness initial={ORDER[0]} />);
    await actAndFlush(() => {
      mustRow(ORDER[0]).focus();
    });
    await key("j");
    expect(selectedPath()).toBe(ORDER[1]);
    await key("ArrowDown");
    expect(selectedPath()).toBe(ORDER[2]);
    expect(document.activeElement).toBe(row(ORDER[2]));
    await key("k");
    expect(selectedPath()).toBe(ORDER[1]);
    await key("End");
    expect(selectedPath()).toBe(ORDER[3]);
    // already last: stays
    await key("ArrowDown");
    expect(selectedPath()).toBe(ORDER[3]);
    await key("Home");
    expect(selectedPath()).toBe(ORDER[0]);
  });

  test("ArrowDown with nothing selected picks the first file", async () => {
    await mount(<Harness />);
    await actAndFlush(() => {
      must(
        tree().querySelector<HTMLElement>('[tabindex="0"]'),
        "tabindex=0"
      ).focus();
    });
    await key("ArrowDown");
    expect(selectedPath()).toBe(ORDER[0]);
  });

  test("keys pressed outside the tree are ignored (no window-wide shortcut)", async () => {
    const spy = mock((_p: string) => {});
    await mount(<Harness initial={ORDER[0]} onSelectSpy={spy} />);
    await key("j", document.body);
    expect(spy).not.toHaveBeenCalled();
  });

  test("ArrowLeft/ArrowRight close and open a folder; ArrowLeft from a file focuses its folder", async () => {
    await mount(<Harness initial="src/components/Button.tsx" />);
    await actAndFlush(() => {
      mustRow("src/components/Button.tsx").focus();
    });
    await key("ArrowLeft");
    expect(document.activeElement).toBe(row("src/components"));
    await key("ArrowLeft");
    expect(mustRow("src/components").getAttribute("aria-expanded")).toBe(
      "false"
    );
    expect(row("src/components/deep")).toBeNull();
    await key("ArrowRight");
    expect(mustRow("src/components").getAttribute("aria-expanded")).toBe(
      "true"
    );
    await key("ArrowRight");
    expect(document.activeElement).toBe(row("src/components/deep"));
  });

  test("selecting a file inside a collapsed folder opens its folders", async () => {
    await mount(<Harness defaultExpanded="none" initial={null} />);
    expect(row("src/components/deep/Widget.tsx")).toBeNull();
    await actAndFlush(() => {
      must(
        tree().querySelector<HTMLElement>('[tabindex="0"]'),
        "tabindex=0"
      ).focus();
    });
    await key("Home");
    expect(selectedPath()).toBe("src/components/deep/Widget.tsx");
    expect(document.activeElement).toBe(row("src/components/deep/Widget.tsx"));
  });

  test("an equal file list keeps folder state; a different one resets it", async () => {
    let replaceFiles: ((files: DiffFileTreeFile[]) => void) | null = null;
    const Rerender = () => {
      const [files, setFiles] = useState(FILES);
      React.useLayoutEffect(() => {
        replaceFiles = setFiles;
      }, [setFiles]);
      return <Harness files={files} />;
    };
    await mount(<Rerender />);
    await actAndFlush(() => {
      mustRow("src").click();
    });
    expect(mustRow("src").getAttribute("aria-expanded")).toBe("false");

    await actAndFlush(() => {
      must(replaceFiles, "replaceFiles")(FILES.map((file) => ({ ...file })));
    });
    expect(mustRow("src").getAttribute("aria-expanded")).toBe("false");

    await actAndFlush(() => {
      must(
        replaceFiles,
        "replaceFiles"
      )([
        ...FILES,
        { path: "src/new.ts", status: "added", additions: 1, deletions: 0 },
      ]);
    });
    expect(mustRow("src").getAttribute("aria-expanded")).toBe("true");
  });
});
