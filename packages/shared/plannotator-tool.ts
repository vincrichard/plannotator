/**
 * The `plannotator` agent tool: the one contract every host that can deliver
 * a reviewer's decision LATER registers, so an agent asked to "open this in
 * plannotator" calls a tool that returns at once instead of running the CLI
 * and blocking on it.
 *
 * Hosts: the Claude Code mod (`apps/hook/hooks/mod/tool.ts` keeps a copy,
 * because a hooks module may import only its own folder; `tool.test.ts` there
 * fails when the two differ). Pi registers it with `pi.registerTool`
 * (apps/pi-extension/index.ts, vendored as generated/plannotator-tool.ts).
 * The OpenCode 2 plugin registers it with `tools.add`
 * (`apps/opencode-plugin/plannotator-tool.ts`, which imports this file).
 *
 * Agent-run CLI commands: `plannotatorCommandToToolInput` turns a shell
 * command (`plannotator annotate x.md --gate --json`) into the tool input that
 * opens the same thing, so a host that can answer a shell call (the Claude
 * Code mod's Bash `tool.call`) gives an agent that reached for the CLI the
 * tool's experience.
 *
 * A host validates the call with `parsePlannotatorToolInput`, turns it into
 * the words its slash command would carry with `plannotatorToolArgs`, launches
 * the session the way that slash command does, and answers with
 * `plannotatorToolOpenedText` (or the startup error). Plan review is not part
 * of the tool: it stays on each host's plan-exit hook or tool.
 *
 * Contract v2 (agent sessions, 0.29): every review a host opens has a session
 * id (`pn-` + 6 hex, a short alias of the host's launch id) that the opened
 * text and the first line of its decision message name
 * (`plannotatorDecisionHeading`). `list` reports the reviews the agent's own
 * session opened and `close` closes them (`plannotatorToolListText`,
 * `plannotatorToolCloseText`); a host resolves an id only among its own
 * session's reviews. `target` takes a list of files for annotate: one review,
 * in that order (a bundle; `plannotatorToolArgs` passes the paths as the
 * CLI's arguments, which open a bundle when every one is an existing file).
 * A host whose CLI predates bundles recognizes its refusal
 * (`isOlderCliBundleRefusal`) and answers
 * `PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT`. Replying to a single comment is
 * not part of the contract yet: it comes back with the comment loop.
 *
 * Targets: every decision heading and opened text also names the review's
 * FULL target (`plannotatorTargetLines`: the absolute path, URL, bundle files,
 * reviewed directory or PR URL) as the server that shows the review resolved
 * it, and hosts tell same-named open reviews apart with
 * `plannotatorDistinctSubjects`. A subject alone (`QUESTIONS.md`) can name two
 * different files.
 *
 * Pure and dependency-free: everything below the CONTRACT marker is copied
 * byte for byte into the Claude Code mod.
 */

// --- CONTRACT (copied verbatim into apps/hook/hooks/mod/tool.ts) ---

export const PLANNOTATOR_TOOL_NAME = "plannotator";

export type PlannotatorToolAction =
  | "annotate"
  | "review"
  | "last"
  | "list"
  | "close";

/** The actions that open a review page. */
export type PlannotatorToolOpenAction = "annotate" | "review" | "last";

export interface PlannotatorToolInput {
  action: PlannotatorToolAction;
  /**
   * annotate: one file, folder or URL, or (contract v2) several files as a
   * list, in the order they should be read. A one-item list is returned as a
   * plain string and exact duplicates are dropped, so a list here always has
   * two or more entries. review: a directory or PR URL (string only).
   */
  target?: string | string[];
  gate?: boolean;
  options?: { base?: string; markdown?: boolean };
  /** close: a session id (`pn-` + 6 hex, as the results name it) or "all". */
  session?: string;
}

export const PLANNOTATOR_TOOL_DESCRIPTION = [
  "Open Plannotator, the browser review UI, for the user, and return at once. Also lists and closes the reviews opened in this conversation (by this tool or the user's /plannotator-* commands).",
  '- action "annotate": annotate a file (markdown, text, config, HTML), a folder, or a URL; `target` is required. Pass a list as `target` to review several files together, in the order you want them read. `gate: true` adds an Approve button for an explicit sign-off. `options.markdown: true` converts HTML or a URL to markdown first.',
  '- action "review": review code changes; `target` is an optional repository directory or a GitHub/GitLab/Bitbucket pull request URL (default: the current repository). `options.base` sets the compare branch or ref (git only).',
  '- action "last": annotate your own last assistant message; no target.',
  '- action "list": the reviews opened in this conversation that are still open, one line each: session id, what it shows, url, age, state, and how many comments the reviewer has not sent yet.',
  '- action "close": close a review opened in this conversation that is no longer needed; `session` is its id (pn-...) or "all". Nothing is sent to you, and the reviewer\'s unsent comments stay saved as a draft. Plan reviews are not closed this way: they end with the reviewer\'s decision.',
  "Opening only opens the page and names its session id (pn-...). The reviewer's feedback arrives later as a message in this conversation that names the same id, so end your turn after opening and wait for it. Use this tool instead of running the `plannotator` CLI. Plan review is not done with this tool: it opens by itself when you exit plan mode.",
].join("\n");

