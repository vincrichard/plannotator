import {
  INBOX_SOUND_MAX_VOLUME,
  INBOX_SOUND_MIN_VOLUME,
} from "@plannotator/core/inbox-types";
import type { InboxAgentsModel } from "@plannotator/core/inbox-types";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";

import type { AgentToolHost, SettingsModel } from "../api";
import { pictureOf } from "../aria";
import { formatBytes, formatCount, plural, tildePath } from "../format";
import { HARNESSES } from "../harnesses";
import type { ConnectContext } from "../harnesses";
import { HostMark, Icon } from "../icons";
import type { IconName } from "../icons";
import { noCleanup, useLatest, useOnChange, withCleanup } from "../lifecycle";
import {
  SETTINGS_SECTION_LABEL,
  SETTINGS_SECTIONS,
  settingsHash,
} from "../settings-route";
import type { SettingsSection } from "../settings-route";
import { SidebarTrigger } from "../shell/sidebar";
import type { InboxSound } from "../sound";
import { useInboxTheme } from "../theme";
import { hasText } from "../values";
import { AgentsSettings } from "./agents-settings";
import { ConnectPicker } from "./connect-picker";
import { DevicesSection, devicesNeedAttention, usePhones } from "./devices";
import type { PhonesState } from "./devices";

const TOOL_HOSTS: { host: AgentToolHost; name: string }[] = [
  { host: "claude-code", name: "Claude Code" },
  { host: "pi", name: "Pi" },
  { host: "opencode", name: "OpenCode" },
];

const SECTION_ICON: Record<SettingsSection, IconName> = {
  general: "settings",
  agents: "chip",
  devices: "phone",
  archived: "archive",
  storage: "disk",
  about: "info",
};

/** Projects listed before the rest fold under "N more projects". */
const SHOWN_PROJECTS = 2;

