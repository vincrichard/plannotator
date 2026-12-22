/**
 * A guided review open in the Inbox (the record's 4.2): it takes the window
 * the way an attachment does, under a header naming who sent it, with
 * Plannotator's guide viewer below. The viewer mounts through a dynamic import
 * (React.lazy): in the single-file build its code is inline and its modules
 * run at page load, but nothing of the guide renders until Open. Reviewed
 * ticks are kept with the thread, on the message in the store, so they
 * survive a reload, another browser and the Inbox moving to another port.
 *
 * The person comments on the diffs as in the review app (a line number, a
 * drag across lines, or code selected): each comment is kept in the store
 * with the thread's other annotations, listed in the panel beside the guide
 * and in the reply's "N annotations", and rides the next Send as the review
 * app's export under "Feedback on the guided review". A resolved thread
 * shows the guide read-only.
 */

import { parseGuideSnapshot } from "@plannotator/core/guide-format";
import type { GuideSnapshot } from "@plannotator/core/guide-format";
import type {
  InboxAnnotationRecord,
  InboxMessageWire,
  InboxThread,
} from "@plannotator/core/inbox-types";
import { AnnotationPanel } from "@plannotator/ui/components/annotation-panel";
import type { CodeAnnotation } from "@plannotator/ui/types";
import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { InboxApiError, inboxApi } from "../api";
import { guideCommentOf } from "../attachments";
import { agentName, whenTime, plural } from "../format";
import { Icon } from "../icons";
import { useLoadOn } from "../lifecycle";
import { useNarrowerThan } from "../narrower";
import { hasText } from "../values";

// `#guide-reader` is packages/inbox/guide/guide-reader.tsx (package.json `imports`).
const GuideReader = lazy(async () => await import("#guide-reader"));

export interface GuidePaneProps {
  thread: InboxThread;
  message: InboxMessageWire;
  /** Back to the thread. */
  onBack: () => void;
  /** Close the guide and the thread. */
  onClose: () => void;
}

/**
 * The guide's width below which the 300 px comments panel folds into the
 * header's Comments button and opens over the guide: beside it the guide's
 * cards would squeeze their diffs to a narrow column (about 170 px in a
 * 1024 px window). The guide at 1280 px and wider keeps the panel docked.
 */
export const GUIDE_FOLD_PANEL_BELOW = 1200;

const NO_BLOCKS: never[] = [];
const NO_ANNOTATIONS: never[] = [];

