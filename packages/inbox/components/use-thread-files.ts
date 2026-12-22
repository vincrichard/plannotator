/** A thread's attachments as they are now, the annotations that ride the next Send, and the file open beside the thread. */

import {
  isInboxTextKind,
  readInboxAttachmentKind,
} from "@plannotator/core/inbox-types";
import type {
  InboxAnnotationRecord,
  InboxAttachmentState,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inboxApi } from "../api";
import type { AttachmentsModel } from "../api";
import { annotationOf, attachmentFeedback } from "../attachments";
import { useOnPairChange, useResetOn } from "../lifecycle";
import { attachmentSequence } from "../stepping";
import { inOrder } from "../values";
import type { AttachmentPaneHandle } from "./attachment-pane-state";
import { apiWords } from "./thread-model";

/** The attachment open beside the thread (`#…&file=att_…`), its version, and an annotation to show. */
export interface OpenFile {
  id: string;
  version: "current" | "sent";
  focus: string | null;
}

/** The thread's attachments as they are now and the annotations waiting for a Send, kept fresh. */
const useThreadAttachments = (threadId: string, revision: unknown) => {
  const [model, setModel] = useState<AttachmentsModel | null>(null);
  useResetOn(threadId, () => {
    setModel(null);
  });
  const load = useCallback(async () => {
    try {
      const next = await inboxApi.attachments(threadId);
      setModel((current) =>
        current === null || current.serverSession === next.serverSession
          ? next
          : current
      );
    } catch {
      // The thread went away; the pane closes with it.
    }
  }, [threadId]);
  useOnPairChange(load, revision, (read) => {
    void read();
  });
  // A file edited on disk shows as changed when the person comes back to the window.
  useEffect(() => {
    const onFocus = () => {
      void load();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);
  const patch = useCallback(
    (update: (records: InboxAnnotationRecord[]) => InboxAnnotationRecord[]) => {
      setModel((current) =>
        current
          ? { ...current, annotations: update(current.annotations) }
          : current
      );
    },
    []
  );
  return { model, load, patch };
};

const versionOf = (record: InboxAnnotationRecord): "current" | "sent" =>
  record.version === "current" ? "current" : "sent";

/** The documents these annotations are on, each once: only a document needs its text read (code comments carry their own lines, an image has none, a guided review's carry both). */
const documentsOf = (
  records: readonly InboxAnnotationRecord[],
  attachments: readonly InboxAttachmentState[]
): Map<string, { id: string; version: "current" | "sent" }> => {
  const documents = new Map<
    string,
    { id: string; version: "current" | "sent" }
  >();
  for (const record of records) {
    const attachment = record.guide
      ? undefined
      : (attachments.find((a) => a.id === record.attachment_id) ??
        attachments.find((a) => a.path === record.path));
    const kind = attachment && readInboxAttachmentKind(attachment.kind);
    if (attachment && kind && isInboxTextKind(kind) && kind !== "code") {
      documents.set(`${attachment.id}\0${record.version}`, {
        id: attachment.id,
        version: versionOf(record),
      });
    }
  }
  return documents;
};

/** The annotations as Plannotator's feedback text: each file version's text read now, so line numbers are what the person read. */
const buildFeedback = async (
  records: readonly InboxAnnotationRecord[],
  attachments: readonly InboxAttachmentState[],
  projectRoot: string
): Promise<string> => {
  const texts = new Map<string, string>();
  await inOrder(
    [...documentsOf(records, attachments)],
    async ([key, { id, version }]) => {
      try {
        const { text } = await inboxApi.view(id, version);
        texts.set(key, text);
      } catch {
        texts.set(key, "");
      }
    }
  );
  return attachmentFeedback(records, attachments, texts, projectRoot);
};

export const useThreadFiles = (
  thread: InboxThread,
  {
    file,
    onOpenFile,
    onOpenGuide,
    onError,
  }: {
    file: OpenFile | null;
    onOpenFile: (file: OpenFile | null) => void;
    onOpenGuide: (messageId: string) => void;
    onError: (message: string) => void;
  }
) => {
  const { model, load, patch } = useThreadAttachments(thread.thread_id, thread);
  const attachments: InboxAttachmentState[] = useMemo(
    () => model?.attachments ?? [],
    [model?.attachments]
  );
  const records = useMemo(() => model?.annotations ?? [], [model?.annotations]);
  const fileRecords = useMemo(() => records.filter((r) => !r.guide), [records]);
  const countsByPath = useMemo(() => {
    const counts = new Map<string, number>();
    for (const record of fileRecords) {
      counts.set(record.path, (counts.get(record.path) ?? 0) + 1);
    }
    return counts;
  }, [fileRecords]);
  /** Every attachment of the thread in thread order: what the pane steps through. */
  const steps = useMemo(
    () => attachmentSequence(thread.messages, attachments),
    [thread.messages, attachments]
  );
  const [full, setFull] = useState(false);
  /** Bumped when the person opens a file, so focus moves into its pane. */
  const [paneFocus, setPaneFocus] = useState(0);
  const paneRef = useRef<AttachmentPaneHandle>(null);

  const openFile = (
    attachment: Pick<InboxAttachmentState, "id" | "kind">,
    version: "current" | "sent" = "current",
    focus: string | null = null
  ) => {
    setFull(attachment.kind === "html");
    onOpenFile({ id: attachment.id, version, focus });
  };
  /** Go to another file: a typed comment in the one open asks first. */
  const leaveFor = (id: string, name: string, go: () => void) => {
    if (paneRef.current && file && file.id !== id) {
      paneRef.current.leave(name, go);
    } else {
      go();
    }
  };
  /** A tile, or a link in a message: the file as it is now, focus in its pane. */
  const openFromMessage = (
    attachment: Pick<InboxAttachmentState, "id" | "kind"> & { name?: string }
  ) => {
    const name =
      attachment.name ??
      attachments.find((a) => a.id === attachment.id)?.name ??
      "that file";
    leaveFor(attachment.id, name, () => {
      openFile(attachment);
      setPaneFocus((n) => n + 1);
    });
  };
  const openRecord = (record: InboxAnnotationRecord) => {
    // A comment on a guided review's diff: open that guide.
    if (record.guide) {
      onOpenGuide(record.message_id);
      return;
    }
    const attachment = attachments.find((a) => a.id === record.attachment_id);
    if (attachment) {
      leaveFor(attachment.id, attachment.name, () => {
        openFile(attachment, versionOf(record), record.id);
      });
    }
  };

  const saveRecord = useCallback(
    (record: InboxAnnotationRecord) => {
      patch((list) => [...list.filter((r) => r.id !== record.id), record]);
    },
    [patch]
  );
  const dropRecord = useCallback(
    (id: string) => {
      patch((list) => list.filter((r) => r.id !== id));
    },
    [patch]
  );
  const editRecord = async (record: InboxAnnotationRecord, text: string) => {
    try {
      const next = { ...annotationOf(record), text };
      const result = record.guide
        ? await inboxApi.saveGuideAnnotation(record.message_id, next)
        : await inboxApi.saveAnnotation(
            record.attachment_id,
            record.version,
            next
          );
      saveRecord(result.annotation);
    } catch (error) {
      onError(apiWords(error, "The annotation was not saved."));
    }
  };
  const removeRecord = async (record: InboxAnnotationRecord) => {
    try {
      await inboxApi.removeAnnotation(record.id);
      dropRecord(record.id);
    } catch (error) {
      onError(apiWords(error, "The annotation was not removed."));
    }
  };

  return {
    attachments,
    records,
    fileRecords,
    countsByPath,
    steps,
    full,
    setFull,
    paneFocus,
    paneRef,
    openFromMessage,
    openRecord,
    saveRecord,
    dropRecord,
    editRecord,
    removeRecord,
    reload: load,
    /** Something here takes annotations: an attached file, or a guided review's diffs. */
    takesAnnotations:
      attachments.length > 0 ||
      records.length > 0 ||
      thread.messages.some((m) => m.guide),
    feedback: async () =>
      records.length > 0
        ? await buildFeedback(records, attachments, thread.project.root)
        : "",
  };
};

export type ThreadFiles = ReturnType<typeof useThreadFiles>;
