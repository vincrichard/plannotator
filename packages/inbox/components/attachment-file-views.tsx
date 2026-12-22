/** An open attachment's file, by what it is: an HTML page, a code or data file, a document, or a download. */

import { inboxAttachmentKindLabel } from "@plannotator/core/inbox-types";
import type { InboxAttachmentState } from "@plannotator/core/inbox-types";
import { AnnotationToolstrip } from "@plannotator/ui/components/annotation-toolstrip";
import { CodeFileView } from "@plannotator/ui/components/code-file-popout";
import { HtmlViewer } from "@plannotator/ui/components/html-viewer";
import { Viewer } from "@plannotator/ui/components/viewer";
import type { ViewerHandle } from "@plannotator/ui/components/viewer";
import type {
  Annotation,
  Block,
  EditorMode,
  InputMethod,
} from "@plannotator/ui/types";
import { useMemo } from "react";
import type { RefObject } from "react";

import type { AttachmentView } from "../api";
import {
  CODE_HIGHLIGHT_MAX_CHARS,
  CODE_WRAP_LINE_CHARS,
  attachmentDownloadUrl,
  codeAnnotationOf,
  codeCommentAnnotation,
  hasLineLongerThan,
} from "../attachments";
import { formatBytes } from "../format";
import { Icon } from "../icons";
import type { useRefRepo } from "../links";
import { FileName } from "./file-name";

/** What every file with comments on it shares. */
interface OpenFileProps {
  attachment: InboxAttachmentState;
  view: AttachmentView;
  annotations: Annotation[];
  selectedId: string | null;
  readOnly: boolean;
  onSelect: (id: string | null) => void;
  onSave: (annotation: Annotation) => Promise<boolean>;
}

/** Another file, version or edit is another viewer. */
const viewerKey = (attachment: InboxAttachmentState, view: AttachmentView) =>
  `${attachment.id}:${view.version}:${view.attachment.current?.sha256 ?? ""}`;

