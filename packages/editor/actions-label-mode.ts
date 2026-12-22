import type { ActionsLabelMode } from "@plannotator/ui/types";

/** Map the plan area's border-box width to the available action-label space. */
export const actionsLabelModeForWidth = (width: number): ActionsLabelMode => {
  if (width >= 800) {
    return "full";
  }
  if (width >= 680) {
    return "short";
  }
  return "icon";
};

interface Measurable {
  getBoundingClientRect: () => { width: number };
}

interface Measurement {
  target: Measurable;
  borderBoxSize: readonly ResizeObserverSize[] | ResizeObserverSize;
}

/** Measure the same border box initially and on every resize. */
export const watchActionWidth = <T extends Measurable>(
  element: T,
  onModeChange: (mode: ActionsLabelMode) => void,
  createObserver: (onResize: (entries: readonly Measurement[]) => void) => {
    observe: (target: T, options: ResizeObserverOptions) => void;
    disconnect: () => void;
  }
): (() => void) => {
  const update = (entries?: readonly Measurement[]) => {
    const size = entries?.find(
      (entry) => entry.target === element
    )?.borderBoxSize;
    const box = size && "inlineSize" in size ? size : size?.[0];
    onModeChange(
      actionsLabelModeForWidth(
        box?.inlineSize ?? element.getBoundingClientRect().width
      )
    );
  };
  update();
  const observer = createObserver(update);
  observer.observe(element, { box: "border-box" });
  return () => {
    observer.disconnect();
  };
};

export const observeActionsLabelMode = (
  element: HTMLElement,
  onModeChange: (mode: ActionsLabelMode) => void
) =>
  watchActionWidth(
    element,
    onModeChange,
    (onResize) => new ResizeObserver(onResize)
  );
