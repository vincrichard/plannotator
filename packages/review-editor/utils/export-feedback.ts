import type { PRMetadata } from "@plannotator/shared/pr-types";
import {
  getMRLabel,
  getMRNumberLabel,
  getDisplayRepo,
} from "@plannotator/shared/pr-types";
import type {
  CodeAnnotation,
  ConventionalLabel,
  ConventionalDecoration,
  CommentAnnotation,
  Annotation,
  ArtifactAnnotationMeta,
  MarkdownPreviewAnchor,
} from "@plannotator/ui/types";
import {
  exportAnnotations,
  parseMarkdownToBlocks,
} from "@plannotator/ui/utils/parser";

import { artifactAnchorLabel } from "./artifact-annotations";
import { hasNumber, hasText } from "./values";

/**
 * Format a conventional comment prefix per the Conventional Comments spec:
 * `**label (decorations):** ` — entire label+decorations+colon wrapped in bold.
 * See https://conventionalcomments.org for examples.
 */
export const formatConventionalPrefix = (
  label?: ConventionalLabel,
  decorations?: ConventionalDecoration[]
): string => {
  if (!hasText(label)) {
    return "";
  }
  const decs = hasNumber(decorations?.length)
    ? ` (${decorations.join(", ")})`
    : "";
  return `**${label}${decs}:** `;
};

/**
 * Describes what the reviewer was looking at in local-review mode — diff mode,
 * optional base branch, optional worktree. Threaded into the feedback header so
 * the receiving agent knows which diff the annotations are anchored to. Ignored
 * in PR mode, where `prMeta` already carries equivalent context.
 */
export interface FeedbackDiffContext {
  mode: string;
  base?: string;
  worktreePath?: string | null;
  /** Subject of the active commit when mode is `commit:<sha>` — header readability only. */
  commitSubject?: string;
  /** Display id of the active commit (the short CHANGE id in a jj session). */
  commitShortId?: string;
  /** Exact server snapshot for providers whose line anchors can outlive a refresh. */
  snapshotId?: string;
}

/** The sha when a `commit:<sha>` diff (or a jj session's `jj-commit:<commit
 *  id>`) is or was the anchor, else undefined. Shared with App's
 *  annotation-stamping context and every other "is a commit detour on
 *  screen?" check, so they can never parse the mode differently. */
export const commitShaFromMode = (
  mode: string | undefined
): string | undefined => {
  if (!hasText(mode)) {
    return undefined;
  }
  for (const prefix of ["commit:", "jj-commit:"]) {
    if (mode.startsWith(prefix)) {
      return mode.slice(prefix.length) || undefined;
    }
  }
  return undefined;
};

const diffLabels = new Map([
  ["uncommitted", "Uncommitted changes"],
  [
    "local-vs-remote",
    "Local vs remote branch (committed + uncommitted + untracked)",
  ],
  ["staged", "Staged changes"],
  ["unstaged", "Unstaged changes"],
  ["last-commit", "Last commit"],
  ["workspace-current", "Workspace current changes"],
  ["workspace-staged", "Workspace staged changes"],
  ["workspace-unstaged", "Workspace unstaged changes"],
  ["workspace-last", "Workspace last change"],
  ["jj-current", "Current change"],
  ["jj-last", "Last change"],
  ["jj-all", "All files"],
  ["all", "All files"],
]);
const describeDiff = (ctx: FeedbackDiffContext): string => {
  const { mode, base, worktreePath } = ctx;
  const withWorktree = (description: string) =>
    hasText(worktreePath)
      ? `${description} _(worktree: ${worktreePath})_`
      : description;
  let label: string;
  const commitSha = commitShaFromMode(mode);
  if (hasText(commitSha)) {
    const subject = hasText(ctx.commitSubject) ? ` — ${ctx.commitSubject}` : "";
    // jj users read change ids; git keeps its 7-char sha.
    const shown =
      mode.startsWith("jj-commit:") && hasText(ctx.commitShortId)
        ? ctx.commitShortId
        : commitSha.slice(0, 7);
    return `Commit \`${shown}\`${subject} (diff vs its parent)${hasText(worktreePath) ? ` _(worktree: ${worktreePath})_` : ""}`;
  }
  if (mode === "gitbutler:workspace") {
    label = "GitButler workspace (all applied changes)";
    return withWorktree(label);
  }
  for (const [prefix, kind] of [
    ["gitbutler:stack:", "stack"],
    ["gitbutler:branch:", "branch"],
  ] as const) {
    if (!mode.startsWith(prefix)) {
      continue;
    }
    let target = mode.slice(prefix.length);
    try {
      target = decodeURIComponent(target);
    } catch {
      /* keep encoded fallback */
    }
    label = `GitButler ${kind} \`${target}\` (committed changes)`;
    return withWorktree(label);
  }
  switch (mode) {
    case "jj-line": {
      label = hasText(base) ? `Line of work vs \`${base}\`` : "Line of work";
      break;
    }

    case "since-base": {
      label = hasText(base)
        ? `All changes since \`${base}\` (committed + uncommitted + untracked)`
        : "All changes since base (committed + uncommitted + untracked)";
      break;
    }
    case "branch": {
      label = hasText(base) ? `Branch diff vs \`${base}\`` : "Branch diff";
      break;
    }
    case "merge-base": {
      label = hasText(base)
        ? `Committed changes vs \`${base}\``
        : "Committed changes";
      break;
    }

    default: {
      label = diffLabels.get(mode) ?? mode;
    }
  }
  return withWorktree(label);
};

