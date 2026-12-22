/** The window's screens: the list with its thread, the Decisions page, Settings and What's new. */

import type { InboxThread } from "@plannotator/core/inbox-types";

import { ArchivedBlock } from "../components/archived";
import { DecisionsPage } from "../components/decisions";
import { EmptyState } from "../components/empty-state";
import { InboxList } from "../components/inbox-list";
import { NotificationAsk } from "../components/notification-ask";
import { SettingsPage } from "../components/settings";
import { ThreadPane } from "../components/thread";
import { AboutBlock, WhatsNewPage } from "../components/updates";
import type { Landing } from "../components/use-thread-view";
import { tildePath } from "../format";
import { shellLine } from "../harnesses";
import type { SettingsSection } from "../settings-route";
import { hasText } from "../values";
import { closeTo, INBOX, writeRoute } from "./route";
import type { Route } from "./route";
import type { InboxWindow } from "./use-inbox-window";

const settingsAt = (section: SettingsSection | null): Route => ({
  ...INBOX,
  page: "settings",
  section,
});

const About = ({ inbox }: { inbox: InboxWindow }) => {
  const { settings } = inbox.settings;
  const { details, checking, update, handleUpdate, openWhatsNew } =
    inbox.updates;
  const { checkNow, saveSwitches } = inbox.updates;
  return (
    <AboutBlock
      version={inbox.list.latest?.version ?? settings?.version ?? "dev"}
      details={details}
      switches={settings?.updates}
      checking={checking}
      error={null}
      onCheckNow={() => {
        void checkNow();
      }}
      onToggle={(change) => {
        void saveSwitches(change);
      }}
      update={update}
      onUpdate={handleUpdate}
      onWhatsNew={openWhatsNew}
      where={
        settings && {
          data: tildePath(settings.data_dir, settings.home),
          mcpUrl: settings.mcp_url,
          mcpCommand: shellLine(settings.mcp_command),
        }
      }
    />
  );
};

const SettingsScreen = ({ inbox }: { inbox: InboxWindow }) => {
  const { route, phone, context, archivedTotal, sound, notifications } = inbox;
  const { settings, error, setError, refresh } = inbox.settings;
  const { toggleTool, tailscaleBusy, toggleTailscale } = inbox.settings;
  const { agents, setAgents } = inbox.agents;
  const { deleteThread, deleteProject, leaveSettings } = inbox;
  const { unarchiveFromSettings } = inbox.actions;
  return (
    <SettingsPage
      settings={settings}
      context={context}
      error={error}
      onToggleTool={(host, next) => {
        void toggleTool(host, next);
      }}
      agents={agents}
      onAgents={setAgents}
      onToggleTailscale={(next, replaceExposed) => {
        void toggleTailscale(next, replaceExposed);
      }}
      tailscaleBusy={tailscaleBusy}
      permission={notifications.permission}
      onToggleNotifications={(next) => {
        void notifications.setEnabled(next);
      }}
      onDeleteThread={deleteThread}
      onDeleteProject={deleteProject}
      {...(settings?.sound ? { sound } : {})}
      archived={
        <ArchivedBlock
          refreshKey={inbox.list.latest?.cursor ?? null}
          onUnarchive={unarchiveFromSettings}
        />
      }
      archivedTotal={archivedTotal}
      aboutDot={inbox.updates.update !== null}
      about={<About inbox={inbox} />}
      section={route.section ?? null}
      pairing={route.pair === true}
      phone={phone}
      onSection={(section) => {
        if (section === null && phone) {
          closeTo(settingsAt(null));
        } else {
          writeRoute(settingsAt(section));
        }
      }}
      onPairing={(open) => {
        if (open) {
          writeRoute({ ...settingsAt("devices"), pair: true });
        } else {
          closeTo(settingsAt("devices"));
        }
      }}
      onBack={leaveSettings}
      onRetry={() => {
        setError(null);
        void refresh();
      }}
    />
  );
};

const DecisionsScreen = ({ inbox }: { inbox: InboxWindow }) => {
  const { route, phone, stack, decisions } = inbox;
  const { projects } = inbox.projects;
  const { retire, replace, model } = decisions;
  const project = projects.find((p) => p.id === decisions.project);
  if (!project) {
    return <div className="ib-listcol" />;
  }
  return (
    <DecisionsPage
      projects={projects}
      project={project}
      model={model?.project_id === project.id ? model : null}
      error={decisions.error}
      openId={route.decision ?? null}
      onProject={(projectId) => {
        writeRoute({ page: "decisions", project: projectId, thread: null });
      }}
      onOpen={(decisionId) => {
        (hasText(decisionId) ? writeRoute : closeTo)({
          page: "decisions",
          project: project.id,
          thread: null,
          decision: decisionId,
        });
      }}
      onOpenThread={(threadId) => {
        writeRoute({ ...INBOX, thread: threadId });
      }}
      onRetire={retire}
      onReplace={replace}
      phone={phone}
      stacked={stack.decision}
      counts={decisions.counts}
      home={inbox.settings.settings?.home ?? null}
    />
  );
};

const Ask = ({ inbox }: { inbox: InboxWindow }) => {
  const { ask, notNow, turnOn } = inbox.notifications;
  return ask && inbox.intros.quiet ? (
    <NotificationAsk
      kind={ask}
      soundOn={inbox.sound.settings.enabled}
      onTurnOn={() => {
        void turnOn();
      }}
      onNotNow={notNow}
    />
  ) : null;
};

