/**
 * SidebarTabs — Collapsed tab flags
 *
 * When the sidebar is closed, small vertical tabs protrude from the left edge.
 * Clicking a tab opens the sidebar in that mode.
 */

import React from "react";

import type { SidebarTab } from "../../hooks/use-sidebar";
import { MessagesIcon } from "../icons/messages-icon";
import { ReviewAgentsIcon } from "../review-agents-icon";

interface SidebarTabsProps {
  activeTab: SidebarTab;
  onToggleTab: (tab: SidebarTab) => void;
  hasDiff: boolean;
  showVersionsTab?: boolean;
  showFilesTab?: boolean;
  showMessagesTab?: boolean;
  showAgentTerminalTab?: boolean;
  isAgentTerminalOpen?: boolean;
  isAgentTerminalRunning?: boolean;
  onToggleAgentTerminal?: () => void;
  hasFileAnnotations?: boolean;
  hasMessageAnnotations?: boolean;
  className?: string;
}

export const SidebarTabs: React.FC<SidebarTabsProps> = ({
  onToggleTab,
  hasDiff,
  showVersionsTab,
  showFilesTab,
  showMessagesTab,
  showAgentTerminalTab,
  isAgentTerminalOpen,
  isAgentTerminalRunning,
  onToggleAgentTerminal,
  hasFileAnnotations,
  hasMessageAnnotations,
  className,
}) => (
  <div
    data-sidebar-tabs="true"
    className={`flex flex-shrink-0 flex-col gap-1 pt-3 pl-0.5 ${className ?? ""}`}
  >
    {showAgentTerminalTab === true && onToggleAgentTerminal && (
      <button
        type="button"
        onClick={onToggleAgentTerminal}
        className={`sidebar-tab-flag group border-border/50 bg-card/80 relative flex h-9 w-7 items-center justify-center rounded-r-md border border-l-0 backdrop-blur-sm transition-colors ${
          isAgentTerminalOpen === true || isAgentTerminalRunning === true
            ? "text-primary"
            : "text-muted-foreground hover:text-foreground hover:bg-card"
        }`}
        title={isAgentTerminalRunning === true ? "Agent running" : "Agent"}
        aria-pressed={isAgentTerminalOpen}
      >
        <ReviewAgentsIcon className="h-3.5 w-3.5" />
        {isAgentTerminalRunning === true && (
          <span className="bg-primary absolute top-1 right-1 h-1.5 w-1.5 rounded-full" />
        )}
      </button>
    )}

    {/* TOC tab */}
    <button
      type="button"
      onClick={() => {
        onToggleTab("toc");
      }}
      className="sidebar-tab-flag group border-border/50 bg-card/80 text-muted-foreground hover:text-foreground hover:bg-card flex h-9 w-7 items-center justify-center rounded-r-md border border-l-0 backdrop-blur-sm transition-colors"
      aria-label="Table of Contents"
      title="Table of Contents"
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
          d="M4 6h16M4 10h16M4 14h10M4 18h10"
        />
      </svg>
    </button>

    {/* Versions tab — only shown when multiple versions exist */}
    {showVersionsTab === true && (
      <button
        type="button"
        onClick={() => {
          onToggleTab("versions");
        }}
        className="sidebar-tab-flag group border-border/50 bg-card/80 text-muted-foreground hover:text-foreground hover:bg-card relative flex h-9 w-7 items-center justify-center rounded-r-md border border-l-0 backdrop-blur-sm transition-colors"
        title="Plan Versions"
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
            d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
        {/* Availability indicator dot */}
        {hasDiff && (
          <span className="bg-primary absolute top-1 right-1 h-1.5 w-1.5 rounded-full" />
        )}
      </button>
    )}

    {showMessagesTab === true && (
      <button
        type="button"
        onClick={() => {
          onToggleTab("messages");
        }}
        className="sidebar-tab-flag group border-border/50 bg-card/80 text-muted-foreground hover:text-foreground hover:bg-card relative flex h-9 w-7 items-center justify-center rounded-r-md border border-l-0 backdrop-blur-sm transition-colors"
        title="Pick a different message"
      >
        <MessagesIcon />
        {hasMessageAnnotations === true && (
          <span className="bg-primary absolute top-1 right-1 h-1.5 w-1.5 rounded-full" />
        )}
      </button>
    )}

    {/* Files tab */}
    {showFilesTab === true && (
      <button
        type="button"
        onClick={() => {
          onToggleTab("files");
        }}
        className="sidebar-tab-flag group border-border/50 bg-card/80 text-muted-foreground hover:text-foreground hover:bg-card relative flex h-9 w-7 items-center justify-center rounded-r-md border border-l-0 backdrop-blur-sm transition-colors"
        title="File Browser"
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
            d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
          />
        </svg>
        {hasFileAnnotations === true && (
          <span className="bg-primary absolute top-1 right-1 h-1.5 w-1.5 rounded-full" />
        )}
      </button>
    )}
  </div>
);
