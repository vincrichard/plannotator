import type { Annotation, Block } from "@plannotator/ui/types";
/**
 * Checkbox Overrides Hook
 *
 * Manages interactive checkbox toggling in the plan viewer. Each toggle creates
 * a COMMENT annotation capturing the action and section context; toggling back
 * to the original state removes the override and deletes the annotation.
 */
import { AnnotationType } from "@plannotator/ui/types";
import { useLayoutEffect, useState, useCallback, useRef } from "react";

import { useOnChange } from "./lifecycle";
/** Serializable checkbox override entries used by history replay. */
export type CheckboxOverrideSnapshot = readonly (readonly [string, boolean])[];

/** Checkbox annotation plus its exact position in the document collection. */
export interface IndexedCheckboxAnnotation {
  annotation: Annotation;
  index: number;
}

/** Reversible state captured for one human checkbox toggle. */
export interface CheckboxToggleMutation {
  blockId: string;
  beforeOverrides: CheckboxOverrideSnapshot;
  afterOverrides: CheckboxOverrideSnapshot;
  beforeAnnotations: IndexedCheckboxAnnotation[];
  afterAnnotations: IndexedCheckboxAnnotation[];
}

export interface UseCheckboxOverridesOptions {
  blocks: Block[];
  annotations: Annotation[];
  addAnnotation: (ann: Annotation) => number;
  removeAnnotation: (id: string) => void;
  onToggleMutation?: (mutation: CheckboxToggleMutation) => void;
}

export interface UseCheckboxOverridesReturn {
  /** Visual override state passed to the Viewer as `checkboxOverrides` */
  overrides: Map<string, boolean>;
  /** Toggle handler passed to the Viewer as `onToggleCheckbox` */
  toggle: (blockId: string, checked: boolean) => void;
  /** Revert an override when a checkbox annotation is deleted from the panel */
  revertOverride: (blockId: string) => void;
  /** Replace checkbox state while replaying undo/redo. */
  restoreOverrides: (snapshot: CheckboxOverrideSnapshot) => void;
}

export const useCheckboxOverrides = ({
  blocks,
  annotations,
  addAnnotation,
  removeAnnotation,
  onToggleMutation,
}: UseCheckboxOverridesOptions): UseCheckboxOverridesReturn => {
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());

  // Refs so callbacks don't need annotations/blocks in their dep arrays
  const blocksRef = useRef(blocks);
  useLayoutEffect(() => {
    blocksRef.current = blocks;
  });
  const annotationsRef = useRef(annotations);
  useLayoutEffect(() => {
    annotationsRef.current = annotations;
  });
  const overridesRef = useRef(overrides);
  useLayoutEffect(() => {
    overridesRef.current = overrides;
  });
  const onToggleMutationRef = useRef(onToggleMutation);
  useLayoutEffect(() => {
    onToggleMutationRef.current = onToggleMutation;
  });

  // Clean up stale overrides when blocks change (e.g. markdown reloaded)
  useOnChange(blocks, () => {
    if (overrides.size === 0) {
      return;
    }
    const blockIds = new Set(blocks.map((b) => b.id));
    const stale = [...overrides.keys()].filter((id) => !blockIds.has(id));
    if (stale.length > 0) {
      setOverrides((prev) => {
        const next = new Map(prev);
        for (const id of stale) {
          next.delete(id);
        }
        return next;
      });
    }
  });

  const toggle = useCallback(
    (blockId: string, checked: boolean) => {
      const currentBlocks = blocksRef.current;
      const currentAnnotations = annotationsRef.current;
      const block = currentBlocks.find((b) => b.id === blockId);
      const isRevertingToOriginal = block && checked === block.checked;
      const beforeOverrides: CheckboxOverrideSnapshot = [
        ...overridesRef.current.entries(),
      ];
      const beforeAnnotations = currentAnnotations.flatMap(
        (annotation, index) =>
          annotation.blockId === blockId &&
          annotation.id.startsWith("ann-checkbox-")
            ? [{ annotation, index }]
            : []
      );

      if (isRevertingToOriginal === true) {
        // Undo: remove the override and delete ALL checkbox annotations for this block
        setOverrides((prev) => {
          const next = new Map(prev);
          next.delete(blockId);
          return next;
        });
        const toDelete = currentAnnotations.filter(
          (a) => a.blockId === blockId && a.id.startsWith("ann-checkbox-")
        );
        for (const a of toDelete) {
          removeAnnotation(a.id);
        }
        onToggleMutationRef.current?.({
          blockId,
          beforeOverrides,
          afterOverrides: beforeOverrides.filter(([id]) => id !== blockId),
          beforeAnnotations,
          afterAnnotations: [],
        });
      } else {
        // Toggle: remove any existing checkbox annotations for this block first (prevents duplicates from rapid clicks)
        const existing = currentAnnotations.filter(
          (a) => a.blockId === blockId && a.id.startsWith("ann-checkbox-")
        );
        for (const a of existing) {
          removeAnnotation(a.id);
        }

        setOverrides((prev) => new Map([...prev, [blockId, checked]]));
        let afterAnnotations: IndexedCheckboxAnnotation[] = [];
        if (block) {
          // Find the nearest heading above this block for section context
          const blockIdx = currentBlocks.indexOf(block);
          let sectionHeading = "";
          for (let i = blockIdx - 1; i >= 0; i -= 1) {
            const candidate = currentBlocks[i];
            if (candidate && candidate.type === "heading") {
              sectionHeading = candidate.content;
              break;
            }
          }

          const action = checked
            ? "Mark as completed"
            : "Mark as not completed";
          const context = sectionHeading
            ? ` (under "${sectionHeading}")`
            : ` (line ${block.startLine})`;
          const ann: Annotation = {
            id: `ann-checkbox-${blockId}-${Date.now()}`,
            blockId,
            startOffset: 0,
            endOffset: block.content.length,
            type: AnnotationType.COMMENT,
            text: `${action}${context}: ${block.content}`,
            originalText: block.content,
            createdA: Date.now(),
          };
          const index = addAnnotation(ann);
          afterAnnotations = [{ annotation: ann, index }];
        }
        onToggleMutationRef.current?.({
          blockId,
          beforeOverrides,
          afterOverrides: [
            ...beforeOverrides.filter(([id]) => id !== blockId),
            [blockId, checked],
          ],
          beforeAnnotations,
          afterAnnotations,
        });
      }
    },
    [addAnnotation, removeAnnotation]
  );

  const revertOverride = useCallback((blockId: string) => {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.delete(blockId);
      return next;
    });
  }, []);

  const restoreOverrides = useCallback((snapshot: CheckboxOverrideSnapshot) => {
    setOverrides(new Map(snapshot));
  }, []);

  return { overrides, toggle, revertOverride, restoreOverrides };
};
