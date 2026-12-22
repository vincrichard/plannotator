import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { DecisionProjectCounts, ProjectFolder } from "../api";
import { listOption, listbox } from "../aria";
import { tildePath } from "../format";
import { Icon } from "../icons";
import { noCleanup, useOnChange } from "../lifecycle";
import { hasText } from "../values";

/**
 * The Decisions page's project switch (it replaced a native <select>, which
 * showed only names): a button naming the project and its counts, opening a
 * listbox of every project with its folder and its counts, "N waiting"
 * (questions that record a decision once sent) and "N settled" (decisions
 * that hold). The order is the sidebar's (the store's project order), so a
 * project sits where the person last saw it; the counts are read beside the
 * name, not used to reorder. On a phone the list is a sheet from the bottom
 * edge, as New message's sessions and the decision card are, with a Close.
 *
 * Keys, the listbox pattern: ArrowDown / ArrowUp / Enter / Space on the
 * button open it on the current project; in the list ArrowDown / ArrowUp,
 * Home / End and type-ahead move (the same letter again cycles through the
 * projects it starts; Space joins a name being typed), Enter or Space picks,
 * Escape and Tab close and put focus back on the button (in a phone's sheet
 * Tab moves between the list and Close instead). A press outside
 * closes it and that press's click is swallowed, so it never also opens what
 * lay under the list. A route change (the browser's Back) closes it too.
 */

export interface DecisionsProjectPickerProps {
  projects: readonly ProjectFolder[];
  /** The project shown. */
  current: ProjectFolder;
  /** Every project's counts, by id; absent until the first Decisions read (or from an older Inbox). */
  counts: ReadonlyMap<string, DecisionProjectCounts> | null;
  /** The home folder, for `~/…` paths. */
  home: string | null;
  phone: boolean;
  onPick: (projectId: string) => void;
}

/** "2 waiting · 5 settled", "No decisions yet", or null while unknown. */
export const decisionCountWords = (
  counts: DecisionProjectCounts | undefined
): string | null => {
  if (!counts) {
    return null;
  }
  const parts: string[] = [];
  if (counts.waiting > 0) {
    parts.push(`${counts.waiting} waiting`);
  }
  if (counts.settled > 0) {
    parts.push(`${counts.settled} settled`);
  }
  return parts.length > 0 ? parts.join(" · ") : "No decisions yet";
};

/**
 * The phone button's one count, whole (the button has no room for both, and
 * a number is never cut): "N waiting" when anything waits, else "N settled",
 * else nothing. The button's accessible name keeps every count.
 */
export const decisionCountShort = (
  counts: DecisionProjectCounts | undefined
): string | null => {
  if (!counts) {
    return null;
  }
  if (counts.waiting > 0) {
    return `${counts.waiting} waiting`;
  }
  if (counts.settled > 0) {
    return `${counts.settled} settled`;
  }
  return null;
};

const CountChips = ({
  counts,
}: {
  counts: DecisionProjectCounts | undefined;
}) => {
  if (!counts) {
    return null;
  }
  if (counts.waiting === 0 && counts.settled === 0) {
    return <span className="ib-ppick-none">No decisions yet</span>;
  }
  return (
    <>
      {counts.waiting > 0 && (
        <span className="ib-ppick-w" data-count="waiting">
          {counts.waiting} waiting
        </span>
      )}
      {counts.settled > 0 && (
        <span className="ib-ppick-s" data-count="settled">
          {counts.settled} settled
        </span>
      )}
    </>
  );
};

const ProjectOption = ({
  id,
  project,
  path,
  counts,
  selected,
  onPick,
}: {
  id: string;
  project: ProjectFolder;
  path: string;
  counts: DecisionProjectCounts | undefined;
  selected: boolean;
  onPick: (projectId: string) => void;
}) => {
  const words = decisionCountWords(counts);
  return (
    <div
      id={id}
      {...listOption(selected, () => {
        onPick(project.id);
      })}
      aria-label={`${project.name}, ${path}${hasText(words) ? `, ${words}` : ""}`}
      tabIndex={-1}
      className="ib-ppick-o"
      title={`${project.name}\n${path}`}
      data-project-option={project.id}
      data-project-name={project.name}
    >
      <span className="ib-ppick-ck" aria-hidden="true">
        {selected && <Icon name="check" size={15} />}
      </span>
      <span className="ib-ppick-ot">
        <b dir="auto">{project.name}</b>
        <span className="ib-ppick-p">{path}</span>
      </span>
      <span className="ib-ppick-oc" aria-hidden="true">
        <CountChips counts={counts} />
      </span>
    </div>
  );
};

