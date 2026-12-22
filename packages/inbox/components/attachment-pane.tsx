import { isInboxTextKind } from "@plannotator/core/inbox-types";
import type { InboxAttachmentState } from "@plannotator/core/inbox-types";
import { AnnotationPanel } from "@plannotator/ui/components/annotation-panel";
import { useConfigValue } from "@plannotator/ui/config";
import type {
  Annotation,
  EditorMode,
  InputMethod,
} from "@plannotator/ui/types";
import type { AnnotationScope } from "@plannotator/ui/utils/annotation-scope";
import { useEffect, useMemo, useState } from "react";
import type { Ref } from "react";

import type { AttachmentView } from "../api";
import { inboxViewKind } from "../attachments";
import { titleIfClipped } from "../clip-title";
import { noCleanup, useOnChange } from "../lifecycle";
import { useRefRepo } from "../links";
import { useNarrowerThan } from "../narrower";
import { hasText } from "../values";
import {
  CodeFile,
  DocumentFile,
  DownloadCard,
  HtmlFile,
} from "./attachment-file-views";
import type { TextTools } from "./attachment-file-views";
import {
  ChangedLine,
  CommentsButton,
  PaneHead,
  SendStrip,
  SheetHead,
  StepGuard,
} from "./attachment-pane-frame";
import {
  NOTHING_MOVED,
  movedCodeComments,
  recordKey,
  scrollBackTo,
  useAttachmentView,
  useDocuments,
  useFileComments,
  useSheet,
  useStepping,
} from "./attachment-pane-state";
import type {
  AttachmentPaneHandle,
  AttachmentPaneProps,
} from "./attachment-pane-state";
import { AttachmentStepper } from "./attachment-stepper";
import { ImageAttachmentView } from "./image-attachment-view";

/**
 * The pane width below which the 300 px comments panel folds into the
 * header's Comments button and opens over the file (as a phone's sheet does):
 * beside it the file would keep under 480 px. A file beside the thread at
 * 1280 px and wider, and a full-screen file, keep the panel docked.
 */
export const FOLD_PANEL_BELOW = 780;

/** How the panel says to comment on this kind of file, where the file itself does not. */
const commentHint = (kind: string): string | undefined => {
  if (kind === "image") {
    return "Comment below the image";
  }
  return kind === "code" ? "Click a line to comment" : undefined;
};

/** A PDF, any other file, and a kind this window does not know: offered as a download. So is a text too large to show. */
const isDownloadOnly = (kind: string, tooLarge: boolean): boolean =>
  kind === "pdf" || kind === "file" || tooLarge;

/** The open file, by its kind; nothing while its text is on the way. */
const PaneFile = ({
  open,
  view,
  kind,
  version,
  tooLarge,
  html,
  code,
  document: documentProps,
  image,
}: {
  open: Omit<Parameters<typeof CodeFile>[0], "view" | "onEdit" | "onRemove">;
  view: AttachmentView | null;
  kind: string;
  version: "current" | "sent";
  tooLarge: boolean;
  html: Pick<
    Parameters<typeof HtmlFile>[0],
    "armed" | "onArm" | "onStep" | "onUnanchored"
  >;
  code: Pick<Parameters<typeof CodeFile>[0], "onEdit" | "onRemove">;
  document: Pick<
    Parameters<typeof DocumentFile>[0],
    | "viewerRef"
    | "blocks"
    | "tools"
    | "gridEnabled"
    | "full"
    | "refRepo"
    | "onUnanchored"
  >;
  image: {
    /** Fit or Actual size, as this file was left. */
    fitOf: (id: string) => "fit" | "actual" | undefined;
    onError: (message: string) => void;
    onFitChange: (fit: "fit" | "actual") => void;
    onSwipe: ((dir: 1 | -1) => void) | undefined;
  };
}) => {
  const { attachment } = open;
  if (kind === "image") {
    const { onError, onFitChange, onSwipe } = image;
    const { annotations, selectedId, readOnly, onSave } = open;
    const initialFit = image.fitOf(attachment.id);
    return (
      <ImageAttachmentView
        // Its own comment box per file: typed text never carries over to the next image.
        key={attachment.id}
        attachment={attachment}
        version={version}
        annotations={annotations}
        selectedId={selectedId}
        readOnly={readOnly}
        onSave={onSave}
        {...(initialFit === undefined ? {} : { initialFit })}
        onError={onError}
        onFitChange={onFitChange}
        {...(onSwipe === undefined ? {} : { onSwipe })}
      />
    );
  }
  if (isDownloadOnly(kind, tooLarge)) {
    return (
      <DownloadCard
        attachment={attachment}
        version={version}
        isPdf={kind === "pdf"}
        tooLarge={tooLarge}
      />
    );
  }
  if (!view) {
    return null;
  }
  if (kind === "html") {
    return (
      view.html !== null && (
        <HtmlFile {...open} view={view} html={view.html} {...html} />
      )
    );
  }
  return kind === "code" ? (
    <CodeFile {...open} view={view} {...code} />
  ) : (
    <DocumentFile {...open} view={view} {...documentProps} />
  );
};

