import React from "react";
/**
 * SidebarContainer — Shared sidebar shell
 *
 * Houses the Table of Contents, Version Browser, File Browser, and Archive Browser views.
 * Tab bar at top switches between them.
 */

import type { UseFileBrowserReturn } from "../../hooks/use-file-browser";
import type { VersionInfo, VersionEntry } from "../../hooks/use-plan-diff";
import type { SidebarTab } from "../../hooks/use-sidebar";
import type { Block, Annotation } from "../../types";
import { hasText } from "../../utils/values";
import { MessagesIcon } from "../icons/messages-icon";
import { OverlayScrollArea } from "../overlay-scroll-area";
import { ReviewAgentsIcon } from "../review-agents-icon";
import { TableOfContents } from "../table-of-contents";
import { ArchiveBrowser } from "./archive-browser";
import type { ArchivedPlan } from "./archive-browser";
import { FileBrowser } from "./file-browser";
import type { FileEditStatus } from "./file-browser";
import { MessagesBrowser } from "./messages-browser";
import type { PickerMessage } from "./messages-browser";
import { VersionBrowser } from "./version-browser";

interface SidebarContainerProps {
  /** Desktop preserves the incumbent sticky rail. Compact Plan uses the same
   * content as a safe, visible-viewport-bounded foreground surface. */
  presentation?: "desktop" | "overlay";
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  onClose: () => void;
  width: number | string;
  showAgentTerminalButton?: boolean | undefined;
  isAgentTerminalOpen?: boolean | undefined;
  isAgentTerminalRunning?: boolean | undefined;
  onToggleAgentTerminal?: (() => void) | undefined;
  // TOC props
  showContentsTab?: boolean | undefined;
  blocks: Block[];
  annotations: Annotation[];
  activeSection: string | null;
  onTocNavigate: (blockId: string) => void;
  linkedDocFilepath?: string | null | undefined;
  onLinkedDocBack?: (() => void) | undefined;
  backLabel?: string | undefined;
  // File Browser props
  showFilesTab?: boolean | undefined;
  fileAnnotationCounts?: Map<string, number> | undefined;
  highlightedFiles?: Set<string> | undefined;
  fileEditStatuses?: Map<string, FileEditStatus> | undefined;
  fileBrowser?: UseFileBrowserReturn | undefined;
  onFilesSelectFile?:
    | ((absolutePath: string, dirPath: string) => void)
    | undefined;
  onFilesFetchAll?: (() => void) | undefined;
  onFilesRetryVaultDir?: ((vaultPath: string) => void) | undefined;
  /** Compact-only file activation feedback; desktop does not pass this. */
  pendingFileLabel?: string | null | undefined;
  // Version Browser props
  showVersionsTab?: boolean | undefined;
  versionInfo: VersionInfo | null;
  versions: VersionEntry[];
  selectedBaseVersion: number | null;
  onSelectBaseVersion: (version: number) => void;
  isPlanDiffActive: boolean;
  hasPreviousVersion: boolean;
  onActivatePlanDiff: () => void;
  isLoadingVersions: boolean;
  isSelectingVersion: boolean;
  fetchingVersion: number | null;
  onFetchVersions: () => void;
  // Annotation indicators
  hasFileAnnotations?: boolean | undefined;
  // Archive Browser props
  showArchiveTab?: boolean | undefined;
  archivePlans: ArchivedPlan[];
  selectedArchiveFile: string | null;
  onArchiveSelect: (filename: string) => void;
  isLoadingArchive: boolean;
  showMessagesTab?: boolean | undefined;
  messages?: PickerMessage[] | undefined;
  selectedMessageId?: string | null | undefined;
  onSelectMessage?: ((messageId: string) => void) | undefined;
  messageAnnotationCounts?: Map<string, number> | undefined;
}

