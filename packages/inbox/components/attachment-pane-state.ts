/** What an open attachment's pane keeps: the text it reads, its comments, and the steps between the thread's files. */

import type {
  InboxAnnotationRecord,
  InboxAttachmentState,
  InboxProjectRepo,
} from "@plannotator/core/inbox-types";
import type { ViewerHandle } from "@plannotator/ui/components/viewer";
import type { Annotation } from "@plannotator/ui/types";
import { annotationOwnsHighlight } from "@plannotator/ui/utils/annotation-owns-highlight";
import { groupAnnotationsByDocument } from "@plannotator/ui/utils/annotation-scope";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Ref, RefObject } from "react";

import { InboxApiError, inboxApi } from "../api";
import type { AttachmentView } from "../api";
import {
  annotationOf,
  attachmentBlocks,
  attachmentLabel,
  codeCommentBlocks,
  codeRangeMatches,
  codeRangeOf,
} from "../attachments";
import {
  noCleanup,
  useAnnouncer,
  useLatest,
  useLoadOn,
  useOnChange,
} from "../lifecycle";
import {
  FIRST_NOTE,
  LAST_NOTE,
  stepAnnouncement,
  stepKeyIntent,
} from "../stepping";
import type { AttachmentStep } from "../stepping";
import type { PendingLeave } from "./attachment-pane-frame";
import type { StepSource } from "./attachment-stepper";

export interface AttachmentPaneProps {
  attachment: InboxAttachmentState;
  /** Every attachment of the thread, for the panel's files and the strip. */
  attachments: readonly InboxAttachmentState[];
  /** The thread's annotations waiting for a Send. */
  records: readonly InboxAnnotationRecord[];
  agent: string;
  projectName: string;
  projectRoot: string;
  /** The project's git `origin`: bare `#123` refs in a markdown file link into it. */
  repo?: InboxProjectRepo | null;
  version: "current" | "sent";
  onVersion: (version: "current" | "sent") => void;
  full: boolean;
  /** Full screen is the only way the window can show the file (a phone, a narrow window: stack.ts), so there is no toggle. */
  fullLocked?: boolean;
  onToggleFull: () => void;
  /** An annotation to select when the file opens (from the chip's list). */
  focusId: string | null;
  readOnly: boolean;
  onSaved: (record: InboxAnnotationRecord) => void;
  onRemoved: (id: string) => void;
  /** Open another attachment (a card of another file in the panel). */
  onOpenAt: (
    attachmentId: string,
    version: "current" | "sent",
    annotationId: string
  ) => void;
  onClose: () => void;
  /** Full screen's strip: what rides the next Send, and the way back. */
  strip: {
    picks: number;
    annotations: number;
    onBack: () => void;
    onWriteReply: () => void;
  };
  /**
   * Bumped each time the person opens a file (its tile, or a link to it in
   * a message): keyboard focus moves into the pane, so a file opened full
   * screen is not left behind the control that opened it.
   */
  focusRequest?: number;
  /**
   * Every attachment of the thread in thread order (stepping.ts). With two or
   * more the bar under the file steps through them; one file keeps today's pane.
   */
  steps?: readonly AttachmentStep[];
  /**
   * Open another file of the thread in this pane, in the frame it is in now
   * (full screen stays full screen). The route is replaced, not pushed, so
   * Back returns to the thread in one press.
   */
  onStep?: (attachmentId: string, version: "current" | "sent") => void;
  /**
   * A phone (phone.ts): the file takes the whole window, the header leads
   * with Back to the thread, Previous / Next sit in the bar under it with a
   * swipe on a fitted image, and the annotations open as a sheet from the
   * header's Comments button instead of a column beside the file.
   */
  phone?: boolean;
}

/**
 * What the thread asks of an open pane: leave it (open another file, or close
 * it) once nothing unsaved would be lost. A typed comment raises the question
 * row first; `go` runs after "Save it and go on" or "Discard".
 */