/** The version its file opens at, how it is drawn, and what that kind can do. */
const fileKindOf = (
  attachment: InboxAttachmentState,
  version: "current" | "sent"
) => {
  // Data and log files are drawn as code (inboxViewKind).
  const kind = inboxViewKind(attachment.kind, attachment.name);
  return {
    kind,
    // The current file cannot be read (gone, or no longer the file that was sent): the sent version opens.
    version: attachment.unavailable === null ? version : ("sent" as const),
    // Text kinds read through the view route; an image draws from its own route, a PDF or a file downloads.
    readsText: isInboxTextKind(kind),
    isHtml: kind === "html",
    isText: kind === "markdown" || kind === "text",
  };
};

/** How this kind of document is marked, kept by the pane so it carries to the next file. */
const useTextTools = (): TextTools => {
  const [inputMethod, setInputMethod] = useState<InputMethod>("drag");
  const [mode, setMode] = useState<EditorMode>("selection");
  return {
    mode,
    onMode: setMode,
    inputMethod,
    onInputMethod: setInputMethod,
  };
};

/** The selected annotation and an HTML page's Annotate state: another file opens on the annotation asked for, armed. */
const useSelection = (fileId: string, focusId: string | null) => {
  const [selectedId, setSelectedId] = useState<string | null>(focusId);
  const [armed, setArmed] = useState(true);
  const [opened, setOpened] = useState({ fileId, focusId });
  if (opened.fileId !== fileId || opened.focusId !== focusId) {
    setOpened({ fileId, focusId });
    setSelectedId(focusId);
    if (opened.fileId !== fileId) {
      setArmed(true);
    }
  }
  return { selectedId, setSelectedId, armed, setArmed };
};

