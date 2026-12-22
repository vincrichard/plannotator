import { Popover } from "@base-ui/react/popover";
import {
  DIFF_STYLE_OPTIONS,
  OVERFLOW_OPTIONS,
  INDICATOR_OPTIONS,
  LINE_DIFF_OPTIONS,
  LINE_BG_INTENSITY_OPTIONS,
} from "@plannotator/ui/components/settings";
import { configStore, useConfigValue } from "@plannotator/ui/config";
import React from "react";

const CompactSegmented = <T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) => (
  <div className="bg-muted/60 flex items-center gap-px rounded-md p-px">
    {options.map((opt) => (
      <button
        type="button"
        key={opt.value}
        onClick={() => {
          onChange(opt.value);
        }}
        className={`flex-1 rounded-[5px] px-2 py-1 text-[11px] transition-colors ${
          value === opt.value
            ? "bg-background text-foreground font-medium shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        {opt.label}
      </button>
    ))}
  </div>
);

const CompactStepper = ({
  value,
  min,
  max,
  onChange,
  label,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
}) => {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div className="flex w-full items-center justify-between py-1">
      <span className="text-muted-foreground text-[11px]">{label}</span>
      <div className="bg-muted/60 flex items-center gap-px rounded-md p-px">
        <button
          type="button"
          onClick={() => {
            onChange(clamp(value - 1));
          }}
          disabled={value <= min}
          className="text-muted-foreground hover:text-foreground hover:bg-background rounded-[5px] px-1.5 py-0.5 text-[11px] disabled:opacity-40 disabled:hover:bg-transparent"
          aria-label={`Decrease ${label}`}
        >
          −
        </button>
        <span className="w-5 px-2 text-center text-[11px] tabular-nums">
          {value}
        </span>
        <button
          type="button"
          onClick={() => {
            onChange(clamp(value + 1));
          }}
          disabled={value >= max}
          className="text-muted-foreground hover:text-foreground hover:bg-background rounded-[5px] px-1.5 py-0.5 text-[11px] disabled:opacity-40 disabled:hover:bg-transparent"
          aria-label={`Increase ${label}`}
        >
          +
        </button>
      </div>
    </div>
  );
};

const CompactToggle = ({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => {
      onChange(!checked);
    }}
    className="group flex w-full items-center justify-between py-1"
  >
    <span className="text-muted-foreground group-hover:text-foreground text-[11px] transition-colors">
      {label}
    </span>
    <span
      className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
        checked ? "bg-primary" : "bg-muted-foreground/25"
      }`}
    >
      <span
        className={`inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-3.5" : "translate-x-0.5"
        }`}
      />
    </span>
  </button>
);

interface DiffOptionsPopoverProps {
  diffStyle?: "split" | "unified";
  onDiffStyleChange?: (style: "split" | "unified") => void;
  compactTouchLayout?: boolean;
}

export const DiffOptionsPopover: React.FC<DiffOptionsPopoverProps> = ({
  diffStyle: controlledDiffStyle,
  onDiffStyleChange,
  compactTouchLayout = false,
}) => {
  const storedDiffStyle = useConfigValue("diffStyle");
  const diffStyle = controlledDiffStyle ?? storedDiffStyle;
  const diffOverflow = useConfigValue("diffOverflow");
  const diffIndicators = useConfigValue("diffIndicators");
  const diffLineDiffType = useConfigValue("diffLineDiffType");
  const diffShowLineNumbers = useConfigValue("diffShowLineNumbers");
  const diffShowBackground = useConfigValue("diffShowBackground");
  const diffHideWhitespace = useConfigValue("diffHideWhitespace");
  const diffExpandUnchanged = useConfigValue("diffExpandUnchanged");
  const diffTabSize = useConfigValue("diffTabSize");
  const diffLineBgIntensity = useConfigValue("diffLineBgIntensity");

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label="Diff options"
        render={
          <button
            aria-label="Diff display options"
            type="button"
            data-pn-touch-target
            data-pn-touch-target-icon
            className="text-muted-foreground hover:text-foreground data-popup-open:bg-background data-popup-open:text-foreground flex items-center rounded-md px-2 py-1 transition-colors data-popup-open:shadow-sm"
            title="Diff display options"
          />
        }
      >
        <svg
          className="h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
          />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={6} className="z-50">
          <Popover.Popup
            data-pn-compact-diff-options={compactTouchLayout || undefined}
            className="bg-popover text-popover-foreground border-border max-h-[calc(var(--pn-viewport-height,100vh)-2rem-var(--pn-safe-top)-var(--pn-safe-bottom))] w-[min(18rem,calc(100vw-1rem))] origin-[var(--transform-origin)] overflow-y-auto rounded-lg border shadow-lg transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0"
          >
            <div className="space-y-2 p-2.5">
              <div className="space-y-1.5">
                <div>
                  <div className="text-muted-foreground/70 mb-1 text-[10px] tracking-wide uppercase">
                    Layout
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1">
                      <CompactSegmented
                        options={DIFF_STYLE_OPTIONS}
                        value={diffStyle}
                        onChange={
                          onDiffStyleChange ??
                          ((value) => {
                            configStore.set("diffStyle", value);
                          })
                        }
                      />
                    </div>
                    <div className="bg-border/50 h-5 w-px flex-shrink-0" />
                    <div className="flex-1">
                      <CompactSegmented
                        options={OVERFLOW_OPTIONS}
                        value={diffOverflow}
                        onChange={(v) => {
                          configStore.set("diffOverflow", v);
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground/70 mb-1 text-[10px] tracking-wide uppercase">
                    Indicators
                  </div>
                  <CompactSegmented
                    options={INDICATOR_OPTIONS}
                    value={diffIndicators}
                    onChange={(v) => {
                      configStore.set("diffIndicators", v);
                    }}
                  />
                </div>
                <div>
                  <div className="text-muted-foreground/70 mb-1 text-[10px] tracking-wide uppercase">
                    Inline diff
                  </div>
                  <CompactSegmented
                    options={LINE_DIFF_OPTIONS}
                    value={diffLineDiffType}
                    onChange={(v) => {
                      configStore.set("diffLineDiffType", v);
                    }}
                  />
                </div>
              </div>

              <div className="border-border/50 border-t" />

              <div>
                <CompactToggle
                  checked={diffShowLineNumbers}
                  onChange={(v) => {
                    configStore.set("diffShowLineNumbers", v);
                  }}
                  label="Line numbers"
                />
                <CompactToggle
                  checked={diffShowBackground}
                  onChange={(v) => {
                    configStore.set("diffShowBackground", v);
                  }}
                  label="Diff background"
                />
                {diffShowBackground && (
                  <div className="-mt-0.5 pr-0.5 pb-1 pl-3">
                    <CompactSegmented
                      options={LINE_BG_INTENSITY_OPTIONS}
                      value={diffLineBgIntensity}
                      onChange={(v) => {
                        configStore.set("diffLineBgIntensity", v);
                      }}
                    />
                  </div>
                )}
                <CompactToggle
                  checked={diffExpandUnchanged}
                  onChange={(v) => {
                    configStore.set("diffExpandUnchanged", v);
                  }}
                  label="Full file context"
                />
                <CompactToggle
                  checked={diffHideWhitespace}
                  onChange={(v) => {
                    configStore.set("diffHideWhitespace", v);
                  }}
                  label="Hide whitespace"
                />
                <CompactStepper
                  label="Tab size"
                  value={diffTabSize}
                  min={1}
                  max={8}
                  onChange={(v) => {
                    configStore.set("diffTabSize", v);
                  }}
                />
              </div>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};