const TYPEAHEAD_MS = 600;

const selectedOf = (items: HTMLElement[]): HTMLElement | undefined =>
  items.find((o) => o.getAttribute("aria-selected") === "true") ?? items[0];

const focusOption = (option: HTMLElement | undefined): void => {
  option?.focus();
  option?.scrollIntoView?.({ block: "nearest" });
};

/** The keys that move through the list. */
const STEPS = new Map<
  string,
  (items: HTMLElement[], at: number) => HTMLElement | undefined
>([
  ["ArrowDown", (items, at) => items[Math.min(at + 1, items.length - 1)]],
  ["ArrowUp", (items, at) => items[Math.max(at - 1, 0)]],
  ["Home", (items) => items[0]],
  ["End", (items) => items.at(-1)],
]);

const isTypedLetter = (event: React.KeyboardEvent): boolean =>
  event.key.length === 1 &&
  event.key !== " " &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey;

export const DecisionsProjectPicker = (props: DecisionsProjectPickerProps) => {
  const { projects, current, counts, home, phone } = props;
  const [open, setOpen] = useState(false);
  const base = `ib-ppick-${useId().replaceAll(":", "")}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** The popup: the listbox on a desktop, the sheet (its head and the listbox) on a phone. */
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** Closed from the keyboard or by a pick: focus goes back to the button (not after a press elsewhere). */
  const refocus = useRef(false);
  const typed = useRef({ text: "", at: 0 });

  const options = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ??
      []),
  ];
  const close = useCallback((giveFocusBack: boolean) => {
    refocus.current = giveFocusBack;
    setOpen(false);
  }, []);

  useOnChange(open, (now) => {
    if (now) {
      typed.current = { text: "", at: 0 };
      focusOption(selectedOf(options()));
      refocus.current = true;
    } else if (refocus.current) {
      refocus.current = false;
      triggerRef.current?.focus();
    }
  });

  /** Disarms the click swallower an outside press armed (see below), if it is still armed. */
  const disarm = useRef<(() => void) | null>(null);
  useEffect(() => () => disarm.current?.(), []);

  // The route moved under the list (a pick, or the browser's Back on a phone): the list closes.
  const [shownProject, setShownProject] = useState(current.id);
  if (shownProject !== current.id) {
    setShownProject(current.id);
    setOpen(false);
  }
  useOnChange(current.id, () => {
    disarm.current?.();
  });
  useEffect(() => {
    if (!open) {
      return noCleanup;
    }
    const onPop = () => {
      close(false);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
    };
  }, [open, close]);

  // A press outside the list or its button closes it, focus left where the press put it, and
  // the click that press makes is swallowed, so it does not also open what lay under the list.
  // Only a primary press arms the swallower, only a pointer's click (detail > 0) is swallowed,
  // and it disarms on the tick after the press ends, so a press that makes no click (a right
  // click, a touch that turned into a scroll) never eats a later keyboard click.
  useEffect(() => {
    if (!open) {
      return noCleanup;
    }
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (popRef.current?.contains(target) === true ||
        triggerRef.current?.contains(target) === true);
    const onDown = (event: PointerEvent) => {
      if (inside(event.target)) {
        return;
      }
      close(false);
      if (event.button !== 0) {
        return;
      }
      disarm.current?.();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const swallow = (click: MouseEvent) => {
        if (click.detail === 0) {
          return;
        }
        off();
        if (inside(click.target)) {
          return;
        }
        click.preventDefault();
        click.stopPropagation();
      };
      // The click, when there is one, comes in the same task as pointerup: disarm on the next tick.
      const ended = () => {
        timer ??= setTimeout(off, 0);
      };
      const off = () => {
        if (timer !== null) {
          clearTimeout(timer);
        }
        document.removeEventListener("click", swallow, true);
        document.removeEventListener("pointerup", ended, true);
        document.removeEventListener("pointercancel", ended, true);
        if (disarm.current === off) {
          disarm.current = null;
        }
      };
      document.addEventListener("click", swallow, true);
      document.addEventListener("pointerup", ended, true);
      document.addEventListener("pointercancel", ended, true);
      disarm.current = off;
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open, close]);

  const pick = (projectId: string) => {
    close(true);
    if (projectId !== current.id) {
      props.onPick(projectId);
    }
  };

  const onTriggerKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
    }
  };

  /** Type-ahead: the project whose name starts with what was typed; the same letter again goes to the next one it starts. */
  const typeAhead = (
    key: string,
    items: HTMLElement[],
    at: number
  ): HTMLElement | undefined => {
    const now = Date.now();
    const text =
      (now - typed.current.at < TYPEAHEAD_MS ? typed.current.text : "") +
      key.toLowerCase();
    typed.current = { text, at: now };
    const repeated = text === text.charAt(0).repeat(text.length);
    const prefix = repeated ? text.charAt(0) : text;
    const start = repeated ? at + 1 : Math.max(at, 0);
    const names = items.map((o) => (o.dataset.projectName ?? "").toLowerCase());
    for (let i = 0; i < items.length; i += 1) {
      const j = (start + i) % items.length;
      if (names[j]?.startsWith(prefix) === true) {
        return items[j];
      }
    }
    return undefined;
  };

  /** The sheet holds two stops, the list and its Close: Tab and Shift+Tab move between them. */
  const switchStop = (items: HTMLElement[]) => {
    if (document.activeElement === closeRef.current) {
      focusOption(selectedOf(items));
    } else {
      closeRef.current?.focus();
    }
  };

  /** What a key does besides moving through the list; null leaves it to the browser. */
  const actionOf = (
    key: string,
    items: HTMLElement[],
    at: number
  ): (() => void) | null => {
    if ((key === "Enter" || key === " ") && at !== -1) {
      return () => {
        const id = items[at]?.dataset.projectOption;
        if (hasText(id)) {
          pick(id);
        }
      };
    }
    if (key === "Tab" && phone) {
      return () => {
        switchStop(items);
      };
    }
    if (key === "Escape" || key === "Tab") {
      return () => {
        close(true);
      };
    }
    return null;
  };

  const popKeys: React.HTMLAttributes<HTMLDivElement> = {
    onKeyDown: (event) => {
      const { key } = event;
      const items = options();
      const { activeElement } = document;
      const at =
        activeElement instanceof HTMLElement
          ? items.indexOf(activeElement)
          : -1;
      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      const step = STEPS.get(key);
      if (step) {
        consume();
        focusOption(step(items, at));
        return;
      }
      // A space inside a name being typed is part of the name, not a pick.
      const typing =
        typed.current.text !== "" &&
        Date.now() - typed.current.at < TYPEAHEAD_MS;
      if ((key === " " && typing) || isTypedLetter(event)) {
        const target = typeAhead(key, items, at);
        if (target || key === " ") {
          consume();
        }
        focusOption(target);
        return;
      }
      const act = actionOf(key, items, at);
      if (act) {
        consume();
        act();
      }
    },
  };

  const currentCounts = counts?.get(current.id);
  const currentWords = decisionCountWords(currentCounts);
  const buttonWords = phone ? decisionCountShort(currentCounts) : currentWords;
  const listId = `${base}-list`;

  const list = (
    <div
      className={phone ? "ib-ppick-opts" : "ib-ppick-list"}
      id={listId}
      {...listbox("Projects")}
      ref={(el) => {
        listRef.current = el;
        if (!phone) {
          popRef.current = el;
        }
      }}
      {...(phone ? {} : popKeys)}
      data-project-list=""
    >
      {projects.map((project) => (
        <ProjectOption
          key={project.id}
          id={`${base}-${project.id}`}
          project={project}
          path={tildePath(project.root, home)}
          counts={counts?.get(project.id)}
          selected={project.id === current.id}
          onPick={pick}
        />
      ))}
    </div>
  );

  return (
    <div className="ib-ppick" data-project-picker="">
      <button
        type="button"
        ref={triggerRef}
        className="ib-ppick-t"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Project: ${current.name}${hasText(currentWords) ? `, ${currentWords}` : ""}`}
        title={current.name}
        onClick={() => {
          if (open) {
            close(true);
          } else {
            setOpen(true);
          }
        }}
        onKeyDown={onTriggerKey}
        data-project-picker-trigger=""
      >
        <span className="ib-ppick-tn">{current.name}</span>
        {hasText(buttonWords) && (
          <span className="ib-ppick-tc" aria-hidden="true">
            {buttonWords}
          </span>
        )}
        <Icon name="chevD" size={14} />
      </button>
      {open && phone && (
        <>
          <div className="ib-ppick-scrim" aria-hidden="true" />
          <div
            className="ib-ppick-list ib-ppick-sheet"
            ref={popRef}
            {...popKeys}
            data-project-sheet=""
          >
            <div className="ib-ppick-h">
              <b>Project</b>
              <button
                type="button"
                ref={closeRef}
                className="ib-iconbtn ib-ppick-x"
                aria-label="Close the project list"
                onClick={() => {
                  close(true);
                }}
                data-project-sheet-close=""
              >
                <Icon name="x" size={18} />
              </button>
            </div>
            {list}
          </div>
        </>
      )}
      {open && !phone && list}
    </div>
  );
};