export interface AttachmentPaneHandle {
  leave: (to: string | null, go: () => void) => void;
}

const hasWords = (area: HTMLTextAreaElement): boolean =>
  area.value.trim() !== "";

const noSavedText = (): undefined => undefined;

/**
 * A composer in the open file with words (or a drawing) not yet saved, or an
 * existing comment being edited whose words differ from the saved ones: its
 * textarea. `savedText` answers an annotation's saved words by id.
 */
export const unsavedComposer = (
  pane: HTMLElement | null,
  savedText: (id: string) => string | undefined = noSavedText
): HTMLTextAreaElement | null => {
  // Plannotator's comment popover (text, HTML pinpoint, code lines) draws in a portal on the page.
  for (const area of document.querySelectorAll<HTMLTextAreaElement>(
    "[data-comment-popover] textarea"
  )) {
    if (hasWords(area)) {
      return area;
    }
  }
  if (!pane) {
    return null;
  }
  for (const area of pane.querySelectorAll<HTMLTextAreaElement>(
    "[data-diagram-composer] textarea, [data-image-composer] textarea"
  )) {
    if (hasWords(area)) {
      return area;
    }
  }
  // An image drawn on but not yet commented.
  const drawn = pane.querySelector<HTMLElement>(
    "[data-image-composer] .ib-markup"
  );
  if (drawn) {
    return pane.querySelector<HTMLTextAreaElement>(
      "[data-image-composer] textarea"
    );
  }
  // A comment being edited (the annotation panel's card, a code line's inline comment, which Pierre may draw in its shadow root).
  const roots: ParentNode[] = [pane];
  for (const container of pane.querySelectorAll("diffs-container")) {
    if (container.shadowRoot) {
      roots.push(container.shadowRoot);
    }
  }
  for (const scope of roots) {
    for (const area of scope.querySelectorAll<HTMLTextAreaElement>(
      "[data-annotation-id] textarea, [data-code-annotation-id] textarea"
    )) {
      const owner = area.closest<HTMLElement>(
        "[data-annotation-id], [data-code-annotation-id]"
      );
      const id =
        owner?.dataset.annotationId ?? owner?.dataset.codeAnnotationId ?? "";
      if (area.value.trim() !== (savedText(id) ?? "").trim()) {
        return area;
      }
    }
  }
  return null;
};

/** The element that scrolls the open file (a document, code, or an image at its own size). */
const scrollerOf = (pane: HTMLElement | null): HTMLElement | null => {
  if (!pane) {
    return null;
  }
  const doc = pane.querySelector<HTMLElement>(".ib-docscroll");
  if (doc) {
    return doc;
  }
  const code = pane
    .querySelector(".ib-codeview diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>("[data-code]");
  if (code) {
    return code;
  }
  return pane.querySelector<HTMLElement>(".ib-imgstage");
};

/** What the pane keeps per file until it closes: the version chosen, where it was read to, and the image's size. */
interface FileMemory {
  version?: "current" | "sent";
  scroll?: { top: number; left: number };
  fit?: "fit" | "actual";
}

export const recordKey = (path: string, version: string) =>
  version === "current" ? path : `${path}#${version.slice(0, 12)}`;

export const errorWords = (error: unknown, otherwise: string): string =>
  error instanceof InboxApiError ? error.message : otherwise;

/**
 * One version of an attachment's text, read again when the file on disk
 * changes (a new hash). `tooLarge`: the text grew past what the window reads
 * whole (413), so the Download card shows instead.
 */
export const useAttachmentView = (
  attachment: InboxAttachmentState,
  version: "current" | "sent",
  readsText: boolean,
  onReset: () => void
) => {
  const [view, setView] = useState<AttachmentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const key = [
    attachment.id,
    version,
    attachment.current?.sha256 ?? "",
    readsText,
  ].join("\n");
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setView(null);
    setTooLarge(false);
    setError(null);
    onReset();
  }
  useLoadOn(key, async (_key, isCurrent) => {
    if (!readsText) {
      return;
    }
    try {
      const next = await inboxApi.view(attachment.id, version);
      if (isCurrent()) {
        setView(next);
      }
    } catch (error_) {
      if (!isCurrent()) {
        return;
      }
      if (
        error_ instanceof InboxApiError &&
        error_.code === "attachment_too_large"
      ) {
        setTooLarge(true);
      } else {
        setError(errorWords(error_, "The file could not be opened."));
      }
    }
  });
  return { view, error, setError, tooLarge };
};