/**
 * Build markdown feedback from code review annotations.
 *
 * In PR mode (prMeta provided), the header includes repo, PR number,
 * title, branches, and URL so the receiving agent has full context.
 *
 * In local mode, an optional diffContext adds one line describing which
 * diff the reviewer was looking at — otherwise the agent only sees file
 * paths and line numbers and has to guess which diff those anchor to.
 */
/**
 * Anchor-mismatch note: an annotation made on a commit:<sha> diff carries
 * line numbers from THAT commit's diff-vs-parent — exporting it under any
 * other diff header (or vice versa) without saying so would silently point
 * the agent at the wrong code. Empty when the anchor matches the header.
 */
const commitMismatchNote = (
  ann: CodeAnnotation,
  currentCommitSha?: string
): string => {
  if (hasText(ann.commitSha) && ann.commitSha !== currentCommitSha) {
    const subject = hasText(ann.commitSubject)
      ? ` ("${ann.commitSubject}")`
      : "";
    return `_Made on commit \`${ann.commitSha.slice(0, 7)}\`${subject} — anchored to that commit's diff, not the diff above._\n`;
  }
  if (!hasText(ann.commitSha) && hasText(currentCommitSha)) {
    return `_Made on a working-tree diff, not commit \`${currentCommitSha.slice(0, 7)}\` — anchored there._\n`;
  }
  return "";
};

/**
 * Outdated label (#1590): a restored PR comment whose anchored lines no
 * longer read the same. Its line numbers refer to an earlier version of the
 * PR, so the agent must not read them against the diff above. The label text
 * is deliberately fixed (maintainer-specified wording).
 */
export const OUTDATED_ANNOTATION_LABEL =
  "[Outdated — the code changed after this comment]";

const outdatedNote = (ann: CodeAnnotation): string =>
  ann.outdated === true ? `${OUTDATED_ANNOTATION_LABEL}\n` : "";

const gitButlerMismatchNote = (
  ann: CodeAnnotation,
  current?: FeedbackDiffContext
): string => {
  if (!hasText(ann.gitButlerDiffType)) {
    return "";
  }
  const sameSnapshot =
    !hasText(ann.gitButlerSnapshotId) ||
    ann.gitButlerSnapshotId === current?.snapshotId;
  if (
    ann.gitButlerDiffType === current?.mode &&
    ann.gitButlerBase === current.base &&
    sameSnapshot
  ) {
    return "";
  }
  const source =
    ann.gitButlerDiffLabel ??
    describeDiff({
      mode: ann.gitButlerDiffType,
      ...(ann.gitButlerBase === undefined ? {} : { base: ann.gitButlerBase }),
    });
  return `_Made on ${source} — anchored to that GitButler diff, not the diff above._\n`;
};

const callFlowInlineCode = (value: string): string =>
  `\`${value.replaceAll("`", "\u02CB")}\``;

/**
 * Serialize the complete Call Flow selection carried by one review annotation.
 * The annotation may be inline, file-scoped, or review-scoped; this context
 * keeps every Shift-clicked step in agent feedback and hosted submission.
 */
