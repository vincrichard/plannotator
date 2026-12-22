/** One result in the search palette's list, by what it is. */

import { middleCutInboxName } from "@plannotator/core/inbox-search";
import type { InboxSearchRow } from "@plannotator/core/inbox-search";
import type { ReactNode } from "react";

import { hasText } from "../values";
import { markedRuns, searchTime, sectionLabel } from "./model";

const Marked = ({
  text,
  marks,
}: {
  text: string;
  marks: readonly [number, number][];
}) => (
  <>
    {markedRuns(text, marks).map((run, i) =>
      run.mark ? (
        <strong key={i} className="ib-sp-m">
          {run.text}
        </strong>
      ) : (
        <span key={i}>{run.text}</span>
      )
    )}
  </>
);

/** A composed secondary line: each part apart, user-written parts in <bdi> that truncate on their own. */
const Secondary = ({
  parts,
}: {
  parts: readonly (ReactNode | null | false)[];
}) => {
  const shown = parts.filter(
    (p): p is ReactNode => p !== null && p !== false && p !== ""
  );
  return (
    <span className="ib-sp-s">
      {shown.map((part, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {part}
        </span>
      ))}
    </span>
  );
};

/** A user-written part, which truncates on its own. */
const ownWords = (key: string, words: string) => (
  <bdi key={key} title={words}>
    {words}
  </bdi>
);

type RowOf<K extends InboxSearchRow["type"]> = Extract<
  InboxSearchRow,
  { type: K }
>;

const ThreadRow = ({
  row,
  projectName,
}: {
  row: RowOf<"thread">;
  projectName: string;
}) => {
  const stopped = !row.archived && row.section === "stopped";
  return (
    <>
      <span className="ib-sp-rs">
        <span className="ib-sp-p" dir="auto" title={row.title}>
          <Marked text={row.title} marks={row.title_marks} />
        </span>
        <Secondary
          parts={[
            ownWords("project", projectName),
            hasText(row.thread_name) && ownWords("name", row.thread_name),
            row.archived || stopped ? null : sectionLabel(row.section),
            searchTime(row.at),
          ]}
        />
      </span>
      {row.archived && <span className="ib-sp-chip">Archived</span>}
      {stopped && <span className="ib-sp-chip ib-sp-warn">Stopped</span>}
    </>
  );
};

const MessageRow = ({
  row,
  projectName,
}: {
  row: RowOf<"message">;
  projectName: string;
}) => (
  <>
    <span className="ib-sp-rs">
      <span className="ib-sp-p ib-sp-snip" dir="auto" title={row.snippet.text}>
        <Marked text={row.snippet.text} marks={row.snippet.marks} />
      </span>
      <Secondary
        parts={[
          row.author.kind === "me" ? "You" : row.author.name,
          ownWords("title", row.title),
          ownWords("project", projectName),
          searchTime(row.at),
        ]}
      />
    </span>
    {row.question && <span className="ib-sp-chip">Question</span>}
    {row.question?.replaced === true && (
      <span className="ib-sp-chip">Replaced</span>
    )}
    {row.archived && <span className="ib-sp-chip">Archived</span>}
  </>
);

const placeOf = (row: RowOf<"file" | "guide">): string => {
  if (row.type === "guide") {
    return "Guided review";
  }
  return hasText(row.folder) ? `${row.folder}/` : "File";
};

const FileRow = ({
  row,
  phone,
  projectName,
}: {
  row: RowOf<"file" | "guide">;
  phone: boolean;
  projectName: string;
}) => {
  const cut = middleCutInboxName(row.name, phone ? 30 : 46, row.name_marks);
  return (
    <>
      <span className="ib-sp-rs">
        <span className="ib-sp-p" dir="auto" title={row.name}>
          <Marked text={cut.text} marks={cut.marks} />
        </span>
        <Secondary
          parts={[
            <bdi key="place">{placeOf(row)}</bdi>,
            ownWords("title", row.title),
            ownWords("project", projectName),
          ]}
        />
      </span>
      <span className="ib-sp-chip ib-sp-kind">{row.kind}</span>
      {row.archived && <span className="ib-sp-chip">Archived</span>}
    </>
  );
};

const DECISION_STATE = {
  current: "Settled",
  replaced: "Replaced",
  retired: "Retired",
} as const;

const DecisionRow = ({
  row,
  projectName,
}: {
  row: RowOf<"decision">;
  projectName: string;
}) => (
  <>
    <span className="ib-sp-rs">
      <span className="ib-sp-p" dir="auto" title={row.text}>
        <Marked text={row.text} marks={row.text_marks} />
      </span>
      <Secondary
        parts={[
          DECISION_STATE[row.state],
          ownWords("project", projectName),
          searchTime(row.at),
        ]}
      />
    </span>
    {row.state !== "current" && (
      <span className="ib-sp-chip">{DECISION_STATE[row.state]}</span>
    )}
  </>
);

export const RowBody = ({
  row,
  phone,
  projectName,
}: {
  row: InboxSearchRow;
  phone: boolean;
  projectName: string;
}) => {
  if (row.type === "thread") {
    return <ThreadRow row={row} projectName={projectName} />;
  }
  if (row.type === "message") {
    return <MessageRow row={row} projectName={projectName} />;
  }
  if (row.type === "decision") {
    return <DecisionRow row={row} projectName={projectName} />;
  }
  if (row.type === "project") {
    return (
      <span className="ib-sp-rs">
        <span className="ib-sp-p" dir="auto" title={row.root}>
          <Marked text={row.name} marks={row.name_marks} />
        </span>
        <Secondary parts={["Project", ownWords("root", row.root)]} />
      </span>
    );
  }
  return <FileRow row={row} phone={phone} projectName={projectName} />;
};