export const SidebarContainer: React.FC<SidebarContainerProps> = ({
  presentation = "desktop",
  activeTab,
  onTabChange,
  onClose,
  width,
  showAgentTerminalButton,
  isAgentTerminalOpen,
  isAgentTerminalRunning,
  onToggleAgentTerminal,
  showContentsTab = true,
  blocks,
  annotations,
  activeSection,
  onTocNavigate,
  linkedDocFilepath,
  onLinkedDocBack,
  backLabel,
  showFilesTab,
  fileAnnotationCounts,
  highlightedFiles,
  fileEditStatuses,
  fileBrowser,
  onFilesSelectFile,
  onFilesFetchAll,
  onFilesRetryVaultDir,
  pendingFileLabel,
  showVersionsTab,
  versionInfo,
  versions,
  selectedBaseVersion,
  onSelectBaseVersion,
  isPlanDiffActive,
  hasPreviousVersion,
  onActivatePlanDiff,
  isLoadingVersions,
  isSelectingVersion,
  fetchingVersion,
  onFetchVersions,
  hasFileAnnotations,
  showArchiveTab,
  archivePlans,
  selectedArchiveFile,
  onArchiveSelect,
  isLoadingArchive,
  showMessagesTab,
  messages,
  selectedMessageId,
  onSelectMessage,
  messageAnnotationCounts,
}) => {
  const compact = presentation === "overlay";
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (compact) {
      closeButtonRef.current?.focus({ preventScroll: true });
    }
  }, [compact]);

  const handleCompactKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!compact) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusable = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'
      ),
    ];
    if (focusable.length === 0) {
      return;
    }
    const [first] = focusable;
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const handleFileBrowserToggleCollapse = (dirPath: string) => {
    fileBrowser?.toggleCollapse(dirPath);
  };
  const handleFileBrowserToggleFolder = (key: string) => {
    fileBrowser?.toggleFolder(key);
  };
  const renderSidebarContents = () => (
    <OverlayScrollArea
      className={
        compact
          ? "min-h-0 flex-1 overscroll-contain [-webkit-overflow-scrolling:touch]"
          : "min-h-0 flex-1"
      }
    >
      {activeTab === "toc" && showContentsTab && (
        <TableOfContents
          blocks={blocks}
          annotations={annotations}
          activeId={activeSection}
          onNavigate={onTocNavigate}
          className=""
          linkedDocFilepath={linkedDocFilepath}
          onLinkedDocBack={onLinkedDocBack}
          backLabel={backLabel}
        />
      )}
      {activeTab === "versions" && (
        <VersionBrowser
          versionInfo={versionInfo}
          versions={versions}
          selectedBaseVersion={selectedBaseVersion}
          onSelectBaseVersion={onSelectBaseVersion}
          isPlanDiffActive={isPlanDiffActive}
          hasPreviousVersion={hasPreviousVersion}
          onActivatePlanDiff={onActivatePlanDiff}
          isLoading={isLoadingVersions}
          isSelectingVersion={isSelectingVersion}
          fetchingVersion={fetchingVersion}
          onFetchVersions={onFetchVersions}
        />
      )}
      {activeTab === "files" && showFilesTab === true && fileBrowser && (
        <FileBrowser
          dirs={fileBrowser.dirs}
          expandedFolders={fileBrowser.expandedFolders}
          onToggleFolder={handleFileBrowserToggleFolder}
          collapsedDirs={fileBrowser.collapsedDirs}
          onToggleCollapse={handleFileBrowserToggleCollapse}
          onSelectFile={
            onFilesSelectFile ??
            (() => {
              /* No action required. */
            })
          }
          activeFile={fileBrowser.activeFile}
          onFetchAll={
            onFilesFetchAll ??
            (() => {
              /* No action required. */
            })
          }
          onRetryVaultDir={onFilesRetryVaultDir}
          annotationCounts={fileAnnotationCounts}
          highlightedFiles={highlightedFiles}
          editStatuses={fileEditStatuses}
          selectionPending={compact && Boolean(pendingFileLabel)}
        />
      )}
      {activeTab === "archive" && showArchiveTab === true && (
        <ArchiveBrowser
          plans={archivePlans}
          selectedFile={selectedArchiveFile}
          onSelect={onArchiveSelect}
          isLoading={isLoadingArchive}
        />
      )}
      {activeTab === "messages" &&
        showMessagesTab === true &&
        messages &&
        onSelectMessage && (
          <MessagesBrowser
            messages={messages}
            selectedMessageId={selectedMessageId ?? null}
            onSelect={onSelectMessage}
            annotationCounts={messageAnnotationCounts}
          />
        )}
    </OverlayScrollArea>
  );
  const renderSidebarHeader = () => (
    <div
      className={
        compact
          ? "border-border/50 flex min-h-11 items-center gap-1 overflow-x-auto border-b px-2 py-1"
          : "border-border/50 flex h-10 min-w-0 flex-shrink-0 items-center gap-0.5 overflow-hidden border-b px-2"
      }
    >
      {!compact &&
        showAgentTerminalButton === true &&
        onToggleAgentTerminal && (
          <ActionButton
            active={Boolean(isAgentTerminalOpen)}
            running={Boolean(isAgentTerminalRunning)}
            onClick={onToggleAgentTerminal}
            icon={<ReviewAgentsIcon className="h-3 w-3" />}
            label="Agent"
          />
        )}
      {showContentsTab && (
        <TabButton
          active={activeTab === "toc"}
          onClick={() => {
            onTabChange("toc");
          }}
          icon={
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 6h16M4 10h16M4 14h10M4 18h10"
              />
            </svg>
          }
          label="Contents"
          touch={compact}
        />
      )}
      {showVersionsTab === true && (
        <TabButton
          active={activeTab === "versions"}
          onClick={() => {
            onTabChange("versions");
          }}
          icon={
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          }
          label="Versions"
          touch={compact}
        />
      )}
      {showMessagesTab === true && (
        <TabButton
          active={activeTab === "messages"}
          onClick={() => {
            onTabChange("messages");
          }}
          icon={<MessagesIcon className="h-3 w-3" />}
          label="Messages"
          badge={
            messageAnnotationCounts !== undefined &&
            messageAnnotationCounts.size > 0
          }
          touch={compact}
        />
      )}
      {showFilesTab === true && (
        <TabButton
          active={activeTab === "files"}
          onClick={() => {
            onTabChange("files");
          }}
          icon={
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
              />
            </svg>
          }
          label="Files"
          {...(hasFileAnnotations === undefined
            ? {}
            : { badge: hasFileAnnotations })}
          touch={compact}
        />
      )}
      {showArchiveTab === true && (
        <TabButton
          active={activeTab === "archive"}
          onClick={() => {
            onTabChange("archive");
          }}
          icon={
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4"
              />
            </svg>
          }
          label="Archive"
          touch={compact}
        />
      )}
      {/* No header close button — the sidebar collapses via the resize-handle
            hover button (see ResizeHandle onCollapse). */}
    </div>
  );
  return (
    <aside
      id={compact ? "pn-compact-plan-navigator" : undefined}
      data-pn-plan-navigator={compact ? "true" : undefined}
      // The compact navigator (Contents / Versions / Archive) is the same kind
      // of full-viewport transient surface as CompactPlanStage, so it must not
      // print over the document either. Desktop rail printing is unchanged.
      data-print-hide={compact ? true : undefined}
      role={compact ? "dialog" : undefined}
      aria-modal={compact ? true : undefined}
      aria-label={compact ? "Plan navigator" : undefined}
      onKeyDownCapture={compact ? handleCompactKeyDown : undefined}
      className={
        compact
          ? "pn-visible-viewport-stage bg-card text-foreground z-[90] flex flex-col overflow-hidden"
          : "bg-card border-border sticky top-12 hidden h-[calc(100vh-3rem)] flex-shrink-0 flex-col border-r lg:flex"
      }
      style={{ width: compact ? undefined : width }}
    >
      {compact && (
        <div className="border-border/50 flex h-[52px] flex-shrink-0 items-center justify-between border-b px-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-tight">Navigate</p>
            <p
              className="text-muted-foreground truncate text-[11px]"
              aria-live="polite"
            >
              {hasText(pendingFileLabel)
                ? `Opening ${pendingFileLabel}…`
                : "Choose what to review"}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            data-pn-touch-target="true"
            data-pn-touch-target-icon="true"
            className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/60 flex h-9 w-9 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2"
            aria-label="Close navigator"
            title="Close navigator"
          >
            <svg
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Tab bar */}
      {renderSidebarHeader()}

      {/* Content area */}
      {renderSidebarContents()}
    </aside>
  );
};

const TabButton: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: boolean;
  touch?: boolean;
}> = ({ active, onClick, icon, label, badge, touch = false }) => (
  <button
    type="button"
    onClick={onClick}
    data-pn-touch-target={touch ? "true" : undefined}
    className={`relative flex min-w-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors shrink-0${touch ? " h-9" : ""} ${
      active
        ? "bg-primary/10 text-primary"
        : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
    }`}
  >
    {icon}
    {label}
    {badge === true && (
      <span className="bg-primary absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full" />
    )}
  </button>
);

const ActionButton: React.FC<{
  active: boolean;
  running?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}> = ({ active, running, onClick, icon, label }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    title={running === true ? "Agent running" : label}
    className={`relative flex min-w-0 shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
      active || running === true
        ? "bg-primary/10 text-primary"
        : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
    }`}
  >
    {icon}
    {label}
    {running === true && (
      <span className="bg-primary absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full" />
    )}
  </button>
);