/** Back on a file read before in this pane: scroll to where it was read to, once it is tall enough (or after 30 frames). Answers how to stop. */
export const scrollBackTo = (
  pane: () => HTMLElement | null,
  saved: { top: number; left: number }
): (() => void) => {
  let frames = 0;
  let id = 0;
  const apply = () => {
    const scroller = scrollerOf(pane());
    if (
      scroller &&
      scroller.scrollHeight - scroller.clientHeight >= saved.top
    ) {
      scroller.scrollTop = saved.top;
      scroller.scrollLeft = saved.left;
      return;
    }
    frames += 1;
    if (frames < 30) {
      id = requestAnimationFrame(apply);
    } else if (scroller) {
      scroller.scrollTop = saved.top;
    }
  };
  id = requestAnimationFrame(apply);
  return () => {
    cancelAnimationFrame(id);
  };
};

/**
 * The comments on a code file whose lines no longer read as they did, and any
 * text comment left on a data or log file before it was drawn as code
 * (inboxViewKind).
 */
export const movedCodeComments = (
  text: string,
  annotations: readonly Annotation[]
): ReadonlySet<string> => {
  const lines = text.split("\n");
  const moved = new Set<string>();
  for (const annotation of annotations) {
    const range = codeRangeOf(annotation);
    const isMoved = range
      ? !codeRangeMatches(
          range,
          lines.slice(range.lineStart - 1, range.lineEnd).join("\n")
        )
      : annotationOwnsHighlight(annotation);
    if (isMoved) {
      moved.add(annotation.id);
    }
  }
  return moved;
};

export const NOTHING_MOVED: ReadonlySet<string> = new Set();

/** The panel's files: every annotation of the thread waiting for a Send, under its own file and version (record 2.4). */
export const useDocuments = (
  { records, attachments, projectRoot, attachment }: AttachmentPaneProps,
  currentKey: string
) => {
  const documents = useMemo(() => {
    const byKey = new Map<
      string,
      { path: string; label: string; annotations: Annotation[] }
    >();
    for (const record of records) {
      const owner =
        attachments.find((a) => a.id === record.attachment_id) ?? attachment;
      const key = recordKey(record.path, record.version);
      const entry = byKey.get(key) ?? {
        path: key,
        label: `${attachmentLabel(owner, projectRoot)}${record.version === "current" ? "" : " (sent)"}`,
        annotations: [],
      };
      entry.annotations.push(annotationOf(record));
      byKey.set(key, entry);
    }
    return [...byKey.values()];
  }, [records, attachments, projectRoot, attachment]);
  const groups = useMemo(
    () => groupAnnotationsByDocument(documents, currentKey),
    [documents, currentKey]
  );
  return { groups, otherFiles: documents.some((d) => d.path !== currentKey) };
};

/** "Last attachment in this thread", for a moment. */
const useEndNote = (announce: (text: string) => void) => {
  const [endNote, setEndNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    },
    []
  );
  const showEnd = (text: string) => {
    setEndNote(text);
    announce(text);
    if (timer.current) {
      clearTimeout(timer.current);
    }
    timer.current = setTimeout(() => {
      setEndNote(null);
    }, 1800);
  };
  return { endNote, setEndNote, showEnd };
};

