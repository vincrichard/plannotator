import React, { useState, useRef, useEffect } from "react";

import { asInstance } from "../utils/values";
import { THEME_MODES } from "./theme-modes";
import { useTheme } from "./theme-provider";

export const ModeToggle = () => {
  const { theme, setTheme } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: PointerEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(asInstance(event.target, Node))
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleClickOutside);
    return () => {
      document.removeEventListener("pointerdown", handleClickOutside);
    };
  }, []);

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => {
          setIsOpen(!isOpen);
        }}
        className="text-muted-foreground hover:text-foreground hover:bg-muted relative rounded-md p-1.5 transition-colors pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']"
        title="Toggle theme"
        aria-label="Toggle theme"
      >
        {/* Sun */}
        <svg
          className="light:block hidden h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
        {/* Moon */}
        <svg
          className="light:hidden h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      </button>

      {isOpen && (
        <div className="border-border bg-popover absolute right-0 z-50 mt-1 w-32 overflow-hidden rounded-lg border py-1 shadow-xl">
          {THEME_MODES.map(({ id, label }) => (
            <button
              type="button"
              key={id}
              onClick={() => {
                setTheme(id);
                setIsOpen(false);
              }}
              className={`w-full px-3 py-1.5 text-left text-xs transition-colors ${
                theme === id
                  ? "text-primary bg-primary/10 font-medium"
                  : "text-popover-foreground hover:bg-muted"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
