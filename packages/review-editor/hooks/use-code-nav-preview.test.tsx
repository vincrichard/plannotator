import { afterEach, describe, expect, test } from "bun:test";

import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import {
  inSequence,
  asyncStub,
  requestUrl,
  stubFetchFn,
  must,
  act,
} from "../testing/helpers";
import type { DiffFile } from "../types";
import { useCodeNavPreview } from "./use-code-nav-preview";

let root: Root | undefined;
let host: HTMLElement | undefined;
let originalFetch: typeof fetch | undefined;
let preview: ReturnType<typeof useCodeNavPreview>;

const Harness = ({
  path,
  snapshot,
  changed,
}: {
  path: string;
  snapshot: string;
  changed?: DiffFile;
}) => {
  const currentPreview = useCodeNavPreview(path, changed, "main", snapshot);
  useLayoutEffect(() => {
    preview = currentPreview;
  });
  return null;
};

const render = async (
  path = "helper.ts",
  snapshot = "one",
  changed?: DiffFile
) => {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(() => {
    must(root).render(
      <Harness
        key={`${path}:${snapshot}`}
        path={path}
        snapshot={snapshot}
        {...(changed === undefined ? {} : { changed })}
      />
    );
  });
};

afterEach(async () => {
  if (root) {
    await act(() => {
      must(root).unmount();
    });
  }
  root = undefined;
  host?.remove();
  host = undefined;
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
  }
});

const answer = (response: () => Response) => {
  globalThis.fetch = Object.assign(
    asyncStub(() => response()),
    {
      preconnect: globalThis.fetch.preconnect,
    }
  );
};

describe.if(typeof document !== "undefined")(
  "reference snapshot loading",
  () => {
    test("a failed snapshot read can be retried without changing the diff identity", async () => {
      originalFetch = globalThis.fetch;
      let stale = true;
      globalThis.fetch = stubFetchFn((input) => {
        const url = requestUrl(input);
        expect(url).toContain("snapshot=one");
        expect(url).toContain("base=main");
        return stale
          ? Response.json({ error: "stale" }, { status: 409 })
          : Response.json({ oldContent: "same\n", newContent: "same\n" });
      });
      await render();
      expect(preview.file).toBeNull();
      expect(preview.error).toContain("stale");
      stale = false;
      await act(() => {
        preview.retry();
      });
      expect(preview.error).toBeNull();
      expect(preview.file?.patch).toContain("\n same\n");
    });

    test("a missing, binary, or changed file outside the patch is never presented as unchanged", async () => {
      originalFetch = globalThis.fetch;
      await inSequence(
        [
          [null, null],
          ["old\n", "new\n"],
          ["\0", "\0"],
        ],
        async ([oldContent, newContent]) => {
          globalThis.fetch = stubFetchFn(() =>
            Response.json({ oldContent, newContent })
          );
          await render("helper.ts", String(newContent));
          expect(preview.file).toBeNull();
          expect(preview.error).not.toBeNull();
        }
      );
    });

    test("a late aborted response cannot overwrite a successful retry", async () => {
      originalFetch = globalThis.fetch;
      const { promise: oldLoad, resolve: finishOld } =
        Promise.withResolvers<Response>();
      let calls = 0;
      globalThis.fetch = stubFetchFn(async () => {
        calls += 1;
        return calls === 1
          ? await oldLoad
          : Response.json({
              oldContent: "current\n",
              newContent: "current\n",
            });
      });
      await render("current.ts", "one");
      await act(() => {
        preview.retry();
      });
      await act(() => {
        finishOld(
          Response.json({ oldContent: "late\n", newContent: "late\n" })
        );
      });
      expect(preview.file?.path).toBe("current.ts");
      expect(preview.file?.patch).toContain("\n current\n");
    });

    test("a copied file has no lines in its patch, so it shows the ones the server read", async () => {
      originalFetch = globalThis.fetch;

      answer(() =>
        Response.json({ oldContent: "same\n", newContent: "same\n" })
      );
      const file: DiffFile = {
        path: "copied.ts",
        oldPath: "original.ts",
        additions: 0,
        deletions: 0,
        status: "renamed",
        patch:
          "diff --git a/original.ts b/copied.ts\nsimilarity index 100%\ncopy from original.ts\ncopy to copied.ts\n",
      };
      // The next mail's message is no part of it, whatever it looks like.
      file.patch += `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n@@ -1 +1 @@ is how a hunk starts\n`;
      await render(file.path, "one", file);
      expect(preview.file).toMatchObject({
        path: "copied.ts",
      });
      expect(preview.file?.patch).toContain("\n same\n");
      expect(preview.isWholeFile).toBe(true);
      answer(() => Response.json({}, { status: 400 }));
      await render(file.path, "two", file);
      expect(preview.file).toBe(file);
    });

    test("changed targets retain the actual patch even when expansion fails", async () => {
      originalFetch = globalThis.fetch;
      globalThis.fetch = stubFetchFn(() => Response.json({}, { status: 404 }));
      const file: DiffFile = {
        path: "changed.ts",
        patch: "--- a/changed.ts\n+++ b/changed.ts\n@@ -1 +1 @@\n-old\n+new\n",
        additions: 1,
        deletions: 1,
        status: "modified",
      };
      await render(file.path, "one", file);
      expect(preview.file).toBe(file);
    });
  }
);