/** The comments panel folded into a sheet the header's button opens (a phone, or a narrow pane; inbox.css; a phone draws the panel's touch presentation inside it). */
export const useSheet = (folded: boolean, fileId: string) => {
  const [open, setOpen] = useState(false);
  const [openFor, setOpenFor] = useState(fileId);
  if (openFor !== fileId) {
    setOpenFor(fileId);
    setOpen(false);
  } else if (open && !folded) {
    setOpen(false);
  }
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  /** Close the sheet from inside it (its close, Escape): focus goes back to the button that opened it. */
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };
  /** Escape closes the open sheet, unless something inside (an edit box) already used it. */
  const onKey = (event: React.KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      folded &&
      open &&
      !event.defaultPrevented &&
      event.target instanceof Node &&
      panelRef.current?.contains(event.target) === true
    ) {
      event.preventDefault();
      close();
    }
  };
  return { open, setOpen, buttonRef, panelRef, id, close, onKey };
};

/** Every save the pane makes, counted, with the last one's answer: the question row waits on it. */
interface Saves {
  count: number;
  last: Promise<boolean> | null;
}

/** An open file's comments: the ones waiting for a Send, and how they are saved, edited and removed. */
export const useFileComments = (
  { attachment, records, onSaved, onRemoved }: AttachmentPaneProps,
  {
    kind,
    view,
    version,
    onError,
  }: {
    kind: string;
    view: AttachmentView | null;
    /** The version its comments are kept under. */
    version: string;
    onError: (message: string) => void;
  }
) => {
  const viewerRef = useRef<ViewerHandle>(null);
  const saves = useRef<Saves>({ count: 0, last: null });
  const fileRecords = useMemo(
    () =>
      records.filter(
        (r) => r.path === attachment.path && r.version === version
      ),
    [records, attachment.path, version]
  );
  const annotations = useMemo(
    () => fileRecords.map(annotationOf),
    [fileRecords]
  );
  const isCode = kind === "code";
  // The document's blocks keep their identity across saves (the Viewer re-renders on a new array);
  // only code comments, which carry their own lines, derive blocks from the annotations.
  const documentBlocks = useMemo(
    () =>
      view && !isCode ? attachmentBlocks(kind, view.text, attachment.name) : [],
    [view, kind, isCode, attachment.name]
  );
  const commentBlocks = useMemo(
    () => (isCode ? codeCommentBlocks(annotations) : []),
    [isCode, annotations]
  );

  // Paint the stored text highlights once per document read; a new comment paints itself.
  const painted = useRef<string | null>(null);
  const paintsText = view !== null && kind !== "html" && !isCode;
  useEffect(() => {
    if (!view || !paintsText) {
      return noCleanup;
    }
    const key = `${attachment.id}\0${view.version}\0${view.text.length}`;
    if (painted.current === key) {
      return noCleanup;
    }
    painted.current = key;
    const id = requestAnimationFrame(() =>
      viewerRef.current?.applySharedAnnotations(
        annotations.filter(annotationOwnsHighlight)
      )
    );
    return () => {
      cancelAnimationFrame(id);
    };
  }, [view, paintsText, attachment.id, annotations]);

  const save = useCallback(
    async (annotation: Annotation): Promise<boolean> => {
      const write = async (): Promise<boolean> => {
        try {
          const result = await inboxApi.saveAnnotation(
            attachment.id,
            version,
            annotation
          );
          onSaved(result.annotation);
          return true;
        } catch (error) {
          onError(errorWords(error, "The annotation was not saved."));
          return false;
        }
      };
      const answer = write();
      saves.current = { count: saves.current.count + 1, last: answer };
      return await answer;
    },
    [attachment.id, version, onSaved, onError]
  );
  const removeNow = async (id: string) => {
    viewerRef.current?.removeHighlight(id);
    try {
      await inboxApi.removeAnnotation(id);
      onRemoved(id);
    } catch (error) {
      onError(errorWords(error, "The annotation was not removed."));
    }
  };
  const remove = (id: string) => {
    void removeNow(id);
  };
  const edit = (id: string, updates: Partial<Annotation>) => {
    const record = records.find((r) => r.id === id);
    if (record) {
      void save({ ...annotationOf(record), ...updates });
    }
  };
  return {
    annotations,
    blocks: isCode ? commentBlocks : documentBlocks,
    viewerRef,
    saves,
    save,
    remove,
    edit,
  };
};

