/**
 * The Inbox's update control (design of record:
 * .product/approved/plannotator-updates/, Workspaces' rules): one full-width
 * filled button above Settings, no motion, never a percentage, never the
 * error colour; the update dialog with Update now in the first step; the
 * restart and failure dialogs; the What's new page; Settings → About.
 */

import type { InboxHealth } from "@plannotator/core/inbox-types";
import { Viewer } from "@plannotator/ui/components/viewer";
import { parseMarkdownToBlocks } from "@plannotator/ui/utils/parser";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import type { ReactNode } from "react";

import type { UpdateDetails, UpdateSwitches, WhatsNewModel } from "../api";
import {
  clockTime,
  dayWords,
  formatCount,
  tildePath,
  whenTime,
} from "../format";
import { Icon } from "../icons";
import { noCleanup, useListenerIn } from "../lifecycle";
import { SidebarTrigger } from "../shell/sidebar";
import { hasText, noop } from "../values";
import { CopyButton } from "./connect-picker";

type Update = NonNullable<InboxHealth["update"]>;

const NO_ANNOTATIONS: never[] = [];

/** a > b for X.Y.Z versions (anything else: false). */
const newerThan = (a: string, b: string): boolean => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  if (
    pa.length !== 3 ||
    pb.length !== 3 ||
    [...pa, ...pb].some((n) => !Number.isInteger(n))
  ) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av !== bv) {
      return av > bv;
    }
  }
  return false;
};

/** "Oct 9", from an ISO date. */
const releasedOn = (iso: string | null | undefined): string | null => {
  if (!hasText(iso)) {
    return null;
  }
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
      }).format(date);
};

// ───────────────────────────── The sidebar button ─────────────────────────────

export interface UpdateButtonProps {
  update: InboxHealth["update"];
  /** Set by the page after Restart (or Update now's restart): "Restarting…". */
  restarting: boolean;
  /** This run started on a newer version: the quiet "What's new in X" link instead of a button. */
  updated: string | null;
  onPress: () => void;
  onWhatsNew: (version: string) => void;
}

const LABEL: Record<Update["state"], string> = {
  available: "Update",
  ready: "Update",
  updating: "Updating…",
  failed: "Update failed",
};

const TIPS: Record<Update["state"], (version: string) => string> = {
  available: (version) => `Plannotator ${version} is available`,
  ready: (version) => `Plannotator ${version} is ready`,
  updating: (version) => `Installing Plannotator ${version}`,
  failed: (version) => `Plannotator ${version} didn't install`,
};

const tipFor = (update: Update, restarting: boolean): string =>
  restarting
    ? `Restarting into ${update.version}`
    : TIPS[update.state](update.version);

/**
 * Up to date: nothing. Available and Ready: the filled Update. Updating and
 * Restarting: the same button, disabled, with a small spinner. Failed: a
 * neutral outline button. Updated: no button, a quiet link for this run.
 */
export const UpdateButton = ({
  update,
  restarting,
  updated,
  onPress,
  onWhatsNew,
}: UpdateButtonProps) => {
  if (!update) {
    return hasText(updated) ? (
      <button
        type="button"
        className="ib-nav ib-quiet"
        data-whats-new-link={updated}
        onClick={() => {
          onWhatsNew(updated);
        }}
      >
        <Icon name="book" />
        What&apos;s new in {updated}
      </button>
    ) : null;
  }
  const busy = restarting || update.state === "updating";
  const label = restarting ? "Restarting…" : LABEL[update.state];
  const tip = tipFor(update, restarting);
  const action = busy ? label : `Update to Plannotator ${update.version}`;
  const aria =
    update.state === "failed"
      ? `Update failed: Plannotator ${update.version} didn't install`
      : action;
  return (
    <div
      className="ib-upd"
      data-update-state={restarting ? "restarting" : update.state}
    >
      <button
        type="button"
        className={`ib-upd-btn${update.state === "failed" && !restarting ? " ib-outline" : ""}`}
        disabled={busy}
        aria-label={aria}
        aria-describedby="ib-upd-tip"
        onClick={onPress}
      >
        {busy && <span className="ib-spin" aria-hidden="true" />}
        {label}
      </button>
      <span className="ib-upd-tip" id="ib-upd-tip" role="tooltip">
        {tip}
      </span>
    </div>
  );
};