export const PLANNOTATOR_TOOL_INPUT_SCHEMA = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["annotate", "review", "last", "list", "close"],
      description:
        "What to do: open a file/folder/URL to annotate, code changes or a PR to review, or your last message; list your open reviews; close one.",
    },
    target: {
      anyOf: [
        { type: "string" },
        { type: "array", items: { type: "string" }, minItems: 1 },
      ],
      description:
        "annotate: the file, folder or URL (required), or a list of file paths to review together in that order. review: a repository directory or PR URL (optional). Other actions: not used.",
    },
    gate: {
      type: "boolean",
      description:
        "annotate only: show an Approve button so the reviewer can sign off explicitly.",
    },
    options: {
      type: "object",
      properties: {
        base: {
          type: "string",
          description:
            "review only: the branch or ref to compare against (git).",
        },
        markdown: {
          type: "boolean",
          description:
            "annotate only: convert an HTML file or URL to markdown before annotating.",
        },
      },
      additionalProperties: false,
    },
    session: {
      type: "string",
      description:
        'close: the session id (pn-...) of a review opened in this conversation, or "all".',
    },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

/** Longest target or base accepted; a real path or URL is far shorter. */
export const PLANNOTATOR_TOOL_MAX_TEXT = 4096;

/**
 * A session id as every host names it: `pn-` and six lowercase hex digits, a
 * short alias of the host's own launch id. Hosts resolve an id only among the
 * reviews their own agent session opened.
 */
export const PLANNOTATOR_SESSION_ID_PREFIX = "pn-";

const SESSION_ID = /^(?:pn-)?(?<hex>[0-9a-f]{6})$/iu;

/** `pn-3f2a9c` from an id the agent typed (`pn-3F2A9C`, `3f2a9c`), or null when it is not one. */
export const normalizePlannotatorSessionId = (value: string): string | null => {
  const hex = SESSION_ID.exec(value.trim())?.groups?.hex;
  return hex === undefined
    ? null
    : `${PLANNOTATOR_SESSION_ID_PREFIX}${hex.toLowerCase()}`;
};

/** The session id for six hex digits a host drew for its launch. */
export const plannotatorSessionId = (hex6: string): string =>
  `${PLANNOTATOR_SESSION_ID_PREFIX}${hex6.toLowerCase()}`;

const TOOL_KEYS: ReadonlySet<string> = new Set([
  "action",
  "target",
  "gate",
  "options",
  "session",
]);
const OPTION_KEYS: ReadonlySet<string> = new Set(["base", "markdown"]);
const ACTIONS: readonly PlannotatorToolAction[] = [
  "annotate",
  "review",
  "last",
  "list",
  "close",
];

export type PlannotatorToolParse =
  | { ok: true; input: PlannotatorToolInput }
  | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasText = (value: string | null | undefined): value is string =>
  value !== undefined && value !== null && value !== "";

/** One field of a call, read: its value, or why the call is refused. */
type Field<T> = { ok: true; value: T } | { ok: false; error: string };

const refuse = (error: string): { ok: false; error: string } => ({
  ok: false,
  error,
});

/** An ASCII control character (U+0000 to U+001F, U+007F); the C1 range is not one here. */
const ASCII_CONTROL = /(?![\u0080-\u009F])\p{Cc}/u;

/** A string the CLI can take as one argument, trimmed: no control characters, never read as a flag. */
const readWord = (name: string, value: unknown): Field<string> => {
  if (typeof value !== "string") {
    return refuse(`${name} must be a string`);
  }
  const word = value.trim();
  if (word === "") {
    return refuse(`${name} must not be empty`);
  }
  if (value.length > PLANNOTATOR_TOOL_MAX_TEXT) {
    return refuse(
      `${name} is longer than ${PLANNOTATOR_TOOL_MAX_TEXT} characters`
    );
  }
  if (ASCII_CONTROL.test(value)) {
    return refuse(`${name} must not contain control characters or line breaks`);
  }
  if (word.startsWith("-")) {
    return refuse(`${name} must not start with "-"`);
  }
  return { ok: true, value: word };
};

/** Whether the action opens a page (and so takes target, gate, options). */
export const isPlannotatorToolOpenAction = (
  action: PlannotatorToolAction
): action is PlannotatorToolOpenAction =>
  action === "annotate" || action === "review" || action === "last";

const readTargetList = (
  action: PlannotatorToolAction,
  list: readonly unknown[]
): Field<string | string[]> => {
  if (action !== "annotate") {
    return refuse('a list of targets is for action "annotate" only');
  }
  const targets = new Set<string>();
  for (const [index, item] of list.entries()) {
    const word = readWord(`target[${index}]`, item);
    if (!word.ok) {
      return word;
    }
    targets.add(word.value);
  }
  const [first, ...others] = targets;
  if (first === undefined) {
    return refuse("target must not be an empty list");
  }
  return { ok: true, value: others.length === 0 ? first : [first, ...others] };
};

