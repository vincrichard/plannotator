/**
 * The Inbox window's client for its own server (packages/server/inbox.ts).
 * Same origin only; every state-changing call carries the page's
 * `serverSession`, so a tab left open on an older Inbox gets a 409 instead of
 * writing into a store it did not read.
 */

import type {
  InboxSearchAnswer,
  InboxSearchFrom,
  InboxSearchGroupId,
  InboxSearchStatus,
} from "@plannotator/core/inbox-search";
import type {
  InboxDecision,
  InboxDecisionAgent,
  InboxDecisionDraft,
  InboxGuideRef,
  InboxHealth,
  InboxListRow,
  InboxListSection,
  InboxMessage,
  InboxProject,
  InboxQuestion,
  InboxSoundSettings,
  InboxThread,
  InboxAgentId,
  InboxAgentsModel,
  InboxAnnotationRecord,
  InboxAttachmentState,
  InboxNoteAgentId,
} from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";

import { hasText, isRecord } from "./values";

export type AgentToolHost = "claude-code" | "pi" | "opencode";

/** The browser notifications as the Inbox keeps them (config.json, so they survive a port change). */
export interface NotificationSettings {
  enabled: boolean;
  /** The person answered the one-time ask with "Not now". */
  dismissed: boolean;
  /** The page origin where they last turned notifications on. */
  allowed_origin: string | null;
}

export interface ProjectFolder extends InboxProject {
  threads: number;
  unread: number;
}

export interface ListModel {
  serverSession: string;
  version: string;
  cursor: number;
  update: InboxHealth["update"];
  /** This Inbox started on a newer version than the one before it: "What's new in X" for this run. Absent from an older Inbox. */
  updated?: string | null;
  notice: string | null;
  projects: ProjectFolder[];
  project: string | null;
  sections: InboxListSection[];
  /** Questions in every project that record a decision once sent: the sidebar's Decisions count. */
  decisions_waiting: number;
}

/** GET /api/inbox/threads/archived: Settings' Archived block, newest archived first, a page at a time. */
export interface ArchivedModel {
  serverSession: string;
  cursor: number;
  project: string | null;
  /** Every project with archived threads, and how many, for the block's project filter. */
  projects: { id: string; name: string; archived: number }[];
  /** Archived threads in the filtered scope, beyond this page too. */
  total: number;
  offset: number;
  limit: number;
  threads: InboxListRow[];
}

export interface ThreadModel {
  serverSession: string;
  cursor: number;
  thread: InboxThread;
  /** The decisions this thread's questions recorded, for the "Settled: ..." lines. */
  decisions: InboxDecision[];
  /** The thread's list row, an archived thread's too (the window's list leaves those out). Absent from an older Inbox. */
  row?: InboxListRow | null;
}

/** A question that records a decision once answered and sent (the Decisions page's Waiting group). */
export interface WaitingDecision {
  question_id: string;
  message_id: string;
  thread_id: string;
  project_id: string;
  prompt: string;
  agent: InboxDecisionAgent | null;
  asked_at: string;
}

/** One project's counts for the Decisions page's project switch. */
export interface DecisionProjectCounts {
  project_id: string;
  /** Questions that record a decision once answered and sent. */
  waiting: number;
  /** Decisions that hold (state `current`). */
  settled: number;
}

export interface DecisionsModel {
  serverSession: string;
  cursor: number;
  project_id: string;
  waiting: WaitingDecision[];
  decisions: InboxDecision[];
  /** Every project's counts, for the project switch. Absent from an older Inbox. */
  project_counts?: DecisionProjectCounts[];
}

export interface ReplyResult {
  reply: unknown;
  questions: InboxQuestion[];
  replayed: boolean;
  decisions: InboxDecision[];
  decisions_refused: { key: string; code: string; message: string }[];
}

export interface UpdateSwitches {
  update_check: { on: boolean; env: boolean | null };
  auto_update: { on: boolean; env: boolean | null };
}

/** GET /api/inbox/update: what the update dialogs and Settings → About read (packages/server/inbox-updates.ts). */
export interface UpdateDetails {
  update: InboxHealth["update"];
  current: string;
  updated: string | null;
  latest: {
    version: string;
    fetched_at: string;
    published_at: string | null;
  } | null;
  check: {
    on: boolean;
    env: boolean | null;
    last_attempt_at: string | null;
    error: string | null;
  };
  auto_update: { on: boolean; env: boolean | null; supported: boolean };
  summary: string;
  flags: string[];
  command: string;
  plugin_command: string | null;
  sessions: {
    mode: string;
    project: string;
    label: string;
    started_at: string;
  }[];
  failure: { exit_code: number; log: string } | null;
  log: string;
  snoozed_until: string | null;
}

