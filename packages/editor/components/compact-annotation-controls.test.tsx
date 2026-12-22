import { afterEach, describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { act } from "../testing/async";
import { must } from "../testing/helpers";

const hasDom = typeof document !== "undefined" && typeof window !== "undefined";
const domClient = hasDom ? await import("react-dom/client") : null;

const component = await import("./compact-annotation-controls");
const { CompactAnnotationControls } = component;

afterEach(() => {
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

describe("CompactAnnotationControls", () => {
  test("keeps the idle compact surface to one current-method entry", () => {
    const html = renderToStaticMarkup(
      <CompactAnnotationControls
        inputMethod="pinpoint"
        onInputMethodChange={() => {}}
      />
    );

    expect(html).toContain('data-pn-compact-annotate-entry="true"');
    expect(html).toContain("Annotate");
    expect(html).toContain("Pinpoint");
    expect(html).not.toContain("Select text</span>");
    expect(html).not.toContain("Comment");
    expect(html).not.toContain("Redline");
    expect(html).not.toContain("Label");
  });

  test.skipIf(!hasDom)(
    "reveals only target acquisition choices and collapses after selection",
    async () => {
      const choices: string[] = [];
      const host = document.createElement("div");
      document.body.append(host);
      const root = must(domClient).createRoot(host);

      await act(() => {
        root.render(
          <CompactAnnotationControls
            inputMethod="pinpoint"
            onInputMethodChange={(method) => {
              choices.push(method);
            }}
          />
        );
      });
      await act(() => {
        must(
          host.querySelector<HTMLButtonElement>(
            "[data-pn-compact-annotate-entry]"
          )
        ).click();
      });

      expect(
        host.querySelector("[data-pn-compact-annotate-choices]")
      ).not.toBeNull();
      const selectText = must(
        [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
          button.textContent?.includes("Select text")
        )
      );
      expect(selectText.dataset.pnTouchTarget).not.toBeNull();

      await act(() => {
        selectText.click();
      });
      expect(choices).toEqual(["drag"]);
      expect(
        host.querySelector("[data-pn-compact-annotate-choices]")
      ).toBeNull();
      await act(() => {
        root.unmount();
      });
    }
  );
});
