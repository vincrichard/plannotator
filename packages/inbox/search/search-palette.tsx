/**
 * Inbox search's palette (the approved "inbox-search" design, SPEC section 3,
 * after Workspaces' ui/command.tsx and search/GlobalSearchPalette.tsx).
 * Loaded lazily (components/search-host.tsx), mounted on the first open and
 * kept mounted after, so it never rides the window's first paint.
 *
 * A native modal <dialog> (focus trap, Escape, click outside, focus back to
 * what opened it), pinned to the upper part of the window, a full-screen
 * sheet on a phone. The input is a combobox over one listbox of groups; the
 * keyboard model is the open palette's own (no window shortcut): ↓ ↑ move a
 * highlight that wraps, Enter opens (never during IME composition), ⌘Enter
 * or Ctrl+Enter opens in a new tab, Escape closes a chip's menu, then the
 * palette. The highlight snaps to the first row when the rows change, never
 * while arrowing, and `pointermove` (not enter) moves it. Queries debounce
 * 120 ms, one request in flight, stale answers dropped; the last results stay
 * dimmed while the next are on their way.
 */

import type {
  InboxSearchGroupId,
  InboxSearchRow,
} from "@plannotator/core/inbox-search";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DialogHTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { saveRecentSearch, searchInbox } from "../api";
import type { SearchModel } from "../api";
import { listbox } from "../aria";
import { Icon } from "../icons";
import {
  noCleanup,
  useOnChange,
  useOnLayoutChange,
  useOnPairChange,
} from "../lifecycle";
import { hasText, noop } from "../values";
import {
  NO_FILTERS,
  SEARCH_PAGE,
  countWords,
  filtersSet,
  resultTarget,
  searchGroups,
} from "./model";
import type { SearchFilters, SearchGroupView, SearchOption } from "./model";
import { SearchFilterBar, chipOf } from "./search-filters";
import type { FilterMenu } from "./search-filters";
import { SearchResults } from "./search-results";

/** How long typing settles before a query goes out. */
export const SEARCH_DEBOUNCE_MS = 120;
/** How soon an answer that says the index is still building is asked again. */
export const SEARCH_INDEXING_RETRY_MS = 350;

export interface SearchLanding {
  messageId: string;
  terms: string[];
  questionKey: string | null;
}

export interface SearchPaletteProps {
  open: boolean;
  /** The window's phone layout: a full-screen sheet with Cancel. */
  phone: boolean;
  /** The project open in the list: a tie boost, and the Project chip's starting value (the person can clear it). */
  currentProject: string | null;
  /** The projects for the Project chip, with their names as the person reads them. */
  projects: readonly { id: string; name: string; root: string }[];
  /** `opened`: a result opened here (focus goes to it); `dismissed`: focus goes back to what opened the palette. */
  onClose: (reason: "dismissed" | "opened") => void;
  /** Open a result in this tab: the window writes the hash (a new history entry) and lands on the message. */
  onOpenResult: (hash: string, land: SearchLanding | null) => void;
}

interface Answered {
  /** The query and filters this answer is for. */
  key: string;
  q: string;
  model: SearchModel;
}

const FOCUSABLE =
  'input:not([disabled]), button:not([disabled]):not([tabindex="-1"])';

/** Project names as the person reads them: a second project with the same name gets its parent folder ("api · work"). */
export const projectNames = (
  projects: readonly { id: string; name: string; root: string }[]
): Map<string, string> => {
  const counts = new Map<string, number>();
  for (const p of projects) {
    counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const p of projects) {
    const parts = p.root.split(/[\\/]+/u).filter(Boolean);
    const parent = parts.at(-2);
    out.set(
      p.id,
      (counts.get(p.name) ?? 0) > 1 && hasText(parent)
        ? `${p.name} · ${parent}`
        : p.name
    );
  }
  return out;
};

/** A click on the backdrop lands on the dialog itself, outside its box. */
const isOutside = (
  at: { clientX: number; clientY: number },
  box: DOMRect
): boolean =>
  at.clientX < box.left ||
  at.clientX > box.right ||
  at.clientY < box.top ||
  at.clientY > box.bottom;