const readTarget = (
  action: PlannotatorToolAction,
  target: unknown
): Field<string | string[] | undefined> => {
  if (target === undefined) {
    return action === "annotate"
      ? refuse('action "annotate" needs a target (a file, folder or URL)')
      : { ok: true, value: undefined };
  }
  if (!isPlannotatorToolOpenAction(action) || action === "last") {
    return refuse(`action "${action}" takes no target`);
  }
  return Array.isArray(target)
    ? readTargetList(action, target)
    : readWord("target", target);
};

/** An on/off field only annotate takes; a `false` the action ignores is allowed. */
const readAnnotateSwitch = (
  action: PlannotatorToolAction,
  name: string,
  value: unknown
): Field<boolean> => {
  if (value === undefined) {
    return { ok: true, value: false };
  }
  if (typeof value !== "boolean") {
    return refuse(`${name} must be true or false`);
  }
  if (value && action !== "annotate") {
    return refuse(`${name} is for action "annotate" only`);
  }
  return { ok: true, value };
};

const readBase = (
  action: PlannotatorToolAction,
  value: unknown
): Field<string | undefined> => {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (action !== "review") {
    return refuse('options.base is for action "review" only');
  }
  const base = readWord("options.base", value);
  return base.ok && /\s/u.test(base.value)
    ? refuse("options.base must not contain spaces")
    : base;
};

const readOptions = (
  action: PlannotatorToolAction,
  options: unknown
): Field<PlannotatorToolInput["options"]> => {
  if (options === undefined) {
    return { ok: true, value: undefined };
  }
  if (!isRecord(options)) {
    return refuse("options must be an object");
  }
  const unknownKey = Object.keys(options).find((key) => !OPTION_KEYS.has(key));
  if (unknownKey !== undefined) {
    return refuse(`unknown option "${unknownKey}"`);
  }
  const base = readBase(action, options.base);
  if (!base.ok) {
    return base;
  }
  const markdown = readAnnotateSwitch(
    action,
    "options.markdown",
    options.markdown
  );
  if (!markdown.ok) {
    return markdown;
  }
  const value = {
    ...(base.value === undefined ? {} : { base: base.value }),
    ...(markdown.value ? { markdown: true } : {}),
  };
  return { ok: true, value: Object.keys(value).length > 0 ? value : undefined };
};

const readSession = (
  action: PlannotatorToolAction,
  session: unknown
): Field<string | undefined> => {
  if (session === undefined) {
    return action === "close"
      ? refuse(
          'action "close" needs a session (the pn-... id a result named, or "all")'
        )
      : { ok: true, value: undefined };
  }
  if (action !== "close") {
    return refuse('session is for action "close" only');
  }
  if (typeof session !== "string") {
    return refuse("session must be a string");
  }
  const id =
    session.trim().toLowerCase() === "all"
      ? "all"
      : normalizePlannotatorSessionId(session);
  return id === null
    ? refuse('session must be a session id such as "pn-3f2a9c" or "all"')
    : { ok: true, value: id };
};

const readToolCall = (call: unknown): Field<PlannotatorToolInput> => {
  if (!isRecord(call)) {
    return refuse("the input must be an object");
  }
  const unknownKey = Object.keys(call).find((key) => !TOOL_KEYS.has(key));
  if (unknownKey !== undefined) {
    return refuse(`unknown field "${unknownKey}"`);
  }
  const action = ACTIONS.find((known) => known === call.action);
  if (action === undefined) {
    return refuse(
      'action must be "annotate", "review", "last", "list" or "close"'
    );
  }
  const target = readTarget(action, call.target);
  if (!target.ok) {
    return target;
  }
  const gate = readAnnotateSwitch(action, "gate", call.gate);
  if (!gate.ok) {
    return gate;
  }
  const options = readOptions(action, call.options);
  if (!options.ok) {
    return options;
  }
  const session = readSession(action, call.session);
  if (!session.ok) {
    return session;
  }
  return {
    ok: true,
    value: {
      action,
      ...(target.value === undefined ? {} : { target: target.value }),
      ...(gate.value ? { gate: true } : {}),
      ...(options.value === undefined ? {} : { options: options.value }),
      ...(session.value === undefined ? {} : { session: session.value }),
    },
  };
};

/**
 * Validates a tool call strictly: unknown keys, wrong types, and a field the
 * action does not take are errors (a `false` the action ignores is allowed,
 * since models often fill defaults). The error text is for the model.
 */
export const parsePlannotatorToolInput = (
  value: unknown
): PlannotatorToolParse => {
  const call = readToolCall(value);
  return call.ok
    ? { ok: true, input: call.value }
    : { ok: false, error: `Invalid plannotator call: ${call.error}.` };
};

/** The files of an annotate call, in order (one or several). */
export const plannotatorToolTargets = (
  input: PlannotatorToolInput
): string[] => {
  if (input.target === undefined) {
    return [];
  }
  return Array.isArray(input.target) ? [...input.target] : [input.target];
};

/**
 * Whether a shell word reads as a file path rather than prose: it has a path
 * separator, starts with `~`, `.` or `@`, or ends in a file extension. A URL
 * is not a path. Pure: nothing is looked up on disk.
 */
