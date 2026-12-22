import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import type { InputMethod } from "../types";
import {
  buildSemanticTargetGraph,
  createSemanticTargetRange,
  resolveSemanticTargetAtPoint,
} from "../utils/block-targeting";
import type { SemanticTarget } from "../utils/block-targeting";
import { isPresent, requireInstance, requireValue } from "../utils/values";

/** Inputs for pointer Pinpoint targeting within one rendered document. */
export interface UsePinpointOptions {
  containerRef: RefObject<HTMLElement | null>;
  inputMethod: InputMethod;
  /** Disable when toolbar/popover/diff is active */
  enabled: boolean;
  /** Submit a text range through the shared annotation pipeline. */
  onSelectRange: (range: Range) => void;
  /** Handle code block clicks (needs special annotation path) */
  onCodeBlockClick: (blockId: string, element: HTMLElement) => void;
}

/** Live pointer-owned state returned by `usePinpoint`. */
export interface UsePinpointReturn {
  /** Live target from the canonical semantic graph under the pointer. */
  hoverTarget: SemanticTarget | null;
  /** Release pointer-owned feedback so keyboard navigation can take over. */
  clearHover: () => void;
}

/**
 * Resolve pointer hover and clicks through the canonical semantic target graph.
 *
 * The hook mutates only its transient hover marker and removes it when disabled
 * or unmounted.
 */
export const usePinpoint = ({
  containerRef,
  inputMethod,
  enabled,
  onSelectRange,
  onCodeBlockClick,
}: UsePinpointOptions): UsePinpointReturn => {
  const [hoverTarget, setHoverTarget] = useState<SemanticTarget | null>(null);
  const hoverElementRef = useRef<HTMLElement | null>(null);

  const isActive = inputMethod === "pinpoint" && enabled;
  const clearHover = useCallback(() => {
    if (hoverElementRef.current) {
      delete hoverElementRef.current.dataset.pinpointHover;
    }
    hoverElementRef.current = null;
    setHoverTarget(null);
  }, []);

  if (!isActive && hoverTarget !== null) {
    setHoverTarget(null);
  }
  // Clear hover when deactivated
  useEffect(() => {
    if (!isActive) {
      if (hoverElementRef.current) {
        delete hoverElementRef.current.dataset.pinpointHover;
      }
      hoverElementRef.current = null;
    }
  }, [isActive]);

  // Mousemove / touchstart — resolve target and update hover state
  useEffect((): (() => void) | undefined => {
    const container = containerRef.current;
    if (!isActive || !container) {
      return undefined;
    }

    let graph = buildSemanticTargetGraph(container);
    let graphIsDirty = false;
    const liveGraph = () => {
      if (graphIsDirty) {
        graph = buildSemanticTargetGraph(container);
        graphIsDirty = false;
      }
      return graph;
    };
    const observer = new MutationObserver(() => {
      graphIsDirty = true;
    });
    observer.observe(container, { childList: true, subtree: true });

    const updateHover = (clientX: number, clientY: number, target: Element) => {
      const resolved = resolveSemanticTargetAtPoint(liveGraph(), target, {
        clientX,
        clientY,
      });

      if (resolved) {
        if (resolved.element !== hoverElementRef.current) {
          if (hoverElementRef.current) {
            delete hoverElementRef.current.dataset.pinpointHover;
          }
          resolved.element.dataset.pinpointHover = "";
          hoverElementRef.current = resolved.element;
          setHoverTarget(resolved);
        }
      } else {
        clearHover();
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (e.target instanceof Element) {
        updateHover(e.clientX, e.clientY, e.target);
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        return;
      }
      const [touch] = e.touches;
      if (!touch) {
        return;
      }
      const target = requireInstance(
        document.elementFromPoint(touch.clientX, touch.clientY),
        HTMLElement
      );
      if (isPresent(target)) {
        updateHover(touch.clientX, touch.clientY, target);
      }
    };

    const handleMouseLeave = () => {
      clearHover();
    };

    container.addEventListener("mousemove", handleMouseMove);
    container.addEventListener("mouseleave", handleMouseLeave);
    container.addEventListener("touchstart", handleTouchStart, {
      passive: true,
    });

    return () => {
      observer.disconnect();
      if (hoverElementRef.current) {
        delete hoverElementRef.current.dataset.pinpointHover;
      }
      hoverElementRef.current = null;
      container.removeEventListener("mousemove", handleMouseMove);
      container.removeEventListener("mouseleave", handleMouseLeave);
      container.removeEventListener("touchstart", handleTouchStart);
    };
  }, [clearHover, isActive, containerRef]);

  // Click — create Range and trigger web-highlighter
  useEffect((): (() => void) | undefined => {
    const container = containerRef.current;
    if (!isActive || !container) {
      return undefined;
    }

    const handleClick = (e: MouseEvent) => {
      const { target } = e;
      if (!(target instanceof Element)) {
        return;
      }
      // A `:::question` card's form controls are the answer UI, never a pin
      // target: a click on a radio, a checkbox or a text box answers.
      const inQuestion = !!target.closest?.("fieldset.question-block");
      if (inQuestion && target.closest("input, textarea, select")) {
        return;
      }
      const resolved = resolveSemanticTargetAtPoint(
        buildSemanticTargetGraph(container),
        target,
        { clientX: e.clientX, clientY: e.clientY }
      );
      if (!resolved) {
        return;
      }

      // Pinning a choice's text must not also pick the choice: the row is a
      // <label>, which would forward this click to its radio or checkbox.
      if (inQuestion && target.closest("[data-question-option]")) {
        e.preventDefault();
      }

      // Prevent link navigation in pinpoint mode
      const link = target.closest("a");
      if (link && container.contains(link)) {
        e.preventDefault();
      }

      // Clear hover state
      delete resolved.element.dataset.pinpointHover;
      setHoverTarget(null);

      if (resolved.kind === "code") {
        // Route to existing code block annotation path
        const codeBlockContainer = requireValue(
          container.querySelector<HTMLElement>(
            `[data-block-id="${resolved.blockId}"]`
          )
        );
        if (isPresent(codeBlockContainer)) {
          onCodeBlockClick(resolved.blockId, codeBlockContainer);
        }
        return;
      }

      // Create a text-level Range spanning the target element's content.
      // web-highlighter needs ranges anchored to text nodes, not elements.
      const range = createSemanticTargetRange(resolved);
      if (!range) {
        return;
      }

      onSelectRange(range);
    };

    // Use capture phase so we get the click before links navigate
    container.addEventListener("click", handleClick, true);

    return () => {
      container.removeEventListener("click", handleClick, true);
    };
  }, [isActive, containerRef, onCodeBlockClick, onSelectRange]);

  return { hoverTarget, clearHover };
};
