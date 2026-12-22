import { record, records, stringValue, isList, required } from "./values";

type Structured = Record<string, unknown>;
// The simulator is a fixture API. Its callers read specific expected rows
// directly. Keep empty lists empty and only require a row when it is read.
class FixtureRows<T extends object> extends Array<T> {
  get 0(): T {
    throw new RangeError(`Expected a first fixture row, got ${this.length}`);
  }
  get 1(): T {
    throw new RangeError(`Expected a second fixture row, got ${this.length}`);
  }

  override find(
    matches: (row: T, index: number, rows: T[]) => unknown,
    context?: unknown
  ): T {
    return required(
      super.find((row, index, rows) =>
        Boolean(matches.call(context, row, index, rows))
      )
    );
  }

  override at(index: number): T {
    return required(super.at(index));
  }
}
export const sentMessage = (data: Structured) => ({
  ...data,
  url: data.url,
  thread_name: data.thread_name,
  superseded: data.superseded,
  replayed: data.replayed,
  message_id: stringValue(data.message_id),
  thread_id: stringValue(data.thread_id),
  attachments: new FixtureRows(
    ...records(data.attachments).map((file) => ({
      ...file,
      id: stringValue(file.id),
      name: stringValue(file.name),
      kind: stringValue(file.kind),
      path: stringValue(file.path),
    }))
  ),
  questions: new FixtureRows(
    ...records(data.questions).map((question) => ({
      ...question,
      key: stringValue(question.key),
      kind: stringValue(question.kind),
      prompt: stringValue(question.prompt),
    }))
  ),
});
export const readBrief = (data: Structured) => {
  const example = record(data.example);
  const guide = record(example.guide);
  const sections = records(guide.sections);
  const { rules } = data;
  if (!isList(rules) || !rules.every((value) => typeof value === "string")) {
    throw new TypeError("Expected guide rules");
  }
  return {
    ...data,
    methodology: stringValue(data.methodology),
    output_schema: record(data.output_schema),
    diff_steps: data.diff_steps,
    rules,
    example: {
      ...example,
      body: stringValue(example.body),
      patch: stringValue(example.patch),
      guide: {
        ...guide,
        sections: [required(sections[0]), ...sections.slice(1)] as const,
      },
    },
  };
};
const readMessage = (message: Structured) => {
  const author = record(message.author);
  const attachments = records(message.attachments ?? []).map((file) => ({
    ...file,
    path: stringValue(file.path),
    sent_sha256: stringValue(file.sent_sha256),
  }));
  const questions = records(message.questions ?? []).map((question) => {
    const answer =
      question.answer === null || question.answer === undefined
        ? question.answer
        : record(question.answer);
    return {
      ...question,
      key: stringValue(question.key),
      state: stringValue(question.state),
      decision_recording: question.decision_recording,
      answer: answer && {
        ...answer,
        selected: isList(answer.selected) ? answer.selected : undefined,
      },
    };
  });
  return {
    ...message,
    author: { ...author, kind: stringValue(author.kind) },
    body: stringValue(message.body),
    questions: new FixtureRows(...questions),
    attachments: new FixtureRows(...attachments),
  };
};
export const threadResult = (result: Structured) => {
  const thread = record(result.thread);
  const messages = records(thread.messages).map(readMessage);
  return {
    ...thread,
    messages: new FixtureRows(...messages),
  };
};