export const formatCallFlowAnnotationTargets = (
  annotation: CodeAnnotation
): string => {
  if (!hasNumber(annotation.callFlowTargets?.length)) {
    return "";
  }
  const rows = annotation.callFlowTargets.map((target) => {
    let source = "inferred step";
    if (
      hasText(target.filePath) &&
      hasNumber(target.lineStart) &&
      hasNumber(target.lineEnd)
    ) {
      const line =
        target.lineStart === target.lineEnd
          ? `L${target.lineStart}`
          : `L${target.lineStart}-L${target.lineEnd}`;
      source = `${target.filePath}:${line}`;
    } else if (hasText(target.filePath)) {
      source = target.filePath;
    } else if (hasNumber(target.rawLine)) {
      source = `raw CallDiff line ${target.rawLine}`;
    }
    return `- ${callFlowInlineCode(target.entry)} → ${callFlowInlineCode(target.label)} — ${callFlowInlineCode(source)}`;
  });
  return `\n\n**Selected call-flow steps:**\n${rows.join("\n")}`;
};

const MARKDOWN_PREVIEW_CONTEXT_LABEL: Record<
  NonNullable<MarkdownPreviewAnchor["diffContext"]>,
  string
> = {
  added: "in added text",
  removed: "in removed text",
  modified: "in changed text",
  unchanged: "in unchanged text",
};

/**
 * The quoted text of a comment made in a Markdown file's rendered preview,
 * as a Markdown quote, plus where in the rendered diff it was when that says
 * something (removed text no longer exists in the file).
 */
export const markdownPreviewQuote = (anchor: MarkdownPreviewAnchor): string => {
  const quote = anchor.originalText
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const where =
    anchor.diffContext && anchor.diffContext !== "unchanged"
      ? `\n_(${MARKDOWN_PREVIEW_CONTEXT_LABEL[anchor.diffContext]})_`
      : "";
  return `${quote}${where}\n`;
};

const annotationScope = (ann: CodeAnnotation) => ann.scope ?? "line";
const formatFileAnnotations = (
  fileAnnotations: CodeAnnotation[],
  headingLevel = "###",
  currentDiff?: FeedbackDiffContext
): string => {
  let output = "";

  const sorted = [...fileAnnotations].toSorted((a, b) => {
    const aScope = annotationScope(a);
    const bScope = annotationScope(b);
    if (aScope !== bScope) {
      return aScope === "file" ? -1 : 1;
    }
    return a.lineStart - b.lineStart;
  });

  for (const ann of sorted) {
    const scope = annotationScope(ann);
    const prefix = formatConventionalPrefix(
      ann.conventionalLabel,
      ann.decorations
    );

    if (scope === "file" && ann.markdownPreview) {
      output += `${headingLevel} Comment on the rendered Markdown\n`;
      output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
      output += gitButlerMismatchNote(ann, currentDiff);
      output += `${markdownPreviewQuote(ann.markdownPreview)}\n`;
      if (hasText(ann.text)) {
        output += `${prefix}${ann.text}\n`;
      } else if (prefix) {
        output += `${prefix.trimEnd()}\n`;
      }
      output += "\n";
      continue;
    }

    if (scope === "file") {
      output += `${headingLevel} File Comment\n`;
      output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
      output += gitButlerMismatchNote(ann, currentDiff);
      if (hasText(ann.text)) {
        output += `${prefix}${ann.text}\n`;
      } else if (prefix) {
        output += `${prefix.trimEnd()}\n`;
      }
      output += formatCallFlowAnnotationTargets(ann);
      output += formatSuggestionBlocks(ann);
      output += "\n";
      continue;
    }

    const lineRange =
      ann.lineStart === ann.lineEnd
        ? `Line ${ann.lineStart}`
        : `Lines ${ann.lineStart}-${ann.lineEnd}`;
    const tokenSuffix = hasText(ann.tokenText)
      ? ` — \`\`${ann.tokenText.replaceAll("`", "\\`")}\`\`${ann.charStart === null || ann.charStart === undefined ? "" : ` (chars ${ann.charStart}-${ann.charEnd})`}`
      : "";
    output += `${headingLevel} ${lineRange} (${ann.side})${tokenSuffix}\n`;
    output += outdatedNote(ann);
    output += commitMismatchNote(ann, commitShaFromMode(currentDiff?.mode));
    output += gitButlerMismatchNote(ann, currentDiff);

    if (hasText(ann.text)) {
      output += `${prefix}${ann.text}\n`;
    } else if (prefix) {
      output += `${prefix.trimEnd()}\n`;
    }
    if (hasText(ann.reasoning)) {
      output += `\n**Reasoning:** ${ann.reasoning}\n`;
    }
    output += formatCallFlowAnnotationTargets(ann);
    output += formatSelectedTextBlock(ann);
    output += formatSuggestionBlocks(ann);
    output += "\n";
  }

  return output;
};

