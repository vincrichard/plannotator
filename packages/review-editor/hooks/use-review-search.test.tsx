import { afterEach, describe, expect, test } from "bun:test";

import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { must, act } from "../testing/helpers";
import {
  shouldHandleReviewSearchShortcut,
  useReviewSearch,
} from "./use-review-search";
import type { UseReviewSearchResult } from "./use-review-search";

const hasDom = typeof document !== "undefined";

let host: HTMLDivElement | null = null;
let root: Root | null = null;
let latest: UseReviewSearchResult | null = null;

const Harness = () => {
  const search = useReviewSearch({
    files: [],
    activeFilePath: null,
  });
  const currentLatest = search;
  useLayoutEffect(() => {
    latest = currentLatest;
  });

  return (
    <input
      ref={search.searchInputRef}
      value={search.searchQuery}
      onChange={(event) => {
        search.handleSearchInputChange(event.target.value);
      }}
    />
  );
};

const mountHarness = async (): Promise<HTMLInputElement> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  await act(() => {
    must(root).render(<Harness />);
  });

  const input = host.querySelector("input");
  if (!input) {
    throw new Error("search input did not render");
  }
  return input;
};

const openSearch = async (): Promise<void> => {
  await act(async () => {
    must(latest).openSearch();
    const { promise, resolve: accept } = Promise.withResolvers<undefined>();
    const resolve = () => {
      accept(undefined);
    };
    requestAnimationFrame(() => {
      resolve();
    });
    await promise;
  });
};

const fakeElement = (tagName: string, isContentEditable = false) => ({
  tagName,
  isContentEditable,
});

afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  host?.remove();
  host = null;
  root = null;
  latest = null;
});

describe("useReviewSearch", () => {
  test("handles shortcuts outside editable controls and inside the review search input", () => {
    const searchInput = fakeElement("INPUT");

    expect(shouldHandleReviewSearchShortcut(searchInput, searchInput)).toBe(
      true
    );
    expect(
      shouldHandleReviewSearchShortcut(fakeElement("INPUT"), searchInput)
    ).toBe(false);
    expect(
      shouldHandleReviewSearchShortcut(fakeElement("TEXTAREA"), searchInput)
    ).toBe(false);
    expect(
      shouldHandleReviewSearchShortcut(fakeElement("DIV", true), searchInput)
    ).toBe(false);
    expect(
      shouldHandleReviewSearchShortcut(fakeElement("DIV"), searchInput)
    ).toBe(true);
  });

  test.skipIf(!hasDom)(
    "selects the existing query whenever search is opened again",
    async () => {
      const input = await mountHarness();

      await act(() => {
        must(latest).handleSearchInputChange("firstFunction");
      });

      input.blur();
      input.setSelectionRange(input.value.length, input.value.length);
      await openSearch();

      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);

      input.setSelectionRange(input.value.length, input.value.length);
      await openSearch();

      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
    }
  );
});