export interface SettingsPageProps {
  settings: SettingsModel | null;
  context: ConnectContext | null;
  error: string | null;
  onToggleTool: (host: AgentToolHost, next: boolean) => void;
  /** Over your tailnet: the switch, and whether a change is in flight. */
  onToggleTailscale: (next: boolean, replaceExposed?: boolean) => void;
  tailscaleBusy: boolean;
  permission: NotificationPermission | "unsupported";
  onToggleNotifications: (next: boolean) => void;
  /** Delete a thread or a project with its files as they were sent (blobs no other thread uses). */
  onDeleteThread: (threadId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  /** Settings → About: the version, Check now and the two update switches (components/updates.tsx). */
  about?: ReactNode;
  /** The About nav row's dot: a new version is available, ready or failed. */
  aboutDot?: boolean;
  /** The question sound's row, under the notifications switch (sound.ts). */
  sound?: InboxSound;
  /** Settings → Archived: the archived threads (components/archived.tsx). */
  archived?: ReactNode;
  /** How many threads are archived, for the nav's count; null while unknown. */
  archivedTotal?: number | null;
  /** The section on screen (`#settings/<section>`); null is `#settings` alone: General, or the list of sections on a phone. */
  section?: SettingsSection | null;
  /** `#settings/devices/pair`: Pair a phone is open. */
  pairing?: boolean;
  /** Open a section (null: the phone's list of sections). */
  onSection?: (section: SettingsSection | null) => void;
  onPairing?: (open: boolean) => void;
  /** "← Inbox": back to where the person was before Settings. */
  onBack?: () => void;
  /** Settings did not load: read it again. */
  onRetry?: () => void;
  /** One screen at a time (phone.ts): the list of sections, then a section with "‹ Settings". */
  phone?: boolean;
  /** Settings → Agents (components/agents-settings.tsx): the agents on this computer; null while unread. */
  agents?: InboxAgentsModel | null;
  onAgents?: (next: InboxAgentsModel) => void;
}

const PERMISSION_LABEL: Record<NotificationPermission | "unsupported", string> =
  {
    granted: "Allowed in this browser",
    default: "Not allowed in this browser yet",
    denied: "Blocked in this browser",
    unsupported: "This browser cannot show notifications",
  };

/** A row's switch, named by its visible title. */
const Switch = ({
  on,
  labelledBy,
  label,
  disabled,
  onClick,
}: {
  on: boolean;
  labelledBy?: string;
  label?: string;
  disabled?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    role="switch"
    className="ib-sw"
    aria-checked={on}
    aria-labelledby={labelledBy}
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
  />
);

/**
 * The question sound (design of record: .product/approved/inbox-sound/): one
 * row, "Play a sound · when an agent asks you", then the volume, Play and
 * the switch. Off, the slider is disabled and Play still plays. Letting go of
 * the slider plays the sound once at the new level. Before the first click in
 * the tab, one line says Chrome needs it.
 */
const SoundRow = ({ sound }: { sound: InboxSound }) => {
  const { enabled, volume } = sound.settings;
  const [live, setLive] = useState(volume);
  const slider = useRef<HTMLInputElement>(null);
  const soundRef = useLatest(sound);
  const [savedVolume, setSavedVolume] = useState(volume);
  if (savedVolume !== volume) {
    setSavedVolume(volume);
    setLive(volume);
  }
  // React's onChange is the input event; letting go is the native change event.
  useEffect(() => {
    const el = slider.current;
    if (!el) {
      return noCleanup;
    }
    const release = () => {
      const next = Number(el.value);
      soundRef.current.preview(next);
      void soundRef.current.setVolume(next);
    };
    el.addEventListener("change", release);
    return () => {
      el.removeEventListener("change", release);
    };
  }, [soundRef]);
  return (
    <>
      <div className="ib-prow" data-settings-sound={enabled ? "on" : "off"}>
        <span className="ib-txt">
          <span className="ib-l" id="ib-sound-label">
            Play a sound
          </span>
          <span className="ib-desc">
            When an agent asks you, while no Inbox tab is in front
          </span>
        </span>
        <span className="ib-ctl">
          <input
            ref={slider}
            type="range"
            className="ib-vslider"
            min={INBOX_SOUND_MIN_VOLUME}
            max={INBOX_SOUND_MAX_VOLUME}
            step={10}
            value={live}
            aria-label="Volume"
            aria-valuetext={`${live} percent`}
            disabled={!enabled}
            onChange={(event) => {
              setLive(Number(event.target.value));
            }}
          />
          <button
            type="button"
            className="ib-btn ib-sm ib-icon"
            aria-label={sound.playing ? "Playing…" : "Play the sound"}
            data-sound-play=""
            onClick={() => {
              sound.preview(live);
            }}
          >
            <Icon name="play" />
          </button>
          <Switch
            on={enabled}
            labelledBy="ib-sound-label"
            onClick={() => {
              void sound.setEnabled(!enabled);
            }}
          />
        </span>
      </div>
      {enabled && !sound.armed && (
        <output className="ib-callout ib-in-card" data-sound-click-hint="">
          <Icon name="clickHere" />
          <span>Click once in this tab to allow sound.</span>
        </output>
      )}
    </>
  );
};

const THEME_CHOICES = [
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "system", label: "Match system", icon: "system" },
] as const;

/**
 * General (design of record `.product/approved/inbox-settings-tabs/`):
 * Appearance (light, dark, or match this computer; Plannotator's one theme
 * preference, so plan review follows it too), and how the Inbox gets your
 * attention when an agent asks: desktop notifications and the sound.
 */
const GeneralSection = ({
  settings,
  permission,
  onToggleNotifications,
  sound,
}: {
  settings: SettingsModel;
  permission: NotificationPermission | "unsupported";
  onToggleNotifications: (next: boolean) => void;
  sound?: InboxSound;
}) => {
  const { mode, shown, choose } = useInboxTheme();
  const notificationsOn =
    settings.notifications.enabled && permission === "granted";
  return (
    <>
      <section
        className="ib-sgroup"
        data-settings-theme={mode}
        aria-labelledby="ib-g-appearance"
      >
        <h2 id="ib-g-appearance">Appearance</h2>
        <div className="ib-card">
          <div className="ib-prow">
            <span className="ib-txt">
              <span className="ib-l" id="ib-theme-label">
                Theme
              </span>
              <span className="ib-desc">
                {mode === "system"
                  ? `Follows this computer, ${shown} now. Also plan review, code review and annotate.`
                  : "Also plan review, code review and annotate."}
              </span>
            </span>
            <span className="ib-ctl">
              <span
                className="ib-seg"
                role="radiogroup"
                aria-labelledby="ib-theme-label"
              >
                {THEME_CHOICES.map((choice) => (
                  <label
                    key={choice.id}
                    className="ib-seg-o"
                    data-on={mode === choice.id ? "" : undefined}
                  >
                    <input
                      type="radio"
                      name="ib-theme"
                      value={choice.id}
                      checked={mode === choice.id}
                      onChange={() => {
                        choose(choice.id);
                      }}
                    />
                    <Icon name={choice.icon} size={14} />
                    {choice.label}
                  </label>
                ))}
              </span>
            </span>
          </div>
        </div>
      </section>
      <section
        className="ib-sgroup"
        data-settings-notifications=""
        aria-labelledby="ib-g-attention"
      >
        <h2 id="ib-g-attention">When an agent asks you</h2>
        <div className="ib-card">
          <div className="ib-prow">
            <span className="ib-txt">
              <span className="ib-l" id="ib-notify-label">
                Desktop notifications
              </span>
              <span className="ib-desc">
                For questions and stops · {PERMISSION_LABEL[permission]}
              </span>
            </span>
            <span className="ib-ctl">
              <Switch
                on={notificationsOn}
                labelledBy="ib-notify-label"
                disabled={
                  permission === "unsupported" || permission === "denied"
                }
                onClick={() => {
                  onToggleNotifications(!notificationsOn);
                }}
              />
            </span>
          </div>
          {permission === "denied" && (
            <div
              className="ib-callout ib-warn ib-in-card"
              data-notifications-blocked=""
            >
              <Icon name="warn" />
              <span>
                This browser blocks notifications for this page: allow them in
                its site settings, then reload.
              </span>
            </div>
          )}
          {sound && <SoundRow sound={sound} />}
        </div>
        <div className="ib-note">
          <Icon name="info" />
          Notifications are allowed per address, so a browser on another device
          asks once there.
        </div>
      </section>
    </>
  );
};

/**
 * Agents (the approved "inbox-agent-awareness" design, 08-09): one group per
 * agent found, with its reach, reminder and note (components/agents-settings.tsx).
 * Until the agents are read (or on an Inbox that cannot list them), the
 * tool switches and the harness picker as before.
 */
const AgentsSection = ({
  settings,
  context,
  onToggleTool,
  agents,
  onAgents,
}: {
  settings: SettingsModel;
  context: ConnectContext | null;
  onToggleTool: (host: AgentToolHost, next: boolean) => void;
  agents?: InboxAgentsModel | null;
  onAgents?: (next: InboxAgentsModel) => void;
}) => {
  if (agents && onAgents) {
    return (
      <section className="ib-sgroup" aria-label="Agents">
        <AgentsSettings model={agents} onModel={onAgents} context={context} />
      </section>
    );
  }
  const { env } = settings.inbox_tool;
  return (
    <>
      <section className="ib-sgroup" aria-labelledby="ib-g-tool">
        <h2 id="ib-g-tool">The Inbox in your agent&apos;s tools</h2>
        <p>
          Lets an agent send, read and wait for replies from its own tool list.
          Pi and OpenCode send every tool&apos;s definition with each request,
          so they start off.
        </p>
        {env !== null && (
          <div className="ib-callout" data-tool-locked="">
            <Icon name="lock" />
            <span>
              PLANNOTATOR_INBOX_TOOL is set in this Inbox&apos;s environment, so
              every host is {env ? "on" : "off"}.
            </span>
          </div>
        )}
        <div className="ib-card">
          {TOOL_HOSTS.map(({ host, name }) => {
            const on = settings.inbox_tool.hosts[host] ?? false;
            return (
              <div className="ib-prow" key={host}>
                <HostMark host={host} big />
                <span className="ib-txt">
                  <span className="ib-l">{name}</span>
                </span>
                <span className="ib-ctl">
                  <Switch
                    on={on}
                    label={`The Inbox tool in ${name}`}
                    disabled={env !== null}
                    onClick={() => {
                      onToggleTool(host, !on);
                    }}
                  />
                </span>
              </div>
            );
          })}
        </div>
        {env === null && (
          <div className="ib-note">
            <Icon name="info" />
            Applies to the next session. Sessions already running keep what they
            started with.
          </div>
        )}
      </section>
      <section className="ib-sgroup" aria-labelledby="ib-g-connect">
        <h2 id="ib-g-connect">Connect an agent</h2>
        <p>
          Agents on this computer reach the Inbox at 127.0.0.1, and it keeps its
          port between runs when it can.
        </p>
        <div className="ib-card ib-card-pad">
          {context && (
            <ConnectPicker
              harnesses={HARNESSES}
              initial="other"
              context={context}
              compact
            />
          )}
        </div>
      </section>
    </>
  );
};

/**
 * Delete thread / Delete project (record 7.1): a first click asks "Delete?
 * Click again" for a few seconds, a second one deletes. Nothing is undone
 * once deleted, so one stray click never removes a project.
 */
const DeleteLink = ({
  label,
  what,
  onDelete,
}: {
  label: string;
  what: string;
  onDelete: () => Promise<void>;
}) => {
  const [state, setState] = useState<"idle" | "confirm" | "busy">("idle");
  useEffect(() => {
    if (state !== "confirm") {
      return noCleanup;
    }
    const timer = setTimeout(() => {
      setState("idle");
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);
  return (
    <button
      type="button"
      className={`ib-del-l${state === "confirm" ? " ib-confirm" : ""}`}
      disabled={state === "busy"}
      aria-label={
        state === "confirm"
          ? `Delete ${what}: click again to delete`
          : `${label}: ${what}`
      }
      onClick={() => {
        if (state === "idle") {
          setState("confirm");
          return;
        }
        if (state !== "confirm") {
          return;
        }
        setState("busy");
        void withCleanup(onDelete, () => {
          setState("idle");
        });
      }}
    >
      {state === "confirm" ? "Delete? Click again" : label}
    </button>
  );
};

const StoreTable = ({
  store,
  onDeleteThread,
  onDeleteProject,
}: {
  store: SettingsModel["store"];
  onDeleteThread: (threadId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}) => {
  const [open, setOpen] = useState<string | null>(
    store.projects[0]?.id ?? null
  );
  const [showAll, setShowAll] = useState(false);
  const shown = showAll
    ? store.projects
    : store.projects.slice(0, SHOWN_PROJECTS);
  const rest = store.projects.slice(SHOWN_PROJECTS);
  return (
    <table className="ib-stbl">
      <tbody>
        {shown.map((project) => {
          const isOpen = open === project.id;
          return [
            <tr key={project.id} data-store-project={project.name}>
              <td>
                <button
                  type="button"
                  className="ib-fold"
                  onClick={() => {
                    setOpen(isOpen ? null : project.id);
                  }}
                  aria-expanded={isOpen}
                >
                  <Icon name={isOpen ? "chevD" : "chevR"} size={13} />{" "}
                  {project.name}
                </button>
              </td>
              <td className="ib-n ib-n-threads">
                {plural(project.threads.length, "thread")}
              </td>
              <td className="ib-n">{formatBytes(project.bytes)}</td>
              <td className="ib-a">
                <DeleteLink
                  label="Delete project"
                  what={project.name}
                  onDelete={async () => {
                    await onDeleteProject(project.id);
                  }}
                />
              </td>
            </tr>,
            ...(isOpen
              ? project.threads.map((thread) => (
                  <tr
                    key={thread.thread_id}
                    className="ib-sub"
                    data-store-thread={thread.thread_id}
                  >
                    <td>{thread.subject ?? "(no subject)"}</td>
                    <td className="ib-n ib-n-threads">&nbsp;</td>
                    <td className="ib-n">{formatBytes(thread.bytes)}</td>
                    <td className="ib-a">
                      <DeleteLink
                        label="Delete thread"
                        what={thread.subject ?? "this thread"}
                        onDelete={async () => {
                          await onDeleteThread(thread.thread_id);
                        }}
                      />
                    </td>
                  </tr>
                ))
              : []),
          ];
        })}
        {!showAll && rest.length > 0 && (
          <tr>
            <td>
              <button
                type="button"
                className="ib-fold"
                onClick={() => {
                  setShowAll(true);
                }}
              >
                <Icon name="chevR" size={13} />{" "}
                {plural(rest.length, "more project")}
              </button>
            </td>
            <td className="ib-n ib-n-threads">
              {plural(
                rest.reduce((n, p) => n + p.threads.length, 0),
                "thread"
              )}
            </td>
            <td className="ib-n">
              {formatBytes(rest.reduce((n, p) => n + p.bytes, 0))}
            </td>
            <td className="ib-a">&nbsp;</td>
          </tr>
        )}
      </tbody>
    </table>
  );
};

const LEDE: Record<SettingsSection, string> = {
  general: "How the Inbox looks, and how it gets your attention.",
  agents:
    "How each agent on this computer reaches the Inbox and learns when to use it. A change applies to that agent's next session; sessions already running keep what they started with.",
  devices: "Your phone, and browsers on your other devices.",
  archived:
    "Threads you archived stay out of the list. Unarchive one to put it back and open it.",
  storage: "",
  about: "The version, and how Plannotator keeps itself up to date.",
};

const THEME_WORDS = {
  system: "Match system",
  light: "Light",
  dark: "Dark",
} as const;

/** One name as it is, several counted, or `none`. */
const oneOrCount = (names: string[], none: string): string => {
  const [first] = names;
  if (first === undefined) {
    return none;
  }
  return names.length === 1 ? first : `${names.length} agents`;
};

const agentsWithInbox = (
  settings: SettingsModel,
  agents: InboxAgentsModel | null | undefined
): string =>
  agents
    ? oneOrCount(
        agents.agents
          .filter((row) => row.detected && row.reach.on)
          .map((row) => row.label),
        "None"
      )
    : oneOrCount(
        TOOL_HOSTS.filter(({ host }) => settings.inbox_tool.hosts[host]).map(
          ({ name }) => name
        ),
        "Off"
      );

/** What the phone's list of sections says beside each one. */
interface SectionFacts {
  settings: SettingsModel;
  mode: keyof typeof THEME_WORDS;
  agents: InboxAgentsModel | null | undefined;
  pairedPhones: number;
  archivedTotal: number;
}

const SECTION_VALUE: Record<SettingsSection, (facts: SectionFacts) => string> =
  {
    general: ({ mode }) => THEME_WORDS[mode],
    agents: ({ settings, agents }) => agentsWithInbox(settings, agents),
    devices: ({ settings, pairedPhones }) => {
      if (pairedPhones > 0) {
        return plural(pairedPhones, "phone");
      }
      return settings.tailscale?.on === true ? "Over your tailnet" : "";
    },
    archived: ({ archivedTotal }) =>
      archivedTotal > 0 ? formatCount(archivedTotal) : "",
    storage: ({ settings }) => formatBytes(settings.store.bytes),
    about: ({ settings }) => settings.version,
  };

/** What a section's link carries besides its name: the archived count, or a dot for something to look at. */
interface SectionBadges {
  archivedTotal: number;
  aboutDot: boolean;
  devicesDot: boolean;
}

const SectionBadge = ({
  id,
  badges,
}: {
  id: SettingsSection;
  badges: SectionBadges;
}) => {
  if (id === "archived" && badges.archivedTotal > 0) {
    return (
      <span className="ib-scount">{formatCount(badges.archivedTotal)}</span>
    );
  }
  if (id === "about" && badges.aboutDot) {
    return (
      <span className="ib-dot" {...pictureOf("A new version is available")} />
    );
  }
  if (id === "devices" && badges.devicesDot) {
    return (
      <span
        className="ib-dot ib-warn"
        {...pictureOf("Something here is not working")}
      />
    );
  }
  return null;
};

/** Follow a section's link in the page; a modified click is the browser's (a new tab, a new window). */
type Go = (
  next: SettingsSection | null
) => (event: MouseEvent<HTMLAnchorElement>) => void;

const LoadError = ({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry?: () => void;
}) => (
  <div className="ib-callout ib-err" role="alert" data-settings-load-error="">
    <Icon name="xCircle" />
    <span>
      <b>Settings did not load.</b> {error} It may have stopped: run{" "}
      <code>plannotator inbox</code>, then{" "}
      <button type="button" className="ib-lnk" onClick={onRetry}>
        Try again
      </button>
      .
    </span>
  </div>
);

const Skeleton = () => (
  <>
    <div className="ib-skel" aria-hidden="true" />
    <div className="ib-skel" aria-hidden="true" />
  </>
);

const SectionNav = ({
  section,
  badges,
  go,
}: {
  section: SettingsSection | null;
  badges: SectionBadges;
  go: Go;
}) => (
  <nav className="ib-snav" aria-label="Settings sections">
    <div className="ib-eyebrow" aria-hidden="true">
      Settings
    </div>
    <ul>
      {SETTINGS_SECTIONS.map((id) => (
        <li key={id}>
          <a
            href={`#${settingsHash({ section: id })}`}
            aria-current={id === section ? "page" : undefined}
            onClick={go(id)}
            data-settings-link={id}
          >
            <Icon name={SECTION_ICON[id]} />
            {SETTINGS_SECTION_LABEL[id]}
            <SectionBadge id={id} badges={badges} />
          </a>
        </li>
      ))}
    </ul>
  </nav>
);

const PHONE_GROUPS = [
  { label: "Settings", sections: SETTINGS_SECTIONS.slice(0, 3) },
  { label: "Your data and Plannotator", sections: SETTINGS_SECTIONS.slice(3) },
];

/** A phone's `#settings`: the sections, each with what it is set to. */
const SectionList = ({
  listRef,
  facts,
  badges,
  go,
  children,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  facts: SectionFacts | null;
  badges: SectionBadges;
  go: Go;
  children: ReactNode;
}) => (
  <div className="ib-plist" data-settings-list="" ref={listRef}>
    <div className="ib-plist-h">
      <SidebarTrigger />
      <h1>Settings</h1>
    </div>
    {PHONE_GROUPS.map(({ label, sections }) => (
      <ul className="ib-card" key={label} aria-label={label}>
        {sections.map((id) => (
          <li key={id}>
            <a
              href={`#${settingsHash({ section: id })}`}
              onClick={go(id)}
              data-settings-link={id}
            >
              <span className="ib-tile">
                <Icon name={SECTION_ICON[id]} />
              </span>
              {SETTINGS_SECTION_LABEL[id]}
              <span className="ib-v">
                {facts ? SECTION_VALUE[id](facts) : ""}
              </span>
              {/* The archived count is the row's value here; only the dots add to it. */}
              {id !== "archived" && <SectionBadge id={id} badges={badges} />}
              <Icon name="chevR" size={15} className="ib-chev" />
            </a>
          </li>
        ))}
      </ul>
    ))}
    {children}
  </div>
);

const StorageSection = ({
  store,
  onDeleteThread,
  onDeleteProject,
}: {
  store: SettingsModel["store"];
  onDeleteThread: (threadId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}) => (
  <section className="ib-sgroup" aria-labelledby="ib-g-store">
    <h2 id="ib-g-store">By project</h2>
    <p>
      Delete asks twice. A deleted thread or project cannot be brought back.
    </p>
    {store.projects.length > 0 ? (
      <div className="ib-card">
        <StoreTable
          store={store}
          onDeleteThread={onDeleteThread}
          onDeleteProject={onDeleteProject}
        />
      </div>
    ) : (
      <div className="ib-card ib-sempty">
        <Icon name="disk" />
        Nothing stored yet.
      </div>
    )}
  </section>
);

const Lede = ({
  section,
  settings,
}: {
  section: SettingsSection;
  settings: SettingsModel;
}) => {
  if (section === "storage") {
    return (
      <p className="ib-lede">
        <b data-store-bytes={settings.store.bytes}>
          {formatBytes(settings.store.bytes)}
        </b>{" "}
        in {tildePath(settings.store.dir, settings.home)}: messages, attached
        files as they were sent, and annotations.
      </p>
    );
  }
  return (
    <p className="ib-lede">
      {section === "devices" && !settings.phones
        ? "Browsers on your other devices."
        : LEDE[section]}
    </p>
  );
};

/** The sections drawn from the settings; the window hands Settings the other two. */
type ReadSection = Exclude<SettingsSection, "archived" | "about">;

/** The section on screen, once the settings are read. */
const SectionBody = ({
  section,
  settings,
  phones,
  page,
}: {
  section: ReadSection;
  settings: SettingsModel;
  phones: PhonesState | null;
  page: SettingsPageProps;
}) => {
  const {
    onToggleNotifications,
    onToggleTool,
    onToggleTailscale,
    onDeleteThread,
    onDeleteProject,
  } = page;
  const bodies: Record<ReadSection, () => ReactElement> = {
    general: () => (
      <GeneralSection
        settings={settings}
        permission={page.permission}
        onToggleNotifications={onToggleNotifications}
        {...(page.sound === undefined ? {} : { sound: page.sound })}
      />
    ),
    agents: () => (
      <AgentsSection
        settings={settings}
        context={page.context}
        onToggleTool={onToggleTool}
        {...(page.agents === undefined ? {} : { agents: page.agents })}
        {...(page.onAgents === undefined ? {} : { onAgents: page.onAgents })}
      />
    ),
    devices: () => (
      <DevicesSection
        phones={phones}
        tailscale={settings.tailscale}
        via={settings.via ?? "local"}
        tailscaleBusy={page.tailscaleBusy}
        onToggleTailscale={onToggleTailscale}
        pairing={page.pairing === true && phones !== null}
        onPairing={(open) => page.onPairing?.(open)}
      />
    ),
    storage: () => (
      <StorageSection
        store={settings.store}
        onDeleteThread={onDeleteThread}
        onDeleteProject={onDeleteProject}
      />
    ),
  };
  return bodies[section]();
};

/** One section's page: its title, its lede and its groups, or why they did not load. */
const SectionPage = ({
  section,
  headingRef,
  phones,
  page,
  go,
}: {
  section: SettingsSection;
  headingRef: RefObject<HTMLHeadingElement | null>;
  phones: PhonesState | null;
  page: SettingsPageProps;
  go: Go;
}) => {
  const { settings, error, onRetry, phone = false } = page;
  return (
    <div className="ib-spg" data-settings-section={section}>
      {phone && (
        <div className="ib-sphead">
          <a href="#settings" className="ib-pback" onClick={go(null)}>
            <Icon name="chevL" /> Settings
          </a>
        </div>
      )}
      <h1 ref={headingRef} tabIndex={-1}>
        {SETTINGS_SECTION_LABEL[section]}
      </h1>
      {!settings && error !== null && (
        <LoadError
          error={error}
          {...(onRetry === undefined ? {} : { onRetry })}
        />
      )}
      {settings ? (
        <>
          <Lede section={section} settings={settings} />
          {hasText(error) && (
            <div
              className="ib-callout ib-err"
              role="alert"
              data-settings-error=""
            >
              <Icon name="xCircle" />
              <span>{error}</span>
            </div>
          )}
          {section === "about" && page.about}
          {section === "archived" &&
            (page.archived ?? (
              <div className="ib-card ib-sempty">
                <Icon name="archive" />
                Archived threads are listed here.
              </div>
            ))}
          {section !== "about" && section !== "archived" && (
            <SectionBody
              section={section}
              settings={settings}
              phones={phones}
              page={page}
            />
          )}
        </>
      ) : (
        <Skeleton />
      )}
    </div>
  );
};

/** A new section takes focus to its heading, so a keyboard or screen reader starts at the top of it. Back to a phone's list of sections ("‹ Settings"), focus goes to the row of the section just left. Never on the first load. */
const useSectionFocus = (section: SettingsSection | null) => {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useRef<{ section: SettingsSection | null } | null>(null);
  useOnChange(section, (now) => {
    const before = shown.current;
    shown.current = { section: now };
    if (before === null) {
      return;
    }
    if (now !== null) {
      headingRef.current?.focus();
    } else if (before.section) {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-settings-link="${before.section}"]`)
        ?.focus();
    }
  });
  return { headingRef, listRef };
};

/**
 * Settings (design of record `.product/approved/inbox-settings-tabs/`,
 * Workspaces' SettingsFrame in the Inbox's scale): a focused page with
 * "← Inbox" on top, a section nav (General, Agents, Devices, Archived,
 * Storage, About) and one section per page at `#settings/<section>`. On a
 * phone, a list of the sections, then one section with "‹ Settings".
 */
export const SettingsPage = (props: SettingsPageProps) => {
  const { settings, error, onSection, onBack, onRetry, phone = false } = props;
  const section: SettingsSection | null =
    props.section ?? (phone ? null : "general");
  const phonesOn = settings?.phones === true;
  const phonesState = usePhones(phonesOn);
  const phones = phonesOn ? phonesState : null;
  const { mode } = useInboxTheme();
  const { headingRef, listRef } = useSectionFocus(section);
  const archivedTotal = props.archivedTotal ?? 0;
  const badges: SectionBadges = {
    archivedTotal,
    aboutDot: props.aboutDot === true,
    devicesDot: devicesNeedAttention(phones, settings?.tailscale),
  };

  const go: Go = (next) => (event) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    onSection?.(next);
  };

  return (
    <div className="ib-spage ib-sframe" aria-label="Settings">
      <div className="ib-sframe-in">
        {!phone && (
          <button
            type="button"
            className="ib-sback"
            onClick={onBack}
            data-settings-back=""
          >
            <Icon name="back" size={15} /> Inbox
          </button>
        )}
        <div className="ib-scols">
          {!phone && <SectionNav section={section} badges={badges} go={go} />}
          {section === null ? (
            <SectionList
              listRef={listRef}
              facts={
                settings && {
                  settings,
                  mode,
                  agents: props.agents,
                  pairedPhones: phones?.devices?.length ?? 0,
                  archivedTotal,
                }
              }
              badges={badges}
              go={go}
            >
              {!settings && error !== null && (
                <LoadError
                  error={error}
                  {...(onRetry === undefined ? {} : { onRetry })}
                />
              )}
            </SectionList>
          ) : (
            <SectionPage
              section={section}
              headingRef={headingRef}
              phones={phones}
              page={props}
              go={go}
            />
          )}
        </div>
      </div>
    </div>
  );
};