/**
 * The highlighted-text payload for a comment created inside an edit session:
 * the exact text the reviewer had selected in the editor. When the selection
 * overlapped the reviewer's own in-progress edits, the line anchor points at
 * the pristine lines that region replaces (approximate), and the note says so
 * — otherwise the anchored lines and the highlighted text are the same code.
 */
const formatSelectedTextBlock = (ann: CodeAnnotation): string => {
  if (!hasText(ann.selectedText)) {
    return "";
  }
  let output = "";
  if (ann.selectedTextFromEdits === true) {
    output += `_The highlighted text below includes the reviewer's in-progress edits; the line range above anchors to the current file lines that region replaces (approximate)._\n`;
  }
  output += `\n**Highlighted text:**\n\`\`\`\n${ann.selectedText}\n\`\`\`\n`;
  return output;
};

/**
 * The suggestion payload for one annotation: an optional "Replaces:" block
 * (the exact current lines the suggestion swaps out — the applying agent
 * must verify these against the file before applying, and skip with a note
 * if they no longer match) followed by the "Suggested code:" block. Both
 * SuggestionModal-authored and edit-session-derived suggestions carry
 * `originalCode`, so both sources export through this one format. A
 * deletion-only suggestion (no suggestedCode; the annotation text describes
 * the removal) still emits its "Replaces:" block so the anchor stays
 * verifiable.
 */
const formatSuggestionBlocks = (ann: CodeAnnotation): string => {
  let output = "";
  if (
    (hasText(ann.suggestedCode) || hasText(ann.text)) &&
    hasText(ann.originalCode)
  ) {
    output += `\n**Replaces:**\n\`\`\`\n${ann.originalCode}\n\`\`\`\n`;
  }
  if (hasText(ann.suggestedCode)) {
    output += `\n**Suggested code:**\n\`\`\`\n${ann.suggestedCode}\n\`\`\`\n`;
  }
  return output;
};

const renderGeneralComments = (annotations: CodeAnnotation[]): string => {
  let output = "## General\n\n";
  for (const ann of annotations) {
    const prefix = formatConventionalPrefix(
      ann.conventionalLabel,
      ann.decorations
    );
    if (hasText(ann.text)) {
      output += `${prefix}${ann.text}\n`;
    } else if (prefix) {
      output += `${prefix.trimEnd()}\n`;
    }
    if (hasText(ann.reasoning)) {
      output += `\n**Reasoning:** ${ann.reasoning}\n`;
    }
    output += formatCallFlowAnnotationTargets(ann);
    output += "\n";
  }
  return output;
};

const groupByFile = (
  annotations: CodeAnnotation[]
): Map<string, CodeAnnotation[]> => {
  const grouped = new Map<string, CodeAnnotation[]>();
  for (const ann of annotations) {
    const existing = grouped.get(ann.filePath) ?? [];
    existing.push(ann);
    grouped.set(ann.filePath, existing);
  }
  return grouped;
};

const renderFileGroups = (
  grouped: Map<string, CodeAnnotation[]>,
  headingLevel: string,
  currentDiff?: FeedbackDiffContext
): string => {
  const annotationHeading = `${headingLevel}#`;
  let output = "";
  for (const [filePath, fileAnnotations] of grouped) {
    output += `${headingLevel} ${filePath}\n\n`;
    output += formatFileAnnotations(
      fileAnnotations,
      annotationHeading,
      currentDiff
    );
  }
  return output;
};

const scopeDisplayLabel = (scope: string): string => {
  if (scope === "layer") {
    return "Layer";
  }
  if (scope === "full-stack") {
    return "Full-stack";
  }
  return scope;
};