/** What the pane keeps per file until it closes. */
const useFileMemory = () => {
  const memory = useRef(new Map<string, FileMemory>());
  const remember = (id: string, patch: FileMemory) => {
    memory.current.set(id, { ...memory.current.get(id), ...patch });
  };
  const recall = (id: string): FileMemory | undefined => memory.current.get(id);
  return { memory, remember, recall };
};

/**
 * Leaving the open file: for another one, or to close the pane. A typed
 * comment that would be lost raises the question row first (`guard`).
 */
const useLeave = (
  props: AttachmentPaneProps & { ref?: Ref<AttachmentPaneHandle> },
  paneRef: RefObject<HTMLElement | null>,
  saves: RefObject<Saves>,
  /** Just before the pane goes on: note where the file was read to. */
  onGo: () => void,
  /** The question row is up: the list of files closes. */
  onAsk: () => void
) => {
  const fileId = props.attachment.id;
  const [guard, setGuard] = useState<PendingLeave | null>(null);
  const [guardFor, setGuardFor] = useState(fileId);
  if (guardFor !== fileId) {
    setGuardFor(fileId);
    setGuard(null);
  }
  /** "Save it and go on" is waiting for the save to answer. */
  const [saving, setSaving] = useState(false);
  /** An annotation's saved words by id (an edit box differs from them when it holds unsaved words). */
  const savedTextRef = useLatest((id: string): string | undefined => {
    const record = props.records.find((r) => r.id === id);
    return record && (annotationOf(record).text ?? "");
  });
  const unsaved = () => unsavedComposer(paneRef.current, savedTextRef.current);

  /** Leave the open file for `to` (a name), or close it (null), unless a typed comment would be lost. */
  const leave = (to: string | null, go: () => void) => {
    if (!props.readOnly && unsaved()) {
      onAsk();
      setGuard({ to, go });
      return;
    }
    onGo();
    go();
  };
  const leaveRef = useLatest(leave);
  useImperativeHandle(
    props.ref,
    () => ({
      leave: (to, go) => {
        leaveRef.current(to, go);
      },
    }),
    [leaveRef]
  );

  const focusComposer = () => {
    const area = unsaved();
    if (area) {
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }
  };
  const keepWriting = () => {
    setGuard(null);
    focusComposer();
  };
  /** After the composer was asked to save: go on, or stay on the words that were not saved. */
  const finishSave = async (pending: PendingLeave, before: number) => {
    const started = saves.current.count > before ? saves.current.last : null;
    const ok = started ? await started : false;
    setSaving(false);
    if (!started && unsaved()) {
      // Still typed and not saved: never lost. The row stays open over the words.
      focusComposer();
      return;
    }
    setGuard(null);
    if (started && !ok) {
      focusComposer();
      return;
    }
    onGo();
    pending.go();
  };
  /**
   * Save the typed comment, then go on only once the save answered. Every
   * composer saves on Cmd/Ctrl+Enter (the comment popover, the diagram's, the
   * image's own, an edit box). Nothing saved (the composer refused it): the
   * row stays and the words get focus. A failed save stays on the file with
   * the error.
   */
  const saveAndGo = () => {
    if (!guard || saving) {
      return;
    }
    const before = saves.current.count;
    unsaved()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        metaKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    setSaving(true);
    // The composer submits and React draws its answer before the save is read.
    setTimeout(() => {
      void finishSave(guard, before);
    }, 0);
  };
  const discardAndGo = () => {
    if (saving) {
      return;
    }
    setGuard(null);
    if (guard) {
      onGo();
      guard.go();
    }
  };
  return { leave, guard, saving, keepWriting, saveAndGo, discardAndGo };
};