/** Plannotator's annotation panel, docked beside the file or folded into a sheet over it. */
const CommentsPanel = ({
  pane,
  kind,
  folded,
  sheet,
  annotations,
  blocks,
  selectedId,
  unanchored,
  currentKey,
  files,
  onSelect,
  onLeave,
  onEdit,
  onRemove,
}: {
  pane: AttachmentPaneProps;
  kind: string;
  folded: boolean;
  sheet: ReturnType<typeof useSheet>;
  annotations: Annotation[];
  blocks: ReturnType<typeof useFileComments>["blocks"];
  selectedId: string | null;
  unanchored: ReadonlySet<string>;
  /** The open file and version, as the panel's files name it. */
  currentKey: string;
  files: ReturnType<typeof useDocuments>;
  onSelect: (id: string | null) => void;
  onLeave: (to: string | null, go: () => void) => void;
  onEdit: (id: string, updates: Partial<Annotation>) => void;
  onRemove: (id: string) => void;
}) => {
  const [scope, setScope] = useState<AnnotationScope>("all");
  const { id, panelRef, setOpen, close } = sheet;
  const openInDocument = (_path: string, annotationId: string) => {
    const record = pane.records.find((r) => r.id === annotationId);
    if (!record) {
      return;
    }
    if (recordKey(record.path, record.version) === currentKey) {
      onSelect(annotationId);
      return;
    }
    const owner = pane.attachments.find((a) => a.id === record.attachment_id);
    onLeave(owner?.name ?? "that file", () => {
      pane.onOpenAt(
        record.attachment_id,
        record.version === "current" ? "current" : "sent",
        annotationId
      );
    });
  };
  return (
    <div
      className="ib-apanel"
      id={id}
      ref={panelRef}
      role={folded ? "region" : undefined}
      aria-label={folded ? "Comments" : undefined}
    >
      {folded && <SheetHead count={annotations.length} onClose={close} />}
      <AnnotationPanel
        // A folded panel draws its timeline inside the sheet, under the sheet's own title and close (and a phone's window-wide overlay below 768 px would have no close here).
        presentation={folded ? "embedded" : undefined}
        emptyHint={commentHint(kind)}
        isOpen
        annotations={annotations}
        blocks={blocks}
        onSelect={(annotationId) => {
          onSelect(annotationId);
          // A folded panel steps aside to show the comment in the file.
          if (folded) {
            setOpen(false);
          }
        }}
        onDelete={onRemove}
        onEdit={onEdit}
        selectedId={selectedId}
        width="100%"
        readOnly={pane.readOnly}
        unanchoredIds={unanchored}
        annotationScope={files.otherFiles ? scope : undefined}
        onAnnotationScopeChange={files.otherFiles ? setScope : undefined}
        documentGroups={files.otherFiles ? files.groups : undefined}
        onSelectInDocument={openInDocument}
        onDeleteInDocument={(_path, annotationId) => {
          onRemove(annotationId);
        }}
        onEditInDocument={(_path, annotationId, updates) => {
          onEdit(annotationId, updates);
        }}
      />
    </div>
  );
};

/** The version a file's comments are kept under: the one read, else the one asked for. */
const commentVersion = (
  attachment: InboxAttachmentState,
  version: "current" | "sent",
  view: AttachmentView | null
): string =>
  view?.version ?? (version === "sent" ? attachment.sent_sha256 : "current");

/** The comments whose words are not in the file as it is now. A code file's are read from its lines; any other's viewer reports them. */
const useMoved = (
  kind: string,
  view: AttachmentView | null,
  annotations: readonly Annotation[],
  reported: ReadonlySet<string>
): ReadonlySet<string> => {
  const code = kind === "code" && view ? view.text : null;
  const moved = useMemo(
    () =>
      code === null ? NOTHING_MOVED : movedCodeComments(code, annotations),
    [code, annotations]
  );
  return kind === "code" ? moved : reported;
};

const paneLabel = (
  name: string,
  { multi, index, steps }: ReturnType<typeof useStepping>
): string =>
  multi ? `${name}, attachment ${index + 1} of ${steps.length}` : name;

const SheetToggle = ({
  sheet,
  count,
}: {
  sheet: ReturnType<typeof useSheet>;
  count: number;
}) => {
  const { buttonRef, open, setOpen, id, close } = sheet;
  return (
    <CommentsButton
      buttonRef={buttonRef}
      open={open}
      sheetId={id}
      count={count}
      onToggle={() => {
        setOpen((v) => !v);
      }}
      onEscape={close}
    />
  );
};

/** A typed comment would be lost by what the person just did: the question, in the pane's own row. */
const QuestionRow = ({
  name,
  stepping,
}: {
  name: string;
  stepping: ReturnType<typeof useStepping>;
}) => {
  const { guard, saving, saveAndGo, discardAndGo, keepWriting } = stepping;
  return guard ? (
    <StepGuard
      guard={guard}
      name={name}
      saving={saving}
      onSave={saveAndGo}
      onDiscard={discardAndGo}
      onKeep={keepWriting}
    />
  ) : (
    <div />
  );
};

