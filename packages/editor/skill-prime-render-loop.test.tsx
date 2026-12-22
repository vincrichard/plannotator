import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  primeSkillContentsForExport,
  resetSkillCatalogCache,
  resetSkillCatalogTransport,
  resetSkillContentTransport,
  setSkillCatalogTransport,
  setSkillContentTransport,
} from "@plannotator/ui/utils/skill-catalog";
import type { SkillCatalogEntry } from "@plannotator/ui/utils/skill-references";
import { useCallback, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { useEditableDocuments } from "./editable-documents";
import { noCleanup } from "./hooks/lifecycle";
import { forEachSerial, repeat, act } from "./testing/async";

const hasDom = typeof document !== "undefined";

// Regression for the skill-prime render loop: once a comment referenced a
// human-only skill, app.tsx's priming effect re-fired every render (its deps
// changed identity every render via useEditableDocuments' bare object
// literal) and primeSkillContentsForExport kept answering "changed" for
// content that had already landed — so every effect run bumped the
// generation, which re-rendered, which re-fired the effect, unbounded.
// This harness mirrors that exact wiring and asserts the commit count stays
// flat while idle.

// keeps a regression from hanging the test run
const RENDER_CAP = 40;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

beforeEach(() => {
  resetSkillCatalogCache();
  setSkillCatalogTransport(
    async () =>
      await Promise.resolve([
        {
          name: "plannotator-review",
          root: "claude",
          humanOnly: true,
          dir: "/skills/plannotator-review",
        },
      ] satisfies SkillCatalogEntry[])
  );
  setSkillContentTransport(
    async (name) =>
      await Promise.resolve({
        name,
        dir: `/skills/${name}`,
        path: `/skills/${name}/SKILL.md`,
        content: `# Instructions for ${name}`,
        truncated: false,
        humanOnly: true,
      })
  );
});

afterEach(async () => {
  await forEachSerial(roots.splice(0), async (root) => {
    await act(() => {
      root.unmount();
    });
  });
  for (const container of containers.splice(0)) {
    container.remove();
  }
  resetSkillCatalogCache();
  resetSkillCatalogTransport();
  resetSkillContentTransport();
});

describe("skill-content priming effect", () => {
  test.skipIf(!hasDom)(
    "settles instead of re-render looping once a human-only skill is referenced",
    async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      containers.push(container);

      const renderCount = { current: 0 };

      const Harness = () => {
        renderCount.current += 1;
        const editableDocuments = useEditableDocuments();
        // Mirrors app.tsx's getLinkedDocumentMarkdown → getDocAnnotations
        // chain: a callback keyed on the hook's returned object ends up in the
        // priming effect's dep array.
        const getDocAnnotations = useCallback(
          () => editableDocuments.getActiveDocument(),
          [editableDocuments]
        );
        const [, setSkillContentGeneration] = useState(0);
        useEffect(() => {
          if (renderCount.current > RENDER_CAP) {
            return noCleanup;
          }
          let cancelled = false;
          void getDocAnnotations();
          void primeSkillContentsForExport(["See $plannotator-review"]).then(
            (changed) => {
              if (changed && !cancelled) {
                setSkillContentGeneration((g) => g + 1);
              }
              return changed;
            }
          );
          return () => {
            cancelled = true;
          };
        }, [getDocAnnotations]);
        return null;
      };

      await act(() => {
        root.render(<Harness />);
      });
      // Let several idle microtask/effect cycles pass; a looping app keeps
      // committing here, a fixed one is already settled.
      await repeat(5, async () => {
        await act(async () => {
          await Promise.resolve();
        });
      });

      // Expected: initial render + the single generation bump when the skill
      // content first lands. Anything near RENDER_CAP is the loop.
      expect(renderCount.current).toBeLessThanOrEqual(4);
    }
  );
});