const renderScopedGroups = (
  annotations: CodeAnnotation[],
  headingLevel: string,
  currentDiff?: FeedbackDiffContext
): string => {
  const scopes = new Set(
    annotations
      .map((a) => a.diffScope)
      .filter((scope): scope is NonNullable<typeof scope> => Boolean(scope))
  );
  if (scopes.size <= 1) {
    return renderFileGroups(
      groupByFile(annotations),
      headingLevel,
      currentDiff
    );
  }

  let output = "";
  for (const scope of scopes) {
    const scopeAnns = annotations.filter((a) => a.diffScope === scope);
    output += `${headingLevel} ${scopeDisplayLabel(scope)}\n\n`;
    output += renderFileGroups(
      groupByFile(scopeAnns),
      `${headingLevel}#`,
      currentDiff
    );
  }
  const unscopedAnns = annotations.filter((a) => !a.diffScope);
  if (unscopedAnns.length > 0) {
    output += renderFileGroups(
      groupByFile(unscopedAnns),
      headingLevel,
      currentDiff
    );
  }
  return output;
};

export const exportReviewFeedback = (
  annotations: CodeAnnotation[],
  prMeta?: PRMetadata | null,
  diffContext?: FeedbackDiffContext,
  prReviewScope?: string
): string => {
  if (annotations.length === 0) {
    return "# Code Review\n\nNo feedback provided.";
  }

  // General (review-level) comments belong to no file — render them in their own
  // section and group only the rest by file.
  const general = annotations.filter((a) => annotationScope(a) === "general");
  const placed = annotations.filter((a) => annotationScope(a) !== "general");
  const generalSection =
    general.length > 0 ? renderGeneralComments(general) : "";

  const prUrls = new Set(placed.map((a) => a.prUrl).filter(Boolean));
  const isMultiPR = prUrls.size > 1;
  const singlePrUrl = prUrls.size === 1 ? [...prUrls][0] : null;
  const resolvePrMismatch = () =>
    hasText(singlePrUrl) && prMeta && singlePrUrl !== prMeta.url;
  const prMismatch = resolvePrMismatch();

  const exportSingleReview = () => {
    const scopes = new Set(
      annotations
        .map((a) => a.diffScope)
        .filter((scope): scope is NonNullable<typeof scope> => Boolean(scope))
    );
    const derivedScope = scopes.size === 1 ? [...scopes][0] : undefined;
    const scopeLabel =
      derivedScope ?? (scopes.size === 0 ? prReviewScope : undefined);

    let output = prMeta
      ? `# ${getMRLabel(prMeta)} Review: ${getDisplayRepo(prMeta)}${getMRNumberLabel(prMeta)}\n\n` +
        `**${prMeta.title}**\n` +
        `Branch: \`${prMeta.headBranch}\` → \`${prMeta.baseBranch}\`\n${
          hasText(scopeLabel) ? `Review scope: ${scopeLabel}\n` : ""
        }${prMeta.url}\n\n`
      : `# Code Review Feedback\n\n${diffContext ? `**Diff:** ${describeDiff(diffContext)}\n\n` : ""}`;

    output += renderScopedGroups(placed, "##", diffContext);
    output += generalSection;
    return output;
  };
  if (!isMultiPR && prMismatch !== true) {
    return exportSingleReview();
  }

  // Multi-PR: group by prUrl, then by file within each
  let output = isMultiPR ? "# Multi-PR Review\n\n" : "# Code Review\n\n";

  const byPR = new Map<string, CodeAnnotation[]>();
  for (const ann of placed) {
    const key = ann.prUrl ?? "_none";
    const existing = byPR.get(key) ?? [];
    existing.push(ann);
    byPR.set(key, existing);
  }

  for (const [prUrl, prAnnotations] of byPR) {
    const [sample] = prAnnotations;
    if (prUrl === "_none" || !sample) {
      output += "## Local Changes\n\n";
    } else {
      const repo = sample.prRepo ?? "";
      const num =
        sample.prNumber === null || sample.prNumber === undefined
          ? ""
          : `#${sample.prNumber}`;
      const title = sample.prTitle ?? "";
      output += `## ${repo}${num}${title ? ` — ${title}` : ""}\n\n`;
    }

    const scopes = new Set(
      prAnnotations.map((a) => a.diffScope).filter(Boolean)
    );
    if (scopes.size === 1) {
      output += `Review scope: ${[...scopes][0]}\n\n`;
    }

    output += renderScopedGroups(prAnnotations, "###");
  }

  output += generalSection;
  return output;
};

/**
 * The prose-annotation feedback block (PR description notes + PR comment notes),
 * joined. Shared by the agent feedback (feedbackMarkdown) and the GitHub review
 * body seed, so the two never drift. Returns '' when there are no prose notes.
 */
