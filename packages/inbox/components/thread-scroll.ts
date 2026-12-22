/** Finding, reaching and measuring messages in an open thread's scrolling body. */

import { PILL_BAND_PX } from "../seen-on-sight";
import { hasText } from "../values";
import type { JumpTarget } from "./replaced-question";

const reducedMotion = (): boolean =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

export const scrollMotion = (): ScrollBehavior =>
  reducedMotion() ? "auto" : "smooth";

/**
 * What the "↓ N new" pill counts and goes to, in thread order, of the
 * messages whose top is below the view (under the pill's band): the arrivals
 * not yet seen on sight (`data-arrival`, design record
 * "inbox-new-in-open-thread": the pill counts only unseen arrivals below);
 * only when none waits there, the messages that were new when the thread
 * opened (`data-new`). An arrival already seen (`data-sighted`) never counts.
 */
export const newBelow = (body: HTMLElement): HTMLElement[] => {
  const bottom = body.getBoundingClientRect().bottom - PILL_BAND_PX;
  const below = (selector: string) =>
    [...body.querySelectorAll<HTMLElement>(selector)].filter(
      (a) => a.getBoundingClientRect().top > bottom
    );
  const arrivals = below(
    "[data-message-article][data-arrival]:not([data-sighted])"
  );
  return arrivals.length > 0
    ? arrivals
    : below(
        "[data-message-article][data-new]:not([data-arrival]):not([data-sighted])"
      );
};

export const articleIn = (
  body: HTMLElement | null,
  id: string
): HTMLElement | null =>
  body?.querySelector<HTMLElement>(
    `[data-message-article="${CSS.escape(id)}"]`
  ) ?? null;

/** The button that folds or opens a message. */
export const headIn = (
  body: HTMLElement | null,
  id: string
): HTMLElement | null =>
  articleIn(body, id)?.querySelector<HTMLElement>("[data-fold-head]") ?? null;

export const topOf = (element: HTMLElement | null): number =>
  element?.getBoundingClientRect().top ?? 0;

/** A question's card inside its message. */
export const cardIn = (
  body: HTMLElement,
  messageId: string,
  key: string
): HTMLElement | null =>
  body.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(messageId)}"] [data-question-key="${CSS.escape(key)}"]`
  );

/** The first message whose top is in view: what is above it may grow, it stays put. */
export const topVisible = (body: HTMLElement | null): string | null => {
  if (!body) {
    return null;
  }
  const { top } = body.getBoundingClientRect();
  const articles = [
    ...body.querySelectorAll<HTMLElement>("[data-message-article]"),
  ];
  const found =
    articles.find((a) => a.getBoundingClientRect().top >= top - 1) ??
    articles.at(-1);
  return found?.dataset.messageArticle ?? null;
};

/** Bring an element to the middle of the view and put focus on it. */
const centre = (element: HTMLElement): void => {
  element.scrollIntoView?.({ block: "center", behavior: scrollMotion() });
  if (!element.hasAttribute("tabindex")) {
    element.setAttribute("tabindex", "-1");
  }
  element.focus({ preventScroll: true });
};

/** A ring that fades: where the person was just taken. */
const ring = (element: HTMLElement): void => {
  element.classList.remove("ib-q-target-out");
  element.classList.add("ib-q-target");
  setTimeout(() => {
    element.classList.add("ib-q-target-out");
    element.classList.remove("ib-q-target");
    setTimeout(() => {
      element.classList.remove("ib-q-target-out");
    }, 700);
  }, 1400);
};

/** Scroll to a card or a message and focus it; a card is ringed briefly. */
export const jumpIn = (body: HTMLElement | null, target: JumpTarget): void => {
  if (!body) {
    return;
  }
  const element =
    target.kind === "message"
      ? articleIn(body, target.messageId)
      : cardIn(body, target.messageId, target.key);
  if (!element) {
    return;
  }
  centre(element);
  if (target.kind === "question") {
    ring(element);
  }
};

/** Land on a search result: its message, or the card its words were in. */
export const landIn = (
  body: HTMLElement,
  article: HTMLElement,
  messageId: string,
  questionKey: string | null | undefined
): void => {
  const element =
    (hasText(questionKey) ? cardIn(body, messageId, questionKey) : null) ??
    article;
  centre(element);
  ring(element);
};

/** The end of the thread, where a reply just sent sits. */
export const scrollToEnd = (body: HTMLElement | null): void => {
  requestAnimationFrame(() => {
    body?.scrollTo({ top: body.scrollHeight });
  });
};