export interface WhatsNewModel {
  version: string;
  current: string;
  published_at: string | null;
  release_url: string;
  notes: string;
  skipped: { version: string; text: string }[];
}

/** "Over your tailnet" (packages/server/inbox-tailscale.ts): the switch, the address or why not, and who may open it. */
export interface TailscaleSettings {
  on: boolean;
  /** What decides it: `flag` (this run's `--tailscale`), `env` (PLANNOTATOR_INBOX_TAILSCALE), `config` (this switch), `default`. */
  source: "flag" | "env" | "config" | "default";
  /** PLANNOTATOR_INBOX_TAILSCALE when set: the switch is locked. */
  env: boolean | null;
  url: string | null;
  error: string | null;
  owner: string | null;
  allowed: string[];
  /** Serve routes pointing at the Inbox's own port (a hand-made mapping): each exposes the whole Inbox. Absent from an older Inbox. */
  exposed?: { https_port: number | null; target: string | null }[];
}

export interface SettingsModel {
  serverSession: string;
  /** Absent from an Inbox that predates "Over your tailnet". */
  tailscale?: TailscaleSettings;
  /** This page reached the Inbox through the tailnet (the switch cannot be turned on from there). */
  via?: "local" | "tailnet";
  version: string;
  port: number;
  url: string;
  mcp_url: string;
  mcp_command: string[];
  home: string;
  data_dir: string;
  inbox_tool: { hosts: Record<AgentToolHost, boolean>; env: boolean | null };
  notifications: NotificationSettings;
  /** The question sound (config.json inboxSound). Absent from an Inbox that predates it. */
  sound?: InboxSoundSettings;
  /** Settings → About: update notices and automatic updates (`env`: the env var decides). Absent from an older Inbox. */
  updates?: UpdateSwitches;
  /** Whether this Inbox serves phones (PLANNOTATOR_INBOX_PHONES): the Phones block shows only then. */
  phones: boolean;
  /**
   * Plannotator's appearance in config.json (`theme`), the value plan review
   * reads too: null when never chosen. Absent from an Inbox that predates it.
   */
  theme?: InboxThemeConfig | null;
  store: {
    dir: string;
    bytes: number;
    projects: {
      id: string;
      name: string;
      root: string;
      bytes: number;
      threads: { thread_id: string; subject: string | null; bytes: number }[];
    }[];
  };
}

/** One live agent session of a thread's project (New message, record 5.x). */
export interface LiveSession {
  session: string;
  host: string;
  started_at: string;
  last_seen_at: string;
  /** A turn runs now; null when its connection does not say. */
  busy: boolean | null;
  idle_since: string | null;
  /** It wrote in this thread. */
  wrote_thread: boolean;
}

export interface LiveSessionsModel {
  serverSession: string;
  home: string;
  project: InboxProject;
  /** The thread's own writers first. */
  sessions: LiveSession[];
  /**
   * Asked for with `?asker=`: whether the session that asked is still there
   * (with a 60 s grace, packages/server/inbox-sessions.ts). Absent from an
   * older Inbox, which reads as live.
   */
  asker?: { session: string; live: boolean };
}

/** A paired phone as the window lists it (adr/implementation/inbox-mobile.md, 7.36). */
export interface PairedDevice {
  id: string;
  name: string;
  platform: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  carriage: boolean;
}

/** An open pairing offer (7.1): the QR link and the six digits. */
export interface PairingOffer {
  offer: { code: string; expires_at: string };
  link: string;
  computer: { name: string };
  addresses: {
    tailnet: string | null;
    lan: string | null;
    fingerprint: string | null;
  };
  /** The code carries an address a phone can use (a way is on and working). Absent from an older Inbox. */
  reachable?: boolean;
}

/** What reached the door while a code showed (GET /api/inbox/pairing, packages/server/inbox-devices.ts). */
export interface PairingAttempt {
  via: "wifi" | "tailnet" | "local";
  result: "wrong_code" | "code_over_wifi" | "old_code" | "expired" | "redeemed";
  at: string;
  tries_left?: number;
  device?: string;
}

