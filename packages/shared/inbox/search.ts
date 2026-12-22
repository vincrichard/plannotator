import {
  inboxSearchRanges,
  inboxSearchSnippet,
  inboxSearchTerms,
  scanInboxSearchTokens,
  tokenizeInboxSearchText,
  INBOX_SEARCH_BROWSE_LIMIT,
  INBOX_SEARCH_CAPS,
  INBOX_SEARCH_GROUPS,
  INBOX_SEARCH_LIMIT_MAX,
  INBOX_SEARCH_RECENT_THREADS,
} from "@plannotator/core/inbox-search";
/**
 * Plannotator Inbox search: an in-memory inverted index over the store,
 * built lazily on the first search in slices that yield, and kept current
 * from the store's lines. The design of record is the approved "inbox-search"
 * brief (owner approval 2026-10-13; not in this repo); what a build here
 * needs from it is in CLAUDE.md ("Search" under "Plannotator Inbox").
 *
 * What is indexed, one document each:
 *   thread    its subject (the current one, following a replaced question's
 *             subject) and thread name (title fields), its project's name
 *   message   an agent message's body as text (question blocks, images and
 *             link targets dropped; code kept as text), each question's
 *             prompt, context, choice labels and the person's answer, the
 *             agent's name; the person's own reply words (not the generated
 *             "Answered N questions." line, not the answers section); the
 *             Inbox's own notes (set aside, reopened) are not indexed
 *   file      an attachment's name (title) and the last two path segments
 *   guide     a guided review's title
 *   decision  its text (title) and reason
 *   project   its name (title) and root
 *
 * Text rules (normalization, tokens, ranges, snippets) are
 * @plannotator/core/inbox-search, which the window shares.
 *
 * A query's terms must all match, the last one as a prefix. Ranking inside a
 * group: the match tier (the terms as a phrase, then every term as a whole
 * word, then the last as a prefix; inside a tier a match in title fields
 * first), then open before archived, then the project the person searches
 * from (ties only, never a filter), then the newest.
 */
import type {
  InboxSearchAnswer,
  InboxSearchFrom,
  InboxSearchGroupId,
  InboxSearchProjectRef,
  InboxSearchQuery,
  InboxSearchRow,
  InboxSearchThreadRow,
} from "@plannotator/core/inbox-search";
import { inboxAgentName, isInboxNote } from "@plannotator/core/inbox-types";
import type {
  InboxDecision,
  InboxLine,
  InboxListRow,
  InboxMessage,
  InboxProject,
  InboxQuestion,
  InboxSectionId,
} from "@plannotator/core/inbox-types";
import {
  findQuestionBlocks,
  QUESTION_ANSWERS_HEADING,
} from "@plannotator/core/question-block";
import type { QuestionAnswer } from "@plannotator/core/question-block";

import { required, hasValue } from "../project.ts";
import {
  intersection,
  union,
  fromCallback,
  sequential,
  attempts,
} from "../single-flight";
import { inboxRowArchived } from "./list";
import { Bytes } from "./search-bytes";
import {
  canPrefixId,
  fnvString,
  ID_BUCKETS,
  ID_PREFIX_KEEP,
  ID_PREFIX_LENGTH,
  isIdLikeToken,
  Postings,
  Vocabulary,
} from "./search-vocabulary";
import type { InboxStore } from "./store";

// The wire (answers, rows, the query) is @plannotator/core/inbox-search's, so the window reads it without this package.
export {
  INBOX_SEARCH_BROWSE_LIMIT,
  INBOX_SEARCH_CAPS,
  INBOX_SEARCH_GROUPS,
  INBOX_SEARCH_LIMIT_MAX,
  INBOX_SEARCH_RECENT_THREADS,
  INBOX_SEARCH_STATUSES,
  type InboxSearchAnswer,
  type InboxSearchDecisionRow,
  type InboxSearchFileRow,
  type InboxSearchFrom,
  type InboxSearchGroupId,
  type InboxSearchMessageRow,
  type InboxSearchProjectRef,
  type InboxSearchProjectRow,
  type InboxSearchQuery,
  type InboxSearchRow,
  type InboxSearchStatus,
  type InboxSearchThreadRow,
} from "@plannotator/core/inbox-search";

// ─────────────────────────────── Text ───────────────────────────────

const ANSWERS_HEADING_LINE = new RegExp(
  `^#{1,6}\\s+${QUESTION_ANSWERS_HEADING}\\s*$`,
  "u"
);