/** The foot: the steps between the thread's files, and what rides the next Send. */
const PaneFoot = ({
  pane,
  stepping,
}: {
  pane: AttachmentPaneProps;
  stepping: ReturnType<typeof useStepping>;
}) => {
  const { records, strip, phone = false, full, agent } = pane;
  const { steps, index, multi, menuOpen, setMenuOpen, endNote } = stepping;
  const { step, goTo, leave } = stepping;
  const annotationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const record of records) {
      counts.set(record.path, (counts.get(record.path) ?? 0) + 1);
    }
    return counts;
  }, [records]);
  if (!full && !multi && !phone) {
    return <div />;
  }
  return (
    <div
      className={`ib-vfoot${phone ? " ib-vfoot-phone" : ""}`}
      data-view-foot=""
    >
      {multi && (
        <AttachmentStepper
          steps={steps}
          index={index}
          phone={phone}
          menuOpen={menuOpen}
          onMenuOpenChange={setMenuOpen}
          onStep={step}
          onGo={(target) => {
            goTo(target, "menu");
          }}
          endNote={endNote}
          annotationCounts={annotationCounts}
        />
      )}
      <SendStrip
        agent={agent}
        picks={strip.picks}
        annotations={strip.annotations}
        phone={phone}
        full={full}
        onBack={() => {
          leave(null, strip.onBack);
        }}
        onWriteReply={() => {
          leave(null, strip.onWriteReply);
        }}
      />
    </div>
  );
};

const paneClass = (is: {
  full: boolean;
  phone: boolean;
  folded: boolean;
  hasPanel: boolean;
  sheetOpen: boolean;
}): string =>
  [
    "ib-view",
    is.full && "ib-full",
    is.phone && "ib-phone",
    is.folded && !is.phone && "ib-fold",
    !is.hasPanel && "ib-nopanel",
    is.folded && is.sheetOpen && "ib-panel-open",
  ]
    .filter(Boolean)
    .join(" ");

/**
 * An attachment opened (record 2.2 to 2.5): beside the thread for markdown,
 * diagrams and code (read-only, one highlighted code block), full screen for
 * HTML, with Plannotator's viewers and its annotation panel. The changed line offers the version the agent sent.
 */