/** The last pairing offer as the window reads it: never its secret or code. */
export interface PairingOfferView {
  expires_at: string;
  state: "open" | "expired" | "closed" | "redeemed";
  tries_left: number;
  attempts: PairingAttempt[];
}

/** Step 1 of Pair a phone: what this computer can tell about each way (packages/server/inbox-pairing-checks.ts). Advisory only. */
export interface PairingChecks {
  wifi: {
    address: string | null;
    network: string | null;
    openssl: boolean;
    certificate: boolean;
    bonjour: boolean;
    firewall: "off" | "on" | "block_all" | "unknown";
  };
  tailscale: {
    /** `cli_missing`: no `tailscale` command on PATH; `no_answer`: it did not answer in time. */
    state:
      | "running"
      | "stopped"
      | "signed_out"
      | "needs_approval"
      | "starting"
      | "cli_missing"
      | "no_answer"
      | "unknown";
    login: string | null;
    https_certs: boolean | null;
    port_free: boolean | null;
    error: string | null;
  };
}

/** "Reach from my tailnet": the switch, the address while it works, and why not when it does not. */
export interface TailnetState {
  on: boolean;
  address: string | null;
  error: string | null;
}

/** "Reach from this Wi-Fi": the switch, the address and the certificate's SHA-256 while it works, whether phones can find it by Bonjour, and why not when it does not. */
export interface LanState {
  on: boolean;
  address: string | null;
  fingerprint: string | null;
  bonjour: boolean;
  error: string | null;
}

export class InboxApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "InboxApiError";
    this.status = status;
    this.code = code;
  }
}

/** Tells one of the server's answers from anything else. */
type Reads<T> = (
  body: Record<string, unknown>
) => body is T & Record<string, unknown>;

/** An answer that carries these fields, named by what the window reads from it. */
const carries =
  <T extends object>(...fields: (keyof T & string)[]): Reads<T> =>
  (body): body is T & Record<string, unknown> =>
    fields.every((field) => field in body);

const readBody = async (
  response: Response
): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await response.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
};

const readJson = async <T>(response: Response, reads: Reads<T>): Promise<T> => {
  const body = await readBody(response);
  if (!response.ok) {
    throw new InboxApiError(
      response.status,
      typeof body.code === "string" ? body.code : "error",
      typeof body.error === "string"
        ? body.error
        : `The Inbox answered ${response.status}.`
    );
  }
  if (!reads(body)) {
    throw new InboxApiError(
      response.status,
      "unexpected_answer",
      "The Inbox answered something this window cannot read."
    );
  }
  return body;
};

const get = async <T>(path: string, reads: Reads<T>): Promise<T> =>
  await readJson(
    await fetch(path, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    }),
    reads
  );

/** The serverSession every POST carries; set from the first list read. */
let pageSession: string | null = null;

export const setPageSession = (value: string): void => {
  pageSession ??= value;
};

const post = async <T>(
  path: string,
  body: Record<string, unknown>,
  reads: Reads<T>
): Promise<T> =>
  await readJson(
    await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(
        hasText(pageSession) ? { ...body, serverSession: pageSession } : body
      ),
    }),
    reads
  );

/** config.json `theme`: the mode and the palette for each half (ThemeConfig in @plannotator/core/config-types). */
export interface InboxThemeConfig {
  mode?: "light" | "dark" | "system";
  light?: string;
  dark?: string;
}

/** GET /api/inbox/search's answer (the wire is @plannotator/core/inbox-search). */
export type SearchModel = InboxSearchAnswer & {
  serverSession: string;
  recent_searches?: string[];
};

export interface SearchRequest {
  q: string;
  project?: string | null;
  status?: InboxSearchStatus | null;
  from?: InboxSearchFrom | null;
  group?: InboxSearchGroupId | null;
  offset?: number;
  limit?: number;
  /** The project open in the list: a tie boost, never a filter. */
  current?: string | null;
}

