/**
 * ⌘K / Ctrl+K opens search: the Inbox's one keyboard shortcut, an owner
 * exception (approval amendment 2026-10-14). What is proved here, on the real
 * handler the window installs (search/search-must(shortcutModule).ts):
 *
 * - only the platform's own modifier with K counts (⌘K on macOS, Ctrl+K
 *   elsewhere); Shift, Alt, the other modifier, a bare K and a chord while an
 *   IME composes do not;
 * - from a text field (the reply box) it opens search and stops the browser's
 *   own Ctrl+K; typing there is untouched;
 * - with the palette open it goes back to the palette's input, the words
 *   selected, and opens nothing new;
 * - another modal dialog keeps the keys;
 * - the scope holds this one shortcut and nothing else;
 * - the Search entry shows the registry's keycaps and names the chord in
 *   aria-keyshortcuts.
 *
 * The whole window on the compiled binary, macOS and not: tests/e2e/inbox-search.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, expect, test } from "bun:test";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { NoDom, find, findAs, hasDom, must, noop } from "./testing/helpers";

const shortcutModule = hasDom ? await import("./search/search-shortcut") : null;
const shortcutsModule = hasDom
  ? await import("@plannotator/ui/shortcuts")
  : null;
const sidebarModule = hasDom ? await import("./components/sidebar") : null;
const Sidebar = sidebarModule?.Sidebar ?? NoDom;
const shellModule = hasDom ? await import("./shell/sidebar") : null;
const SidebarProvider = shellModule?.SidebarProvider ?? NoDom;

let root: Root | null = null;
afterEach(() => {
  if (!hasDom) {
    return;
  }
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const key = (init: KeyboardEventInit) =>
  new KeyboardEvent("keydown", {
    key: "k",
    code: "KeyK",
    bubbles: true,
    cancelable: true,
    ...init,
  });

test.skipIf(!hasDom)("only the platform modifier with K is the chord", () => {
  const { isOpenSearchKey } = must(shortcutModule);
  // Not macOS: Ctrl+K.
  expect(isOpenSearchKey(key({ ctrlKey: true }), false)).toBe(true);
  expect(isOpenSearchKey(key({ ctrlKey: true, key: "K" }), false)).toBe(true);
  for (const init of [
    { metaKey: true },
    { ctrlKey: true, shiftKey: true },
    { ctrlKey: true, altKey: true },
    { ctrlKey: true, metaKey: true },
    {},
    { ctrlKey: true, isComposing: true },
    { ctrlKey: true, key: "j", code: "KeyJ" },
  ]) {
    expect([init, isOpenSearchKey(key(init), false)]).toEqual([init, false]);
  }
  // macOS: ⌘K; Ctrl+K stays the text field's delete-to-end-of-line.
  expect(isOpenSearchKey(key({ metaKey: true }), true)).toBe(true);
  for (const init of [
    { ctrlKey: true },
    { metaKey: true, shiftKey: true },
    { metaKey: true, ctrlKey: true },
    { metaKey: true, isComposing: true },
  ]) {
    expect([init, isOpenSearchKey(key(init), true)]).toEqual([init, false]);
  }
});

test.skipIf(!hasDom)(
  "from the reply box it opens search and stops the browser's Ctrl+K; typing there is untouched",
  () => {
    const reply = document.createElement("textarea");
    document.body.append(reply);
    reply.focus();
    const opened: (HTMLElement | null)[] = [];
    const typed = key({});
    must(shortcutModule).onOpenSearchKey(
      typed,
      (opener) => {
        opened.push(opener);
      },
      false
    );
    expect([opened, typed.defaultPrevented]).toEqual([[], false]);
    const chord = key({ ctrlKey: true });
    must(shortcutModule).onOpenSearchKey(
      chord,
      (opener) => {
        opened.push(opener);
      },
      false
    );
    expect(opened).toEqual([reply]);
    expect(chord.defaultPrevented).toBe(true);
  }
);

test.skipIf(!hasDom)(
  "with the palette open it goes back to the palette's input, the words selected; another modal dialog keeps the keys",
  () => {
    const opened: (HTMLElement | null)[] = [];
    const palette = document.createElement("dialog");
    palette.dataset.searchPalette = "";
    palette.setAttribute("open", "");
    const input = document.createElement("input");
    input.setAttribute("role", "combobox");
    input.value = "rate limit";
    palette.append(input);
    const chip = document.createElement("button");
    palette.append(chip);
    document.body.append(palette);
    chip.focus();
    const again = key({ metaKey: true });
    must(shortcutModule).onOpenSearchKey(
      again,
      (opener) => {
        opened.push(opener);
      },
      true
    );
    expect(opened).toEqual([]);
    expect(again.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([
      0,
      "rate limit".length,
    ]);
    palette.remove();
    // The update, sound and agent-note dialogs are native modal dialogs.
    const modal = document.createElement("dialog");
    modal.className = "ib-dlg";
    modal.setAttribute("open", "");
    document.body.append(modal);
    const blocked = key({ metaKey: true });
    must(shortcutModule).onOpenSearchKey(
      blocked,
      (opener) => {
        opened.push(opener);
      },
      true
    );
    expect([opened, blocked.defaultPrevented]).toEqual([[], false]);
  }
);

test.skipIf(!hasDom)(
  "the scope holds this one shortcut, and the registry accepts it",
  () => {
    const { inboxSearchShortcuts, OPEN_SEARCH_BINDING } = must(shortcutModule);
    expect(Object.keys(inboxSearchShortcuts.shortcuts)).toEqual(["openSearch"]);
    expect(OPEN_SEARCH_BINDING).toBe("Mod+K");
    expect(
      must(shortcutsModule).validateShortcutRegistry([inboxSearchShortcuts])
    ).toEqual([]);
    expect(must(shortcutModule).openSearchHint("mac")).toBe("⌘K");
    expect(must(shortcutModule).openSearchHint("non-mac")).toBe("Ctrl K");
    expect([
      must(shortcutModule).openSearchAriaKeys(true),
      must(shortcutModule).openSearchAriaKeys(false),
    ]).toEqual(["Meta+K", "Control+K"]);
  }
);

test.skipIf(!hasDom)(
  "the Search entry shows the keycaps and names the chord",
  () => {
    const host = document.createElement("div");
    host.className = "pn-inbox";
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      must(root).render(
        <SidebarProvider>
          <Sidebar
            page="inbox"
            projectId={null}
            inboxCount={0}
            decisionsCount={0}
            projects={[]}
            projectCounts={new Map()}
            update={null}
            restarting={false}
            updated={null}
            onInbox={noop}
            onProject={noop}
            onSettings={noop}
            onDecisions={noop}
            onUpdate={noop}
            onWhatsNew={noop}
            onSearch={noop}
          />
        </SidebarProvider>
      );
    });
    const entry = findAs(host, ".ib-sp-entry", HTMLButtonElement);
    expect(entry.getAttribute("aria-keyshortcuts")).toBe(
      must(shortcutModule).openSearchAriaKeys()
    );
    const hint = find(entry, "[data-search-hint]");
    expect(hint.textContent).toBe(must(shortcutModule).openSearchHint());
    expect(hint.getAttribute("aria-hidden")).toBe("true");
  }
);
