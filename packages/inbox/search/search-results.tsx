/** The search palette's list: groups of results, or why there are none yet. */

import type { MouseEvent as ReactMouseEvent } from "react";

import type { SearchModel } from "../api";
import { listOption } from "../aria";
import { Icon } from "../icons";
import { filtersSet, moreLabel, scopeWords } from "./model";
import type { SearchFilters, SearchGroupView, SearchOption } from "./model";
import { RowBody } from "./search-rows";

/** A mouse press in the list keeps focus in the input; the click still runs. */
const KEEPS_INPUT_FOCUS = {
  onMouseDown: (event: ReactMouseEvent): void => {
    event.preventDefault();
  },
};

const SearchFailed = ({ onRetry }: { onRetry: () => void }) => (
  <div className="ib-sp-empty">
    <span>Search isn&rsquo;t answering.</span>
    <span className="ib-sp-e2">
      <button type="button" data-search-retry="" onClick={onRetry}>
        Try again
      </button>
    </span>
  </div>
);

/** Nothing settled yet: skeletons (and, while the index builds, the quiet line). Never a spinner in the input. */
const SearchSkeleton = ({ indexing }: { indexing: SearchModel | null }) => (
  <>
    <div className="ib-sp-group">
      <div className="ib-sp-gh">Threads</div>
      <div className="ib-sp-skel">
        <i style={{ width: "62%" }} />
        <i />
      </div>
      <div className="ib-sp-skel">
        <i style={{ width: "48%" }} />
        <i />
      </div>
    </div>
    <div className="ib-sp-group">
      <div className="ib-sp-gh">Messages</div>
      {indexing && (
        <div className="ib-sp-indexing" data-search-indexing="">
          Indexing {indexing.threads.toLocaleString("en-US")} threads&hellip;
        </div>
      )}
      <div className="ib-sp-skel">
        <i style={{ width: "78%" }} />
        <i />
      </div>
      <div className="ib-sp-skel">
        <i style={{ width: "70%" }} />
        <i />
      </div>
      <div className="ib-sp-skel">
        <i style={{ width: "56%" }} />
        <i />
      </div>
    </div>
  </>
);

const NothingFound = ({
  q,
  filters,
  projectName,
  onClearFilters,
}: {
  q: string;
  filters: SearchFilters;
  projectName: (id: string) => string;
  onClearFilters: () => void;
}) => {
  if (!q && !filtersSet(filters)) {
    return (
      <div className="ib-sp-empty ib-sp-quiet">
        Type to search threads, messages, files and decisions.
      </div>
    );
  }
  const scope = scopeWords(filters, projectName);
  return (
    <div className="ib-sp-empty" data-search-none="">
      <span>
        {q ? (
          <>
            No matches for &ldquo;<bdi>{q}</bdi>&rdquo;
          </>
        ) : (
          "No threads match these filters"
        )}
      </span>
      {scope.length > 0 && (
        <span className="ib-sp-e2">
          Searched only{" "}
          {scope.map((s, i) => (
            <span key={s}>
              {i > 0 && ", "}
              <bdi>{s}</bdi>
            </span>
          ))}
          .{" "}
          <button type="button" data-clear-filters="" onClick={onClearFilters}>
            Search everywhere
          </button>
        </span>
      )}
    </div>
  );
};

const OptionBody = ({
  option,
  phone,
  projectName,
}: {
  option: SearchOption;
  phone: boolean;
  projectName: (id: string) => string;
}) => {
  if (option.kind === "row") {
    return (
      <RowBody
        row={option.row}
        phone={phone}
        projectName={projectName(option.row.project.id)}
      />
    );
  }
  if (option.kind === "more") {
    return (
      <>
        <Icon name="chevD" className="ib-sp-mk" />
        <span className="ib-sp-rs">
          <span className="ib-sp-p">{moreLabel(option)}</span>
        </span>
      </>
    );
  }
  return (
    <>
      <Icon name="clock" className="ib-sp-mk" />
      <span className="ib-sp-rs">
        <span className="ib-sp-p" dir="auto" title={option.q}>
          {option.q}
        </span>
      </span>
    </>
  );
};