/** Search (read only). `signal` aborts a request a newer query replaced. */
export const searchInbox = async (
  request: SearchRequest,
  signal?: AbortSignal
): Promise<SearchModel> => {
  const query = new URLSearchParams({ q: request.q });
  if (hasText(request.project)) {
    query.set("project", request.project);
  }
  if (request.status) {
    query.set("status", request.status);
  }
  if (request.from) {
    query.set("from", request.from);
  }
  if (request.group) {
    query.set("group", request.group);
  }
  if ((request.offset ?? 0) !== 0) {
    query.set("offset", String(request.offset));
  }
  if ((request.limit ?? 0) !== 0) {
    query.set("limit", String(request.limit));
  }
  if (hasText(request.current)) {
    query.set("current", request.current);
  }
  return await readJson(
    await fetch(`/api/inbox/search?${query}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      ...(signal === undefined ? {} : { signal }),
    }),
    carries<SearchModel>()
  );
};

/** Remember a search the person opened a result from (the last 6), or forget them all. */
export const saveRecentSearch = async (
  input: { q: string } | { clear: true }
): Promise<{ recent_searches: string[] }> =>
  await post(
    "/api/inbox/search/recent",
    input,
    carries<{ recent_searches: string[] }>("recent_searches")
  );

export const inboxApi = {
  // Archived threads leave the window's list (Settings lists them): an older
  // window and the phone, which ask without this, still get them in Quiet.
  list: async () =>
    await get(
      "/api/inbox/threads?archived=exclude",
      carries<ListModel>("sections")
    ),
  archived: async (
    input: { project?: string | null; offset?: number; limit?: number } = {}
  ) => {
    const query = new URLSearchParams();
    if (hasText(input.project)) {
      query.set("project", input.project);
    }
    if ((input.offset ?? 0) !== 0) {
      query.set("offset", String(input.offset));
    }
    if ((input.limit ?? 0) !== 0) {
      query.set("limit", String(input.limit));
    }
    const qs = query.toString();
    return await get(
      `/api/inbox/threads/archived${qs ? `?${qs}` : ""}`,
      carries<ArchivedModel>("threads")
    );
  },
  thread: async (threadId: string) =>
    await get(
      `/api/inbox/threads/${encodeURIComponent(threadId)}`,
      carries<ThreadModel>("thread")
    ),
  settings: async () =>
    await get("/api/inbox/settings", carries<SettingsModel>("store")),
  /**
   * The person looked at the thread. `throughSeq`: the seq of the newest
   * message the window showed; the look stops there, so a message that landed
   * after the window read the thread stays new (an older Inbox ignores it).
   */
  seen: async (threadId: string, throughSeq?: number | null) =>
    await post(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/seen`,
      typeof throughSeq === "number" ? { through_seq: throughSeq } : {},
      carries<{ thread: InboxListRow }>("thread")
    ),
  /** Mark read (the thread leaves the top for Quiet, its waiting questions closed) or its Undo. */
  markRead: async (threadId: string, read: boolean) =>
    await post(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/${read ? "read" : "unread"}`,
      {},
      carries<{ thread: InboxListRow }>("thread")
    ),
  pick: async (
    messageId: string,
    key: string,
    revision: number,
    answer: QuestionAnswer | null
  ) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/picks`,
      {
        questions: [{ key, revision, answer }],
      },
      carries<{ questions: InboxQuestion[] }>("questions")
    ),
  reply: async (
    messageId: string,
    input: {
      idempotency_key: string;
      words: string;
      questions: { key: string; revision: number }[];
      feedback?: string;
      annotation_ids?: string[];
      /** Another live session takes the reply: the session that asked has ended. */
      to?: { host: string; session: string };
      /** Skip this message's questions the Send leaves unanswered (false: Keep open). */
      skip_unanswered?: boolean;
    }
  ) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/reply`,
      input,
      carries<ReplyResult>()
    ),
  /** The card's switch and its words on one question: `recording`, and `draft` on Done. */
  setDecision: async (
    messageId: string,
    key: string,
    input: { recording?: boolean; draft?: InboxDecisionDraft | null }
  ) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/decision`,
      { key, ...input },
      carries<{ question: InboxQuestion }>("question")
    ),
  decisions: async (projectId: string) =>
    await get(
      `/api/inbox/decisions?project=${encodeURIComponent(projectId)}`,
      carries<DecisionsModel>("decisions")
    ),
  retireDecision: async (id: string, version: number) =>
    await post(
      `/api/inbox/decisions/${encodeURIComponent(id)}/retire`,
      { version },
      carries<{ decision: InboxDecision }>("decision")
    ),
  replaceDecision: async (
    id: string,
    input: { version: number; text: string; reason: string }
  ) =>
    await post(
      `/api/inbox/decisions/${encodeURIComponent(id)}/replace`,
      input,
      carries<{ decision: InboxDecision; replaced: InboxDecision }>("decision")
    ),
  resolve: async (messageId: string, resolved: boolean) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/resolve`,
      { resolved },
      carries<object>()
    ),
  health: async () =>
    await get("/api/inbox/health", carries<InboxHealth>("version")),
  /** The guided review a message carries: its record and the snapshot (validated by the server, parsed again here). */
  guide: async (messageId: string) =>
    await get(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/guide`,
      carries<{ message_id: string; guide: InboxGuideRef; snapshot: unknown }>(
        "message_id"
      )
    ),
  /** The person's reviewed ticks on that guide, kept on the message. */
  saveGuideReviewed: async (messageId: string, reviewed: boolean[]) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/guide/reviewed`,
      { reviewed },
      carries<{ message_id: string; reviewed: boolean[] }>("message_id")
    ),
  /** A comment on that guide's diff (the review app's line comment), new or edited; removed through `removeAnnotation`. */
  saveGuideAnnotation: async (messageId: string, annotation: object) =>
    await post(
      `/api/inbox/messages/${encodeURIComponent(messageId)}/guide/annotations`,
      { annotation },
      carries<{ annotation: InboxAnnotationRecord }>("annotation")
    ),
  restart: async () =>
    await post("/api/inbox/restart", {}, carries<{ ok: true }>("ok")),
  // The update control: the dialogs' facts, Update now, Remind me tomorrow, Check now, What's new.
  updateDetails: async () =>
    await get("/api/inbox/update", carries<UpdateDetails>("current")),
  updateNow: async () =>
    await post(
      "/api/inbox/update",
      {},
      carries<{ ok: true; version: string; update: InboxHealth["update"] }>(
        "ok"
      )
    ),
  snoozeUpdate: async () =>
    await post(
      "/api/inbox/update/snooze",
      {},
      carries<{ ok: true; update: InboxHealth["update"] }>("ok")
    ),
  checkForUpdate: async () =>
    await post(
      "/api/inbox/update/check",
      {},
      carries<UpdateDetails & { checked: { ok: boolean; error?: string } }>(
        "current",
        "checked"
      )
    ),
  whatsNew: async (version: string) =>
    await get(
      `/api/inbox/whats-new?version=${encodeURIComponent(version)}`,
      carries<WhatsNewModel>("notes")
    ),
  saveUpdateSwitches: async (change: {
    update_check?: boolean;
    auto_update?: boolean;
  }) =>
    await post(
      "/api/inbox/settings",
      change,
      carries<{ updates: UpdateSwitches }>("updates")
    ),
  saveInboxTool: async (hosts: Partial<Record<AgentToolHost, boolean>>) =>
    await post(
      "/api/inbox/settings",
      {
        inbox_tool: hosts,
      },
      carries<{ inbox_tool: SettingsModel["inbox_tool"] }>("inbox_tool")
    ),
  saveNotifications: async (change: Partial<NotificationSettings>) =>
    await post(
      "/api/inbox/settings",
      {
        notifications: change,
      },
      carries<{ notifications: NotificationSettings }>("notifications")
    ),
  saveSound: async (change: { enabled?: boolean; volume?: number }) =>
    await post(
      "/api/inbox/settings",
      {
        sound: change,
      },
      carries<{ sound: InboxSoundSettings }>("sound")
    ),
  /** Ask to show the one-time sound dialog: `show` is true for the first page that ever asks after an update, and only that one. */
  claimSoundDialog: async () =>
    await post(
      "/api/inbox/sound/dialog",
      {},
      carries<{ show: boolean; sound: InboxSoundSettings }>("show")
    ),
  /** Plannotator's appearance, written to config.json `theme` (shared with plan review). */
  saveTheme: async (theme: InboxThemeConfig) =>
    await post(
      "/api/inbox/settings",
      {
        theme,
      },
      carries<{ theme: InboxThemeConfig | null }>("theme")
    ),
  saveTailscale: async (on: boolean, replaceExposed = false) =>
    await post(
      "/api/inbox/settings",
      {
        tailscale: replaceExposed ? { on, replace_exposed: true } : { on },
      },
      carries<{ tailscale: TailscaleSettings }>("tailscale")
    ),
  // Step 2: attachments (by id only), annotations, deleting.
  attachments: async (threadId: string) =>
    await get(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/attachments`,
      carries<AttachmentsModel>("attachments")
    ),
  view: async (attachmentId: string, version: "current" | "sent") =>
    await get(
      `/api/inbox/attachments/${encodeURIComponent(attachmentId)}/view${version === "sent" ? "?version=sent" : ""}`,
      carries<AttachmentView>("attachment")
    ),
  saveAnnotation: async (
    attachmentId: string,
    version: string,
    annotation: object
  ) =>
    await post(
      "/api/inbox/annotations",
      {
        attachment_id: attachmentId,
        version,
        annotation,
      },
      carries<{ annotation: InboxAnnotationRecord }>("annotation")
    ),
  removeAnnotation: async (id: string) =>
    await post(
      `/api/inbox/annotations/${encodeURIComponent(id)}/remove`,
      {},
      carries<{ annotation: InboxAnnotationRecord }>("annotation")
    ),
  /** Keep a marked-up image (a comment drawn on an image attachment): its path rides the comment's `images`. */
  uploadMarkup: async (image: Blob) =>
    await readJson(
      await fetch(
        `/api/inbox/markups${hasText(pageSession) ? `?serverSession=${encodeURIComponent(pageSession)}` : ""}`,
        {
          method: "POST",
          headers: {
            "Content-Type": image.type || "image/png",
            Accept: "application/json",
          },
          body: image,
        }
      ),
      carries<{ path: string; name: string; url: string }>("path")
    ),
  deleteThread: async (threadId: string) =>
    await post(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/delete`,
      {},
      carries<{ store: SettingsModel["store"] }>("store")
    ),
  // Step 8: New message to a live session of the thread's project.
  sessions: async (threadId: string, asker?: string | null) =>
    await get(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/sessions${hasText(asker) ? `?asker=${encodeURIComponent(asker)}` : ""}`,
      carries<LiveSessionsModel>("sessions")
    ),
  newMessage: async (
    threadId: string,
    input: { session: string; body: string; idempotency_key: string }
  ) =>
    await post(
      `/api/inbox/threads/${encodeURIComponent(threadId)}/message`,
      input,
      carries<{ message: InboxMessage; replayed: boolean }>("message")
    ),
  // Phones: pairing, the paired devices, the tailnet and Wi-Fi switches (packages/server/inbox-devices.ts).
  pairPhone: async () =>
    await post("/api/inbox/pairing", {}, carries<PairingOffer>("offer")),
  pairingOffer: async () =>
    await get(
      "/api/inbox/pairing",
      carries<{ offer: PairingOfferView | null }>("offer")
    ),
  /** `fresh`: skip the answer the Inbox keeps a few seconds (Check again, after a switch). */
  pairingChecks: async (fresh = false) =>
    await get(
      `/api/inbox/pairing/checks${fresh ? "?fresh=1" : ""}`,
      carries<{ checks: PairingChecks; lan: LanState; tailnet: TailnetState }>(
        "checks"
      )
    ),
  devices: async () =>
    await get(
      "/api/inbox/devices",
      carries<{ devices: PairedDevice[] }>("devices")
    ),
  removeDevice: async (id: string) =>
    await post(
      `/api/inbox/devices/${encodeURIComponent(id)}/revoke`,
      {},
      carries<{ device: PairedDevice }>("device")
    ),
  tailnet: async () =>
    await get(
      "/api/inbox/tailnet",
      carries<{ tailnet: TailnetState }>("tailnet")
    ),
  setTailnet: async (on: boolean) =>
    await post(
      "/api/inbox/tailnet",
      { on },
      carries<{ tailnet: TailnetState }>("tailnet")
    ),
  lan: async () =>
    await get("/api/inbox/lan", carries<{ lan: LanState }>("lan")),
  setLan: async (on: boolean) =>
    await post("/api/inbox/lan", { on }, carries<{ lan: LanState }>("lan")),
  /** Settings → Agents and the agent-note dialog (packages/server/inbox-agents.ts, inbox-agent-notes.ts). */
  agents: async () =>
    await get("/api/inbox/agents", carries<InboxAgentsModel>("agents")),
  saveAgent: async (
    agent: InboxAgentId,
    change: { reach?: boolean; reminder?: boolean; note?: boolean }
  ) =>
    await post(
      "/api/inbox/agents",
      { agent, ...change },
      carries<InboxAgentsModel>("agents")
    ),
  /** The note dialog's answer: `add` the ticked agents; `asked` the agents it showed (each asked once); `seen` its band showed the last run's news. */
  answerNotes: async (
    add: InboxNoteAgentId[],
    asked: InboxNoteAgentId[],
    seen: boolean
  ) =>
    await post(
      "/api/inbox/agents/notes",
      { add, asked, seen },
      carries<InboxAgentsModel & { results: InboxNoteResult[] }>(
        "agents",
        "results"
      )
    ),
  /** The note dialog's Not now: nothing is written, and the agents it showed are not asked again. */
  declineNotes: async (asked: InboxNoteAgentId[], seen: boolean) =>
    await post(
      "/api/inbox/agents/notes",
      { add: [], asked, seen },
      carries<InboxAgentsModel>("agents")
    ),
  agentsSeen: async () =>
    await post(
      "/api/inbox/agents/seen",
      {},
      carries<InboxAgentsModel>("agents")
    ),
  deleteProject: async (projectId: string) =>
    await post(
      `/api/inbox/projects/${encodeURIComponent(projectId)}/delete`,
      {},
      carries<{ store: SettingsModel["store"] }>("store")
    ),
};

