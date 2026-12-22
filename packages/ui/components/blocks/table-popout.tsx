import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  createTable,
} from "@tanstack/react-table";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import React, { useMemo, useState } from "react";

import type { Block } from "../../types";
import { copyTextToClipboard } from "../../utils/clipboard";
import { InlineMarkdown } from "../inline-markdown";
import { PopoutDialog } from "../popout-dialog";
import {
  parseTableContent,
  buildCsvFromRows,
  buildMarkdownTable,
} from "./table-block";

interface TablePopoutProps {
  block: Block;
  open: boolean;
  onClose: () => void;
  /** Portal target — pass Viewer's annotation containerRef so annotation
   *  hooks can walk into the popout's text nodes. Null falls back to body. */
  container?: HTMLElement | null | undefined;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
}

type Row = Record<string, string>;

const TablePopoutImpl: React.FC<TablePopoutProps> = ({
  block,
  open,
  onClose,
  container,
  onOpenLinkedDoc,
  onOpenCodeFile,
  onNavigateAnchor,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
}) => {
  const { headers, rows } = useMemo(
    () => parseTableContent(block.content),
    [block.content]
  );

  const columnIds = useMemo(() => {
    const seen = new Map<string, number>();
    return headers.map((h, i) => {
      const base = h.trim() || `col-${i}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return n === 1 ? base : `${base}-${n}`;
    });
  }, [headers]);

  const data = useMemo<Row[]>(
    () =>
      rows.map((row) => {
        const obj: Row = {};
        for (const [i, id] of columnIds.entries()) {
          obj[id] = row[i] ?? "";
        }
        return obj;
      }),
    [rows, columnIds]
  );

  const columns = useMemo<ColumnDef<Row, string>[]>(() => {
    const helper = createColumnHelper<Row>();
    return columnIds.map((id, i) =>
      helper.accessor((row) => row[id] ?? "", {
        id,
        header: headers[i] ?? "",
      })
    );
  }, [columnIds, headers]);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedCsv, setCopiedCsv] = useState(false);

  const getVisibleRowsData = (): string[][] =>
    table
      .getRowModel()
      .rows.map((row) => columnIds.map((id) => row.getValue<string>(id) ?? ""));

  const handleCopyMarkdown = async () => {
    if (
      await copyTextToClipboard(
        buildMarkdownTable(headers, getVisibleRowsData())
      )
    ) {
      setCopiedMd(true);
      setTimeout(() => {
        setCopiedMd(false);
      }, 1500);
    } else {
      console.error("Failed to copy");
    }
  };

  const handleCopyCsv = async () => {
    if (
      await copyTextToClipboard(buildCsvFromRows(headers, getVisibleRowsData()))
    ) {
      setCopiedCsv(true);
      setTimeout(() => {
        setCopiedCsv(false);
      }, 1500);
    } else {
      console.error("Failed to copy");
    }
  };

  const makeTable = () => {
    const instance = createTable<Row>({
      data,
      columns,
      state: {},
      renderFallbackValue: null,
      onStateChange: () => {
        /* sorting and filtering are controlled below */
      },

      onSortingChange: setSorting,
      onGlobalFilterChange: setGlobalFilter,
      getCoreRowModel: getCoreRowModel(),
      getSortedRowModel: getSortedRowModel(),
      getFilteredRowModel: getFilteredRowModel(),
      globalFilterFn: "includesString",
    });
    instance.setOptions((prev) => ({
      ...prev,
      state: { ...instance.initialState, sorting, globalFilter },
    }));
    return instance;
  };
  const table = makeTable();

  const visibleRows = table.getRowModel().rows;
  const totalRows = data.length;

  const getCopiedCsvTitle = () => {
    if (copiedCsv) {
      return "Copied as CSV!";
    }
    if (visibleRows.length === totalRows) {
      return "Copy as CSV";
    }
    return `Copy ${visibleRows.length} row${visibleRows.length === 1 ? "" : "s"} as CSV`;
  };
  const getCopiedMdTitle = () => {
    if (copiedMd) {
      return "Copied!";
    }
    if (visibleRows.length === totalRows) {
      return "Copy as markdown";
    }
    return `Copy ${visibleRows.length} row${visibleRows.length === 1 ? "" : "s"} as markdown`;
  };
  return (
    <PopoutDialog
      open={open}
      onClose={onClose}
      title="Table"
      container={container}
      dataAttributes={{ "data-block-id": block.id }}
    >
      <div className="flex items-center gap-3 px-5 pt-4 pr-12 pb-3">
        <div className="relative max-w-sm flex-1">
          <svg
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21 21l-4.35-4.35M10 18a8 8 0 100-16 8 8 0 000 16z"
            />
          </svg>
          <input
            type="text"
            value={globalFilter}
            onChange={(e) => {
              setGlobalFilter(e.target.value);
            }}
            placeholder="Filter rows…"
            className="bg-muted/40 border-border/60 focus:ring-primary/50 focus:border-primary/50 w-full rounded-md border py-1.5 pr-3 pl-8 text-sm focus:ring-1 focus:outline-none"
          />
        </div>
        <span className="text-muted-foreground text-xs tabular-nums">
          {visibleRows.length === totalRows
            ? `${totalRows} row${totalRows === 1 ? "" : "s"}`
            : `${visibleRows.length} of ${totalRows}`}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void handleCopyMarkdown();
            }}
            title={getCopiedMdTitle()}
            className={`rounded-md p-1.5 transition-colors ${
              copiedMd
                ? "text-success"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {copiedMd ? (
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M5 13l4 4L19 7"
                />
              </svg>
            ) : (
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              void handleCopyCsv();
            }}
            title={getCopiedCsvTitle()}
            className={`rounded-md px-2 py-1 text-[10px] leading-none font-bold tracking-tight uppercase transition-colors ${
              copiedCsv ? "text-success" : "text-primary hover:bg-primary/10"
            }`}
          >
            {copiedCsv ? "✓" : "CSV"}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto px-5 pb-5">
        <table className="min-w-full border-collapse text-sm">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="border-border border-b">
                {headerGroup.headers.map((header) => {
                  const sort = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      onClick={header.column.getToggleSortingHandler()}
                      className="text-foreground/90 bg-muted/30 hover:bg-muted/50 sticky top-0 z-10 cursor-pointer px-3 py-2 text-left font-semibold transition-colors select-none"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext()
                        )}
                        <SortIndicator dir={sort} />
                      </span>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columnIds.length}
                  className="text-muted-foreground px-3 py-8 text-center text-sm"
                >
                  No rows match the filter.
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => (
                <tr
                  key={row.id}
                  className="border-border/50 hover:bg-muted/20 border-b"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="text-foreground/80 px-3 py-2">
                      <InlineMarkdown
                        imageBaseDir={imageBaseDir}
                        onImageClick={onImageClick}
                        text={cell.getValue<string>()}
                        onOpenLinkedDoc={onOpenLinkedDoc}
                        onOpenCodeFile={onOpenCodeFile}
                        onNavigateAnchor={onNavigateAnchor}
                        githubRepo={githubRepo}
                        repoHost={repoHost}
                      />
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </PopoutDialog>
  );
};

// Memoize on meaningful props (block identity, content, open, container).
// Upstream Viewer re-renders (annotation toolbar opening, selection change,
// hover state shuffling) keep firing while the popout is mounted. Without
// this memo, TanStack's flexRender re-evaluates every cell on every parent
// re-render, which conflicts with web-highlighter's DOM mutations (the
// library inserts <mark> tags into the live DOM) and React's reconciler
// throws NotFoundError trying to remove nodes it doesn't own.
export const TablePopout = React.memo(
  TablePopoutImpl,
  (prev, next) =>
    prev.block.id === next.block.id &&
    prev.block.content === next.block.content &&
    prev.open === next.open &&
    prev.container === next.container &&
    prev.imageBaseDir === next.imageBaseDir &&
    prev.githubRepo === next.githubRepo &&
    prev.repoHost === next.repoHost
);

const SortIndicator: React.FC<{ dir: false | "asc" | "desc" }> = ({ dir }) => {
  const activeUp = dir === "asc";
  const activeDown = dir === "desc";
  return (
    <span className="inline-flex flex-col text-[9px] leading-none">
      <span
        className={activeUp ? "text-foreground" : "text-muted-foreground/40"}
      >
        ▲
      </span>
      <span
        className={activeDown ? "text-foreground" : "text-muted-foreground/40"}
      >
        ▼
      </span>
    </span>
  );
};
