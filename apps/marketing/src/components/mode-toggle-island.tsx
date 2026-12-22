import { useState, useRef, useEffect } from "react";

type Theme = "dark" | "light" | "system";

const getCookie = (key: string): string | null => {
  const match = new RegExp(`(?:^|; )${key}=(?<value>[^;]*)`, "u").exec(
    document.cookie
  );
  return match?.[1] === undefined ? null : decodeURIComponent(match[1]);
};

const setCookie = (key: string, value: string) => {
  // Set the cookie synchronously so navigation sees the selected mode.
  Object.assign(document, {
    cookie: `${key}=${encodeURIComponent(value)};path=/;max-age=31536000;SameSite=Lax`,
  });
};

const applyTheme = (theme: Theme) => {
  const root = document.documentElement;
  root.classList.remove("light");
  let effective = theme;
  if (theme === "system") {
    effective = window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  if (effective === "light") {
    root.classList.add("light");
  }
};

const ModeToggleIsland = () => {
  const [theme, setTheme] = useState<Theme>(() => {
    const mode = getCookie("plannotator-theme");
    return mode === "light" || mode === "system" ? mode : "dark";
  });
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (theme !== "system") {
      return () => {
        /* no media listener */
      };
    }
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const handler = () => {
      applyTheme("system");
    };
    mq.addEventListener("change", handler);
    return () => {
      mq.removeEventListener("change", handler);
    };
  }, [theme]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        ref.current &&
        (!(e.target instanceof Node) || !ref.current.contains(e.target))
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
    };
  }, []);

  const handleSelect = (t: Theme) => {
    setCookie("plannotator-theme", t);
    setTheme(t);
    setIsOpen(false);
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => {
          setIsOpen(!isOpen);
        }}
        className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md p-1.5 transition-colors"
        title="Toggle theme"
      >
        {/* Sun - visible in light mode */}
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
        {/* Moon - visible in dark mode */}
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
          {(["light", "dark", "system"] as const).map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => {
                handleSelect(t);
              }}
              className={`w-full px-3 py-1.5 text-left text-xs capitalize transition-colors ${
                theme === t
                  ? "text-primary bg-primary/10 font-medium"
                  : "text-popover-foreground hover:bg-muted"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
export default ModeToggleIsland;