/** One note the dialog asked to add: written, or why not. */
export type InboxNoteResult =
  | { ok: true; agent: InboxNoteAgentId; action: string; path: string }
  | { ok: false; agent: InboxNoteAgentId; reason: string; path: string | null };

/** One store line as the event stream carries it (packages/server/inbox.ts, `eventPayload`). */
export type InboxEvent =
  | { seq: number; kind: "project"; id: string; project: InboxProject }
  | { seq: number; kind: "message"; id: string; message: InboxMessage }
  | { seq: number; kind: "question"; id: string; question: InboxQuestion }
  | {
      seq: number;
      kind: "annotation";
      id: string;
      annotation: InboxAnnotationRecord;
    };

/** A thread's attachments as they are now, and the person's annotations waiting for a Send. */
export interface AttachmentsModel {
  serverSession: string;
  attachments: InboxAttachmentState[];
  annotations: InboxAnnotationRecord[];
}

/** One version of a file: its text, and for HTML the page as annotate serves it. */
export interface AttachmentView {
  serverSession: string;
  attachment: InboxAttachmentState;
  /** "current" or the sent version's sha256: the key annotations are stored under. */
  version: string;
  text: string;
  html: string | null;
}

/** One frame of the event stream, or null when it cannot be read. */
const readFrame = (data: unknown): unknown => {
  if (typeof data !== "string") {
    return null;
  }
  try {
    const frame: unknown = JSON.parse(data);
    return frame;
  } catch {
    return null;
  }
};

