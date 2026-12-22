import React from "react";

/**
 * Shared list-item marker used by both the main Viewer and the plan-diff
 * clean view. Renders the appropriate glyph(s) for a list item given its
 * level, ordered flag, display index, and checkbox state.
 *
 * Rendering rules:
 *   - Ordered items render `${orderedIndex}.` with tabular-nums so digit
 *     widths stay stable across e.g. `9.` → `10.`.
 *   - Checkbox items render the circle / checkmark SVG.
 *   - Ordered + checkbox renders BOTH: numeral first, checkbox second
 *     (matches GitHub's `1. [ ] task` rendering).
 *   - Plain bullets fall back to `•` / `◦` / `▪` by level.
 *
 * Interactivity is opt-in: the Viewer passes `interactive` + `onToggle`
 * for click-to-toggle checkboxes; the diff view leaves both undefined.
 *
 * The marker carries `annotation-exclude` because it is `select-none`: the
 * browser leaves the bullet/numeral out of every selection string, so it is
 * out of the quote an annotation stores. Without the class the highlighter
 * still PAINTS it (a selection crossing two list items wraps the second item's
 * bullet on the way), and the restore verification then compares a painted
 * "a•b" against a stored "a\nb", rejects a perfectly good restore, and
 * the annotation comes back from a reload with no highlight at all. Excluding
 * it makes the two agree by construction.
 */
interface ListMarkerProps {
  level: number;
  ordered?: boolean | undefined;
  orderedIndex?: number | null | undefined;
  // undefined = not a checkbox
  checked?: boolean | undefined;
  interactive?: boolean | undefined;
  onToggle?: (() => void) | undefined;
}

const BULLET_BY_LEVEL = ["\u2022", "\u2022", "\u2022"];

export const ListMarker: React.FC<ListMarkerProps> = ({
  level,
  ordered,
  orderedIndex,
  checked,
  interactive,
  onToggle,
}) => {
  const isCheckbox = checked !== undefined;
  const showNumeral =
    Boolean(ordered) && orderedIndex !== null && orderedIndex !== undefined;
  const bullet = BULLET_BY_LEVEL[Math.min(level, BULLET_BY_LEVEL.length - 1)];

  const handleClick =
    interactive === true && onToggle
      ? (e: React.MouseEvent) => {
          e.stopPropagation();
          onToggle();
        }
      : undefined;

  const renderIsCheckboxContent = () => {
    if (isCheckbox) {
      if (checked) {
        return (
          <svg
            className="text-success mt-[3px] h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
        );
      }
      return (
        <svg
          className={`text-muted-foreground/50 h-4 w-4 mt-[3px]${interactive === true ? " hover:text-muted-foreground transition-colors" : ""}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
        >
          <circle cx="12" cy="12" r="9" />
        </svg>
      );
    }
    if (showNumeral) {
      return null;
    }
    return <span className="text-primary/60">{bullet}</span>;
  };
  const Marker = interactive === true ? "button" : "span";
  return (
    <Marker
      type={interactive === true ? "button" : undefined}
      className={`annotation-exclude flex shrink-0 items-center self-start select-none gap-1${interactive === true ? " cursor-pointer" : ""}`}
      onClick={handleClick}
      aria-label={interactive === true ? "Toggle task" : undefined}
      role={interactive === true ? "checkbox" : undefined}
      aria-checked={interactive === true ? checked : undefined}
    >
      {showNumeral && (
        <span
          className="text-primary/60 text-right tabular-nums"
          style={{ minWidth: "1.5rem" }}
        >
          {orderedIndex}.
        </span>
      )}
      {renderIsCheckboxContent()}
    </Marker>
  );
};
