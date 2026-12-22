import type {
  ConventionalLabel,
  ConventionalDecoration,
} from "@plannotator/ui/types";
import React, { useCallback } from "react";

import { hasText, textOr, isRecord } from "../utils/values";

/** Semantic tone — maps to theme CSS variables, not arbitrary hex */
type SemanticTone = "danger" | "warn" | "success" | "info" | "neutral";

export interface LabelDef {
  label: ConventionalLabel;
  display: string;
  tone: SemanticTone;
  /** Whether the blocking/non-blocking toggle shows in the picker for this label */
  showBlockingToggle: boolean;
  hint: string;
}

export const CONVENTIONAL_LABELS: LabelDef[] = [
  // Everyday — the three you reach for on 90%+ of comments
  {
    label: "suggestion",
    display: "suggestion",
    tone: "info",
    showBlockingToggle: true,
    hint: "Proposes an improvement",
  },
  {
    label: "nitpick",
    display: "nit",
    tone: "neutral",
    showBlockingToggle: false,
    hint: "Trivial, preference-based",
  },
  {
    label: "question",
    display: "question",
    tone: "info",
    showBlockingToggle: true,
    hint: "Seeking clarification",
  },
  // High-signal
  {
    label: "issue",
    display: "issue",
    tone: "danger",
    showBlockingToggle: true,
    hint: "A problem that needs addressing",
  },
  {
    label: "praise",
    display: "praise",
    tone: "success",
    showBlockingToggle: false,
    hint: "Highlight something positive",
  },
  // Soft / meta
  {
    label: "thought",
    display: "thought",
    tone: "neutral",
    showBlockingToggle: false,
    hint: "An idea, not a request",
  },
  {
    label: "note",
    display: "note",
    tone: "neutral",
    showBlockingToggle: false,
    hint: "Informational, no action needed",
  },
  // Process
  {
    label: "todo",
    display: "todo",
    tone: "warn",
    showBlockingToggle: true,
    hint: "Small, necessary change",
  },
  {
    label: "chore",
    display: "chore",
    tone: "warn",
    showBlockingToggle: true,
    hint: "Process task (CI, changelog, etc.)",
  },
];

// ---------------------------------------------------------------------------
// Picker
// ---------------------------------------------------------------------------

/** Resolve which labels to show based on user config (null = all defaults; empty array = user cleared all) */
export const getEnabledLabels = (configJson: string | null): LabelDef[] => {
  if (!hasText(configJson)) {
    return CONVENTIONAL_LABELS;
  }
  try {
    const parsed: unknown = JSON.parse(configJson);
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (
          entry: unknown
        ): entry is { label: string; display: string; blocking?: unknown } =>
          isRecord(entry) &&
          typeof entry.label === "string" &&
          typeof entry.display === "string"
      )
    ) {
      return CONVENTIONAL_LABELS;
    }
    return parsed.map((cfg) => {
      const builtIn = CONVENTIONAL_LABELS.find((l) => l.label === cfg.label);
      return {
        label: cfg.label,
        display: cfg.display,
        tone: builtIn?.tone ?? "neutral",
        showBlockingToggle: cfg.blocking === true || cfg.blocking === "true",
        hint: textOr(builtIn?.hint, cfg.display),
      };
    });
  } catch {
    return CONVENTIONAL_LABELS;
  }
};

interface ConventionalLabelPickerProps {
  selected: ConventionalLabel | null;
  decorations: ConventionalDecoration[];
  onSelect: (label: ConventionalLabel | null) => void;
  onDecorationsChange: (decorations: ConventionalDecoration[]) => void;
  /** Filtered label list from config (defaults to all) */
  enabledLabels?: LabelDef[];
}

export const ConventionalLabelPicker: React.FC<
  ConventionalLabelPickerProps
> = ({
  selected,
  decorations,
  onSelect,
  onDecorationsChange,
  enabledLabels = CONVENTIONAL_LABELS,
}) => {
  const handleLabelClick = useCallback(
    (label: ConventionalLabel) => {
      if (selected === label) {
        onSelect(null);
        onDecorationsChange([]);
      } else {
        onSelect(label);
        const def = enabledLabels.find((l) => l.label === label);
        // If blocking toggle is enabled for this label, default to non-blocking
        if (def?.showBlockingToggle === true) {
          onDecorationsChange(["non-blocking"]);
        } else {
          onDecorationsChange([]);
        }
      }
    },
    [selected, enabledLabels, onSelect, onDecorationsChange]
  );

  const activeDef = hasText(selected)
    ? enabledLabels.find((l) => l.label === selected)
    : undefined;
  const isBlocking = decorations.includes("blocking");
  const showToggle = activeDef?.showBlockingToggle ?? false;

  const toggleBlocking = useCallback(() => {
    const cleaned = decorations.filter(
      (d) => d !== "blocking" && d !== "non-blocking"
    );
    onDecorationsChange([...cleaned, isBlocking ? "non-blocking" : "blocking"]);
  }, [decorations, isBlocking, onDecorationsChange]);

  return (
    <div className="cc-picker">
      <div className="cc-row">
        {enabledLabels.map((def, idx) => {
          const isActive = selected === def.label;
          return (
            <button
              key={`${idx}-${def.label}`}
              type="button"
              className={`cc-tag cc-tone-${def.tone}${isActive ? " active" : ""}`}
              onClick={() => {
                handleLabelClick(def.label);
              }}
              title={def.hint}
            >
              {def.display}
            </button>
          );
        })}

        {/* Blocking toggle — shown when enabled for this label */}
        {showToggle && (
          <button
            type="button"
            className={`cc-blocking-toggle ${isBlocking ? "is-blocking" : ""}`}
            onClick={toggleBlocking}
            title={
              isBlocking
                ? "Must resolve before merge"
                : "Optional, not blocking"
            }
          >
            <span className="cc-toggle-track">
              <span className="cc-toggle-thumb" />
            </span>
            {isBlocking ? "blocking" : "non-blocking"}
          </button>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Badge (inline annotation header)
// ---------------------------------------------------------------------------

export const ConventionalLabelBadge: React.FC<{
  label: ConventionalLabel;
  decorations?: ConventionalDecoration[] | undefined;
}> = ({ label, decorations }) => {
  const def = CONVENTIONAL_LABELS.find((l) => l.label === label);
  // Fall back gracefully for custom labels not in the built-in list
  const tone = textOr(def?.tone, "neutral");
  const display = hasText(def?.display) ? def?.display : label;

  const isBlocking = decorations?.includes("blocking");
  const hasDecoration =
    isBlocking === true || decorations?.includes("non-blocking");

  return (
    <span className={`cc-inline-badge cc-tone-${tone}`}>
      {display}
      {hasDecoration === true && (
        <span
          className={`cc-inline-dec${isBlocking === true ? " cc-inline-dec-blocking" : ""}`}
        >
          {isBlocking === true ? "blocking" : "non-blocking"}
        </span>
      )}
    </span>
  );
};
