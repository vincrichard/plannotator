/**
 * A local fake of the Bitbucket Cloud REST API 2.0, for tests and the
 * headless UI check. It serves the recorded responses in this directory
 * (captured from api.bitbucket.org against a throwaway workspace, then
 * anonymized: workspace "ws", repo "repo", user "Ada Reviewer") and records
 * every request it receives.
 *
 * It models one repository `ws/repo` with PR #1 (`feature/smoke` → `main`):
 * the PR's `/diff` and `/diffstat` answer with the same redirect Bitbucket
 * sends, POSTed comments are appended to the comment list, and approve /
 * request-changes flip the caller's participant state, so a test can post a
 * review and read it back.
 *
 * Credentials are checked (Basic email:token, or Bearer token) but never
 * recorded: each request records only which scheme it used.
 *
 * Run standalone: `bun tests/test-fixtures/bitbucket/fake-bitbucket.ts [port]`
 * (expects `PLANNOTATOR_BITBUCKET_EMAIL` / `PLANNOTATOR_BITBUCKET_TOKEN`).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import nodePath from "node:path";

import {
  hasText,
  isAnything,
  isListOf,
  isNumber,
  isOptional,
  isRecord,
  isShape,
  isText,
  parseAs,
} from "../../helpers/values";

const { join } = nodePath;

const DIR = import.meta.dir;
const HEAD = "c0a227ce2c516b48f1093561a903bf89f2b4282a";
const BASE = "6155635443f4e180e6eb5a4b3b9d219e3bd9cfb2";
const REPO_PREFIX = "/2.0/repositories/ws/repo";

export interface RecordedRequest {
  method: string;
  /** Path plus query, relative to the server origin. */
  path: string;
  auth: "basic" | "bearer" | "none" | "invalid";
  body?: unknown;
}

export interface FakeBitbucketOptions {
  email?: string;
  token: string;
  port?: number;
  /** Paths (inline comment `path`) whose comment POSTs fail with 400. */
  failInlinePaths?: string[];
  /** Fail every general (non-inline, non-reply) comment POST with 400. */
  failGeneralComments?: boolean;
  /** Answer POST /approve and /request-changes with this status. */
  decisionStatus?: number;
  /** Drop every file after the first N from the served diff (diffstat keeps them). */
  truncateDiffToFiles?: number;
  /** Serve at most this many comments per page, with `next` links. */
  commentsPageLen?: number;
}

export interface FakeBitbucket {
  /** API base to put in PLANNOTATOR_BITBUCKET_API_URL (ends in /2.0). */
  apiUrl: string;
  requests: RecordedRequest[];
  stop: () => void;
}

const fixture = (name: string): string =>
  readFileSync(join(DIR, name), "utf-8");

const recorded = (name: string): Record<string, unknown> =>
  parseAs(isRecord, fixture(name));