const isInboxEvent = (frame: unknown): frame is InboxEvent =>
  isRecord(frame) &&
  typeof frame.kind === "string" &&
  // The line's own record, under its kind; a kind this window does not know still counts as a line.
  (frame[frame.kind] === undefined || isRecord(frame[frame.kind]));

const isStatus = (
  frame: unknown
): frame is { update: InboxHealth["update"]; updated?: string | null } =>
  isRecord(frame);

/**
 * The server's event stream: `onRecord` for every store line after the
 * cursor (the line, for the notifications), `onStatus` for restart-to-update. EventSource reconnects on its
 * own and resumes from the last event id.
 */
export const subscribeInboxEvents = (
  cursor: number,
  handlers: {
    onRecord: (event: InboxEvent | null) => void;
    /** `updated` is undefined from an Inbox older than the field (the "What's new in X" link stays as the list said). */
    onStatus: (update: InboxHealth["update"], updated?: string | null) => void;
  }
): (() => void) => {
  const source = new EventSource(`/api/inbox/events?cursor=${cursor}`);
  source.addEventListener("record", (event: MessageEvent<unknown>) => {
    // A malformed frame still refreshes the list.
    const frame = readFrame(event.data);
    handlers.onRecord(isInboxEvent(frame) ? frame : null);
  });
  source.addEventListener("status", (event: MessageEvent<unknown>) => {
    const frame = readFrame(event.data);
    // A malformed frame changes nothing.
    if (isStatus(frame)) {
      handlers.onStatus(
        frame.update,
        "updated" in frame ? (frame.updated ?? null) : undefined
      );
    }
  });
  return () => {
    source.close();
  };
};