export const looksLikeFilePath = (word: string): boolean => {
  if (/^https?:\/\//iu.test(word)) {
    return false;
  }
  if (/[\\/]/u.test(word) || /^[~.@]/u.test(word)) {
    return true;
  }
  return /\.[A-Za-z0-9]{1,12}$/u.test(word);
};

/**
 * The arguments the matching slash command would carry (`/plannotator-annotate
 * <these>`), one argument per element, never re-split. A list of annotate
 * targets passes a bare word as `./word`, so the CLI reads every entry as a
 * path. `last` has none, and neither do the actions that open nothing (list,
 * close).
 */
export const plannotatorToolArgs = (input: PlannotatorToolInput): string[] => {
  if (input.action === "annotate") {
    return [
      // A list is files named by their paths, so every entry is passed as
      // one: a bare word becomes `./word`. The CLI then refuses a list with a
      // missing file instead of reading the bare word as prose.
      ...(Array.isArray(input.target)
        ? input.target.map((target) =>
            looksLikeFilePath(target) || /^https?:\/\//iu.test(target)
              ? target
              : `./${target}`
          )
        : plannotatorToolTargets(input)),
      ...(input.gate === true ? ["--gate"] : []),
      ...(input.options?.markdown === true ? ["--markdown"] : []),
    ];
  }
  if (input.action === "review") {
    return [
      ...(hasText(input.options?.base) ? ["--base", input.options.base] : []),
      ...plannotatorToolTargets(input),
    ];
  }
  return [];
};

/**
 * What a review is OF, in full: the absolute file or folder path, the URL, the
 * files of a bundle (in review order), the reviewed directory or the PR URL.
 * Taken from the server that shows (and later submits) the review, never
 * guessed from the words the agent typed: two files can share a name.
 */
export type PlannotatorTarget = string | readonly string[];

/**
 * The line(s) naming a review's full target: `Target: /abs/path/notes.md`, or
 * for several files `Targets:` and one `- path` line each. Empty for no target
 * (the last-message surface has none). Every decision message and the tool's
 * opened text carry it, so an agent never has to guess which of two
 * same-named files a decision is about.
 */
export const plannotatorTargetLines = (
  target: PlannotatorTarget | undefined
): string => {
  if (target === undefined) {
    return "";
  }
  if (typeof target === "string") {
    return target.trim() ? `Target: ${target}` : "";
  }
  const paths = target.filter((path) => path.trim() !== "");
  if (paths.length === 0) {
    return "";
  }
  if (paths.length === 1) {
    return `Target: ${paths[0]}`;
  }
  return ["Targets:", ...paths.map((path) => `- ${path}`)].join("\n");
};

/**
 * The tool's result once the session is open (`url`) or still starting (no
 * url). `sessionId` leads it when given; `target` (the full path or URL the
 * server opened, when known) follows it.
 */
export const plannotatorToolOpenedText = (
  subject: string,
  url: string | undefined,
  gate: boolean,
  sessionId?: string,
  target?: PlannotatorTarget
): string => {
  const where = hasText(url)
    ? `Opened ${subject} in Plannotator: ${url}`
    : `Plannotator is starting for ${subject}; it opens in the browser when ready.`;
  const outcome = gate
    ? "If they approve, an approval message arrives; if they send annotations, the feedback arrives. Closing it sends nothing."
    : "When they send annotations, the feedback arrives. Closing it with nothing to send sends nothing.";
  const targetLines = plannotatorTargetLines(target);
  return [
    ...(hasText(sessionId) ? [`Session: ${sessionId}`] : []),
    ...(targetLines ? [targetLines] : []),
    where,
    'The reviewer is looking at it now. End your turn now and wait: their decision arrives later as a message in this conversation that starts with "Plannotator:".',
    outcome,
    "Do not poll, reopen it, or run the plannotator CLI for this session.",
  ].join("\n");
};

/**
 * The outcome a decision heading names for a code review the reviewer posted
 * straight to the PR platform (GitHub, GitLab, Bitbucket): the same words on
 * every host that delivers it as a message.
 */
export const PLANNOTATOR_OUTCOME_REVIEW_POSTED = "Review posted";

/**
 * The first line of every decision message a host delivers: what was
 * reviewed, its session id, and the outcome (`Feedback · 3 comments`). With a
 * `target` (the full path, URL or files the SUBMITTING server reviewed) the
 * heading is followed by its `Target:` line(s), so even a bare approval names
 * exactly which file it approves.
 */
export const plannotatorDecisionHeading = (
  subject: string,
  sessionId: string | undefined,
  outcome: string,
  target?: PlannotatorTarget
): string => {
  const heading = `Plannotator: ${subject}${hasText(sessionId) ? ` (${sessionId})` : ""} — ${outcome}.`;
  const targetLines = plannotatorTargetLines(target);
  return targetLines ? `${heading}\n${targetLines}` : heading;
};

const PR_URL_PATTERN =
  /^https?:\/\/[^\s/]+\/.+\/(?:pull|pull-requests|merge_requests)\/(?<number>\d+)\b/iu;

