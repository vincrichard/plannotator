import type { HTMLAttributes, MouseEvent } from "react";

/**
 * ARIA roles for elements no native one stands in for. A native `<dialog>`
 * carries its own positioning, colours and `open` state (which the window's
 * shortcuts read as a modal), a `<select>` cannot hold a two-line row, and an
 * `<img>` cannot hold an icon and its words.
 */

/** A popover that takes the reader's attention without covering the page. */
export const popoverDialog: HTMLAttributes<HTMLElement> = { role: "dialog" };

/** A status region that stays mounted while the paragraph in it comes and goes; an `<output>` is laid out as words in a line. */
export const statusRegion: HTMLAttributes<HTMLElement> = { role: "status" };

/** A link-like control that wraps with the sentence around it, as a `<button>` box cannot. */
export const inlineButton = (
  onPress: () => void
): HTMLAttributes<HTMLElement> => ({
  role: "button",
  tabIndex: 0,
  onClick: onPress,
  onKeyDown: (event) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    onPress();
  },
});

/** An icon, or an icon with its words, read as one picture by its label. */
export const pictureOf = (label: string): HTMLAttributes<HTMLElement> => ({
  role: "img",
  "aria-label": label,
});

/** A list whose options hold more than a line of text, moved through and picked from by the keys of the control that owns it. */
export const listbox = (label: string): HTMLAttributes<HTMLElement> => ({
  role: "listbox",
  "aria-label": label,
});

/** One option of a `listbox`; the keyboard picks it through the list. */
export const listOption = (
  selected: boolean,
  onPick: (event: MouseEvent<HTMLElement>) => void
): HTMLAttributes<HTMLElement> => ({
  role: "option",
  "aria-selected": selected,
  onClick: onPick,
});

export const menuList = (label: string): HTMLAttributes<HTMLElement> => ({
  role: "menu",
  "aria-label": label,
});

/** One of a menu's choices, focused by the menu's own keys. */
export const menuRadio = (
  checked: boolean,
  onPick: () => void
): HTMLAttributes<HTMLElement> => ({
  role: "menuitemradio",
  "aria-checked": checked,
  tabIndex: -1,
  onClick: onPick,
});

/** A line between two parts of a list that says what comes after it; an `<hr>` cannot hold its words. */
export const labelledDivider = (
  label: string
): HTMLAttributes<HTMLElement> => ({
  role: "separator",
  "aria-label": label,
});