const json = (value: unknown, status = 200): Response =>
  Response.json(value, {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const error = (message: string, status: number): Response =>
  json({ type: "error", error: { message } }, status);

const truncatePatch = (patch: string, files: number): string => {
  const parts = patch.split(/(?=^diff --git )/mu);
  return parts.slice(0, files).join("");
};

/** The recorded sources end in `.txt` on disk: data as Bitbucket served it, not code of this repo. */
const storedSource = (sha: string, filePath: string): string =>
  join(
    DIR,
    "src",
    sha,
    filePath.endsWith(".ts") ? `${filePath}.txt` : filePath
  );

const COMMENTS = "/pullrequests/1/comments";

const isCommentPost = isShape({
  content: isOptional(isShape({ raw: isOptional(isText) })),
  inline: isOptional(isRecord),
  parent: isOptional(isShape({ id: isNumber })),
});

/** What the fake remembers between requests. */
interface State {
  options: FakeBitbucketOptions;
  pr: Record<string, unknown>;
  comments: unknown[];
  nextCommentId: number;
}

/** One authorized request below the repository's prefix. */
interface Call {
  state: State;
  /** The path after the repository prefix. */
  rest: string;
  url: URL;
  body: unknown;
}

/** Answers the calls it knows; null leaves the call to the next route. */
type Route = (call: Call) => Response | null;

/** The answers that are one recorded file each. */
const RECORDED = new Map([
  ["", "repository.json"],
  ["/pullrequests", "pullrequests.json"],
  ["/pullrequests/1/statuses", "statuses.json"],
]);

const readRecorded: Route = ({ rest, state }) => {
  if (rest === "/pullrequests/1") {
    return json(state.pr);
  }
  const file = RECORDED.get(rest);
  if (file !== undefined) {
    return json(recorded(file));
  }
  if (rest.startsWith("/diffstat/")) {
    return json(recorded("diffstat.json"));
  }
  return rest.startsWith("/merge-base/")
    ? json(recorded("merge-base.json"))
    : null;
};

const readDiff: Route = ({ rest, state, url }) => {
  // Same redirect shape Bitbucket answers with for a PR's diff and diffstat.
  const kind = /^\/pullrequests\/1\/(?<kind>diff|diffstat)$/u.exec(rest)?.groups
    ?.kind;
  if (kind !== undefined) {
    const spec = `ws/repo:${HEAD.slice(0, 12)}%0D${BASE.slice(0, 12)}?from_pullrequest_id=1&topic=true`;
    return new Response("", {
      status: 302,
      headers: { location: `${url.origin}${REPO_PREFIX}/${kind}/${spec}` },
    });
  }
  if (!rest.startsWith("/diff/")) {
    return null;
  }
  const patch = fixture("diff.txt");
  const files = state.options.truncateDiffToFiles;
  return new Response(
    files === undefined ? patch : truncatePatch(patch, files),
    { headers: { "content-type": "text/plain" } }
  );
};

const readCommit: Route = ({ rest }) => {
  const sha = /^\/commit\/(?<sha>[0-9a-f]+)$/u.exec(rest)?.groups?.sha;
  if (sha === undefined) {
    return null;
  }
  if (HEAD.startsWith(sha)) {
    return json(recorded("commit-head.json"));
  }
  return BASE.startsWith(sha)
    ? json(recorded("commit-base.json"))
    : error("Commit not found", 404);
};

const readSource: Route = ({ rest, url }) => {
  const { sha, path } =
    /^\/src\/(?<sha>[0-9a-f]{40})\/(?<path>.+)$/u.exec(rest)?.groups ?? {};
  if (sha === undefined || path === undefined) {
    return null;
  }
  const filePath = decodeURIComponent(path);
  const local = storedSource(sha, filePath);
  if (
    filePath.includes("..") ||
    !existsSync(local) ||
    !statSync(local).isFile()
  ) {
    return error(`No such file or directory: ${filePath}`, 404);
  }
  if (url.searchParams.get("format") === "meta") {
    return json({
      ...recorded("src-meta-dot-png.json"),
      path: filePath,
      escaped_path: filePath,
      size: statSync(local).size,
    });
  }
  return new Response(readFileSync(local), {
    headers: { "content-type": "application/octet-stream" },
  });
};

const listComments: Route = ({ rest, state, url }) => {
  if (rest !== COMMENTS) {
    return null;
  }
  const { comments, options } = state;
  const pagelen =
    options.commentsPageLen ?? Number(url.searchParams.get("pagelen") ?? 10);
  const page = Number(url.searchParams.get("page") ?? 1);
  const hasNext = page * pagelen < comments.length;
  return json({
    values: comments.slice((page - 1) * pagelen, page * pagelen),
    pagelen,
    size: comments.length,
    page,
    ...(hasNext
      ? {
          next: `${url.origin}${REPO_PREFIX}${COMMENTS}?pagelen=${pagelen}&page=${page + 1}`,
        }
      : {}),
  });
};

const createComment: Route = ({ body, rest, state }) => {
  if (rest !== COMMENTS) {
    return null;
  }
  const { comments, options } = state;
  const post = isCommentPost(body) ? body : undefined;
  const raw = post?.content?.raw;
  if (post === undefined || !hasText(raw)) {
    return error("content: This field is required.", 400);
  }
  const { inline, parent } = post;
  if (
    inline &&
    options.failInlinePaths?.some((path) => path === inline.path) === true
  ) {
    return error("Invalid inline comment anchor", 400);
  }
  if (!inline && !parent && options.failGeneralComments === true) {
    return error("Comment rejected", 400);
  }
  const id = state.nextCommentId;
  state.nextCommentId += 1;
  // The template is an inline comment: its own anchor and parent never leak into a new one.
  const {
    inline: _inline,
    parent: _parent,
    ...template
  } = recorded("comment-created-inline.json");
  const created = {
    ...template,
    id,
    content: {
      ...(isRecord(template.content) ? template.content : {}),
      raw,
      html: `<p>${raw}</p>`,
    },
    ...(inline
      ? {
          inline: {
            from: null,
            to: null,
            start_from: null,
            start_to: null,
            ...inline,
          },
        }
      : {}),
    ...(parent ? { parent: { id: parent.id } } : {}),
    links: {
      ...(isRecord(template.links) ? template.links : {}),
      html: {
        href: `https://bitbucket.org/ws/repo/pull-requests/1/_/diff#comment-${id}`,
      },
    },
  };
  comments.push(created);
  return json(created, 201);
};

const decide: Route = ({ rest, state }) => {
  const approved = rest === "/pullrequests/1/approve";
  if (!approved && rest !== "/pullrequests/1/request-changes") {
    return null;
  }
  const status = state.options.decisionStatus ?? 0;
  if (status >= 400) {
    return error(
      "Pull request changes cannot be requested because the pull request has already been merged.",
      status
    );
  }
  const participant = {
    ...recorded("approve-participant.json"),
    approved,
    state: approved ? "approved" : "changes_requested",
    participated_on: new Date().toISOString(),
  };
  state.pr.participants = [participant];
  return json(participant);
};

const ROUTES: Record<string, readonly Route[]> = {
  GET: [readRecorded, readDiff, readCommit, readSource, listComments],
  POST: [createComment, decide],
};

/** A POSTed body: parsed JSON, the text itself when it is not JSON, undefined when empty. */
const parsePosted = (text: string): unknown => {
  try {
    const value: unknown = text === "" ? undefined : JSON.parse(text);
    return value;
  } catch {
    return text;
  }
};

export const startFakeBitbucket = (
  options: FakeBitbucketOptions
): FakeBitbucket => {
  const requests: RecordedRequest[] = [];
  const { values } = parseAs(
    isShape({ values: isListOf(isAnything) }),
    fixture("comments.json")
  );
  const state: State = {
    options,
    pr: recorded("pullrequest.json"),
    comments: values,
    nextCommentId: 900_000_001,
  };

  const expectedBasic = hasText(options.email)
    ? `Basic ${btoa(`${options.email}:${options.token}`)}`
    : null;

  const authOf = (req: Request): RecordedRequest["auth"] => {
    const header = req.headers.get("authorization");
    if (!hasText(header)) {
      return "none";
    }
    if (header === expectedBasic) {
      return "basic";
    }
    if (header === `Bearer ${options.token}`) {
      return "bearer";
    }
    return "invalid";
  };

  const server = Bun.serve({
    port: options.port ?? 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const { pathname: path } = url;
      const auth = authOf(req);
      const body =
        req.method === "POST" ? parsePosted(await req.text()) : undefined;
      requests.push({
        method: req.method,
        path: `${path}${url.search}`,
        auth,
        ...(body === undefined ? {} : { body }),
      });

      if (auth === "none" || auth === "invalid") {
        return new Response("", {
          status: 401,
          headers: { "www-authenticate": 'Basic realm="Bitbucket.org HTTP"' },
        });
      }
      if (req.method === "GET" && path === "/2.0/user") {
        return json(recorded("user.json"));
      }
      if (path.startsWith(REPO_PREFIX)) {
        const rest = path.slice(REPO_PREFIX.length);
        for (const route of ROUTES[req.method] ?? []) {
          const answer = route({ state, rest, url, body });
          if (answer) {
            return answer;
          }
        }
      }
      return error("Resource not found", 404);
    },
  });

  return {
    apiUrl: `http://127.0.0.1:${server.port}/2.0`,
    requests,
    stop: () => {
      void server.stop(true);
    },
  };
};

if (import.meta.main) {
  const token = process.env.PLANNOTATOR_BITBUCKET_TOKEN;
  if (!hasText(token)) {
    console.error(
      "Set PLANNOTATOR_BITBUCKET_TOKEN (and optionally PLANNOTATOR_BITBUCKET_EMAIL) to the fake credentials."
    );
    process.exit(2);
  }
  const email = process.env.PLANNOTATOR_BITBUCKET_EMAIL;
  const fake = startFakeBitbucket({
    token,
    ...(email === undefined ? {} : { email }),
    port: Number(process.argv[2] ?? 0),
  });
  console.log(fake.apiUrl);
  process.on("SIGINT", () => {
    console.error(
      JSON.stringify(
        fake.requests.filter((r) => r.method === "POST"),
        null,
        2
      )
    );
    fake.stop();
    process.exit(0);
  });
}