/** How a pull request URL is named (`PR #12`, `MR !12`), or null when the target is not one. */
export const plannotatorPrSubject = (
  target: PlannotatorTarget | undefined
): string | null => {
  if (typeof target !== "string") {
    return null;
  }
  const number = PR_URL_PATTERN.exec(target)?.groups?.number;
  if (number === undefined) {
    return null;
  }
  return /merge_requests/iu.test(target) ? `MR !${number}` : `PR #${number}`;
};

/** A path or URL without surrounding space or trailing separators. */
const trimmedTarget = (value: string): string =>
  value.trim().replace(/[\\/]+$/u, "");

/** A target as a list of trimmed entries, trailing separators dropped. */
const targetEntries = (target: PlannotatorTarget): string[] =>
  (typeof target === "string" ? [target] : [...target]).map(trimmedTarget);

/** Whether two targets name the same thing (a list compares entry by entry, in order). */
export const plannotatorSameTarget = (
  a: PlannotatorTarget | undefined,
  b: PlannotatorTarget | undefined
): boolean => {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  const left = targetEntries(a);
  const right = targetEntries(b);
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
};

/**
 * The subject a decision is headed with: the launch's own, unless the
 * decision is about a DIFFERENT pull request than the launch opened (the
 * reviewer switched PRs in place), which is then named itself.
 */
export const plannotatorDecisionSubject = (
  subject: string,
  launchTarget: PlannotatorTarget | undefined,
  decisionTarget: PlannotatorTarget | undefined
): string => {
  if (
    decisionTarget === undefined ||
    plannotatorSameTarget(launchTarget, decisionTarget)
  ) {
    return subject;
  }
  return plannotatorPrSubject(decisionTarget) ?? subject;
};

const pathSegments = (path: string): string[] =>
  path.split(/[\\/]+/u).filter((segment) => segment !== "");

const tailOf = (segments: readonly string[], depth: number): string =>
  segments.slice(-depth).join("/");

/** How many trailing segments, two at least, set `segments` apart from every one of `others`. */
const distinctDepth = (
  segments: readonly string[],
  others: readonly (readonly string[])[]
): number => {
  const isShared = (depth: number): boolean =>
    others.some((other) => tailOf(other, depth) === tailOf(segments, depth));
  let depth = 2;
  while (depth < segments.length && isShared(depth)) {
    depth += 1;
  }
  return depth;
};

/**
 * Subjects that tell open reviews apart. Reviews whose subjects are equal and
 * whose targets are different paths (two `QUESTIONS.md` in different folders)
 * are each named by the shortest trailing part of their path, two segments at
 * least, that none of the others shares (`releases-2026-10-04/QUESTIONS.md`).
 * A subject that ends in the path's last segment keeps its other words
 * (`changes in app/web`). Every other subject is returned as is, in order.
 */
export const plannotatorDistinctSubjects = (
  reviews: readonly { subject: string; target?: PlannotatorTarget }[]
): string[] => {
  const subjects = reviews.map((review) => review.subject);
  const groups = new Map<
    string,
    { index: number; path: string; segments: string[] }[]
  >();
  for (const [index, { subject, target }] of reviews.entries()) {
    if (typeof target === "string" && !/^https?:\/\//iu.test(target)) {
      const segments = pathSegments(trimmedTarget(target));
      const group = groups.get(subject) ?? [];
      group.push({ index, path: segments.join("/"), segments });
      groups.set(subject, group);
    }
  }
  for (const [subject, members] of groups) {
    for (const { index, path, segments } of members) {
      const others = members.filter((other) => other.path !== path);
      const last = segments.at(-1);
      if (others.length > 0 && hasText(last) && subject.endsWith(last)) {
        const depth = distinctDepth(
          segments,
          others.map((other) => other.segments)
        );
        subjects[index] =
          `${subject.slice(0, subject.length - last.length)}${tailOf(segments, depth)}`;
      }
    }
  }
  return subjects;
};

/** What a host answers a list of several files with when its Plannotator CLI is too old to open them as one review. */
export const PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT =
  "Plannotator did not open: the installed Plannotator is too old to open several files at once. Ask the user to update Plannotator to open several files at once, or open them one at a time for now.";

/**
 * The line a CLI that opens bundles adds to its "Ambiguous annotate
 * arguments" error (`ANNOTATE_BUNDLE_HINT` in annotate-target.ts; copied here
 * because this section must stay dependency-free).
 */
export const PLANNOTATOR_BUNDLE_HINT_LINE =
  "To review several files together, pass only their paths: plannotator annotate a.md b.html";

/**
 * Whether a CLI's startup error for several file paths is an OLDER CLI's
 * refusal: its ambiguity error without the bundle hint a current CLI adds. A
 * host that sent a list of paths answers `PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT`
 * then, instead of showing an error that tells the agent to pick one file.
 */
export const isOlderCliBundleRefusal = (errorText: string): boolean =>
  errorText.includes("Ambiguous annotate arguments:") &&
  !errorText.includes(PLANNOTATOR_BUNDLE_HINT_LINE);

/** The file name of a path, for subjects (either separator). */
const fileNameOf = (path: string): string => {
  const trimmed = path.replace(/[\\/]+$/u, "");
  return (
    trimmed.slice(
      Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1
    ) || trimmed
  );
};