// ───────────────────────────── Dialogs ─────────────────────────────

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ModalProps {
  /** The accessible name, when no element labels the dialog (`labelledBy`). */
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onClose: () => void;
  children: ReactNode;
  testId: string;
  /**
   * The dialog handles Tab and Escape itself: Tab cycles inside it (the
   * native modal leaves the browser's own chrome in the cycle), and Escape
   * closes it without reaching the page's own Escape (which closes a thread).
   */
  ownKeys?: boolean;
  /** Where focus goes on close when nothing focusable opened the dialog (the page heading). */
  fallbackFocus?: () => HTMLElement | null;
  /** A class beside `ib-dlg` (the agent-note dialog is wider, with a pinned footer). */
  className?: string;
}

/** Tab cycles inside the dialog, both ways. */
const keepTabInside = (dialog: HTMLElement, event: KeyboardEvent): void => {
  const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const [first] = items;
  const last = items.at(-1);
  if (!first || !last) {
    return;
  }
  const active = document.activeElement;
  let target: HTMLElement | null = null;
  if (!dialog.contains(active)) {
    target = first;
  } else if (event.shiftKey && active === first) {
    target = last;
  } else if (!event.shiftKey && active === last) {
    target = first;
  }
  if (target) {
    event.preventDefault();
    target.focus();
  }
};