/** The guide a message carries, with the person's reviewed ticks. */
const useGuide = (message: InboxMessageWire) => {
  const [snapshot, setSnapshot] = useState<GuideSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState<boolean[]>(
    () => message.guide_reviewed ?? []
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  // Another message's guide starts over. A tick saved from another tab arrives with the thread; the open pane keeps its own until then.
  const [shownId, setShownId] = useState(message.id);
  if (shownId !== message.id) {
    setShownId(message.id);
    setSnapshot(null);
    setError(null);
    setReviewed(message.guide_reviewed ?? []);
    setSaveError(null);
  }

  useLoadOn(message.id, async (messageId, isCurrent) => {
    try {
      const answer = await inboxApi.guide(messageId);
      if (!isCurrent()) {
        return;
      }
      const parsed = parseGuideSnapshot(answer.snapshot);
      if (parsed.ok) {
        setSnapshot(parsed.value);
      } else {
        setError(
          `This guided review could not be read (${parsed.error.path}: ${parsed.error.message}).`
        );
      }
    } catch (error_) {
      if (isCurrent()) {
        setError(
          error_ instanceof Error
            ? error_.message
            : "The guided review did not load."
        );
      }
    }
  });

  const saveReviewed = async (next: boolean[]) => {
    try {
      const saved = await inboxApi.saveGuideReviewed(message.id, next);
      setReviewed(saved.reviewed);
    } catch (error_) {
      setSaveError(
        error_ instanceof Error
          ? error_.message
          : "The reviewed tick was not saved."
      );
    }
  };
  const changeReviewed = (next: boolean[]) => {
    setReviewed(next);
    setSaveError(null);
    void saveReviewed(next);
  };

  return { snapshot, error, reviewed, changeReviewed, saveError, setSaveError };
};

/** This guide's comments waiting for a Send, as the store keeps them. */
const useGuideComments = (
  thread: InboxThread,
  messageId: string,
  setSaveError: (message: string | null) => void
) => {
  const [records, setRecords] = useState<InboxAnnotationRecord[]>([]);
  /**
   * Bumped by every local save or removal: a read of the thread's annotations
   * that started before it answers with the store as it was, and must not put
   * back a comment just removed or drop one just saved.
   */
  const localWrites = useRef(0);

  // Read with the thread's annotations, again whenever the thread changes (a Send, an edit in the reply's list, another tab).
  const read = useMemo(() => ({ thread, messageId }), [thread, messageId]);
  useLoadOn(read, async (_, isCurrent) => {
    const startedAt = localWrites.current;
    try {
      const model = await inboxApi.attachments(thread.thread_id);
      if (!isCurrent() || localWrites.current !== startedAt) {
        return;
      }
      setRecords(
        model.annotations.filter(
          (r) => r.message_id === messageId && Boolean(r.guide)
        )
      );
    } catch {
      // The thread went away; the pane closes with it.
    }
  });

  const comments = useMemo(
    () =>
      records
        .map(guideCommentOf)
        .filter((c): c is CodeAnnotation => c !== null),
    [records]
  );

  const save = useCallback(
    (annotation: CodeAnnotation) => {
      const write = async () => {
        try {
          const saved = await inboxApi.saveGuideAnnotation(
            messageId,
            annotation
          );
          // Again on the answer: a read that started while the write was in flight may not hold it.
          localWrites.current += 1;
          setRecords((list) => [
            ...list.filter((r) => r.id !== saved.annotation.id),
            saved.annotation,
          ]);
        } catch (error_) {
          setSaveError(
            error_ instanceof InboxApiError
              ? error_.message
              : "The comment was not saved."
          );
        }
      };
      setSaveError(null);
      localWrites.current += 1;
      void write();
    },
    [messageId, setSaveError]
  );
  const remove = useCallback(
    (id: string) => {
      const write = async () => {
        try {
          await inboxApi.removeAnnotation(id);
          localWrites.current += 1;
          setRecords((list) => list.filter((r) => r.id !== id));
        } catch (error_) {
          setSaveError(
            error_ instanceof InboxApiError
              ? error_.message
              : "The comment was not removed."
          );
        }
      };
      setSaveError(null);
      localWrites.current += 1;
      void write();
    },
    [setSaveError]
  );

  return { comments, save, remove };
};

/** Where the comments go, and the way back to send them. */
const CommentStrip = ({
  count,
  to,
  onBack,
}: {
  count: number;
  to: string;
  onBack: () => void;
}) => (
  <div className="ib-gstrip">
    <span className="ib-rchip" data-strip-chip="">
      {plural(count, "comment")}
    </span>
    <span className="ib-l">ride your next Send to {to}.</span>
    <span className="ib-sp" />
    <button type="button" className="ib-btn ib-sm" onClick={onBack}>
      <Icon name="back" size={14} />
      Back to the thread
    </button>
  </div>
);

/** The folded panel's button in the header. */
const SheetButton = ({
  buttonRef,
  open,
  sheetId,
  count,
  onToggle,
  onKey,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  sheetId: string;
  count: number;
  onToggle: () => void;
  onKey: (event: React.KeyboardEvent) => void;
}) => (
  <button
    type="button"
    ref={buttonRef}
    className={`ib-btn ib-sm ib-vcomments${open ? " ib-on" : ""}`}
    onClick={onToggle}
    onKeyDown={onKey}
    aria-expanded={open}
    aria-controls={sheetId}
    aria-label={`Comments, ${count}`}
    title="Comments"
    data-guide-comments-sheet=""
  >
    <Icon name="comment" size={15} />
    {count}
  </button>
);

const SheetHead = ({
  count,
  onClose,
}: {
  count: number;
  onClose: () => void;
}) => (
  <div className="ib-sheet-h">
    <b>Comments</b>
    <span className="ib-mut">{count}</span>
    <span className="ib-sp" />
    <button
      type="button"
      className="ib-iconbtn"
      onClick={onClose}
      aria-label="Close the comments"
    >
      <Icon name="x" />
    </button>
  </div>
);

/** Read only once archived, unless the guide arrived after the archive line (it behaves as an open thread's). */
const isReadOnly = (
  thread: GuidePaneProps["thread"],
  message: GuidePaneProps["message"]
): boolean => {
  const archiveSeq = thread.archive_seq ?? null;
  return (
    thread.resolved_at !== null &&
    !(archiveSeq !== null && (message.seq ?? 0) > archiveSeq)
  );
};

export const GuidePane = ({
  thread,
  message,
  onBack,
  onClose,
}: GuidePaneProps) => {
  const { snapshot, error, reviewed, changeReviewed, saveError, setSaveError } =
    useGuide(message);
  const { comments, save, remove } = useGuideComments(
    thread,
    message.id,
    setSaveError
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const [shownId, setShownId] = useState(message.id);
  if (shownId !== message.id) {
    setShownId(message.id);
    setSelectedId(null);
  }
  const readOnly = isReadOnly(thread, message);
  const [paneRef, folded] = useNarrowerThan(GUIDE_FOLD_PANEL_BELOW, false);
  /** The folded panel, open over the guide. */
  const [sheet, setSheet] = useState(false);
  if (sheet && !folded) {
    setSheet(false);
  }
  const sheetButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const sheetId = useId();
  /** Close the sheet from inside it (its close, Escape): focus goes back to the button that opened it. */
  const closeSheet = () => {
    setSheet(false);
    sheetButtonRef.current?.focus({ preventScroll: true });
  };
  // Escape closes the open sheet before it closes the guide (App's handler skips a used Escape).
  const onSheetKey = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" && folded && sheet && !event.defaultPrevented) {
      event.preventDefault();
      closeSheet();
    }
  };

  const edit = (id: string, updates: Partial<CodeAnnotation>) => {
    const before = comments.find((c) => c.id === id);
    if (before) {
      save({ ...before, ...updates });
    }
  };
  const showComment = (id: string) => {
    setSelectedId(id);
    setScrollTarget((current) => ({ id, token: (current?.token ?? 0) + 1 }));
  };

  const readerComments = useMemo(
    () =>
      readOnly
        ? undefined
        : {
            annotations: comments,
            selectedId,
            onSelect: setSelectedId,
            onSave: save,
            onDelete: remove,
            scrollTarget,
          },
    [readOnly, comments, selectedId, save, remove, scrollTarget]
  );

  return (
    <section
      ref={paneRef}
      className={`ib-viewer${folded ? " ib-fold" : ""}${folded && sheet ? " ib-panel-open" : ""}`}
      aria-label="Guided review"
      data-guide-message={message.id}
    >
      <div className="ib-vhead">
        <button type="button" className="ib-back" onClick={onBack}>
          <Icon name="back" size={15} />
          Thread
        </button>
        <span className="ib-vsep" />
        <span className="ib-fn">Guided review</span>
        <span className="ib-from">
          from {agentName(message.author)} in {thread.project.name}, sent{" "}
          {whenTime(message.created_at)}
        </span>
        <span className="ib-sp" />
        {folded && (
          <SheetButton
            buttonRef={sheetButtonRef}
            open={sheet}
            sheetId={sheetId}
            count={comments.length}
            onToggle={() => {
              setSheet((v) => !v);
            }}
            onKey={onSheetKey}
          />
        )}
        <button
          type="button"
          className="ib-iconbtn"
          onClick={onClose}
          title="Close"
          aria-label="Close the guided review"
        >
          <Icon name="x" />
        </button>
      </div>
      <div
        className="ib-gsplit"
        role="presentation"
        onKeyDown={(event) => {
          if (
            event.target instanceof Node &&
            panelRef.current?.contains(event.target) === true
          ) {
            onSheetKey(event);
          }
        }}
      >
        <div className="ib-gbody">
          {hasText(saveError) && (
            <div className="ib-error ib-gerror" role="alert">
              {saveError}
            </div>
          )}
          {hasText(error) ? (
            <div className="ib-error ib-gerror" role="alert">
              {error}
            </div>
          ) : (
            snapshot && (
              <Suspense fallback={null}>
                <GuideReader
                  snapshot={snapshot}
                  reviewed={reviewed}
                  onReviewedChange={changeReviewed}
                  {...(readerComments === undefined
                    ? {}
                    : { comments: readerComments })}
                />
              </Suspense>
            )
          )}
        </div>
        <div
          className="ib-apanel ib-gpanel"
          id={sheetId}
          ref={panelRef}
          role={folded ? "region" : undefined}
          aria-label={folded ? "Comments" : undefined}
          data-guide-comments={comments.length}
        >
          {/* The folded panel's sheet: its own title and close. */}
          {folded && <SheetHead count={comments.length} onClose={closeSheet} />}
          <AnnotationPanel
            emptyHint={
              readOnly
                ? undefined
                : "Click a line number, drag across lines, or select code to comment"
            }
            isOpen
            // A folded panel draws as a sheet of its own (the panel's window-wide overlay below 768 px has no close here).
            presentation={folded ? "embedded" : undefined}
            annotations={NO_ANNOTATIONS}
            blocks={NO_BLOCKS}
            codeAnnotations={comments}
            onSelect={(id) => {
              showComment(id);
              // A folded panel steps aside to show the comment in the guide.
              if (folded) {
                setSheet(false);
              }
            }}
            onDelete={remove}
            selectedId={selectedId}
            onSelectCodeAnnotation={(id) => {
              showComment(id);
              if (folded) {
                setSheet(false);
              }
            }}
            onDeleteCodeAnnotation={remove}
            onEditCodeAnnotation={readOnly ? undefined : edit}
            width="100%"
            readOnly={readOnly}
          />
          {comments.length > 0 && (
            <CommentStrip
              count={comments.length}
              to={agentName(message.author)}
              onBack={onBack}
            />
          )}
        </div>
      </div>
    </section>
  );
};