export const AttachmentPane = (
  props: AttachmentPaneProps & { ref?: Ref<AttachmentPaneHandle> }
) => {
  const { attachment, agent, readOnly, full, phone = false } = props;
  const { onToggleFull, onVersion, onClose } = props;
  const { kind, version, readsText, isHtml, isText } = fileKindOf(
    attachment,
    props.version
  );
  const [unanchored, setUnanchored] =
    useState<ReadonlySet<string>>(NOTHING_MOVED);
  const { view, error, setError, tooLarge } = useAttachmentView(
    attachment,
    version,
    readsText,
    () => {
      setUnanchored(NOTHING_MOVED);
    }
  );
  const { selectedId, setSelectedId, armed, setArmed } = useSelection(
    attachment.id,
    props.focusId
  );
  const tools = useTextTools();
  // Plannotator's plan look (Settings, "Grid" or "Clean"), read from the same registry and cookie as its windows.
  const gridEnabled = useConfigValue("gridEnabled");
  const refRepo = useRefRepo(props.repo);

  // Below FOLD_PANEL_BELOW the comments panel folds into the header's button (a file beside the thread at about 920 to 1220 px).
  const [sectionRef, narrowPane] = useNarrowerThan(FOLD_PANEL_BELOW, false);
  const folded = phone || narrowPane;
  const sheet = useSheet(folded, attachment.id);
  useOnChange(props.focusRequest ?? 0, (request) => {
    if (request !== 0) {
      sectionRef.current?.focus({ preventScroll: true });
    }
  });

  const annotationVersion = commentVersion(attachment, version, view);
  const { annotations, blocks, viewerRef, saves, save, remove, edit } =
    useFileComments(props, {
      kind,
      view,
      version: annotationVersion,
      onError: setError,
    });
  const stepping = useStepping(props, sectionRef, saves);
  const { multi, step, stepInPage, leave, remember, recall, memory } = stepping;
  useEffect(() => {
    const saved = memory.current.get(attachment.id)?.scroll;
    return !saved || (readsText && !view)
      ? noCleanup
      : scrollBackTo(() => sectionRef.current, saved);
  }, [attachment.id, view, readsText, sectionRef, memory]);

  const moved = useMoved(kind, view, annotations, unanchored);
  const currentKey = recordKey(attachment.path, annotationVersion);
  const files = useDocuments(props, currentKey);
  // A PDF or any other download takes no comments: no panel (nor a Comments button) unless other files have comments to list.
  const hasPanel = !isDownloadOnly(kind, tooLarge) || files.otherFiles;

  const swipe = (dir: 1 | -1) => {
    step(dir, "key");
  };
  const arm = () => {
    setArmed((v) => !v);
  };
  const { open: sheetOpen, onKey: onSheetKey } = sheet;

  return (
    <section
      ref={sectionRef}
      onPointerOver={titleIfClipped}
      tabIndex={-1}
      className={paneClass({ full, phone, folded, hasPanel, sheetOpen })}
      aria-label={paneLabel(attachment.name, stepping)}
      data-attachment-pane={attachment.id}
      data-version={version}
    >
      <PaneHead
        attachment={attachment}
        version={version}
        agent={agent}
        projectName={props.projectName}
        named={!multi || phone}
        phone={phone}
        html={isHtml ? { armed, onToggle: readOnly ? undefined : arm } : null}
        full={full}
        onToggleFull={props.fullLocked === true ? undefined : onToggleFull}
        onClose={() => {
          leave(null, onClose);
        }}
      >
        {folded && hasPanel && (
          <SheetToggle sheet={sheet} count={annotations.length} />
        )}
      </PaneHead>
      <ChangedLine
        attachment={attachment}
        shown={view?.attachment ?? attachment}
        version={version}
        agent={agent}
        onVersion={(next) => {
          remember(attachment.id, { version: next });
          onVersion(next);
        }}
      />
      <div className="ib-vbody" role="presentation" onKeyDown={onSheetKey}>
        <div className={`ib-docarea${isHtml ? " ib-html" : ""}`}>
          {hasText(error) && (
            <div className="ib-error ib-view-error" role="alert">
              {error}
            </div>
          )}
          <PaneFile
            open={{
              attachment,
              annotations,
              selectedId,
              readOnly,
              onSelect: setSelectedId,
              onSave: save,
            }}
            view={view}
            kind={kind}
            version={version}
            tooLarge={tooLarge}
            html={{
              armed,
              onArm: setArmed,
              onStep: multi && armed ? stepInPage : undefined,
              onUnanchored: setUnanchored,
            }}
            code={{ onEdit: edit, onRemove: remove }}
            document={{
              viewerRef,
              blocks,
              tools: isText ? tools : null,
              gridEnabled,
              full,
              refRepo,
              onUnanchored: setUnanchored,
            }}
            image={{
              fitOf: (id) => recall(id)?.fit,
              onError: setError,
              onFitChange: (fit) => {
                remember(attachment.id, { fit });
              },
              onSwipe: multi ? swipe : undefined,
            }}
          />
        </div>
        <CommentsPanel
          pane={props}
          kind={kind}
          folded={folded}
          sheet={sheet}
          annotations={annotations}
          blocks={blocks}
          selectedId={selectedId}
          unanchored={moved}
          currentKey={currentKey}
          files={files}
          onSelect={setSelectedId}
          onLeave={leave}
          onEdit={edit}
          onRemove={remove}
        />
      </div>
      <QuestionRow name={attachment.name} stepping={stepping} />
      <PaneFoot pane={props} stepping={stepping} />
      <div className="ib-sr" aria-live="polite" data-step-live="">
        {stepping.announced}
      </div>
    </section>
  );
};