export const HtmlFile = ({
  html,
  attachment,
  view,
  annotations,
  selectedId,
  readOnly,
  onSelect,
  onSave,
  armed,
  onArm,
  onStep,
  onUnanchored,
}: OpenFileProps & {
  html: string;
  armed: boolean;
  onArm: (armed: boolean) => void;
  /** A plain ] or [ pressed in the page while armed (the bridge forwards nothing in Interact). */
  onStep: ((dir: 1 | -1) => void) | undefined;
  onUnanchored: (ids: ReadonlySet<string>) => void;
}) => (
  <div className="ib-htmlframe">
    <HtmlViewer
      key={viewerKey(attachment, view)}
      rawHtml={html}
      title={attachment.name}
      annotations={annotations}
      onAddAnnotation={(annotation) => {
        void onSave(annotation);
      }}
      onSelectAnnotation={onSelect}
      selectedAnnotationId={selectedId}
      mode="selection"
      inputMethod="pinpoint"
      annotateModeActive={armed}
      onAnnotateModeExit={() => {
        onArm(false);
      }}
      onAnnotateModeToggle={() => {
        onArm(!armed);
      }}
      onStep={onStep}
      onOpenLink={(href) => {
        if (/^https?:\/\//iu.test(href)) {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      }}
      onUnanchoredChange={(ids) => {
        onUnanchored(new Set(ids));
      }}
      fullViewport
      hideControls
      maxAdditionalTargets={0}
      readOnly={readOnly}
    />
  </div>
);

const newCodeCommentId = (): string =>
  `ann-code-${typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Date.now().toString(36)}`;

export const CodeFile = ({
  attachment,
  view,
  annotations,
  selectedId,
  readOnly,
  onSelect,
  onSave,
  onEdit,
  onRemove,
}: OpenFileProps & {
  onEdit: (id: string, updates: Partial<Annotation>) => void;
  onRemove: (id: string) => void;
}) => {
  const wrapCode = useMemo(
    () => hasLineLongerThan(view.text, CODE_WRAP_LINE_CHARS),
    [view.text]
  );
  const codeAnnotations = useMemo(
    () =>
      annotations
        .map((a) => codeAnnotationOf(a, attachment.name))
        .filter((a): a is NonNullable<typeof a> => a !== null),
    [annotations, attachment.name]
  );
  return (
    <div className="ib-codeview" data-code-view="">
      {!readOnly && (
        <div className="ib-codehint">
          Click a line number, drag across lines, or select code to comment.
        </div>
      )}
      <CodeFileView
        key={viewerKey(attachment, view)}
        filepath={attachment.name}
        contents={view.text}
        annotations={codeAnnotations}
        selectedAnnotationId={selectedId}
        onSelectAnnotation={onSelect}
        {...(readOnly
          ? {}
          : {
              onAddAnnotation: (input) => {
                void onSave(
                  codeCommentAnnotation({
                    id: newCodeCommentId(),
                    lineStart: input.lineStart,
                    lineEnd: input.lineEnd,
                    text: input.text,
                    code: input.originalCode,
                  })
                );
              },
              onEditAnnotation: (id, updates) => {
                onEdit(
                  id,
                  updates.text === undefined ? {} : { text: updates.text }
                );
              },
              onDeleteAnnotation: onRemove,
            })}
        allowImages={false}
        {...(view.text.length > CODE_HIGHLIGHT_MAX_CHARS
          ? { lang: "text" }
          : {})}
        // A minified file's one line wraps (no toggle: a line this long is never read by scrolling sideways).
        {...(wrapCode ? { overflow: "wrap" as const } : {})}
        className="ib-codebody"
      />
    </div>
  );
};

/** How the person marks text: kept by the pane, so it carries to the next file. */
export interface TextTools {
  mode: EditorMode;
  onMode: (mode: EditorMode) => void;
  inputMethod: InputMethod;
  onInputMethod: (method: InputMethod) => void;
}

const MarkTools = ({ mode, onMode, inputMethod, onInputMethod }: TextTools) => (
  <AnnotationToolstrip
    inputMethod={inputMethod}
    onInputMethodChange={onInputMethod}
    mode={mode}
    onModeChange={onMode}
    showHelpLink={false}
    hideQuickLabel
    compact
  />
);

export const DocumentFile = ({
  attachment,
  view,
  annotations,
  selectedId,
  readOnly,
  onSelect,
  onSave,
  viewerRef,
  blocks,
  tools,
  gridEnabled,
  full,
  refRepo,
  onUnanchored,
}: OpenFileProps & {
  viewerRef: RefObject<ViewerHandle | null>;
  blocks: Block[];
  /** Null for a diagram: its parts take comments, there is no text to mark. */
  tools: TextTools | null;
  gridEnabled: boolean;
  full: boolean;
  refRepo: ReturnType<typeof useRefRepo>;
  onUnanchored: (ids: ReadonlySet<string>) => void;
}) => (
  <>
    {tools && !readOnly && (
      <div className="ib-toolstrip">
        <MarkTools {...tools} />
      </div>
    )}
    <div
      className={`ib-docscroll ${gridEnabled ? "bg-grid" : "bg-card"}`}
      data-look={gridEnabled ? "grid" : "clean"}
    >
      <Viewer
        key={viewerKey(attachment, view)}
        ref={viewerRef}
        blocks={blocks}
        markdown={view.text}
        annotations={annotations}
        onAddAnnotation={(annotation) => {
          void onSave(annotation);
        }}
        onSelectAnnotation={onSelect}
        selectedAnnotationId={selectedId}
        mode={tools?.mode ?? "comment"}
        inputMethod={tools?.inputMethod ?? "drag"}
        taterMode={false}
        gridEnabled={gridEnabled}
        maxWidth={full ? 760 : 640}
        stickyActions={false}
        disableCodePathValidation
        copyLabel="Copy file"
        allowImages={false}
        refRepo={refRepo}
        readOnly={readOnly}
        onRestoreReport={(report) => {
          onUnanchored(new Set(report.unanchored));
        }}
      />
    </div>
  </>
);

/** A PDF, any other file, or a text too large to read whole. */
export const DownloadCard = ({
  attachment,
  version,
  isPdf,
  tooLarge,
}: {
  attachment: InboxAttachmentState;
  version: "current" | "sent";
  isPdf: boolean;
  tooLarge: boolean;
}) => (
  <div className="ib-docscroll" data-download-card="">
    <div className="ib-att-t ib-dlcard">
      <span className="ib-fi">
        <Icon name={isPdf ? "doc" : "cube"} size={18} />
      </span>
      <span className="ib-att-text">
        <FileName name={attachment.name} className="ib-nm" wrap />
        <span className="ib-kd">
          {inboxAttachmentKindLabel(
            attachment.kind,
            attachment.name,
            attachment.media_type
          )}
          , {formatBytes(attachment.current?.size ?? attachment.size)}.{" "}
          {tooLarge
            ? "It is too large to show here; download it to open it."
            : "Plannotator does not show this kind of file; download it to open it."}
        </span>
      </span>
      <a
        className="ib-btn ib-pri"
        href={attachmentDownloadUrl(attachment, version)}
        download={attachment.name}
      >
        <Icon name="download" size={14} />
        Download
      </a>
    </div>
  </div>
);