/** A line with something `plainInline` rewrites. */
const INLINE_MARKUP = /[[<*_~`|]/u;

/** Inline markdown as plain text: images out, link labels kept (targets dropped), tags and emphasis marks out, code kept. */
const plainInline = (text: string): string =>
  text
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replaceAll(/\[(?<text>[^\]]*)\]\([^)]*\)/gu, "$1")
    .replaceAll(
      /\[\[(?<page>[^\]|]*)(?:\|(?<label>[^\]]*))?\]\]/gu,
      (_m, target: string, label?: string) => label ?? target
    )
    .replaceAll(/<(?:https?|mailto):[^>\s]*>/gu, "")
    .replaceAll(/<\/?[A-Za-z][^>]*>/gu, "")
    .replaceAll(
      /(?<lead>^|[^\w*~])(?<mark>\*\*|__|~~|\*)(?=\S)(?<text>[^\n]*?\S)\k<mark>(?=$|[\s,;:!?)\]"'.])/gu,
      "$1$3"
    )
    .replaceAll(/`+/gu, "");

/** `inboxSearchBodyText`'s lines, one at a time (the index tokenizes them without joining them). */
export const forEachInboxSearchBodyLine = (
  markdown: string,
  visit: (line: string) => void
): void => {
  const skips = markdown.includes(":::question")
    ? findQuestionBlocks(markdown, { frontmatter: false }).map(
        (b) => [b.startLine, b.endLine] as const
      )
    : [];
  let fence: string | null = null;
  let lineNo = 0;
  for (let at = 0; at <= markdown.length;) {
    let next = markdown.indexOf("\n", at);
    if (next < 0) {
      next = markdown.length;
    }
    let raw = markdown.slice(at, next);
    at = next + 1;
    lineNo += 1;
    if (raw.endsWith("\r")) {
      raw = raw.slice(0, -1);
    }
    const currentLine = lineNo;
    if (skips.some(([from, to]) => currentLine >= from && currentLine <= to)) {
      continue;
    }
    const line = raw.trim();
    if (fence !== null) {
      if (line.startsWith(fence)) {
        fence = null;
      } else {
        visit(raw);
      }
      continue;
    }
    if (line.length === 0) {
      continue;
    }
    const first = line[0]?.codePointAt(0) ?? Number.NaN;
    if (first === 0x60 || first === 0x7e) {
      const open = /^(?<fence>`{3,}|~{3,})/u.exec(line);
      if (open) {
        fence = required(open[1]);
        continue;
      }
    }
    // Most lines are prose: only a line that starts with a mark, or holds inline markup, is rewritten.
    const marked = isMarkupStart(first);

    if (
      marked &&
      (/^:{3,}/u.test(line) ||
        /^[-*_]{3,}$/u.test(line) ||
        /^\|?\s*:?-{3,}/u.test(line))
    ) {
      continue;
    }
    let text = marked
      ? line
          .replace(/^#{1,6}\s+/u, "")
          .replace(/^>\s?/u, "")
          .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, "")
      : line;
    if (INLINE_MARKUP.test(text)) {
      text = plainInline(text.replaceAll("|", " "));
    }
    visit(text);
  }
};

/**
 * A message's markdown as the text search reads and snippets show: question
 * blocks out (their prompts, choices and answers are indexed on the
 * question), fences' markers out and their code kept, block marks out,
 * table pipes as spaces, link labels kept and targets dropped, images out.
 */
export const inboxSearchBodyText = (markdown: string): string => {
  const out: string[] = [];
  forEachInboxSearchBodyLine(markdown, (line) => {
    out.push(line);
  });
  return out.join("\n").trim();
};

/** The person's own words in a reply: not the generated first line, not the answers section. */
export const inboxSearchReplyText = (body: string): string => {
  const lines = body.split(/\r?\n/u);
  const at = lines.findIndex((line) => ANSWERS_HEADING_LINE.test(line.trim()));
  const kept = (at === -1 ? lines : lines.slice(0, at)).join("\n");
  return inboxSearchBodyText(
    kept.replace(
      /^\s*(?:Answered \d+ questions?(?:, skipped \d+)?|Skipped \d+ questions?)\.\s*/u,
      ""
    )
  );
};

const answerText = (answer: QuestionAnswer | null): string => {
  if (!answer || answer.skipped === true) {
    return "";
  }
  const parts = [...answer.selected];
  if (hasValue(answer.other)) {
    parts.push(answer.other);
  }
  if (hasValue(answer.text)) {
    parts.push(answer.text);
  }
  return parts.join(", ");
};

const fileFolder = (path: string): string | null => {
  const parts = path.split(/[\\/]+/u).filter(Boolean);
  return parts.length >= 2 ? (parts.at(-2) ?? null) : null;
};

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1
    ? name
        .slice(dot + 1)
        .toLowerCase()
        .slice(0, 8)
    : "file";
};

/** Marks as the wire carries them: [start, length]. */
const toMarks = (ranges: readonly [number, number][]): [number, number][] =>
  ranges.map(([a, b]) => [a, b - a]);

// ─────────────────────────────── Index ───────────────────────────────

type DocType = "thread" | "message" | "file" | "guide" | "decision" | "project";

interface Doc {
  key: string;
  type: DocType;
  /** The record's id (thread root, message, attachment, guide's message, decision, project). */
  ref: string;
  threadId: string | null;
  projectId: string;
  at: number;
  /** Who wrote it, for From (a thread's comes from its facts). */
  from: InboxSearchFrom | null;
  /**
   * The token sequence as varints (token ids; 0 separates fields, so a phrase
   * never spans two). Title fields come first. Most ids are small, so most
   * tokens take one byte.
   */
  tokens: Uint8Array;
  /** Tokens in the sequence, separators included. */
  count: number;
  /** How many leading tokens are the title fields. */
  titleLen: number;
  /** What the fields were made from (their changeable parts): a re-index that changes nothing is skipped. */
  sig: string;
}

/** Facts of a thread that filters and ranking read, from its list row; cached until a line touches the thread. */
interface ThreadFacts {
  projectId: string;
  section: InboxSectionId;
  archived: boolean;
  lastAt: string;
  subject: string;
  threadName: string | null;
  agent: boolean;
  me: boolean;
}

/** A field: text, or a message body read line by line as `inboxSearchBodyText` reads it. */
type Field = string | { body: string };

interface FieldSet {
  title: Field[];
  other: Field[];
}

export interface InboxSearchIndexOptions {
  /** How long a build slice works before it yields (default 5 ms: the slice that ends with a long message, or a collection, still stays under the brief's 8 ms). */
  sliceMs?: number;
  /** Yield between slices (default setImmediate, else setTimeout 0). */
  yieldNow?: () => Promise<void>;
  now?: () => number;
}

const defaultYield = async (): Promise<void> => {
  await fromCallback((resolve) => {
    if (typeof setImmediate === "function") {
      setImmediate(resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });
};

/** What a build or a flush measured (the window never sees it; tests and the benchmark read it). */
export interface InboxSearchBuildStats {
  docs: number;
  threads: number;
  tokens: number;
  vocabulary: number;
  /** Shared ids in use by id-like tokens (hashes, ULIDs, timestamps; see search-vocabulary.ts). */
  idBuckets: number;
  /** The index's memory, roughly (`indexBytes`). */
  indexBytes: number;
  slices: number;
  longestSliceMs: number;
  /** Slices that ran past 8 ms (the brief's bound): a collection or a long message at the end of a slice. */
  slicesOver8Ms: number;
  totalMs: number;
}

/** `termOf`'s flag on an id bucket: its token is followed by the id's tail (`ID_TAIL_*`). */
const BUCKET_FLAG = 0x1_00;

const ID_TAIL_COMPLETE = 0x10;

/**
 * After an id bucket's token, the id's tail: a flags byte (the number of
 * characters kept, 0 to 12, plus `ID_TAIL_COMPLETE` when they are the whole
 * id), then for a number (none kept) the bits of its hash above its bucket's,
 * for an id longer than 12 characters the high 21 bits of its hash, both as
 * varints, then the characters.
 */
const ID_TAIL_KEPT = 0x0f;

/** Whether `count` bytes at `at` equal `chars`' first `count`. */
const sameBytes = (
  bytes: Uint8Array,
  at: number,
  chars: Uint8Array,
  count: number
): boolean => {
  for (let k = 0; k < count; k += 1) {
    if (bytes[at + k] !== chars[k]) {
      return false;
    }
  }
  return true;
};

/** What `readIdTail` found: the terms the id matched, and how. */
const tail = { bits: 0, wholeLast: false, prefix: false, hashOnly: 0 };

/**
 * Read an id's tail at `p` (`ID_TAIL_*`), compare it with the query's id
 * terms into `tail`, and return the position after it. Only bucket tokens
 * come here, so the scanners' loops stay as fast as for words.
 */
const readIdTail = (
  bytes: Uint8Array,
  offset: number,
  id: number,
  ids: IdQuery | null
): number => {
  let p = offset;
  const flags = bytes[p] ?? 0;
  p += 1;
  const kept = intersection(flags, ID_TAIL_KEPT);
  const complete = intersection(flags, ID_TAIL_COMPLETE) !== 0;
  let high = -1;
  if (!complete) {
    high = bytes[p] ?? 0;
    p += 1;
    if (high >= 128) {
      high %= 128;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p] ?? 0;
        p += 1;
        high += (b % 128) * 2 ** shift;
        shift += 7;
      } while (b >= 128);
    }
  }
  const at = p;
  tail.bits = 0;
  tail.wholeLast = false;
  tail.prefix = false;
  tail.hashOnly = 0;
  if (ids) {
    for (const w of ids.whole) {
      if (w.bucket !== id) {
        continue;
      }
      // A number by its hash; a short id by all its characters; a longer one by its first 12 and 21 bits of its hash.
      const same = (() => {
        if (kept === 0) {
          return high === w.high;
        }
        if (complete) {
          return w.length === kept && sameBytes(bytes, at, w.chars, kept);
        }
        return (
          w.length > ID_PREFIX_KEEP &&
          high === w.hashBits &&
          sameBytes(bytes, at, w.chars, ID_PREFIX_KEEP)
        );
      })();
      if (!same) {
        continue;
      }
      tail.bits = union(tail.bits, w.bit);
      if (w.hashOnly) {
        tail.hashOnly = union(tail.hashOnly, w.bit);
      }
      if (w.last) {
        tail.wholeLast = true;
      }
    }
    const { prefix } = ids;
    if (
      prefix !== null &&
      kept >= prefix.length &&
      sameBytes(bytes, at, prefix, prefix.length)
    ) {
      tail.bits = union(tail.bits, ids.prefixBit);
      tail.prefix = true;
    }
  }
  return at + kept;
};

/** Any of the first `titleLen` tokens is a word term (one word, no id terms). */
const scanTitle = (
  bytes: Uint8Array,
  titleLen: number,
  termOf: Uint16Array
): boolean => {
  let p = 0;
  for (let t = 0; t < titleLen; t += 1) {
    let id = bytes[p] ?? 0;
    p += 1;
    if (id >= 128) {
      id %= 128;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p] ?? 0;
        p += 1;
        id += (b % 128) * 2 ** shift;
        shift += 7;
      } while (b >= 128);
    }
    const m = termOf[id] ?? 0;
    if (m === 0) {
      continue;
    }
    if (m >= BUCKET_FLAG) {
      p = readIdTail(bytes, p, id, null);
    } else {
      return true;
    }
  }
  return false;
};

/**
 * One pass over a document's tokens for several terms. `termOf[id]` holds,
 * as bits, the terms a word matches (the last term's bit on every word it
 * prefixes); an id bucket's bits come from comparing the hash bits and the
 * first characters after it with the query's (`ids`, `readIdTail`). `run`
 * holds which prefixes of the query end at the current token, so a phrase is
 * found without looking ahead. Returns -1 when a term is missing, else the
 * tier (3 phrase, 2 every term whole, 1 the last as a prefix), plus 4 when
 * the title fields hold every term, plus 8 when the last term matched only as
 * the start of an id, plus the bits of the id terms matched by hash bits only
 * shifted left by 8 (the text confirms those).
 */
const scanDocument = (
  bytes: Uint8Array,
  titleLen: number,
  termOf: Uint16Array,
  lastExact: number,
  lastBit: number,
  all: number,
  ids: IdQuery | null
): number => {
  const { length } = bytes;
  let seen = 0;
  let seenTitle = 0;
  let whole = false;
  let phrase = false;
  let lastOther = false;
  let lastAsIdPrefix = false;
  let hashOnly = 0;
  let run = 0;
  let p = 0;
  let t = 0;
  const readLongId = (initial: number) => {
    let id = initial;
    if (id >= 128) {
      id %= 128;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p] ?? 0;
        p += 1;
        id += (b % 128) * 2 ** shift;
        shift += 7;
      } while (b >= 128);
    }
    return id;
  };
  const recordMatch = (bits: number) => {
    if (bits !== 0) {
      seen = union(seen, bits);
      if (t < titleLen) {
        seenTitle = union(seenTitle, bits);
      }
      if (intersection(run, lastBit) !== 0 && lastBit > 1) {
        phrase = true;
      }
    }
  };
  while (p < length) {
    let id = bytes[p] ?? 0;
    p += 1;
    id = readLongId(id);

    let m = termOf[id] ?? 0;
    if (m !== 0) {
      if (m >= BUCKET_FLAG) {
        p = readIdTail(bytes, p, id, ids);
        m = tail.bits;
        if (tail.wholeLast) {
          whole = true;
          lastOther = true;
        }
        if (tail.prefix) {
          lastAsIdPrefix = true;
        }
        hashOnly = union(hashOnly, tail.hashOnly);
      } else {
        if (id === lastExact) {
          whole = true;
        }
        if (intersection(m, lastBit) !== 0) {
          lastOther = true;
        }
      }
    }
    run = intersection(run * 2 + 1, m);
    recordMatch(m);

    t += 1;
    if (phrase && whole && t >= titleLen && seen === all) {
      break;
    }
  }
  if (seen !== all) {
    return -1;
  }
  return (
    (() => {
      if (phrase) {
        return 3;
      }
      if (whole) {
        return 2;
      }
      return 1;
    })() +
    (seenTitle === all ? 4 : 0) +
    (!lastOther && lastAsIdPrefix ? 8 : 0) +
    hashOnly * 256
  );
};

/**
 * An ASCII term as a token in text, case-insensitive: a whole token
 * (`whole`), else a token's start. Tokens end at anything but an ASCII letter
 * or digit, as the tokenizer's ASCII scan does.
 */
const tokenPattern = (term: string, whole: boolean): RegExp => {
  const escaped = term.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![A-Za-z0-9])${escaped}${whole ? "(?![A-Za-z0-9])" : ""}`,
    "iu"
  );
};

/** A body longer than this is read only around its first hit when a row is drawn. */
const ROW_TEXT_WINDOW_FROM = 64 * 1024;

const ROW_TEXT_WINDOW_SIDE = 4096;

/**
 * The part of a long message body a row needs: the whole lines about 4 KB
 * either side of the first place a term appears as a token (case-insensitive;
 * the last term as a token's start, so `re` centres on `retry`, not `there`),
 * so a row for a 2 MB log costs what one for a short message does. The whole
 * body when it is short, when a term is not plain ASCII (folding can match it
 * in ways a case-insensitive search cannot), or when no term is found as
 * written.
 */
const nearFirstHit = (body: string, terms: readonly string[]): string => {
  if (body.length <= ROW_TEXT_WINDOW_FROM) {
    return body;
  }
  let first = -1;
  for (const [i, term] of terms.entries()) {
    if (!/^[\u0020-\u007E]+$/u.test(term)) {
      return body;
    }
    const at = body.search(tokenPattern(term, i < terms.length - 1));
    if (at >= 0 && (first < 0 || at < first)) {
      first = at;
    }
  }
  if (first < 0) {
    return body;
  }
  const start =
    first <= ROW_TEXT_WINDOW_SIDE
      ? 0
      : body.lastIndexOf("\n", first - ROW_TEXT_WINDOW_SIDE) + 1;
  const end = body.indexOf("\n", first + ROW_TEXT_WINDOW_SIDE);
  return body.slice(start, end === -1 ? body.length : end);
};
const better = (
  a: { doc: number; score: number },
  b: { doc: number; score: number }
) => b.score - a.score || a.doc - b.doc;

/** The best `k` hits, best first (ties: the older document first, so the order is total). A partial selection when `k` is small. */
const topOf = (
  list: { doc: number; score: number }[],
  k: number
): { doc: number; score: number }[] => {
  if (k > 64 || list.length <= k * 4) {
    return list.toSorted(better).slice(0, k);
  }
  const best: { doc: number; score: number }[] = [];
  for (const hit of list) {
    const worst = best[k - 1];
    if (best.length === k && worst !== undefined && better(hit, worst) >= 0) {
      continue;
    }
    let i = best.length === k ? k - 1 : best.length;
    if (best.length < k) {
      best.push(hit);
    }
    while (i > 0) {
      const prev = best[i - 1];
      if (prev === undefined || better(hit, prev) >= 0) {
        break;
      }
      best[i] = prev;
      i -= 1;
    }
    best[i] = hit;
  }
  return best;
};

const questionTexts = (question: InboxQuestion): string[] =>
  [
    question.prompt,
    question.context ?? "",
    ...question.choices.map((c) => c.label),
    answerText(question.answer),
  ].filter(Boolean);

/** The kind chip: the file's extension (`md`, `pdf`, `png`, `log`), else its kind. */
const fileKind = (kind: string, name: string): string => {
  const extension = extensionOf(name);
  if (extension !== "file") {
    return extension;
  }
  return kind === "markdown" ? "md" : kind;
};

/**
 * Project names as the person reads them: the store's names (`inboxProjectLabels`:
 * the folder's real name, with its parent folder when two match), never the slug.
 */
export const projectLabels = (
  projects: readonly InboxProject[]
): Map<string, InboxSearchProjectRef> =>
  new Map(
    projects.map((project) => [
      project.id,
      { id: project.id, name: project.name },
    ])
  );

const score = (
  tier: number,
  title: boolean,
  archived: boolean,
  current: boolean,
  at: number
): number =>
  (((tier * 2 + (title ? 1 : 0)) * 2 + (archived ? 0 : 1)) * 2 +
    (current ? 1 : 0)) *
    1e13 +
  Math.max(0, Math.min(at, 9.99e12));

export class InboxSearchIndex {
  private readonly store: InboxStore;
  private readonly sliceMs: number;
  private readonly yieldNow: () => Promise<void>;
  private readonly now: () => number;

  private docs: (Doc | null)[] = [];
  private byKey = new Map<string, number>();
  private dead = 0;
  /** Token ids (0 is the field separator; id-like tokens share buckets) and each id's documents in increasing order (a document number is never reused). See search-vocabulary.ts. */
  private vocab = new Vocabulary();
  private postings = new Postings();
  private facts = new Map<string, ThreadFacts>();
  /** Project names as indexed into thread documents, to notice a rename. */
  private projectNames = new Map<string, string>();

  private built = false;
  private building: Promise<void> | null = null;
  private generation = 0;
  private reloadsSeen = -1;
  private buildTotal = 0;
  private stats: InboxSearchBuildStats | null = null;

  private readonly dirtyThreads = new Set<string>();
  private readonly dirtyMessages = new Set<string>();
  private readonly dirtyDecisions = new Set<string>();
  private readonly dirtyProjects = new Set<string>();
  private unsubscribe: (() => void) | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  // Query scratch, reused.
  private mark = new Int32Array(0);
  private epoch = 0;
  /**
   * Per id, the query terms it matches as bits (a query has at most 8 terms),
   * and `BUCKET_FLAG` kept on every id bucket: in a document's tokens a bucket
   * id is followed by the id's two hashes (`put`).
   */
  private termOf = new Uint16Array(0);
  /** Ids below this carry their `BUCKET_FLAG`. */
  private termFlagged = 0;
  private readonly seq = new Bytes(4096);

  constructor(store: InboxStore, options: InboxSearchIndexOptions = {}) {
    this.store = store;
    this.sliceMs = options.sliceMs ?? 5;
    this.yieldNow = options.yieldNow ?? defaultYield;
    this.now = options.now ?? (() => performance.now());
  }

  /** Stop listening to the store. */
  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    this.flushTimer = null;
  }

  /** The index is built and current with the store's last re-read. */
  ready(): boolean {
    return (
      this.built &&
      this.reloadsSeen === this.store.reloadCount() &&
      !this.tooManyDead()
    );
  }

  /** Threads the index covers, or is building over. */
  threadCount(): number {
    return this.building ? this.buildTotal : this.store.threadIds().length;
  }

  lastBuildStats(): InboxSearchBuildStats | null {
    return this.stats;
  }

  /** Build (or rebuild after a re-read) unless current; one build at a time, every caller awaits it. */
  async ensureBuilt(): Promise<void> {
    if (this.ready()) {
      await Promise.resolve();
      return;
    }
    if (this.building) {
      await this.building;
      return;
    }
    this.generation += 1;
    const { generation } = this;
    this.building = this.build(generation).finally(() => {
      if (this.generation === generation) {
        this.building = null;
      }
    });
    await this.building;
  }

  private tooManyDead(): boolean {
    return this.dead > 2000 && this.dead > this.byKey.size;
  }

  private listen(): void {
    if (this.unsubscribe) {
      return;
    }
    this.unsubscribe = this.store.subscribe((line) => {
      this.noteLine(line);
    });
  }

  /** A store line marks what it touches; the next search (or a short timer) re-indexes it. */
  private noteLine(line: InboxLine): void {
    switch (line.kind) {
      case "project": {
        // A new project can change the others' names too ("api" becomes "api · work"): every label is read again.
        for (const project of this.store.listProjects()) {
          this.dirtyProjects.add(project.id);
        }
        break;
      }
      case "message": {
        this.dirtyMessages.add(line.record.id);
        this.dirtyThreads.add(line.record.thread_id);
        break;
      }
      case "question": {
        this.dirtyMessages.add(line.record.message_id);
        const message = this.store.message(line.record.message_id);
        if (message) {
          this.dirtyThreads.add(message.thread_id);
        }
        break;
      }
      case "decision": {
        this.dirtyDecisions.add(line.record.id);
        break;
      }
      case "annotation": {
        return;
      }
      default: {
        break;
      }
    }
    if (line.kind === "message" || line.kind === "question") {
      const threadId =
        line.kind === "message"
          ? line.record.thread_id
          : this.store.message(line.record.message_id)?.thread_id;
      if (hasValue(threadId)) {
        this.facts.delete(threadId);
      }
    }
    if (this.built && !this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.built && !this.building) {
          this.flush();
        }
      }, 50);
    }
  }

  private resetIndex(): void {
    this.docs = [];
    this.byKey = new Map();
    this.dead = 0;
    this.vocab = new Vocabulary();
    this.postings = new Postings();
    this.termOf = new Uint16Array(0);
    this.termFlagged = 0;
    this.facts = new Map();
    this.projectNames = new Map();
  }

  private async build(generation: number): Promise<void> {
    this.listen();
    const started = this.now();
    let sliceStart = started;
    let slices = 1;
    let longest = 0;
    let over = 0;
    const reloads = this.store.reloadCount();
    this.built = false;
    this.resetIndex();
    this.dirtyThreads.clear();
    this.dirtyMessages.clear();
    this.dirtyDecisions.clear();
    this.dirtyProjects.clear();
    const threadIds = this.store.threadIds();
    this.buildTotal = threadIds.length;
    const maybeYield = async (): Promise<boolean> => {
      const t = this.now();
      if (t - sliceStart < this.sliceMs) {
        return true;
      }
      longest = Math.max(longest, t - sliceStart);
      if (t - sliceStart > 8) {
        over += 1;
      }
      await this.yieldNow();
      slices += 1;
      sliceStart = this.now();
      // A re-read or a newer build while this one waited: this build is void.
      return (
        this.generation === generation && this.store.reloadCount() === reloads
      );
    };
    for (const project of this.store.listProjects()) {
      this.indexProject(project);
    }
    for await (const threadId of sequential(threadIds)) {
      // A slice ends between messages, so one thread of long messages never holds the server.
      for await (const id of sequential(
        this.store.threadMessageIds(threadId)
      )) {
        const message = this.store.message(id);
        if (message) {
          this.indexMessage(message);
        }
        if (!(await maybeYield())) {
          return;
        }
      }
      this.indexThread(threadId, false);
      if (!(await maybeYield())) {
        return;
      }
    }
    const indexDecisions = async (): Promise<boolean> => {
      for await (const decision of sequential([...this.store.allDecisions()])) {
        this.indexDecision(decision);
        if (!(await maybeYield())) {
          return false;
        }
      }
      return true;
    };
    if (!(await indexDecisions())) {
      return;
    }

    // Finish a growth of the word table still under way, then give back the arrays' growth slack, each step in a slice of its own.
    for await (const _step of attempts()) {
      if (this.vocab.settleGrowth(2 ** 16)) {
        break;
      }
      if (!(await maybeYield())) {
        return;
      }
    }
    for await (const part of sequential([this.vocab, this.postings])) {
      longest = Math.max(longest, this.now() - sliceStart);
      if (this.now() - sliceStart > 8) {
        over += 1;
      }
      await this.yieldNow();
      slices += 1;
      sliceStart = this.now();
      if (
        this.generation !== generation ||
        this.store.reloadCount() !== reloads
      ) {
        return;
      }
      part.compact();
    }
    longest = Math.max(longest, this.now() - sliceStart);
    if (this.now() - sliceStart > 8) {
      over += 1;
    }
    if (
      this.generation !== generation ||
      this.store.reloadCount() !== reloads
    ) {
      return;
    }
    this.reloadsSeen = reloads;
    this.built = true;
    // Lines that arrived while building touched records already read or not yet: re-index them now.
    this.flush();
    let tokens = 0;
    for (const doc of this.docs) {
      if (doc) {
        tokens += doc.count;
      }
    }
    this.stats = {
      docs: this.byKey.size,
      threads: threadIds.length,
      tokens,
      vocabulary: this.vocab.count(),
      idBuckets: this.vocab.bucketCount(),
      indexBytes: this.indexBytes(),
      slices,
      longestSliceMs: longest,
      slicesOver8Ms: over,
      totalMs: this.now() - started,
    };
  }

  /** Re-index what lines touched since the last flush. Runs before every search. */
  flush(): void {
    if (!this.built) {
      return;
    }
    for (const id of this.dirtyProjects) {
      const project = this.store.project(id);
      if (project) {
        const renamed =
          this.projectNames.has(id) &&
          this.projectNames.get(id) !== project.name;
        this.indexProject(project);
        if (renamed) {
          for (const threadId of this.store.threadIds()) {
            if (this.store.message(threadId)?.project_id === id) {
              this.dirtyThreads.add(threadId);
            }
          }
        }
      }
    }
    this.dirtyProjects.clear();
    for (const id of this.dirtyMessages) {
      const message = this.store.message(id);
      if (message) {
        this.indexMessage(message);
      }
    }
    this.dirtyMessages.clear();
    for (const threadId of this.dirtyThreads) {
      this.facts.delete(threadId);
      this.indexThread(threadId, false);
    }
    this.dirtyThreads.clear();
    for (const id of this.dirtyDecisions) {
      const decision = this.store.decision(id);
      if (decision) {
        this.indexDecision(decision);
      }
    }
    this.dirtyDecisions.clear();
  }

  // ── documents ──

  private put(
    key: string,
    type: DocType,
    meta: {
      ref: string;
      threadId: string | null;
      projectId: string;
      at: string;
      from: InboxSearchFrom | null;
    },
    fields: FieldSet,
    sig: string
  ): void {
    const existing = this.byKey.get(key);
    const at = Date.parse(meta.at) || 0;
    if (existing !== undefined) {
      const doc = required(this.docs[existing]);
      if (doc.sig === sig) {
        doc.at = at;
        doc.from = meta.from;
        doc.projectId = meta.projectId;
        return;
      }
      this.remove(key);
    }
    const { seq } = this;
    seq.len = 0;
    let count = 0;
    let lastWasToken = false;
    // The document's number, and each token's posting written the first time the token is seen in it (`Postings.add` skips the rest).
    const number = this.docs.length;
    const { vocab } = this;
    const { postings } = this;
    const add = (id: number) => {
      seq.push(id);
      count += 1;
      lastWasToken = true;
      postings.add(id, number);
      if (vocab.lastWasId) {
        // An id: what confirms it, or a start of it, without the text (`ID_TAIL_*`). A number's bucket holds the low
        // bits of its hash and its tail the rest; an id with a letter keeps its first 12 characters, whole when it is
        // no longer, else with 21 bits of its whole hash.
        const keep = vocab.lastPrefixLength;
        const complete = keep > 0 && vocab.lastIdLength === keep;
        seq.push(keep + (complete ? ID_TAIL_COMPLETE : 0));
        if (keep === 0) {
          seq.push(Math.floor(vocab.lastHash / ID_BUCKETS));
        } else if (!complete) {
          seq.push(Math.floor(vocab.lastHash / 2048));
        }
        for (let k = 0; k < keep; k += 1) {
          seq.push(vocab.lastPrefix[k] ?? 0);
        }
      }
    };
    const visit = (token: string) => {
      add(vocab.idOfToken(token));
    };
    let current = "";
    const visitSpan = (start: number, end: number, upper: boolean) => {
      add(vocab.idOfSpan(current, start, end, upper));
    };
    const scan = (text: string) => {
      current = text;
      scanInboxSearchTokens(text, visitSpan, visit);
    };
    const push = (fieldsValue: Field[]) => {
      for (const field of fieldsValue) {
        if (!hasValue(field)) {
          continue;
        }
        if (lastWasToken) {
          seq.push(0);
          count += 1;
          lastWasToken = false;
        }
        if (typeof field === "string") {
          scan(field);
        } else {
          forEachInboxSearchBodyLine(field.body, scan);
        }
      }
    };
    push(fields.title);
    const titleLen = count;
    push(fields.other);
    if (count === 0) {
      return;
    }
    const tokens = seq.take();
    this.docs.push({
      key,
      type,
      ref: meta.ref,
      threadId: meta.threadId,
      projectId: meta.projectId,
      at,
      from: meta.from,
      tokens,
      count,
      titleLen,
      sig,
    });
    this.byKey.set(key, number);
  }

  /** A token's documents (live or not), in increasing order. */
  private postingsOf(id: number): Int32Array {
    return this.postings.list(id);
  }

  /** What the index holds in memory, roughly (typed arrays' capacity, the token sequences, the per-document records). */
  indexBytes(): number {
    let docs = 0;
    for (const doc of this.docs) {
      docs += doc
        ? 160 + doc.tokens.byteLength + doc.key.length * 2 + doc.sig.length * 2
        : 8;
    }
    return (
      this.vocab.bytes() + this.postings.bytes() + this.termOf.byteLength + docs
    );
  }

  private remove(key: string): void {
    const number = this.byKey.get(key);
    if (number === undefined) {
      return;
    }
    this.docs[number] = null;
    this.byKey.delete(key);
    this.dead += 1;
  }

  private indexProject(project: InboxProject): void {
    this.projectNames.set(project.id, project.name);
    this.put(
      `p:${project.id}`,
      "project",
      {
        ref: project.id,
        threadId: null,
        projectId: project.id,
        at: project.created_at,
        from: null,
      },
      { title: [project.name], other: [project.root] },
      `${project.name}\u0001${project.root}`
    );
  }

  private indexDecision(decision: InboxDecision): void {
    this.put(
      `d:${decision.id}`,
      "decision",
      {
        ref: decision.id,
        threadId: decision.source.thread_id,
        projectId: decision.project_id,
        at: decision.changed_at ?? decision.created_at,
        from: decision.source.kind === "agent" ? "agent" : "me",
      },
      {
        title: [decision.text],
        other: hasValue(decision.reason) ? [decision.reason] : [],
      },
      `${decision.text}\u0001${decision.reason ?? ""}`
    );
  }

  /** A thread's own document; with `withMessages`, its messages' too (the build). */
  private indexThread(threadId: string, withMessages: boolean): void {
    const root = this.store.message(threadId);
    if (!root || root.thread_id !== threadId) {
      this.remove(`t:${threadId}`);
      this.facts.delete(threadId);
      return;
    }
    if (withMessages) {
      for (const id of this.store.threadMessageIds(threadId)) {
        const message = this.store.message(id);
        if (message) {
          this.indexMessage(message);
        }
      }
    }
    const facts = this.factsOf(threadId);
    const project = this.store.project(root.project_id);
    const subject = facts?.subject ?? root.subject ?? "";
    this.put(
      `t:${threadId}`,
      "thread",
      {
        ref: threadId,
        threadId,
        projectId: root.project_id,
        at: facts?.lastAt ?? root.created_at,
        from: null,
      },
      {
        title: [subject, root.thread_name ?? ""],
        other: project ? [project.name] : [],
      },
      `${subject}\u0001${root.thread_name ?? ""}\u0001${project?.name ?? ""}`
    );
  }

  private indexMessage(message: InboxMessage): void {
    const meta = {
      ref: message.id,
      threadId: message.thread_id,
      projectId: message.project_id,
      at: message.created_at,
    };
    if (message.author.kind === "person") {
      if (isInboxNote(message)) {
        return;
      }
      // A message's body never changes once stored: its length stands for it.
      this.put(
        `m:${message.id}`,
        "message",
        { ...meta, from: "me" },
        { title: [], other: [inboxSearchReplyText(message.body)] },
        `${message.body.length}`
      );
      return;
    }
    const questions = this.store.questionsOf(message.id).flatMap(questionTexts);
    const name = inboxAgentName(message.author);
    const sig = `${message.body.length}\u0001${name}\u0001${questions.join("\u0001")}`;
    const existing = this.byKey.get(`m:${message.id}`);
    if (existing === undefined || required(this.docs[existing]).sig !== sig) {
      this.put(
        `m:${message.id}`,
        "message",
        { ...meta, from: "agent" },
        { title: [], other: [{ body: message.body }, ...questions, name] },
        sig
      );
    } else {
      required(this.docs[existing]).at = Date.parse(message.created_at) || 0;
    }
    for (const attachment of message.attachments ?? []) {
      const pathTail = attachment.path
        .split(/[\\/]+/u)
        .slice(-2)
        .join("/");
      this.put(
        `f:${attachment.id}`,
        "file",
        { ...meta, ref: attachment.id, from: "agent" },
        { title: [attachment.name], other: [pathTail] },
        `${attachment.name}\u0001${pathTail}`
      );
    }
    if (message.guide) {
      this.put(
        `g:${message.id}`,
        "guide",
        { ...meta, from: "agent" },
        { title: [message.guide.title], other: [] },
        message.guide.title
      );
    }
  }

  // ── facts ──

  private factsOf(threadId: string): ThreadFacts | null {
    const cached = this.facts.get(threadId);
    if (cached) {
      return cached;
    }
    const row: InboxListRow | null = this.store.listRow(threadId);
    if (!row) {
      return null;
    }
    let agent = false;
    let me = false;
    for (const id of this.store.threadMessageIds(threadId)) {
      const message = this.store.message(id);
      if (!message) {
        continue;
      }
      if (message.author.kind === "agent") {
        agent = true;
      } else if (!isInboxNote(message)) {
        me = true;
      }
    }
    const facts: ThreadFacts = {
      projectId: row.project.id,
      section: row.section,
      archived: inboxRowArchived(row),
      lastAt: row.last_at,
      subject: row.subject ?? "",
      threadName: row.thread_name,
      agent,
      me,
    };
    this.facts.set(threadId, facts);
    return facts;
  }

  // ── query ──

  private nextEpoch(): number {
    if (this.mark.length < this.docs.length) {
      const grown = new Int32Array(Math.max(this.docs.length * 2, 1024));
      this.mark = grown;
      this.epoch = 0;
    }
    this.epoch += 1;
    if (this.epoch > 0x7f_ff_ff_f0) {
      this.mark.fill(0);
      this.epoch = 1;
    }
    return this.epoch;
  }

  /** An id-like term matched by its whole value: its bucket and what each tail shape compares (null: no id has its bucket). */
  private wholeIdTerm(
    term: string,
    bit: number,
    last: boolean
  ): WholeIdTerm | null {
    const hash = fnvString(term);
    const letter = /[a-z]/u.test(term);
    const bucket = letter
      ? this.vocab.prefixBucketOf(fnvString(term.slice(0, ID_PREFIX_LENGTH)))
      : this.vocab.numberBucketOf(hash);
    if (bucket < 0) {
      return null;
    }
    return {
      bucket,
      high: Math.floor(hash / ID_BUCKETS),
      hashBits: Math.floor(hash / 2048),
      chars: Uint8Array.from(
        term.slice(0, ID_PREFIX_KEEP),
        (c) => c[0]?.codePointAt(0) ?? Number.NaN
      ),
      length: term.length,
      term,
      // A number, or an id longer than the 12 characters kept, is told apart by hash bits only.
      hashOnly: !letter || term.length > ID_PREFIX_KEEP,
      bit,
      last,
    };
  }

  /** `termOf` sized for every id, the bucket flag on the ids added since the last query. */
  private prepareTermOf(): Uint16Array {
    const { size } = this.vocab;
    if (this.termOf.length < size) {
      const grown = new Uint16Array(Math.max(Math.ceil(size * 1.25), 1024));
      grown.set(this.termOf);
      this.termOf = grown;
    }
    for (let id = this.termFlagged; id < size; id += 1) {
      if (this.vocab.isBucket(id)) {
        this.termOf[id] = BUCKET_FLAG;
      }
    }
    this.termFlagged = size;
    return this.termOf;
  }

  /**
   * Documents holding every term (the last as a prefix), with their tier and
   * whether the title fields hold them all. An id-like term is matched by its
   * whole value through its bucket, confirmed by the 32-bit hash kept beside
   * each occurrence; a last term that may start an id (`canPrefixId`, at least
   * 7 characters with a letter) also matches ids that start with it, compared
   * with the first 12 characters kept beside each id, and when it is longer
   * than 12, the rest is read from those documents' text.
   */
  private match(
    terms: readonly string[]
  ): { doc: number; tier: number; title: boolean }[] {
    const n = terms.length;
    if (n === 0) {
      return [];
    }
    const { vocab } = this;
    const exactIds: number[] = [];
    const ids: IdQuery = { whole: [], prefix: null, prefixBit: 0 };
    const prepareExactTerms = (): boolean => {
      for (let i = 0; i < n - 1; i += 1) {
        const term = terms[i];
        if (term === undefined) {
          continue;
        }
        if (isIdLikeToken(term)) {
          const spec = this.wholeIdTerm(term, 2 ** i, false);
          if (!spec) {
            return false;
          }
          exactIds.push(spec.bucket);
          ids.whole.push(spec);
          continue;
        }
        const id = vocab.idOf(term);
        if (id < 0) {
          return false;
        }
        exactIds.push(id);
      }
      return true;
    };
    if (!prepareExactTerms()) {
      return [];
    }

    const last = terms[n - 1];
    if (last === undefined) {
      return [];
    }
    const lastBit = 2 ** (n - 1);
    const lastIdLike = isIdLikeToken(last);
    const lastExact = lastIdLike ? -1 : vocab.idOf(last);
    // The words the last term starts, then the buckets that may hold it as an id.
    const prefix = vocab.prefixIds(last);
    const sources = [...prefix];
    if (lastIdLike) {
      const spec = this.wholeIdTerm(last, lastBit, true);
      if (spec) {
        sources.push(spec.bucket);
        ids.whole.push(spec);
      }
    }
    let prefixNeedsText = false;
    if (canPrefixId(last)) {
      const bucket = vocab.prefixBucketOf(
        fnvString(last.slice(0, ID_PREFIX_LENGTH))
      );
      if (bucket >= 0) {
        // An id-like last term with a letter is already there: its whole value and its starts share one bucket.
        if (!sources.includes(bucket)) {
          sources.push(bucket);
        }
        ids.prefix = Uint8Array.from(
          last.slice(0, ID_PREFIX_KEEP),
          (c) => c[0]?.codePointAt(0) ?? Number.NaN
        );
        ids.prefixBit = lastBit;
        prefixNeedsText = last.length > ID_PREFIX_KEEP;
      }
    }
    if (sources.length === 0) {
      return [];
    }
    const withIds = ids.whole.length > 0 || ids.prefixBit !== 0;

    const termOf = this.prepareTermOf();
    const touched: number[] = [];
    const flag = (id: number, bit: number) => {
      const current = termOf[id] ?? 0;
      if (intersection(current, BUCKET_FLAG) !== 0) {
        return;
      }
      if (current === 0) {
        touched.push(id);
      }
      termOf[id] = union(current, bit);
    };
    for (const [i, id] of exactIds.entries()) {
      flag(id, 2 ** i);
    }
    for (const id of prefix) {
      flag(id, lastBit);
    }

    try {
      let candidates: Int32Array;
      const alive = (list: Int32Array) => {
        let k = 0;
        for (const docId of list) {
          if (docId !== undefined && this.docs[docId] !== null) {
            list[k] = docId;
            k += 1;
          }
        }
        return list.subarray(0, k);
      };
      if (exactIds.length > 0) {
        const intersectPostings = (): Int32Array => {
          let candidatesValue: Int32Array;
          const order = exactIds.toSorted(
            (a, b) => this.postings.count(a) - this.postings.count(b)
          );
          const [firstOrderId] = order;
          if (firstOrderId === undefined) {
            return new Int32Array();
          }
          candidatesValue = alive(this.postingsOf(firstOrderId));
          for (const id of order.slice(1)) {
            const epoch = this.nextEpoch();
            const list = this.postingsOf(id);
            for (const docId of list) {
              if (docId !== undefined) {
                this.mark[docId] = epoch;
              }
            }
            let k = 0;
            for (const docId of candidatesValue) {
              if (docId !== undefined && this.mark[docId] === epoch) {
                candidatesValue[k] = docId;
                k += 1;
              }
            }
            candidatesValue = candidatesValue.subarray(0, k);
            if (candidatesValue.length === 0) {
              return new Int32Array();
            }
          }
          // The last term: mark its documents, unless they far outnumber the candidates (then each is scanned below anyway).
          let sourcePostings = 0;
          for (const id of sources) {
            sourcePostings += this.postings.count(id);
          }
          if (sourcePostings <= candidatesValue.length * 32) {
            const filterByPrefix = () => {
              const epoch = this.nextEpoch();
              for (const id of sources) {
                const list = this.postingsOf(id);
                for (const docId of list) {
                  if (docId !== undefined) {
                    this.mark[docId] = epoch;
                  }
                }
              }
              let k = 0;
              for (const docId of candidatesValue) {
                if (docId !== undefined && this.mark[docId] === epoch) {
                  candidatesValue[k] = docId;
                  k += 1;
                }
              }
              candidatesValue = candidatesValue.subarray(0, k);
            };
            filterByPrefix();
          }
          return candidatesValue;
        };
        candidates = intersectPostings();
      } else {
        const unionPostings = () => {
          const epoch = this.nextEpoch();
          let total = 0;
          for (const id of sources) {
            total += this.postings.count(id);
          }
          const out = new Int32Array(total);
          let k = 0;
          for (const id of sources) {
            const list = this.postingsOf(id);
            for (const d of list) {
              if (
                d === undefined ||
                this.mark[d] === epoch ||
                this.docs[d] === null
              ) {
                continue;
              }
              this.mark[d] = epoch;
              out[k] = d;
              k += 1;
            }
          }
          const matchingDocs = out.subarray(0, k);
          return matchingDocs;
        };
        candidates = unionPostings();
      }

      const all = 2 ** n - 1;
      const out: { doc: number; tier: number; title: boolean }[] = [];
      const rankCandidates = () => {
        let exactEpoch = -1;
        if (n === 1 && !withIds && lastExact >= 0) {
          // One word: whole when the exact token is in the document.
          exactEpoch = this.nextEpoch();
          const list = this.postingsOf(lastExact);
          for (const docId of list) {
            if (docId !== undefined) {
              this.mark[docId] = exactEpoch;
            }
          }
        }
        for (const d of candidates) {
          if (d === undefined) {
            continue;
          }
          const doc = this.docs[d];
          if (!doc) {
            continue;
          }
          if (n === 1 && !withIds) {
            // One word: every candidate holds it, and the title needs only the leading tokens.
            out.push({
              doc: d,
              tier: exactEpoch >= 0 && this.mark[d] === exactEpoch ? 2 : 1,
              title: scanTitle(doc.tokens, doc.titleLen, termOf),
            });
            continue;
          }
          const found = scanDocument(
            doc.tokens,
            doc.titleLen,
            termOf,
            lastExact,
            lastBit,
            all,
            withIds ? ids : null
          );
          if (found < 0) {
            continue;
          }
          // The last term only as the start of an id, longer than the 12 characters kept: the text decides.
          if (
            intersection(found, 8) !== 0 &&
            prefixNeedsText &&
            !this.textHasToken(doc, last, false)
          ) {
            continue;
          }
          let tier = intersection(found, 3);
          // An id told apart by hash bits only matched them (a number, an id longer than 12 characters; rare unless it is
          // there): the text confirms the exact token. A last term whose whole value is not there may still start an id.
          const hashOnly = Math.floor(found / 256);
          const verifyHashedTerms = (): number | null => {
            if (hashOnly !== 0) {
              let holds = true;
              for (const w of ids.whole) {
                if (
                  intersection(w.bit, hashOnly) === 0 ||
                  this.textHasToken(doc, w.term, true)
                ) {
                  continue;
                }
                if (
                  w.last &&
                  canPrefixId(last) &&
                  this.textHasToken(doc, last, false)
                ) {
                  tier = 1;
                  continue;
                }
                holds = false;
                break;
              }
              if (!holds) {
                return null;
              }
            }
            return tier;
          };
          const verified = verifyHashedTerms();
          if (verified === null) {
            continue;
          }
          tier = verified;

          out.push({ doc: d, tier, title: intersection(found, 4) !== 0 });
        }
      };
      rankCandidates();

      return out;
    } finally {
      for (const id of touched) {
        termOf[id] = 0;
      }
    }
  }

  /**
   * Whether the document's text holds the ASCII id `term` as a whole token
   * (`whole`), or a token starting with it: read only for a document whose
   * kept hash bits or characters already matched.
   */
  private textHasToken(doc: Doc, term: string, whole: boolean): boolean {
    const pattern = tokenPattern(term, whole);
    for (const text of this.docTexts(doc)) {
      if (text && pattern.test(text)) {
        return true;
      }
    }
    return false;
  }

  /** The texts a document was indexed from, read again from the store. */
  private docTexts(doc: Doc): string[] {
    switch (doc.type) {
      case "thread": {
        const threadTexts = () => {
          const root = this.store.message(doc.ref);
          if (!root) {
            return [];
          }
          const facts = this.factsOf(doc.ref);
          return [
            facts?.subject ?? root.subject ?? "",
            root.thread_name ?? "",
            this.store.project(root.project_id)?.name ?? "",
          ];
        };
        return threadTexts();
      }
      case "message": {
        const message = this.store.message(doc.ref);
        if (!message) {
          return [];
        }
        if (message.author.kind === "person") {
          return [inboxSearchReplyText(message.body)];
        }
        return [
          inboxSearchBodyText(message.body),
          ...this.store.questionsOf(message.id).flatMap(questionTexts),
          inboxAgentName(message.author),
        ];
      }
      case "file": {
        const hit = this.store.attachment(doc.ref);
        return hit
          ? [
              hit.attachment.name,
              hit.attachment.path
                .split(/[\\/]+/u)
                .slice(-2)
                .join("/"),
            ]
          : [];
      }
      case "guide": {
        return [this.store.message(doc.ref)?.guide?.title ?? ""];
      }
      case "decision": {
        const decision = this.store.decision(doc.ref);
        return decision ? [decision.text, decision.reason ?? ""] : [];
      }
      case "project": {
        const project = this.store.project(doc.ref);
        return project ? [project.name, project.root] : [];
      }
      default: {
        throw new Error("Unexpected doc.type");
      }
    }
  }

  /**
   * Answer a query. The index must be built (`ensureBuilt`); lines since the
   * last flush are re-indexed first.
   */
  search(query: InboxSearchQuery): InboxSearchAnswer {
    const started = this.now();
    this.flush();
    const q = query.q.trim();
    const terms = inboxSearchTerms(q);
    const filtered = Boolean(
      hasValue(query.project) || hasValue(query.status) || query.from
    );
    const base = { q, terms, indexing: false, threads: this.threadCount() };
    const labels = projectLabels(this.store.listProjects());
    if (terms.length === 0 && !filtered) {
      return {
        ...base,
        took_ms: this.now() - started,
        totals: null,
        groups: null,
        recent: this.recentThreads(labels),
      };
    }
    const groups: Record<InboxSearchGroupId, { doc: number; score: number }[]> =
      { threads: [], messages: [], files: [], decisions: [], projects: [] };

    const statusOk = (facts: ThreadFacts | null): boolean => {
      if (!query.status) {
        return true;
      }
      if (!facts) {
        return false;
      }
      if (query.status === "archived") {
        return facts.archived;
      }
      if (facts.archived) {
        return false;
      }
      if (query.status === "waiting") {
        return (
          facts.section === "stopped" ||
          facts.section === "holding" ||
          facts.section === "waiting"
        );
      }
      return facts.section === query.status;
    };
    const fromOk = (doc: Doc, facts: ThreadFacts | null): boolean => {
      if (!query.from) {
        return true;
      }
      if (doc.type === "thread") {
        return query.from === "me"
          ? !(facts?.me !== true)
          : !(facts?.agent !== true);
      }
      return doc.from === query.from;
    };
    const admit = (
      doc: Doc
    ): { group: InboxSearchGroupId; facts: ThreadFacts | null } | null => {
      if (hasValue(query.project) && doc.projectId !== query.project) {
        return null;
      }
      let group: InboxSearchGroupId;
      switch (doc.type) {
        case "thread": {
          group = "threads";
          break;
        }
        case "message": {
          group = "messages";
          break;
        }
        case "file":
        case "guide": {
          group = "files";
          break;
        }
        case "decision": {
          group = "decisions";
          break;
        }
        case "project": {
          // A project has no section and no author: any Status or From hides it.
          if (query.status || query.from) {
            return null;
          }
          return { group: "projects", facts: null };
        }
        default: {
          throw new Error("Unexpected doc.type");
        }
      }
      // A decision recorded from no thread (an agent's record_decision) has no section.
      if (doc.type === "decision" && !hasValue(doc.threadId)) {
        if (query.status) {
          return null;
        }
        if (fromOk(doc, null)) {
          return { group, facts: null };
        }
        return null;
      }
      const facts = hasValue(doc.threadId) ? this.factsOf(doc.threadId) : null;
      if (hasValue(doc.threadId) && !facts) {
        return null;
      }
      if (!statusOk(facts) || !fromOk(doc, facts)) {
        return null;
      }
      return { group, facts };
    };

    const collectMatches = () => {
      if (terms.length === 0) {
        // Filters with no words: the matching threads, newest first.
        for (const [key, number] of this.byKey) {
          if (!key.startsWith("t:")) {
            continue;
          }
          const doc = required(this.docs[number]);
          const admitted = admit(doc);
          if (!admitted) {
            continue;
          }
          groups.threads.push({ doc: number, score: doc.at });
        }
      } else {
        for (const hit of this.match(terms)) {
          const doc = required(this.docs[hit.doc]);
          const admitted = admit(doc);
          if (!admitted) {
            continue;
          }
          // A decision ranks as its row reads: archived when replaced or retired, whatever its thread's state.
          const archived =
            doc.type === "decision"
              ? this.store.decision(doc.ref)?.state !== "current"
              : (admitted.facts?.archived ?? false);
          groups[admitted.group].push({
            doc: hit.doc,
            score: score(
              hit.tier,
              hit.title,
              archived,
              hasValue(query.current) && doc.projectId === query.current,
              doc.at
            ),
          });
        }
      }
    };
    collectMatches();

    const totals = {
      threads: 0,
      messages: 0,
      files: 0,
      decisions: 0,
      projects: 0,
    };
    const answer: Partial<Record<InboxSearchGroupId, InboxSearchRow[]>> = {};
    for (const id of INBOX_SEARCH_GROUPS) {
      const list = groups[id];
      totals[id] = list.length;
      if (query.group && query.group !== id) {
        continue;
      }
      if (terms.length === 0 && id !== "threads") {
        continue;
      }
      const limit = Math.min(
        INBOX_SEARCH_LIMIT_MAX,
        query.limit ??
          (() => {
            if (query.group) {
              return INBOX_SEARCH_LIMIT_MAX;
            }
            if (terms.length === 0) {
              return INBOX_SEARCH_BROWSE_LIMIT;
            }
            return INBOX_SEARCH_CAPS[id];
          })()
      );
      const offset = query.group ? Math.max(0, query.offset ?? 0) : 0;
      const rows: InboxSearchRow[] = [];
      for (const { doc } of topOf(list, offset + limit).slice(
        offset,
        offset + limit
      )) {
        const row = this.row(required(this.docs[doc]), terms, labels);
        if (row) {
          rows.push(row);
        }
      }
      answer[id] = rows;
    }
    return {
      ...base,
      took_ms: this.now() - started,
      totals,
      groups: answer,
      recent: null,
    };
  }

  /** The threads the person looked at last (`person_seen_seq`), newest look first. */
  private recentThreads(
    labels: Map<string, InboxSearchProjectRef>
  ): InboxSearchThreadRow[] {
    const looked: { id: string; seq: number }[] = [];
    for (const id of this.store.threadIds()) {
      const seq = this.store.message(id)?.person_seen_seq;
      if (typeof seq === "number") {
        looked.push({ id, seq });
      }
    }
    looked.sort((a, b) => b.seq - a.seq);
    const out: InboxSearchThreadRow[] = [];
    for (const { id } of looked.slice(0, INBOX_SEARCH_RECENT_THREADS)) {
      const facts = this.factsOf(id);
      const root = this.store.message(id);
      if (!facts || !root) {
        continue;
      }
      out.push({
        type: "thread",
        id,
        thread_id: id,
        project: labels.get(facts.projectId) ?? {
          id: facts.projectId,
          name: "",
        },
        title: facts.subject || "(no subject)",
        title_marks: [],
        thread_name: facts.threadName,
        section: facts.section,
        archived: facts.archived,
        at: facts.lastAt,
      });
    }
    return out;
  }

  /** A result row as the window draws it, with marks only in the fields that matched. */
  private row(
    doc: Doc,
    terms: readonly string[],
    labels: Map<string, InboxSearchProjectRef>
  ): InboxSearchRow | null {
    const project = labels.get(doc.projectId) ?? {
      id: doc.projectId,
      name: "",
    };
    const facts = hasValue(doc.threadId) ? this.factsOf(doc.threadId) : null;
    const where = {
      project,
      section: facts?.section ?? null,
      archived: facts?.archived ?? false,
    };
    switch (doc.type) {
      case "thread": {
        if (!facts) {
          return null;
        }
        const title = facts.subject || "(no subject)";
        return {
          type: "thread",
          id: doc.ref,
          thread_id: doc.ref,
          ...where,
          title,
          title_marks: toMarks(inboxSearchRanges(title, terms)),
          thread_name: facts.threadName,
          at: facts.lastAt,
        };
      }
      case "message": {
        const messageRow = (): InboxSearchRow | null => {
          const message = this.store.message(doc.ref);
          if (!message || !facts) {
            return null;
          }
          const best = this.bestMessageText(message, terms);
          return {
            type: "message",
            id: message.id,
            thread_id: message.thread_id,
            ...where,
            author:
              message.author.kind === "agent"
                ? { kind: "agent", name: inboxAgentName(message.author) }
                : { kind: "me", name: "You" },
            title: facts.subject || "(no subject)",
            snippet: inboxSearchSnippet(
              best.text,
              inboxSearchRanges(best.text, terms)
            ),
            question: best.question,
            at: message.created_at,
          };
        };
        return messageRow();
      }
      case "file": {
        const hit = this.store.attachment(doc.ref);
        if (!hit || !facts) {
          return null;
        }
        const { name } = hit.attachment;
        return {
          type: "file",
          id: hit.attachment.id,
          thread_id: hit.message.thread_id,
          message_id: hit.message.id,
          ...where,
          name,
          name_marks: toMarks(inboxSearchRanges(name, terms)),
          folder: fileFolder(hit.attachment.path),
          kind: fileKind(hit.attachment.kind, name),
          title: facts.subject || "(no subject)",
          at: hit.message.created_at,
        };
      }
      case "guide": {
        const guideRow = (): InboxSearchRow | null => {
          const message = this.store.message(doc.ref);
          if (!message?.guide || !facts) {
            return null;
          }
          const name = message.guide.title;
          return {
            type: "guide",
            id: message.id,
            thread_id: message.thread_id,
            message_id: message.id,
            ...where,
            name,
            name_marks: toMarks(inboxSearchRanges(name, terms)),
            folder: null,
            kind: "guide",
            title: facts.subject || "(no subject)",
            at: message.created_at,
          };
        };
        return guideRow();
      }
      case "decision": {
        const decisionRow = (): InboxSearchRow | null => {
          const decision = this.store.decision(doc.ref);
          if (!decision) {
            return null;
          }
          return {
            type: "decision",
            id: decision.id,
            ...where,
            archived: decision.state !== "current",
            text: decision.text,
            text_marks: toMarks(inboxSearchRanges(decision.text, terms)),
            state: decision.state,
            from: decision.source.kind === "agent" ? "agent" : "me",
            at: decision.changed_at ?? decision.created_at,
          };
        };
        return decisionRow();
      }
      case "project": {
        const record = this.store.project(doc.ref);
        if (!record) {
          return null;
        }
        return {
          type: "project",
          id: record.id,
          project,
          name: project.name,
          name_marks: toMarks(inboxSearchRanges(project.name, terms)),
          root: record.root,
          at: record.created_at,
        };
      }
      default: {
        throw new Error("Unexpected doc.type");
      }
    }
  }

  /**
   * The text a message row shows: the field holding every term (the body,
   * else a question's prompt, its prompt with a choice or the answer, its
   * context), else the field holding the most of them.
   */
  private bestMessageText(
    message: InboxMessage,
    terms: readonly string[]
  ): { text: string; question: { key: string; replaced: boolean } | null } {
    const candidates: {
      text: string;
      question: { key: string; replaced: boolean } | null;
    }[] = [];
    if (message.author.kind === "person") {
      candidates.push({
        text: inboxSearchReplyText(nearFirstHit(message.body, terms)),
        question: null,
      });
    } else {
      candidates.push({
        text: inboxSearchBodyText(nearFirstHit(message.body, terms)),
        question: null,
      });
      for (const q of this.store.questionsOf(message.id)) {
        const ref = { key: q.key, replaced: q.state === "superseded" };
        const answer = answerText(q.answer);
        candidates.push({ text: q.prompt, question: ref });
        if (answer) {
          candidates.push({ text: `${q.prompt} → ${answer}`, question: ref });
        }
        for (const choice of q.choices) {
          candidates.push({
            text: `${q.prompt} → ${choice.label}`,
            question: ref,
          });
        }
        if (hasValue(q.context)) {
          candidates.push({ text: q.context, question: ref });
        }
      }
      candidates.push({ text: inboxAgentName(message.author), question: null });
    }
    let best: {
      text: string;
      question: { key: string; replaced: boolean } | null;
    } = candidates[0] ?? { text: "", question: null };
    let bestCount = -1;
    for (const candidate of candidates) {
      if (!candidate.text) {
        continue;
      }
      const tokens = new Set(
        tokenizeInboxSearchText(candidate.text).map((t) => t.token)
      );
      let count = 0;
      for (const [i, term] of terms.entries()) {
        if (
          tokens.has(term) ||
          (i === terms.length - 1 &&
            [...tokens].some((t) => t.startsWith(term)))
        ) {
          count += 1;
        }
      }
      if (count === terms.length) {
        return candidate;
      }
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
    return best;
  }
}

/** A whole-value id term: its bucket, and what each tail shape compares. */
interface WholeIdTerm {
  bucket: number;
  /** The hash above its bucket's bits (a number's tail), and its high 21 bits (a longer id's). */
  high: number;
  hashBits: number;
  /** The term's first (up to 12) characters, and its length. */
  chars: Uint8Array;
  length: number;
  term: string;
  /** Matched by hash bits only (a number, an id longer than 12 characters): the text confirms it. */
  hashOnly: boolean;
  bit: number;
  last: boolean;
}

/** A query's id-like terms (`match`). */
interface IdQuery {
  /** Whole values. */
  whole: WholeIdTerm[];
  /** The last term as the start of an id: its first (up to 12) characters and its bit (0: none). */
  prefix: Uint8Array | null;
  prefixBit: number;
}

const isMarkupStart = (first: number) =>
  first === 0x23 ||
  first === 0x3e ||
  first === 0x2d ||
  first === 0x2a ||
  first === 0x2b ||
  first === 0x3a ||
  first === 0x7c ||
  first === 0x5f ||
  (first >= 0x30 && first <= 0x39);
