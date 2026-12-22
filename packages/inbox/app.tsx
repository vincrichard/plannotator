/**
 * The Plannotator Inbox window (`plannotator inbox`), built to its design of
 * record (kept privately, not in this repo). A mail client for
 * what agents send: the list in the approved sections (a row is a thread),
 * the thread read as an email with Plannotator's question cards, pick then
 * Send, the project's decisions, and Settings.
 *
 * Routing is the URL hash (`#thread=msg_…`, `#project=prj_…`, `#settings`,
 * `#decisions=prj_…&decision=dec_…`), the same `#thread=` the MCP tools hand
 * agents.
 */

import { ThemeProvider } from "@plannotator/ui/components/theme-provider";
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import { useRef } from "react";

import { GuidePane } from "./components/guide-pane";
import { SearchHost } from "./components/search-host";
import { Sidebar } from "./components/sidebar";
import { inboxImageSrcResolver } from "./images";
import { SidebarShell } from "./shell/sidebar-shell";
import type { Stack } from "./stack";
import { inboxThemeSync } from "./theme";
import { hasText } from "./values";
import { Dialogs } from "./window/dialogs";
import { closeTo, INBOX, writeRoute } from "./window/route";
import { Screen } from "./window/screens";
import { useInboxWindow } from "./window/use-inbox-window";
import type { InboxWindow } from "./window/use-inbox-window";

// The Inbox has no /api/config and no browser-agent tools: settings stay in
// the page's own cookies, except the theme, which goes to config.json `theme`
// through the Inbox's settings route so plan review follows it (theme.ts).
// WebMCP is off.
// No image uploads and no skill catalog either: a comment's image would need
// an upload route the Inbox does not have, so the composer says so instead of
// posting nowhere.
configurePlannotatorUI({
  serverSync: inboxThemeSync,
  // Images in a message load from the Inbox's per-message route (#1813).
  imageSrcResolver: inboxImageSrcResolver,
  webmcp: { enabled: false, namePrefix: "plannotator." },
  // Skill references in comments read the host's skills; the Inbox has none to offer.
  skillCatalogTransport: async () => await Promise.resolve([]),
  uploadTransport: {
    upload: async () =>
      await Promise.reject(
        new Error("Images cannot be added to a comment in the Inbox.")
      ),
  },
});

/** The panes that cover what is under them (stack.ts), for the stylesheet. */
const stackWords = (stack: Stack): string | undefined => {
  const words = (["thread", "file", "decision"] as const).filter(
    (pane) => stack[pane]
  );
  return words.length > 0 ? words.join(" ") : undefined;
};

const Navigation = ({ inbox }: { inbox: InboxWindow }) => {
  const { route, sound } = inbox;
  const { settings } = inbox.settings;
  const { projects, counts, waiting } = inbox.projects;
  const { update, updated, restarting, handleUpdate, openWhatsNew } =
    inbox.updates;
  const { openSearch } = inbox.search;
  return (
    <Sidebar
      page={route.page}
      projectId={route.project}
      inboxCount={waiting}
      decisionsCount={inbox.list.latest?.decisions_waiting ?? 0}
      projects={projects}
      projectCounts={counts}
      update={update}
      restarting={restarting}
      updated={updated}
      onSearch={openSearch}
      onInbox={() => {
        writeRoute(INBOX);
      }}
      onProject={(projectId) => {
        writeRoute({ ...INBOX, project: projectId });
      }}
      onSettings={() => {
        writeRoute({ ...INBOX, page: "settings" });
      }}
      onDecisions={() => {
        writeRoute({ ...INBOX, page: "decisions" });
      }}
      onUpdate={handleUpdate}
      onWhatsNew={openWhatsNew}
      soundNeedsClick={
        settings?.sound !== undefined && sound.settings.enabled && !sound.armed
      }
      mcpCommand={settings?.mcp_command ?? null}
    />
  );
};

/** The guided review open over the window, once its thread has loaded. */
const Guide = ({ inbox }: { inbox: InboxWindow }) => {
  const { route } = inbox;
  const { thread } = inbox.open;
  const message =
    hasText(route.guide) && thread?.thread_id === route.thread
      ? thread?.messages.find((m) => m.id === route.guide && Boolean(m.guide))
      : undefined;
  return thread && message ? (
    <GuidePane
      thread={thread}
      message={message}
      onBack={() => {
        closeTo({ ...route, guide: null });
      }}
      onClose={() => {
        closeTo({ ...route, thread: null, guide: null });
      }}
    />
  ) : null;
};

const Inbox = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const inbox = useInboxWindow(rootRef);
  const { route, view, entered, stack, phone, sidebar, search } = inbox;
  const { closeSearch, openResult } = search;
  const { change } = sidebar;
  return (
    <div
      ref={rootRef}
      className="pn-inbox"
      data-view={view}
      data-enter={entered ?? undefined}
      data-stack={stackWords(stack)}
    >
      {/* A file beside the thread takes the sidebar's room (record 2.2): it closes on the same spring, and the person's choice stays as it was. */}
      <SidebarShell
        className="ib-shell"
        open={sidebar.shown && view !== "file"}
        onOpenChange={change}
        navigation={<Navigation inbox={inbox} />}
      >
        <main className="ib-main">
          <Screen inbox={inbox} />
        </main>
      </SidebarShell>
      <Dialogs inbox={inbox} />
      <SearchHost
        mounted={search.mounted}
        open={search.open}
        phone={phone}
        currentProject={route.page === "inbox" ? route.project : null}
        projects={inbox.projects.projects}
        onClose={closeSearch}
        onOpenResult={openResult}
      />
      <div className="ib-sr" aria-live="polite" data-inbox-live="">
        {inbox.said}
      </div>
      <Guide inbox={inbox} />
    </div>
  );
};

export const InboxApp = () => (
  <ThemeProvider defaultTheme="system">
    <Inbox />
  </ThemeProvider>
);