/**
 * What a review of several files is called wherever one line names it: the
 * tool's result, the decision heading, the session list. Up to three file
 * names, then a count of the rest: "3 files: spec.md, mock.html, notes.md",
 * "5 files: a.md, b.md, c.md +2 more".
 */
export const plannotatorBundleSubject = (paths: readonly string[]): string => {
  const names = paths.map(fileNameOf);
  const rest = names.length - 3;
  return `${names.length} files: ${names.slice(0, 3).join(", ")}${rest > 0 ? ` +${rest} more` : ""}`;
};

/**
 * A subject from the target the CLI reports it opened (the ready line, the
 * result record), for the kinds whose subject names what was opened:
 * annotate (the file name, a URL's host, or a bundle's file names) and
 * review (`PR #12` / `MR !12`, or `changes in <directory>`). Null when the
 * target names nothing usable; the host then keeps the subject it built from
 * the typed words, as it must for an older CLI that reports no target. Typed
 * words are not trusted for this when a target is known: the CLI ignores a
 * stray `.` or prose words beside a file, so `annotate . a.md` opens a.md.
 */
export const plannotatorTargetSubject = (
  kind: "annotate" | "review",
  target: PlannotatorTarget | undefined
): string | null => {
  if (target === undefined) {
    return null;
  }
  const entries = (typeof target === "string" ? [target] : [...target]).filter(
    (entry) => entry.trim() !== ""
  );
  if (kind === "annotate" && entries.length > 1) {
    return plannotatorBundleSubject(entries);
  }
  const [only] = entries;
  if (only === undefined || entries.length > 1) {
    return null;
  }
  if (kind === "review") {
    const pr = plannotatorPrSubject(only);
    if (pr !== null) {
      return pr;
    }
    if (/^https?:\/\//iu.test(only)) {
      return null;
    }
    const name = fileNameOf(only);
    return name ? `changes in ${name}` : null;
  }
  if (/^https?:\/\//iu.test(only)) {
    try {
      return new URL(only).host || only;
    } catch {
      return only;
    }
  }
  return fileNameOf(only) || null;
};

/** One open review, as `list` reports it. */
export interface PlannotatorSessionSummary {
  id: string;
  kind: "plan" | "annotate" | "review" | "last";
  /** What it shows: the file(s), folder, URL, PR, or "local changes". */
  subject: string;
  url?: string;
  ageMs: number;
  /** starting: the server is not up yet. open: waiting for the reviewer. decided: the reviewer decided and it is closing. */
  state: "starting" | "open" | "decided";
  /** Comments the reviewer wrote and has not sent; null when the server cannot say (an older Plannotator). */
  unsent: number | null;
}

const ageText = (ms: number): string => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) {
    return "under a minute";
  }
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    return `${hours} h`;
  }
  return `${Math.floor(hours / 24)} days`;
};

/** `list`'s result: one line per open review, or a sentence when there is none. */
export const plannotatorToolListText = (
  sessions: readonly PlannotatorSessionSummary[]
): string => {
  if (sessions.length === 0) {
    return "No open Plannotator reviews from this conversation.";
  }
  const lines = sessions.map((session) =>
    [
      session.id,
      session.kind,
      session.subject,
      session.url ?? "no url yet",
      ageText(session.ageMs),
      session.state,
      `unsent: ${session.unsent ?? "unknown"}`,
    ].join(" · ")
  );
  const plans = sessions.some((session) => session.kind === "plan");
  return [
    `${sessions.length} open Plannotator ${sessions.length === 1 ? "review" : "reviews"} from this conversation:`,
    ...lines,
    plans
      ? 'Close one you no longer need with action "close" and its session id. Plan reviews close only with the reviewer\'s decision.'
      : 'Close one you no longer need with action "close" and its session id.',
  ].join("\n");
};

/** How one `close` went, for `plannotatorToolCloseText`. */
export type PlannotatorCloseOutcome =
  | { id: string; subject: string; closed: true; unsent: number | null }
  | {
      id: string;
      subject: string;
      closed: false;
      reason: "plan" | "decided" | "failed";
      detail?: string;
    };

const savedText = (unsent: number | null): string => {
  if (unsent === null) {
    return "any unsent comments stay saved as a draft";
  }
  if (unsent === 0) {
    return "no unsent comments";
  }
  return `${unsent} unsent ${unsent === 1 ? "comment" : "comments"} saved as a draft`;
};

/** One line of `close`'s result: how it went for one review. */
const closeLine = (outcome: PlannotatorCloseOutcome): string => {
  const name = `${outcome.subject} (${outcome.id})`;
  if (outcome.closed) {
    return `Closed ${name}: ${savedText(outcome.unsent)}.`;
  }
  if (outcome.reason === "plan") {
    return `Not closed: ${name} is a plan review; it ends with the reviewer's decision.`;
  }
  if (outcome.reason === "decided") {
    return `Not closed: ${name} was already decided; its decision arrives as a message.`;
  }
  return `Could not close ${name}${hasText(outcome.detail) ? `: ${outcome.detail}` : ""}.`;
};

