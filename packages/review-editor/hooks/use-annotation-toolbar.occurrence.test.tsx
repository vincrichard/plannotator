/** A file that several commits of a patch change has one line-comment draft per diff. */
import { afterEach, describe, expect, test } from "bun:test";

import { restoreComposerDrafts } from "@plannotator/ui/utils/composer-drafts";
import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { must, act } from "../testing/helpers";
import { useAnnotationToolbar } from "./use-annotation-toolbar";

const toolbars: Record<number, ReturnType<typeof useAnnotationToolbar>> = {};
const range = { start: 1, end: 1, side: "additions" as const };
const noop = () => {};
let root: Root | undefined;

/** One diff of `a.ts`, as each of two open panels shows it. */
const Panel = ({
  occurrence,
  focused,
}: {
  occurrence: number;
  focused: boolean;
}) => {
  const toolbar = useAnnotationToolbar({
    filePath: "a.ts",
    fileOccurrence: occurrence,
    patch: "@@ -1 +1 @@\n-a\n+b",
    isFocused: focused,
    onLineSelection: noop,
    onAddAnnotation: noop,
    onEditAnnotation: noop,
  });
  React.useLayoutEffect(() => {
    toolbars[occurrence] = toolbar;
  });
  return null;
};
const focus = async (shown: number) => {
  await act(() => {
    must(root).render(
      <>
        {[0, 1].map((n) => (
          <Panel key={n} occurrence={n} focused={n === shown} />
        ))}
      </>
    );
  });
};

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  restoreComposerDrafts({});
});

describe.if(typeof document !== "undefined")("an unsent line comment", () => {
  test("stays with the diff it was typed on", async () => {
    root = createRoot(document.createElement("div"));
    await focus(1);
    await act(() => {
      must(toolbars[1]).openLineAnnotation(range);
    });
    await act(() => {
      must(toolbars[1]).setCommentText("about the second commit");
    });
    // Going to the other diff brings back neither the box nor its text.
    await focus(-1);
    await focus(0);
    expect(must(toolbars[0]).toolbarState).toBeNull();
    await act(() => {
      must(toolbars[0]).openLineAnnotation(range);
    });
    expect(must(toolbars[0]).commentText).toBe("");
    await act(() => {
      must(toolbars[0]).handleDismiss();
    });
    await act(() => {
      must(toolbars[1]).handleDismiss();
    });
    await act(() => {
      must(toolbars[1]).openLineAnnotation(range);
    });
    expect(must(toolbars[1]).commentText).toBe("about the second commit");
  });
});