/** A native modal dialog: focus stays inside, Escape closes, focus returns to what opened it. */
export const Modal = ({
  label,
  labelledBy,
  describedBy,
  onClose,
  children,
  testId,
  ownKeys,
  fallbackFocus,
  className,
}: ModalProps) => {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const focusFallback = useEffectEvent(() => {
    fallbackFocus?.()?.focus();
  });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return noCleanup;
    }
    opener.current = document.activeElement;
    if (typeof dialog.showModal === "function" && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
    } else {
      dialog.setAttribute("open", "");
    }
    dialog
      .querySelector<HTMLElement>(".ib-btn.ib-pri:not([disabled])")
      ?.focus();
    return () => {
      if (
        opener.current instanceof HTMLElement &&
        opener.current !== document.body &&
        document.contains(opener.current)
      ) {
        opener.current.focus();
      } else {
        focusFallback();
      }
    };
  }, []);
  // The backdrop is the dialog's own box: a click that lands on it closes.
  useListenerIn(ref, "click", (event) => {
    if (event.target === ref.current) {
      onClose();
    }
  });
  useListenerIn(ref, "keydown", (event) => {
    if (ownKeys !== true) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab" && ref.current) {
      keepTabInside(ref.current, event);
    }
  });
  return (
    <dialog
      ref={ref}
      className={hasText(className) ? `ib-dlg ${className}` : "ib-dlg"}
      aria-label={hasText(labelledBy) ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-modal={ownKeys === true ? "true" : undefined}
      data-dialog={testId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="ib-dlg-in">{children}</div>
    </dialog>
  );
};

const CommandRow = ({ text }: { text: string }) => (
  <div className="ib-cmd">
    <code>{text}</code>
    <CopyButton text={text} />
  </div>
);

export interface UpdateDialogProps {
  details: UpdateDetails | null;
  update: Update;
  error: string | null;
  busy: boolean;
  onUpdateNow: () => void;
  onRemindTomorrow: () => void;
  onCancel: () => void;
  onWhatsNew: () => void;
  onAutoUpdate: (next: boolean) => void;
}

/** The open sessions the dialog names; the rest are counted. */
const SESSIONS_SHOWN = 5;

/** What Update now does, for a copy the install script manages. */
const WhatHappens = ({
  update,
  details,
}: {
  update: Update;
  details: UpdateDetails | null;
}) => (
  <>
    <h3>What happens</h3>
    <ul className="ib-what">
      <li>
        <Icon name="restart" />
        <span>
          Runs the install script for v{update.version}
          {details && details.flags.length > 0 ? (
            <>
              {" "}
              with the choices from your last install:{" "}
              <code>{details.flags.join(" ")}</code>.
            </>
          ) : (
            "."
          )}
        </span>
      </li>
      <li>
        <Icon name="doc" />
        <span>
          Open reviews keep running on {update.current} until you finish them;
          new ones open on {update.version}.
          {details && details.sessions.length > 0 && (
            // The first few, then how many more: thirty open reviews never push Update now off the dialog (decision 7).
            <ul className="ib-sess">
              {details.sessions.slice(0, SESSIONS_SHOWN).map((s) => (
                <li key={`${s.label}-${s.started_at}`}>
                  {s.project} · {s.mode === "review" ? "code review" : s.mode},
                  opened {whenTime(s.started_at)}
                </li>
              ))}
              {details.sessions.length > SESSIONS_SHOWN && (
                <li data-sessions-more="">
                  and {formatCount(details.sessions.length - SESSIONS_SHOWN)}{" "}
                  more
                </li>
              )}
            </ul>
          )}
        </span>
      </li>
      <li>
        <Icon name="inbox" />
        <span>
          The Inbox restarts when the update is in. Your picks, drafts and
          threads are saved.
        </span>
      </li>
    </ul>
  </>
);

/** Available → press. Update now in the first step (the owner's answer 4). */
export const UpdateDialog = ({
  details,
  update,
  error,
  busy,
  onUpdateNow,
  onRemindTomorrow,
  onCancel,
  onWhatsNew,
  onAutoUpdate,
}: UpdateDialogProps) => {
  const released = releasedOn(
    details?.latest?.published_at ?? update.publishedAt
  );
  const managed = update.action === "script";
  const auto = details?.auto_update;
  return (
    <Modal
      label={`Update to Plannotator ${update.version}`}
      onClose={onCancel}
      testId="update"
    >
      <h2>Update to Plannotator {update.version}</h2>
      <p className="ib-sub">
        You have {update.current}
        {hasText(released) ? ` · released ${released}` : ""}
      </p>
      {hasText(details?.summary) && <p className="ib-sum">{details.summary}</p>}
      <button type="button" className="ib-lnk" onClick={onWhatsNew}>
        <Icon name="book" size={14} />
        What&apos;s new in {update.version}
      </button>
      {managed ? (
        <WhatHappens update={update} details={details} />
      ) : (
        <>
          <h3>Update this copy yourself</h3>
          <p className="ib-sum" style={{ marginTop: 0 }}>
            This copy of Plannotator was not installed by the install script, so
            it can&apos;t update itself. Run:
          </p>
          {details && <CommandRow text={details.command} />}
        </>
      )}
      {hasText(details?.plugin_command) ? (
        <>
          <h3>Updates separately</h3>
          <p className="ib-sum" style={{ margin: 0 }}>
            Claude Code plugin. In a terminal, then restart Claude Code:
          </p>
          <CommandRow text={details.plugin_command} />
        </>
      ) : (
        managed && (
          <p className="ib-sum ib-quietline">
            It also updates the Claude Code plugin when it is installed, and
            OpenCode&apos;s cached plugin: restart those agents afterwards. Pi:
            run <code>pi update --extensions</code>.
          </p>
        )
      )}
      {managed && auto?.supported === true && (
        <label className="ib-opt">
          <input
            type="checkbox"
            checked={auto.on}
            disabled={auto.env !== null}
            onChange={(event) => {
              onAutoUpdate(event.target.checked);
            }}
            data-auto-update-checkbox=""
          />
          <span>
            Install new versions automatically
            <small>
              {auto.env === null
                ? "At most once a day, never while another review is open. Change it in Settings."
                : `PLANNOTATOR_AUTO_UPDATE is set in this Inbox's environment, so it is ${auto.env ? "on" : "off"}.`}
            </small>
          </span>
        </label>
      )}
      {hasText(error) && <div className="ib-error">{error}</div>}
      <div className="ib-acts-row">
        <button
          type="button"
          className="ib-btn ib-ghost ib-left"
          onClick={onRemindTomorrow}
        >
          Remind me tomorrow
        </button>
        <button type="button" className="ib-btn" onClick={onCancel}>
          Cancel
        </button>
        {managed && (
          <button
            type="button"
            className="ib-btn ib-pri"
            onClick={onUpdateNow}
            disabled={busy}
            data-update-now=""
          >
            Update now
          </button>
        )}
      </div>
    </Modal>
  );
};

/** Ready → press with a reply in the box: say what a restart loses. */
export const RestartDialog = ({
  update,
  subject,
  onRestart,
  onCancel,
}: {
  update: Update;
  subject: string;
  onRestart: () => void;
  onCancel: () => void;
}) => (
  <Modal
    label="Restart the Inbox to finish updating?"
    onClose={onCancel}
    testId="restart"
  >
    <h2>Restart the Inbox to finish updating?</h2>
    <p className="ib-sub">
      Plannotator {update.version} is installed. The Inbox is still running{" "}
      {update.current}.
    </p>
    <ul className="ib-what" style={{ marginTop: 14 }}>
      <li>
        <Icon name="info" />
        <span>
          Your reply to “{subject}” is not sent and will be lost. Picks and
          comments are saved.
        </span>
      </li>
    </ul>
    <div className="ib-acts-row">
      <button type="button" className="ib-btn" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" className="ib-btn ib-pri" onClick={onRestart}>
        Restart Now
      </button>
    </div>
  </Modal>
);

/** Failed → press: the plain reason, the log, Try Again. */
export const FailedDialog = ({
  update,
  details,
  home,
  onRetry,
  onClose,
}: {
  update: Update;
  details: UpdateDetails | null;
  home: string | null;
  onRetry: () => void;
  onClose: () => void;
}) => {
  const code = details?.failure?.exit_code;
  return (
    <Modal label="The update didn't install" onClose={onClose} testId="failed">
      <h2>The update didn&apos;t install</h2>
      <p className="ib-sub">
        Plannotator is still {update.current}.
        {code === undefined
          ? ""
          : ` The install script exited with code ${code}.`}
      </p>
      {details && (
        <>
          <p className="ib-sum">The log says what went wrong:</p>
          <CommandRow text={tildePath(details.log, home)} />
          <p className="ib-sum">Or run the install script yourself:</p>
          <CommandRow text={details.command} />
        </>
      )}
      <div className="ib-acts-row">
        <button type="button" className="ib-btn" onClick={onClose}>
          Close
        </button>
        <button type="button" className="ib-btn ib-pri" onClick={onRetry}>
          Try Again
        </button>
      </div>
    </Modal>
  );
};

// ───────────────────────────── What's new ─────────────────────────────

export const WhatsNewPage = ({
  model,
  error,
  update,
  onBack,
  onUpdate,
}: {
  model: WhatsNewModel | null;
  error: string | null;
  update: InboxHealth["update"];
  onBack: () => void;
  onUpdate: () => void;
}) => {
  const released = releasedOn(model?.published_at);
  const canUpdate =
    model?.version === update?.version &&
    (update?.state === "available" || update?.state === "ready");
  return (
    <div
      className="ib-wn"
      aria-label="What's new"
      tabIndex={-1}
      data-whats-new-page={model?.version ?? ""}
    >
      <div className="ib-wn-in">
        <div className="ib-wn-head">
          <SidebarTrigger />
          <div>
            <h1>What&apos;s new in {model?.version ?? "…"}</h1>
            {model && (
              <div className="ib-meta">
                {hasText(released) ? `Released ${released} · ` : ""}You have{" "}
                {model.current}
              </div>
            )}
          </div>
          <div className="ib-acts">
            <button type="button" className="ib-btn ib-ghost" onClick={onBack}>
              <Icon name="back" />
              Inbox
            </button>
            {model && (
              <a
                className="ib-btn"
                href={model.release_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="external" />
                View on GitHub
              </a>
            )}
            {canUpdate && (
              <button
                type="button"
                className="ib-btn ib-pri"
                onClick={onUpdate}
              >
                Update
              </button>
            )}
          </div>
        </div>
        {hasText(error) && <div className="ib-error">{error}</div>}
        {model && <ReleaseNotes notes={model.notes} />}
        {/* The skipped releases come after this release's notes, folded when there are more than a few (decision 7). */}
        {model && model.skipped.length > 0 && (
          <SkippedReleases current={model.current} skipped={model.skipped} />
        )}
      </div>
    </div>
  );
};

const ReleaseNotes = ({ notes }: { notes: string }) => {
  const blocks = useMemo(
    () => parseMarkdownToBlocks(notes, { frontmatter: false }),
    [notes]
  );
  return notes === "" ? (
    <p className="ib-sum">The release has no notes. They are on GitHub.</p>
  ) : (
    <div className="ib-body ib-wn-body">
      <Viewer
        blocks={blocks}
        markdown={notes}
        annotations={NO_ANNOTATIONS}
        onAddAnnotation={noop}
        onSelectAnnotation={noop}
        selectedAnnotationId={null}
        mode="selection"
        taterMode={false}
        maxWidth={null}
        stickyActions={false}
        disableCodePathValidation
        answerOnly
        readOnly
      />
    </div>
  );
};

/** More skipped releases than this are folded under their heading. */
const SKIPPED_SHOWN = 3;

const SkippedReleases = ({
  current,
  skipped,
}: {
  current: string;
  skipped: WhatsNewModel["skipped"];
}) => {
  const items = (
    <ul>
      {skipped.map((h) => (
        <li key={h.version}>
          <b>{h.version}</b> {h.text.replaceAll("`", "")}
        </li>
      ))}
    </ul>
  );
  const heading = `Also in the releases since ${current}`;
  if (skipped.length <= SKIPPED_SHOWN) {
    return (
      <div className="ib-wn-skipped" data-skipped-releases="">
        <h2>{heading}</h2>
        {items}
      </div>
    );
  }
  return (
    <details className="ib-wn-skipped" data-skipped-releases="">
      <summary>
        <h2>
          {heading} <span className="ib-n">· {skipped.length}</span>
        </h2>
      </summary>
      {items}
    </details>
  );
};

// ───────────────────────────── Settings → About ─────────────────────────────

interface WherePaths {
  data: string;
  mcpUrl: string;
  mcpCommand: string;
}

/** What the version line says after when it last checked. */
const versionStatus = (
  version: string,
  details: UpdateDetails | null
): string => {
  const latest = details?.latest;
  if (version === "dev") {
    return "a development build";
  }
  if (hasText(details?.check.error)) {
    return `the last check failed: ${details.check.error}`;
  }
  if (details?.update?.state === "updating") {
    return `installing ${details.update.version}`;
  }
  if (details?.update?.state === "ready") {
    return `${details.update.version} is installed; restart to use it`;
  }
  if (latest && newerThan(latest.version, version)) {
    return `${latest.version} is available`;
  }
  return hasText(details?.check.last_attempt_at) ? "up to date" : "";
};

const checkedWords = (last: string | null | undefined): string => {
  if (!hasText(last)) {
    return "not checked yet";
  }
  const day = dayWords(last);
  return day === "today" || day === "yesterday"
    ? `checked ${day} ${clockTime(last)}`
    : `checked ${day}`;
};

const ABOUT_UPDATE: Record<Update["state"], string> = {
  available: "Update now",
  ready: "Restart to update",
  updating: "Updating…",
  failed: "Update failed…",
};

/** Why a switch is locked, or what off means. */
const switchesNote = (
  checksEnv: boolean | null | undefined,
  autoEnv: boolean | null | undefined
): string => {
  if (checksEnv !== null && checksEnv !== undefined) {
    return `PLANNOTATOR_UPDATE_CHECK is set in this Inbox's environment, so update checks are ${checksEnv ? "on" : "off"}.`;
  }
  if (autoEnv !== null && autoEnv !== undefined) {
    return `PLANNOTATOR_AUTO_UPDATE is set in this Inbox's environment, so automatic updates are ${autoEnv ? "on" : "off"}.`;
  }
  return "Off makes no request to GitHub at all. Check now always asks.";
};

const SwitchRow = ({
  id,
  title,
  words,
  on,
  disabled,
  onChange,
}: {
  id: string;
  title: string;
  words: string;
  on: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) => (
  <div className="ib-prow">
    <span className="ib-txt">
      <span className="ib-l" id={id}>
        {title}
      </span>
      <span className="ib-desc">{words}</span>
    </span>
    <span className="ib-ctl">
      <button
        type="button"
        role="switch"
        className="ib-sw"
        aria-checked={on}
        aria-labelledby={id}
        disabled={disabled}
        onClick={() => {
          onChange(!on);
        }}
      />
    </span>
  </div>
);

/** "Keep Plannotator up to date": only for a copy the install script manages, and only while checks are on. */
const AutoUpdateRow = ({
  checks,
  auto,
  supported,
  onChange,
}: {
  checks: UpdateSwitches["update_check"] | undefined;
  auto: UpdateSwitches["auto_update"] | undefined;
  supported: boolean;
  onChange: (next: boolean) => void;
}) => {
  const checksOff = checks !== undefined && !checks.on;
  const words = checksOff
    ? "Needs update checks"
    : "Installs new versions automatically";
  return (
    <SwitchRow
      id="ib-upd-auto"
      title="Keep Plannotator up to date"
      words={
        supported ? words : "Only for the binary the install script manages"
      }
      on={auto?.on ?? false}
      disabled={!auto || auto.env !== null || !supported || checksOff}
      onChange={onChange}
    />
  );
};

const WhereThingsAre = ({ where }: { where: WherePaths }) => (
  <section className="ib-sgroup" aria-labelledby="ib-g-where">
    <h2 id="ib-g-where">Where things are</h2>
    <div className="ib-card">
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l">Data</span>
          <span className="ib-desc">
            <code>{where.data}</code>
          </span>
        </span>
      </div>
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l">MCP for other agents</span>
          <span className="ib-desc">
            <code>{where.mcpUrl}</code> · or the command{" "}
            <code>{where.mcpCommand}</code>
          </span>
        </span>
      </div>
    </div>
  </section>
);

/** The version, when it was last checked and what came of it, Update now and Check now. */
const VersionRow = ({
  version,
  details,
  checking,
  update,
  onCheckNow,
  onUpdate,
  onWhatsNew,
}: {
  version: string;
  details: UpdateDetails | null;
  checking: boolean;
  update: InboxHealth["update"] | undefined;
  onCheckNow: () => void;
  onUpdate: (() => void) | undefined;
  onWhatsNew: ((version: string) => void) | undefined;
}) => {
  const latest = details?.latest;
  const available =
    update?.version ??
    (latest && newerThan(latest.version, version) ? latest.version : null);
  return (
    <div className="ib-prow">
      <span className="ib-tile">
        <Icon name="inbox" />
      </span>
      <span className="ib-txt">
        <span className="ib-l">
          Plannotator {version}
          {hasText(available) && update?.state !== "updating" && (
            <span className="ib-chip ib-chip-pri">
              {available} is available
            </span>
          )}
        </span>
        <span className="ib-desc" data-update-status="">
          {[
            checkedWords(details?.check.last_attempt_at),
            versionStatus(version, details),
          ]
            .filter(Boolean)
            .join(" · ")
            .replace(/^./u, (first) => first.toUpperCase())}
          {hasText(available) && onWhatsNew && (
            <>
              {" · "}
              <button
                type="button"
                className="ib-lnk"
                onClick={() => {
                  onWhatsNew(available);
                }}
              >
                What&apos;s new in {available}
              </button>
            </>
          )}
        </span>
      </span>
      <span className="ib-ctl">
        {update && onUpdate && (
          <button
            type="button"
            className="ib-btn ib-sm ib-pri"
            onClick={onUpdate}
            disabled={update.state === "updating"}
            data-about-update=""
          >
            {ABOUT_UPDATE[update.state]}
          </button>
        )}
        <button
          type="button"
          className="ib-btn ib-sm"
          onClick={onCheckNow}
          disabled={checking || version === "dev"}
        >
          {checking ? "Checking…" : "Check now"}
        </button>
      </span>
    </div>
  );
};

/**
 * Settings → About (design of record `.product/approved/inbox-settings-tabs/`):
 * the version with its status, Check now, Update now when a release is
 * available, the two update switches, and where things are on this computer.
 */
export const AboutBlock = ({
  version,
  details,
  switches,
  checking,
  error,
  onCheckNow,
  onToggle,
  update,
  onUpdate,
  onWhatsNew,
  where,
}: {
  version: string;
  details: UpdateDetails | null;
  switches: UpdateSwitches | undefined;
  checking: boolean;
  error: string | null;
  onCheckNow: () => void;
  onToggle: (change: { update_check?: boolean; auto_update?: boolean }) => void;
  /** The sidebar's update state: Update now while a release is available, ready or failed. */
  update?: InboxHealth["update"];
  onUpdate?: () => void;
  onWhatsNew?: (version: string) => void;
  /** "Where things are": the data folder and the MCP address and command. */
  where?: WherePaths | null;
}) => {
  const checks = switches?.update_check;
  const auto = switches?.auto_update;
  return (
    <>
      <section
        className="ib-sgroup ib-sgroup-first"
        data-settings-about=""
        aria-label="Version and updates"
      >
        <div className="ib-card">
          <VersionRow
            version={version}
            details={details}
            checking={checking}
            update={update}
            onCheckNow={onCheckNow}
            onUpdate={onUpdate}
            onWhatsNew={onWhatsNew}
          />
          <SwitchRow
            id="ib-upd-check"
            title="Tell me when a new version is out"
            words="Once a day, from this computer"
            on={checks?.on ?? true}
            disabled={!checks || checks.env !== null}
            onChange={(next) => {
              onToggle({ update_check: next });
            }}
          />
          <AutoUpdateRow
            checks={checks}
            auto={auto}
            supported={details?.auto_update.supported ?? false}
            onChange={(next) => {
              onToggle({ auto_update: next });
            }}
          />
        </div>
        <div className="ib-note">
          <Icon name="info" />
          {switchesNote(checks?.env, auto?.env)}
        </div>
        {hasText(error) && <div className="ib-error">{error}</div>}
      </section>
      {where && <WhereThingsAre where={where} />}
    </>
  );
};