/** `close`'s result. Nothing is sent to the agent later for a review it closed. */
export const plannotatorToolCloseText = (
  outcomes: readonly PlannotatorCloseOutcome[]
): string => {
  if (outcomes.length === 0) {
    return "No open Plannotator reviews from this conversation to close.";
  }
  const lines = outcomes.map(closeLine);
  const closedAny = outcomes.some((outcome) => outcome.closed);
  return closedAny
    ? [...lines, "Nothing more arrives for a review you closed."].join("\n")
    : lines.join("\n");
};

/** `close` naming a session this conversation did not open (or that already ended). */
export const plannotatorUnknownSessionText = (id: string): string =>
  `No open Plannotator review ${id} from this conversation. Call the plannotator tool with action "list" to see yours.`;

/** What one step of the shell splitter read: the text it adds to the word, and where the next step starts. */
interface ShellPiece {
  text: string;
  next: number;
}

/** What the shell would expand or treat as syntax outside quotes. */
const SHELL_SYNTAX = ";&|<>()$`*?[{}\n\r";

/** The text of a single-quoted part, literal up to its closing quote; null when there is none. */
const readSingleQuoted = (input: string, start: number): ShellPiece | null => {
  const end = input.indexOf("'", start);
  return end === -1 ? null : { text: input.slice(start, end), next: end + 1 };
};

/** The text of a double-quoted part; null when the shell would expand something in it, or it never ends. */
const readDoubleQuoted = (input: string, start: number): ShellPiece | null => {
  let text = "";
  for (let index = start; index < input.length; index += 1) {
    const char = input.charAt(index);
    const after = input.charAt(index + 1);
    if (char === '"') {
      return { text, next: index + 1 };
    }
    if (char === "$" || char === "`") {
      return null;
    }
    if (char === "\\" && after !== "" && '"\\$`'.includes(after)) {
      text += after;
      index += 1;
    } else {
      text += char;
    }
  }
  return null;
};

/** One character outside quotes; null for shell syntax. `startsWord`: nothing of the word was read yet. */
const readUnquoted = (
  input: string,
  index: number,
  startsWord: boolean
): ShellPiece | null => {
  const char = input.charAt(index);
  const after = input.charAt(index + 1);
  if (char === "\\" && after !== "") {
    // A backslash before a line break joins lines: not one simple word.
    return after === "\n" || after === "\r"
      ? null
      : { text: after, next: index + 2 };
  }
  const isComment = startsWord && char === "#";
  const isOtherHome = startsWord && char === "~" && /[^/\s]/u.test(after);
  return SHELL_SYNTAX.includes(char) || isComment || isOtherHome
    ? null
    : { text: char, next: index + 1 };
};

const readShellPiece = (
  input: string,
  index: number,
  startsWord: boolean
): ShellPiece | null => {
  const char = input.charAt(index);
  if (char === "'") {
    return readSingleQuoted(input, index + 1);
  }
  return char === '"'
    ? readDoubleQuoted(input, index + 1)
    : readUnquoted(input, index, startsWord);
};

/**
 * The words of `command` when it is ONE simple command a shell would run
 * without interpreting anything; null otherwise.
 *
 * Quoting follows the slash commands' splitter (`splitShellWords`): whitespace
 * separates, single quotes are literal, double quotes group (a backslash
 * escapes `"`, `\`, `$` and a backtick inside them), a backslash outside quotes
 * escapes the next character. Where that splitter tolerates, this refuses:
 * anything the shell would expand or treat as syntax makes the result null, so
 * a word here is exactly the argument the program would have received. That
 * is: an unquoted operator or redirect (`; & | < > ( )`), a line break, `$`
 * or a backtick outside single quotes, an unquoted glob or brace (`* ? [ { }`),
 * a `#` that starts a word (a comment), a `~` that starts a word other than
 * `~` or `~/...` (the CLIs expand those two themselves), and an unterminated
 * quote.
 */
export const simpleShellCommandWords = (command: string): string[] | null => {
  const input = command.trim();
  const words: string[] = [];
  /** The word being read; null between words (`""` is a word of its own). */
  let word: string | null = null;
  let index = 0;
  while (index < input.length) {
    if (/[^\S\n\r]/u.test(input.charAt(index))) {
      if (word !== null) {
        words.push(word);
        word = null;
      }
      index += 1;
      continue;
    }
    const piece = readShellPiece(input, index, word === null);
    if (piece === null) {
      return null;
    }
    word = `${word ?? ""}${piece.text}`;
    index = piece.next;
  }
  return word === null ? words : [...words, word];
};

/**
 * Annotate flags for a script that reads the CLI's own channels: the exit
 * code and stdout record of a strict gate (`--require-approval`,
 * `--result-file`) or the hook-shaped stdout (`--hook`). A host that starts
 * the CLI detached and delivers the decision later as a message has no caller
 * reading any of them, so the reviewer's decision would be lost. Such a host
 * refuses annotate words carrying one (`scriptOnlyAnnotateFlag`), and the
 * shell take-over below leaves a command carrying one to run as written.
 */
export const SCRIPT_ONLY_ANNOTATE_FLAGS: readonly string[] = [
  "--require-approval",
  "--result-file",
  "--hook",
];