export const exportArtifactAnnotations = (
  descriptionAnnotations: (Annotation & { artifact: ArtifactAnnotationMeta })[],
  commentAnnotations: (CommentAnnotation & {
    artifact: ArtifactAnnotationMeta;
  })[]
): string => {
  if (descriptionAnnotations.length === 0 && commentAnnotations.length === 0) {
    return "";
  }
  let output = "# PR Artifact Feedback\n\n";
  for (const annotation of descriptionAnnotations) {
    output += `${artifactFeedbackEntry(annotation.artifact, annotation.text ?? "", { kind: "description" })}\n`;
  }
  for (const annotation of commentAnnotations) {
    output += `${artifactFeedbackEntry(annotation.artifact, annotation.text, {
      kind: "comment",
      author: annotation.commentAuthor,
      body: annotation.commentBody,
    })}\n`;
  }
  return `${output.trimEnd()}\n`;
};

export const exportCommentAnnotations = (
  annotations: CommentAnnotation[]
): string => {
  if (annotations.length === 0) {
    return "";
  }
  let output = "# PR Comment Feedback\n\n";
  for (const ann of annotations) {
    output += `## Comment by @${ann.commentAuthor}\n\n`;
    if (ann.commentBody.trim()) {
      const quoted = ann.commentBody
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      output += `${quoted}\n\n`;
    }
    output += `${ann.text}\n\n`;
  }
  return `${output.trimEnd()}\n`;
};

export const buildProseFeedback = (
  descriptionAnnotations: Annotation[],
  commentAnnotations: CommentAnnotation[],
  descriptionBody: string | undefined
): string => {
  const parts: string[] = [];
  const regularDescription = descriptionAnnotations.filter(
    (annotation) => !annotation.artifact
  );
  const regularComments = commentAnnotations.filter(
    (annotation) => !annotation.artifact
  );
  const artifactDescription = descriptionAnnotations.filter(
    (
      annotation
    ): annotation is Annotation & { artifact: ArtifactAnnotationMeta } =>
      !!annotation.artifact
  );
  const artifactComments = commentAnnotations.filter(
    (
      annotation
    ): annotation is CommentAnnotation & { artifact: ArtifactAnnotationMeta } =>
      !!annotation.artifact
  );

  if (regularDescription.length > 0 && hasText(descriptionBody)) {
    parts.push(
      exportAnnotations(
        parseMarkdownToBlocks(descriptionBody),
        regularDescription,
        [],
        "PR Description Feedback",
        "PR description"
      )
    );
  }
  if (regularComments.length > 0) {
    parts.push(exportCommentAnnotations(regularComments));
  }
  if (artifactDescription.length > 0 || artifactComments.length > 0) {
    parts.push(
      exportArtifactAnnotations(artifactDescription, artifactComments)
    );
  }
  return parts.join("\n\n");
};

/**
 * Format feedback from PR comment annotations. Unlike code (the agent can read
 * the repo) a PR comment is invisible to the agent, so the full comment body is
 * quoted inline alongside the reviewer's note.
 */

const quoteMarkdown = (markdown: string): string =>
  markdown
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const safeHeading = (value: string): string =>
  value.replaceAll(/[\r\n]+/gu, " ").trim() || "Artifact";

const artifactFeedbackEntry = (
  meta: ArtifactAnnotationMeta,
  note: string,
  source:
    | { kind: "description" }
    | { kind: "comment"; author: string; body: string }
): string => {
  let output = `## ${safeHeading(meta.artifactName)} — ${artifactAnchorLabel(meta.anchor)}\n\n`;
  output += `[Open artifact](<${meta.artifactUrl}>) · [View source](<${meta.sourceUrl}>)\n\n`;
  if (source.kind === "comment") {
    output += `In reply to the artifact source comment by @${source.author}:\n\n`;
    if (source.body.trim()) {
      output += `${quoteMarkdown(source.body)}\n\n`;
    }
  } else {
    output += "Regarding an artifact in the PR description.\n\n";
  }
  if (meta.anchor.kind === "document" && meta.anchor.originalText) {
    output += `${quoteMarkdown(meta.anchor.originalText)}\n\n`;
  }
  output += `${note.trim()}\n`;
  return output;
};

/** Artifact notes share this block for local-agent delivery and GitHub reviews. */