const ListScreen = ({ inbox }: { inbox: InboxWindow }) => {
  const { route, phone, stack, list, focus } = inbox;
  const { filter, onScreen } = inbox.projects;
  const { markRead } = inbox.actions;
  const { openSearch } = inbox.search;
  const asks = inbox.notifications.ask !== null && inbox.intros.quiet;
  return (
    <InboxList
      scope={route.project}
      title={filter?.name ?? "Inbox"}
      path={filter && tildePath(filter.root, inbox.settings.settings?.home)}
      sections={onScreen ?? []}
      filtered={filter !== null}
      // A stacked thread covers the list, which keeps its own width (and scroll) under it.
      narrow={route.thread !== null && !stack.thread}
      selectedThreadId={route.thread}
      notice={list.notice}
      ask={asks ? <Ask inbox={inbox} /> : null}
      onShowNew={() => {
        focus.beforeShow();
        list.settleList("all", true);
      }}
      onOpen={(row) => {
        writeRoute({ ...INBOX, project: route.project, thread: row.thread_id });
      }}
      onMarkRead={(row) => {
        void markRead(row.thread_id, true);
      }}
      onSearch={openSearch}
      phone={phone}
    />
  );
};

/** A search result to land on: the query's words and the card, when that search is the one that opened it. */
const landingOf = ({ route, search }: InboxWindow): Landing | null => {
  if (!hasText(route.msg)) {
    return null;
  }
  const found = search.landing?.messageId === route.msg ? search.landing : null;
  return {
    messageId: route.msg,
    terms: found?.terms ?? [],
    questionKey: found?.questionKey ?? null,
  };
};

const ThreadScreen = ({
  inbox,
  thread,
}: {
  inbox: InboxWindow;
  thread: InboxThread;
}) => {
  const { route, routeRef, phone, stack, open, actions, search } = inbox;
  const { sidebar, focus, updates, intros } = inbox;
  const { thread_id: threadId } = thread;
  const { markRead, archive, patchQuestions, afterWrite, replyOpened } =
    actions;
  const look = open.look?.threadId === threadId ? open.look : null;
  const label = inbox.projects.filter?.name ?? "Inbox";
  return (
    <ThreadPane
      thread={thread}
      sent={open.listRow?.sent ?? null}
      row={open.listRow}
      onMarkRead={(read) => {
        void markRead(threadId, read);
      }}
      onArchive={(next) => {
        const rootId = thread.messages.at(0)?.id;
        if (hasText(rootId)) {
          void archive(threadId, rootId, next);
        }
      }}
      replyRequest={actions.replyFor}
      onReplyOpened={replyOpened}
      onQuestions={patchQuestions}
      onChanged={afterWrite}
      onClose={() => {
        closeTo({ ...route, thread: null, file: null });
      }}
      decisions={open.decisions}
      onOpenDecisionPage={(decision) => {
        writeRoute({
          page: "decisions",
          project: decision.project_id,
          thread: null,
          decision: decision.id,
        });
      }}
      file={route.file ?? null}
      onOpenFile={(file, options) => {
        if (file) {
          writeRoute({ ...routeRef.current, file }, options);
        } else {
          closeTo({ ...routeRef.current, file });
        }
      }}
      onOpenGuide={(messageId) => {
        writeRoute({ ...route, guide: messageId });
      }}
      landing={landingOf(inbox)}
      onLanded={search.handleLanded}
      {...(look ? { lookSeq: look.seq } : {})}
      seenThrough={look?.through ?? null}
      onSeen={(through) => {
        open.seenOnSight(threadId, through);
      }}
      covered={hasText(route.guide) || updates.dialog !== null || intros.open}
      backLabel={label}
      phone={phone}
      stacked={stack.thread}
      fileStacked={stack.file}
      onBackToList={(fileName) => {
        // The file's own close (its ×), then focus on this thread's row and one line for a screen reader.
        sidebar.holdForList();
        focus.fileClosing({ thread: threadId, name: fileName, label });
        closeTo({ ...routeRef.current, file: null });
      }}
    />
  );
};

const InboxScreen = ({ inbox }: { inbox: InboxWindow }) => {
  const { route, list, view } = inbox;
  const { thread } = inbox.open;
  if (!list.latest || !list.shown) {
    return (
      <div className="ib-listcol">
        {hasText(list.loadError) && (
          <div className="ib-error" style={{ padding: 22 }}>
            {list.loadError}
          </div>
        )}
      </div>
    );
  }
  if (list.latest.projects.length === 0) {
    return <EmptyState context={inbox.context} />;
  }
  return (
    <>
      {view !== "file" && <ListScreen inbox={inbox} />}
      {thread && thread.thread_id === route.thread && (
        <ThreadScreen inbox={inbox} thread={thread} />
      )}
    </>
  );
};

export const Screen = ({ inbox }: { inbox: InboxWindow }) => {
  const { page } = inbox.route;
  if (page === "settings") {
    return <SettingsScreen inbox={inbox} />;
  }
  if (page === "decisions") {
    return <DecisionsScreen inbox={inbox} />;
  }
  if (page === "whats-new") {
    const { model, error } = inbox.updates.whatsNew;
    return (
      <WhatsNewPage
        model={model}
        error={error}
        update={inbox.updates.update}
        onBack={() => {
          writeRoute(INBOX);
        }}
        onUpdate={inbox.updates.handleUpdate}
      />
    );
  }
  return <InboxScreen inbox={inbox} />;
};