const NO_STEPS: readonly AttachmentStep[] = [];

/** Stepping through the thread's files (design record "inbox-attachment-stepping", v2), and leaving the open one. */
export const useStepping = (
  props: AttachmentPaneProps & { ref?: Ref<AttachmentPaneHandle> },
  paneRef: RefObject<HTMLElement | null>,
  saves: RefObject<Saves>
) => {
  const { attachment, full, steps = NO_STEPS } = props;
  const index = steps.findIndex((s) => s.attachment.id === attachment.id);
  const multi = steps.length > 1 && index !== -1;
  const [menuOpen, setMenuOpen] = useState(false);
  const { memory, remember, recall } = useFileMemory();
  const [announced, announce] = useAnnouncer();
  const { endNote, setEndNote, showEnd } = useEndNote(announce);
  const [notedFor, setNotedFor] = useState(attachment.id);
  if (notedFor !== attachment.id) {
    setNotedFor(attachment.id);
    setEndNote(null);
  }
  const leaving = useLeave(
    props,
    paneRef,
    saves,
    () => {
      const scroller = scrollerOf(paneRef.current);
      if (scroller) {
        remember(attachment.id, {
          scroll: { top: scroller.scrollTop, left: scroller.scrollLeft },
        });
      }
    },
    () => {
      setMenuOpen(false);
    }
  );
  /** How the last step was asked for, so focus lands in the right place once the next file is in. */
  const pendingStep = useRef<StepSource | null>(null);

  const goTo = (target: number, source: StepSource) => {
    const next = steps[target];
    if (!next || target === index) {
      setMenuOpen(false);
      return;
    }
    leaving.leave(next.attachment.name, () => {
      pendingStep.current = source;
      setMenuOpen(false);
      props.onStep?.(
        next.attachment.id,
        recall(next.attachment.id)?.version ?? "current"
      );
    });
  };
  const step = (dir: 1 | -1, source: StepSource) => {
    if (!multi) {
      return;
    }
    const target = index + dir;
    if (target < 0 || target >= steps.length) {
      showEnd(dir > 0 ? LAST_NOTE : FIRST_NOTE);
      return;
    }
    goTo(target, source);
  };
  const stepRef = useLatest(step);

  // A step is announced once.
  useOnChange(attachment.id, () => {
    const source = pendingStep.current;
    pendingStep.current = null;
    if (!source) {
      return;
    }
    if (index !== -1) {
      announce(stepAnnouncement(steps, index));
    }
    // A key pressed in the document (or the HTML page) leaves focus on the pane; a bar button keeps it.
    if (source === "key") {
      paneRef.current?.focus({ preventScroll: true });
    }
  });

  // `]` `[` `→` `←` (stepping.ts has the rules for when they stand down).
  const blocked = leaving.guard !== null || menuOpen;
  const blockedRef = useLatest(blocked);
  useEffect(() => {
    if (!multi) {
      return noCleanup;
    }
    const onKey = (event: KeyboardEvent) => {
      const pane = paneRef.current;
      // An image at its own size that overflows scrolls with the arrows.
      if (
        event.key.startsWith("Arrow") &&
        pane?.querySelector('[data-claims-arrows="true"]')
      ) {
        return;
      }
      const dir = stepKeyIntent(event, { full, pane, blocked });
      if (dir === null) {
        return;
      }
      event.preventDefault();
      stepRef.current(dir, "key");
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [multi, full, blocked, stepRef, paneRef]);

  /** A plain ] or [ pressed inside the open page. */
  const stepInPage = (dir: 1 | -1) => {
    if (!blockedRef.current) {
      stepRef.current(dir, "key");
    }
  };
  return {
    ...leaving,
    steps,
    index,
    multi,
    menuOpen,
    setMenuOpen,
    endNote,
    announced,
    memory,
    remember,
    recall,
    goTo,
    step,
    stepInPage,
  };
};