/** The first script-only annotate flag among the words, or null. */
export const scriptOnlyAnnotateFlag = (
  words: readonly string[]
): string | null =>
  words.find((word) => SCRIPT_ONLY_ANNOTATE_FLAGS.includes(word)) ?? null;

/** What a detached host answers when the user's annotate words carry a script-only flag. */
export const scriptOnlyAnnotateFlagText = (flag: string): string =>
  `Plannotator did not open: ${flag} is for scripts that read the CLI's exit code or result file, ` +
  "and here your decision comes back as a message instead, so nothing would read it. " +
  `Run \`plannotator annotate <file> --gate --json ${flag === "--result-file" ? "--result-file <path>" : flag}\` in a terminal, ` +
  `or drop ${SCRIPT_ONLY_ANNOTATE_FLAGS.join(" / ")} to annotate here.`;

const COMMAND_ACTIONS: ReadonlyMap<string, PlannotatorToolOpenAction> = new Map(
  [
    ["annotate", "annotate"],
    ["review", "review"],
    ["annotate-last", "last"],
    ["last", "last"],
  ]
);

/** The words after `plannotator <subcommand>`, as far as the tool represents them. */
interface CommandWords {
  targets: string[];
  gate: boolean;
  markdown: boolean;
  base: string | undefined;
}

/** Null when a word is a flag the tool does not represent for this action, or a repeated one. */
const readCommandWords = (
  action: PlannotatorToolOpenAction,
  words: readonly string[]
): CommandWords | null => {
  const read: CommandWords = {
    targets: [],
    gate: false,
    markdown: false,
    base: undefined,
  };
  const seen = new Set<string>();
  const rest = words.values();
  for (const word of rest) {
    if (!word.startsWith("-")) {
      read.targets.push(word);
      continue;
    }
    if (seen.has(word)) {
      return null;
    }
    seen.add(word);
    if (word === "--gate" && action === "annotate") {
      read.gate = true;
    } else if (word === "--markdown" && action === "annotate") {
      read.markdown = true;
    } else if (word === "--base" && action === "review") {
      const { value } = rest.next();
      if (value === undefined || value.startsWith("-")) {
        return null;
      }
      read.base = value;
    } else if (word !== "--json") {
      return null;
    }
  }
  return read;
};

/**
 * An agent's shell command (a Bash tool call) as the `plannotator` tool call
 * that opens the same thing, or null when the command is not one to take over.
 *
 * A host that can deliver decisions later answers such a command itself,
 * through the same launch as the tool, instead of running the blocking CLI:
 * the agent gets the tool's experience (the page opens, the turn ends, the
 * decision arrives as a message, Ask AI asks this session) even when it reached
 * for the CLI.
 *
 * Taken over: one simple command (see `simpleShellCommandWords`) whose first
 * word is exactly `plannotator` (the installed binary on PATH; a path such as
 * `./plannotator` is a dev build and runs for real), with subcommand
 * `annotate`, `review`, `annotate-last` or `last`, carrying only what the tool
 * represents: annotate `<target>` (or several targets that all read as file
 * paths, `looksLikeFilePath`, which become `target: [...]`, a review of
 * several files) plus `--gate` and `--markdown`; review `[target]` plus
 * `--base <ref>`; last with no arguments. `--json` is accepted and dropped
 * (the decision arrives as a message, not on stdout). The result passes
 * `parsePlannotatorToolInput`.
 *
 * Everything else is null and runs as written: other subcommands, any other
 * flag (`--require-approval`, `--result-file`, `--hook`, `--tailscale`,
 * `--static`, `--app`, `--no-jina`, `--help`, ...), a repeated flag, several
 * targets that are not all file paths (or for review), an environment prefix,
 * and any shell syntax (`cd x && ...`,
 * pipes, redirects, substitutions), so scripted strict gates keep the CLI.
 */
export const plannotatorCommandToToolInput = (
  command: string
): PlannotatorToolInput | null => {
  const [program, subcommand, ...rest] = simpleShellCommandWords(command) ?? [];
  if (program !== "plannotator" || subcommand === undefined) {
    return null;
  }
  const action = COMMAND_ACTIONS.get(subcommand);
  if (action === undefined || scriptOnlyAnnotateFlag(rest) !== null) {
    return null;
  }
  const read = readCommandWords(action, rest);
  if (read === null) {
    return null;
  }
  const { targets, gate, markdown, base } = read;
  // Several targets are taken over only as a review of several files:
  // annotate, and every word a file path. Anything else (prose around a
  // path, which the CLI's tolerant resolution reads) runs as written.
  if (
    targets.length > 1 &&
    (action !== "annotate" || !targets.every(looksLikeFilePath))
  ) {
    return null;
  }
  const [first, ...more] = targets;
  const parsed = parsePlannotatorToolInput({
    action,
    // One target is a plain string: a list is a review of several files.
    ...(first === undefined
      ? {}
      : { target: more.length > 0 ? targets : first }),
    ...(gate ? { gate } : {}),
    options: {
      ...(markdown ? { markdown } : {}),
      ...(base === undefined ? {} : { base }),
    },
  });
  return parsed.ok ? parsed.input : null;
};
