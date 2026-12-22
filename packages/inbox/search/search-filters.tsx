/** The search palette's filter chips (Project, Status, From) and the menu one of them opens. */

import { useEffect, useLayoutEffect, useRef } from "react";
import type { HTMLAttributes, RefObject } from "react";

import { menuList, menuRadio } from "../aria";
import { Icon } from "../icons";
import { noCleanup } from "../lifecycle";
import { FROM_OPTIONS, STATUS_OPTIONS, chipText, filtersSet } from "./model";
import type { SearchFilters } from "./model";

export type FilterKind = keyof SearchFilters;

const FILTER_KINDS: readonly FilterKind[] = ["project", "status", "from"];

const MENU_LABEL: Record<FilterKind, string> = {
  project: "Project",
  status: "Status",
  from: "From",
};

/** The open menu: whose chip, the option its keys are on, and where its chip starts. */
export interface FilterMenu {
  kind: FilterKind;
  hl: number;
  left: number;
}

interface MenuOption {
  value: string | null;
  label: string;
}

/** The chip of one filter, to put focus back on it. */
export const chipOf = (
  bar: HTMLElement | null,
  kind: FilterKind
): HTMLElement | null =>
  bar?.querySelector<HTMLElement>(`[data-chip="${kind}"]`) ?? null;

const FilterChip = ({
  kind,
  label,
  isSet,
  open,
  onOpen,
  onUnset,
}: {
  kind: FilterKind;
  label: string;
  isSet: boolean;
  open: boolean;
  onOpen: () => void;
  onUnset: () => void;
}) => (
  <span className={`ib-sp-fcell${isSet ? " ib-sp-fwrap" : ""}`}>
    <button
      type="button"
      className="ib-sp-fchip"
      data-chip={kind}
      data-set={isSet ? "" : undefined}
      aria-haspopup="menu"
      aria-expanded={open}
      title={label}
      onClick={onOpen}
    >
      <span className="ib-sp-fl" dir="auto">
        {label}
      </span>
      <Icon name="chevD" />
    </button>
    {isSet && (
      <button
        type="button"
        className="ib-sp-fx"
        data-unset={kind}
        aria-label={`Clear the ${kind} filter`}
        onClick={onUnset}
      >
        <Icon name="x" />
      </button>
    )}
  </span>
);

/** The option a key moves the menu to; null for a key that moves nothing. */
const movedTo = (key: string, at: number, count: number): number | null => {
  const moves: Record<string, number> = {
    ArrowDown: (at + 1) % count,
    ArrowUp: (at - 1 + count) % count,
    Home: 0,
    End: count - 1,
  };
  return moves[key] ?? null;
};

const ChipMenu = ({
  menu,
  options,
  value,
  phone,
  onMenu,
  onPick,
}: {
  menu: FilterMenu;
  options: readonly MenuOption[];
  value: string | null;
  phone: boolean;
  onMenu: (menu: FilterMenu | null) => void;
  onPick: (value: string | null) => void;
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const items = menuRef.current?.querySelectorAll<HTMLElement>(
      '[role="menuitemradio"]'
    );
    items?.[menu.hl]?.focus();
  }, [menu]);
  const keys: HTMLAttributes<HTMLElement> = {
    onKeyDown: (event) => {
      const next = movedTo(event.key, menu.hl, options.length);
      if (next !== null) {
        event.preventDefault();
        onMenu({ ...menu, hl: next });
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const item = options[menu.hl];
        if (item) {
          onPick(item.value);
        }
      }
    },
  };
  return (
    <div
      ref={menuRef}
      className="ib-sp-menu"
      {...menuList(MENU_LABEL[menu.kind])}
      style={phone ? undefined : { left: menu.left }}
      {...keys}
    >
      {options.map((item, i) => {
        const checked = value === item.value;
        return (
          <div
            key={item.value ?? "any"}
            className="ib-sp-mi"
            {...menuRadio(checked, () => {
              onPick(item.value);
            })}
            data-hl={menu.hl === i ? "" : undefined}
            onPointerMove={() => {
              if (menu.hl !== i) {
                onMenu({ ...menu, hl: i });
              }
            }}
          >
            <span className="ib-sp-mck">
              {checked && <Icon name="check" />}
            </span>
            <span className="ib-sp-ml" dir="auto" title={item.label}>
              {item.label}
            </span>
          </div>
        );
      })}
    </div>
  );
};

export const SearchFilterBar = ({
  barRef,
  filters,
  menu,
  projects,
  projectName,
  phone,
  onMenu,
  onFilters,
  onClear,
}: {
  barRef: RefObject<HTMLDivElement | null>;
  filters: SearchFilters;
  menu: FilterMenu | null;
  projects: readonly { id: string }[];
  projectName: (id: string) => string;
  phone: boolean;
  onMenu: (menu: FilterMenu | null) => void;
  onFilters: (filters: SearchFilters) => void;
  onClear: () => void;
}) => {
  // A click outside an open menu closes it.
  useEffect(() => {
    if (!menu) {
      return noCleanup;
    }
    const onDown = (event: PointerEvent) => {
      const { target } = event;
      if (
        target instanceof Element &&
        !target.closest(".ib-sp-menu") &&
        !target.closest("[data-chip]")
      ) {
        onMenu(null);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [menu, onMenu]);

  const optionsOf: Record<FilterKind, () => readonly MenuOption[]> = {
    project: () => [
      { value: null, label: "All projects" },
      ...projects.map((p) => ({ value: p.id, label: projectName(p.id) })),
    ],
    status: () => STATUS_OPTIONS,
    from: () => FROM_OPTIONS,
  };
  const toggle = (kind: FilterKind) => {
    if (menu?.kind === kind) {
      onMenu(null);
      return;
    }
    const at = optionsOf[kind]().findIndex((o) => o.value === filters[kind]);
    const cell = chipOf(barRef.current, kind)?.closest<HTMLElement>(
      ".ib-sp-fcell"
    );
    onMenu({ kind, hl: Math.max(0, at), left: cell?.offsetLeft ?? 10 });
  };
  /** Set one filter; focus goes back to its chip once it is drawn again. */
  const change = (kind: FilterKind, value: string | null) => {
    onFilters({ ...filters, [kind]: value });
    requestAnimationFrame(() => {
      chipOf(barRef.current, kind)?.focus();
    });
  };

  return (
    <div className="ib-sp-filters" ref={barRef}>
      {FILTER_KINDS.map((kind) => (
        <FilterChip
          key={kind}
          kind={kind}
          label={chipText(kind, filters, projectName)}
          isSet={filters[kind] !== null}
          open={menu?.kind === kind}
          onOpen={() => {
            toggle(kind);
          }}
          onUnset={() => {
            change(kind, null);
          }}
        />
      ))}
      {filtersSet(filters) && (
        <button
          type="button"
          className="ib-sp-clear"
          data-clear-filters=""
          onClick={onClear}
        >
          Clear filters
        </button>
      )}
      {menu && (
        <ChipMenu
          menu={menu}
          options={optionsOf[menu.kind]()}
          value={filters[menu.kind]}
          phone={phone}
          onMenu={onMenu}
          onPick={(value) => {
            onMenu(null);
            change(menu.kind, value);
          }}
        />
      )}
    </div>
  );
};