export default function SearchPalette(props: SearchPaletteProps) {
  const { open, phone, currentProject, projects, onClose, onOpenResult } =
    props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** An IME composition is under way in the input (its Escape is not the palette's). */
  const composing = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const uid = useId().replaceAll(/[^A-Za-z0-9_-]/gu, "");
  const listId = `ib-sp-list-${uid}`;
  const optionId = useCallback((i: number) => `ib-sp-o-${uid}-${i}`, [uid]);

  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const [answered, setAnswered] = useState<Answered | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState<
    Partial<Record<InboxSearchGroupId, InboxSearchRow[]>>
  >({});
  const [hl, setHl] = useState<number | null>(null);
  const [menu, setMenu] = useState<FilterMenu | null>(null);
  const [live, setLive] = useState("");
  const [fades, setFades] = useState({ top: false, bottom: false });

  const names = useMemo(() => projectNames(projects), [projects]);
  const projectName = useCallback((id: string) => names.get(id) ?? id, [names]);

  // ── the dialog ──
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute("open", "");
        }
      } else {
        dialog.setAttribute("open", "");
      }
      inputRef.current?.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
  }, [open]);

  // Every open starts from an empty query, with the Project chip on the project open in the list.
  const startFilters: SearchFilters = {
    ...NO_FILTERS,
    project: currentProject,
  };
  useOnLayoutChange(open, (now) => {
    if (!now) {
      return;
    }
    setQ("");
    setFilters(startFilters);
    setExpanded({});
    setMenu(null);
    setError(false);
    setHl(null);
    setAnswered(null);
    setLive("");
  });

  // ── requests ──
  const requestSeq = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Enter pressed while a newer query was on its way: open its first row once it lands. */
  const openWhenSettled = useRef(false);

  const clearTimers = useCallback(() => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
    }
    debounceTimer.current = null;
    retryTimer.current = null;
  }, []);

  /** The index is still building: the same question again in a moment. */
  const askAgain =
    useRef<(query: string, nextFilters: SearchFilters) => void>(noop);
  const landed = (
    query: string,
    nextFilters: SearchFilters,
    model: SearchModel
  ) => {
    const answer = {
      key: JSON.stringify([query.trim(), nextFilters]),
      q: query.trim(),
      model,
    };
    if (model.indexing) {
      // Skeletons and the indexing line until the index is built.
      setAnswered(answer);
      retryTimer.current = setTimeout(() => {
        askAgain.current(query, nextFilters);
      }, SEARCH_INDEXING_RETRY_MS);
      return;
    }
    setPending(false);
    setExpanded({});
    setAnswered(answer);
    setLive(countWords(model, query, filtersSet(nextFilters)));
  };
  const ask = async (query: string, nextFilters: SearchFilters) => {
    clearTimers();
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    requestSeq.current += 1;
    const seq = requestSeq.current;
    setPending(true);
    setError(false);
    try {
      const model = await searchInbox(
        { q: query, ...nextFilters, current: currentProject },
        controller.signal
      );
      if (seq === requestSeq.current) {
        landed(query, nextFilters, model);
      }
    } catch (error_) {
      if (
        seq !== requestSeq.current ||
        (error_ instanceof DOMException && error_.name === "AbortError")
      ) {
        return;
      }
      setPending(false);
      setError(true);
      setLive("Search is not answering.");
      openWhenSettled.current = false;
    }
  };
  const run = (query: string, nextFilters: SearchFilters) => {
    void ask(query, nextFilters);
  };
  useLayoutEffect(() => {
    askAgain.current = run;
  });

  // The first answer of an open: at once.
  useOnChange(open, (now) => {
    if (now) {
      run("", startFilters);
    }
  });
  useEffect(
    () =>
      open
        ? () => {
            clearTimers();
            inflight.current?.abort();
            requestSeq.current += 1;
          }
        : noCleanup,
    [open, clearTimers]
  );

  const onInput = (value: string) => {
    setQ(value);
    setPending(true);
    clearTimers();
    debounceTimer.current = setTimeout(() => {
      run(value, filters);
    }, SEARCH_DEBOUNCE_MS);
  };

  const changeFilters = (next: SearchFilters) => {
    setFilters(next);
    run(q, next);
  };
  /** "Clear filters" and "Search everywhere": every chip back to its start, focus back in the input. */
  const clearFilters = () => {
    changeFilters(NO_FILTERS);
    inputRef.current?.focus();
  };

  // ── options ──
  const groups: SearchGroupView[] = useMemo(
    () =>
      answered && !answered.model.indexing
        ? searchGroups(answered.model, expanded)
        : [],
    [answered, expanded]
  );
  const options = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  // The highlight snaps to the first row when the rows change (a new answer), never while arrowing; expanding a group keeps the row.
  useOnLayoutChange(answered?.key ?? "", () => {
    setHl(options.length > 0 ? 0 : null);
  });

  useLayoutEffect(() => {
    if (hl === null) {
      return;
    }
    document
      .querySelector(`#${optionId(hl)}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [hl, optionId]);

  // The list's top and bottom fades: only where it overflows, re-measured after every render and on resize.
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    const top = list.scrollTop > 1;
    const bottom = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
    setFades((f) =>
      f.top === top && f.bottom === bottom ? f : { top, bottom }
    );
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  const expand = async (
    option: Extract<SearchOption, { kind: "more" }>,
    index: number
  ) => {
    if (!answered) {
      return;
    }
    // Focus stays in the input, so the arrows go on from the expanded group.
    inputRef.current?.focus();
    const already = expanded[option.group] ?? null;
    const offset = already ? already.length : 0;
    try {
      const model = await searchInbox({
        q: answered.q,
        ...filters,
        current: currentProject,
        group: option.group,
        offset,
        limit: SEARCH_PAGE,
      });
      const more = model.groups?.[option.group] ?? [];
      setExpanded((current) => ({
        ...current,
        [option.group]: [...(already ?? []), ...more],
      }));
      setHl(index);
    } catch {
      setError(true);
    }
  };

  const close = (reason: "dismissed" | "opened") => {
    setMenu(null);
    clearTimers();
    inflight.current?.abort();
    onClose(reason);
  };

  const activate = (index: number, newTab: boolean) => {
    const option = options[index];
    if (!option || !answered) {
      return;
    }
    if (option.kind === "more") {
      void expand(option, index);
      return;
    }
    if (option.kind === "recent-q") {
      setQ(option.q);
      run(option.q, filters);
      inputRef.current?.focus();
      return;
    }
    const target = resultTarget(option.row, answered.model.terms ?? []);
    if (newTab) {
      // A new tab opens the same place; this palette stays open (as Workspaces').
      window.open(
        `${window.location.pathname}${window.location.search}${target.hash}`,
        "_blank",
        "noopener"
      );
      return;
    }
    // Recent searches: written only when a result is opened, and only for words.
    if (answered.q && (answered.model.terms ?? []).length > 0) {
      void saveRecentSearch({ q: answered.q }).catch(noop);
    }
    close("opened");
    onOpenResult(target.hash, target.land);
  };

  useOnPairChange(pending, answered, () => {
    if (
      !openWhenSettled.current ||
      pending ||
      !answered ||
      answered.model.indexing
    ) {
      return;
    }
    openWhenSettled.current = false;
    if (options.length > 0) {
      // It reads the settled answer.
      activate(0, false);
    }
  });

  const clearRecent = async () => {
    try {
      await saveRecentSearch({ clear: true });
    } catch {
      return;
    }
    setAnswered((current) =>
      current
        ? { ...current, model: { ...current.model, recent_searches: [] } }
        : current
    );
    inputRef.current?.focus();
  };

  // ── keys ──
  const onInputKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // While an IME composes, its keys are its own (candidate lists use the arrows, Escape cancels the composition).
    if (event.nativeEvent.isComposing || composing.current) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) {
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      const last = options.length - 1;
      setHl((current) => {
        if (current === null) {
          return step === 1 ? 0 : last;
        }
        return (current + step + options.length) % options.length;
      });
      return;
    }
    if (event.key === "Enter") {
      // (An IME's Enter, which commits text, returned above: it never opens a result.)
      event.preventDefault();
      const newTab = event.metaKey || event.ctrlKey;
      if (debounceTimer.current || pending) {
        // A newer query is still settling: open its first row once it lands.
        if (debounceTimer.current) {
          run(q, filters);
        }
        if (!newTab) {
          openWhenSettled.current = true;
        }
        return;
      }
      if (hl !== null) {
        activate(hl, newTab);
      }
    }
  };

  /** Escape closes a chip's menu first, then the palette. */
  const onEscape = () => {
    if (menu) {
      setMenu(null);
      chipOf(filtersRef.current, menu.kind)?.focus();
    } else {
      close("dismissed");
    }
  };
  /** Tab walks the palette's own controls, and closes an open menu. */
  const moveFocus = (step: 1 | -1): boolean => {
    setMenu(null);
    const items = [
      ...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
    ].filter((el) => el.getClientRects().length > 0);
    if (items.length === 0) {
      return false;
    }
    const { activeElement } = document;
    const at =
      activeElement instanceof HTMLElement ? items.indexOf(activeElement) : -1;
    items[(at + step + items.length) % items.length]?.focus();
    return true;
  };

  /** The dialog's own events: its keys, Escape with focus nowhere in particular, and a click on its backdrop. */
  const dialogEvents: DialogHTMLAttributes<HTMLDialogElement> = {
    onKeyDown: (event) => {
      // The open palette's keys are its own: nothing reaches the window's shortcuts behind it.
      event.stopPropagation();
      if (event.key === "Escape") {
        if (event.nativeEvent.isComposing || composing.current) {
          return;
        }
        event.preventDefault();
        onEscape();
      } else if (event.key === "Tab" && moveFocus(event.shiftKey ? -1 : 1)) {
        event.preventDefault();
      }
    },
    onCancel: (event) => {
      // Escape on a control is handled above (a menu first); this is Escape with focus nowhere in particular.
      event.preventDefault();
      // An Escape that cancelled an IME composition closes nothing.
      if (composing.current) {
        return;
      }
      if (menu) {
        setMenu(null);
      } else {
        close("dismissed");
      }
    },
    onClick: (event) => {
      const dialog = dialogRef.current;
      if (
        dialog &&
        event.target === dialog &&
        isOutside(event, dialog.getBoundingClientRect())
      ) {
        close("dismissed");
      }
    },
  };

  const indexing = answered?.model.indexing === true;
  return (
    <dialog
      ref={dialogRef}
      className="ib-sp"

      aria-modal="true"
      aria-label="Search the Inbox"
      data-search-palette=""
      data-phone={phone ? "" : undefined}
      {...dialogEvents}
    >
      <div className="ib-sp-inrow">
        <Icon name="search" />
        <input
          ref={inputRef}
          className="ib-sp-input"
          type="text"
          role="combobox"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={
            hl !== null && options[hl] ? optionId(hl) : undefined
          }
          placeholder="Search threads, messages, files and decisions"
          aria-label="Search threads, messages, files and decisions"
          dir="auto"
          maxLength={400}
          value={q}
          onChange={(event) => {
            onInput(event.target.value);
          }}
          onKeyDown={onInputKey}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            // After the key that ended it (an Escape's cancel event comes first).
            setTimeout(() => {
              composing.current = false;
            }, 0);
          }}
        />
        <button
          type="button"
          className="ib-sp-cancel"
          data-search-cancel=""
          onClick={() => {
            close("dismissed");
          }}
        >
          Cancel
        </button>
      </div>
      <SearchFilterBar
        barRef={filtersRef}
        filters={filters}
        menu={menu}
        projects={projects}
        projectName={projectName}
        phone={phone}
        onMenu={setMenu}
        onFilters={changeFilters}
        onClear={clearFilters}
      />
      <div className="ib-sp-frame">
        <div
          className="ib-sp-fade ib-sp-top"
          data-on={fades.top ? "" : undefined}
        />
        <div
          ref={listRef}
          id={listId}
          className="ib-sp-list"
          {...listbox("Search results")}
          data-dim={pending && answered && !indexing ? "" : undefined}
          onScroll={measure}
        >
          <SearchResults
            uid={uid}
            optionId={optionId}
            answered={answered}
            pending={pending}
            failed={error}
            groups={groups}
            hl={hl}
            filters={filters}
            phone={phone}
            projectName={projectName}
            onRetry={() => {
              run(q, filters);
            }}
            onClearFilters={clearFilters}
            onClearRecent={() => {
              void clearRecent();
            }}
            onHighlight={setHl}
            onActivate={activate}
          />
        </div>
        <div
          className="ib-sp-fade ib-sp-bot"
          data-on={fades.bottom ? "" : undefined}
        />
      </div>
      <output className="ib-sr" aria-live="polite" data-search-live="">
        {live}
      </output>
    </dialog>
  );
}