/** What names an option in its list and in the page. */
const marksOf = (option: SearchOption) => {
  if (option.kind === "recent-q") {
    return { key: `q-${option.q}`, data: { "data-recent-search": "" } };
  }
  if (option.kind === "more") {
    return {
      key: `more-${option.group}`,
      data: { "data-show-more": option.group },
    };
  }
  const { type, id } = option.row;
  return {
    key: `${type}-${id}`,
    data: { "data-result": type, "data-result-id": id },
  };
};

/** Each group with where its options start in the whole list (the highlight counts across groups). */
const placed = (groups: readonly SearchGroupView[]) => {
  let start = 0;
  return groups.map((group) => {
    const from = start;
    start += group.options.length;
    return { group, start: from };
  });
};

export interface SearchResultsProps {
  /** For the ids of the groups' headings. */
  uid: string;
  optionId: (index: number) => string;
  /** The answer on screen; null before the first one. */
  answered: { q: string; model: SearchModel } | null;
  pending: boolean;
  failed: boolean;
  groups: readonly SearchGroupView[];
  /** The highlighted option. */
  hl: number | null;
  filters: SearchFilters;
  phone: boolean;
  projectName: (id: string) => string;
  onRetry: () => void;
  onClearFilters: () => void;
  onClearRecent: () => void;
  onHighlight: (index: number) => void;
  onActivate: (index: number, newTab: boolean) => void;
}

const ResultGroup = ({
  group,
  start,
  list,
}: {
  group: SearchGroupView;
  start: number;
  list: SearchResultsProps;
}) => {
  const { uid, optionId, hl, phone, projectName, onClearRecent } = list;
  const { onHighlight, onActivate } = list;
  const headingId = `ib-sp-g-${uid}-${group.id}`;
  return (
    <fieldset
      className="ib-sp-group"
      aria-labelledby={headingId}
      data-search-group={group.id}
    >
      <div className="ib-sp-gh" id={headingId} {...KEEPS_INPUT_FOCUS}>
        {group.heading}
        {group.total !== null && (
          <span className="ib-sp-gn">
            {group.total.toLocaleString("en-US")}
          </span>
        )}
        {group.id === "recent-searches" && (
          <button
            type="button"
            className="ib-sp-gclear"
            data-clear-recent=""
            onClick={onClearRecent}
          >
            Clear
          </button>
        )}
      </div>
      {group.options.map((option, at) => {
        const i = start + at;
        const { key, data } = marksOf(option);
        return (
          <div
            key={key}
            className={`ib-sp-row${option.kind === "more" ? " ib-sp-more" : ""}`}
            id={optionId(i)}
            {...listOption(hl === i, (event) => {
              onActivate(i, event.metaKey || event.ctrlKey);
            })}
            data-option={i}
            onPointerMove={() => {
              if (hl !== i) {
                onHighlight(i);
              }
            }}
            {...KEEPS_INPUT_FOCUS}
            {...data}
          >
            <OptionBody
              option={option}
              phone={phone}
              projectName={projectName}
            />
          </div>
        );
      })}
    </fieldset>
  );
};

export const SearchResults = (props: SearchResultsProps) => {
  const { answered, pending, failed, groups, onRetry, onClearFilters } = props;
  if (failed) {
    return <SearchFailed onRetry={onRetry} />;
  }
  if (!answered) {
    return pending ? <SearchSkeleton indexing={null} /> : null;
  }
  if (answered.model.indexing) {
    return <SearchSkeleton indexing={answered.model} />;
  }
  if (groups.every((group) => group.options.length === 0)) {
    return (
      <NothingFound
        q={answered.q}
        filters={props.filters}
        projectName={props.projectName}
        onClearFilters={onClearFilters}
      />
    );
  }
  return placed(groups).map(({ group, start }) => (
    <ResultGroup key={group.id} group={group} start={start} list={props} />
  ));
};
