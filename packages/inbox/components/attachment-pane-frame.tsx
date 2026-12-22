/** What surrounds an open attachment's file: the header, the changed line, the question row and the foot. */

import type { InboxAttachmentState } from "@plannotator/core/inbox-types";
import { HtmlSurfaceControls } from "@plannotator/ui/components/html-surface-controls";
import { useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { attachmentDownloadUrl } from "../attachments";
import { whenTime } from "../format";
import { Icon } from "../icons";
import { useListenerIn, useOnChange } from "../lifecycle";
import { hasText } from "../values";
import { FileName } from "./file-name";

/** The Annotate / Interact control of an HTML page; no toggle where the thread is read only. */
export interface HtmlControls {
  armed: boolean;
  onToggle: (() => void) | undefined;
}

const ArmedToggle = ({ armed, onToggle }: HtmlControls) => (
  <HtmlSurfaceControls armed={armed} onToggleArmed={onToggle} />
);

export const PaneHead = ({
  attachment,
  version,
  agent,
  projectName,
  named,
  phone,
  html,
  children,
  full,
  onToggleFull,
  onClose,
}: {
  attachment: InboxAttachmentState;
  version: "current" | "sent";
  agent: string;
  projectName: string;
  /** With more than one file the bar under the file names it (a phone's bar has no room for the name). */
  named: boolean;
  phone: boolean;
  html: HtmlControls | null;
  /** The folded panel's Comments button. */
  children: ReactNode;
  full: boolean;
  /** Absent where full screen is the only way to show the file. */
  onToggleFull: (() => void) | undefined;
  onClose: () => void;
}) => (
  <div className="ib-vhead">
    {/* A phone's way back to the thread (through the unsaved-comment guard, as the desktop's close). */}
    {phone && (
      <button
        type="button"
        className="ib-pback"
        onClick={onClose}
        aria-label="Back to the thread"
        data-phone-back=""
      >
        <Icon name="chevL" size={18} />
      </button>
    )}
    {named && (
      <span className="ib-fn" data-header-name="">
        <FileName name={attachment.name} />
      </span>
    )}
    <span className="ib-from">
      from {agent} in {projectName}
    </span>
    <span className="ib-sp" />
    {html && <ArmedToggle {...html} />}
    <a
      className="ib-btn ib-sm ib-ghost"
      href={attachmentDownloadUrl(attachment, version)}
      download={attachment.name}
      title={`Download ${attachment.name}${version === "sent" ? " (the version it sent)" : ""}`}
      aria-label={phone ? `Download ${attachment.name}` : undefined}
      data-attachment-download=""
    >
      <Icon name="download" size={14} />
      {!phone && "Download"}
    </a>
    {children}
    {!phone && onToggleFull && (
      <button type="button" className="ib-btn ib-sm" onClick={onToggleFull}>
        <Icon name={full ? "collapse" : "expand"} size={14} />
        {full ? "Exit full screen" : "Full screen"}
      </button>
    )}
    {!phone && (
      <button
        type="button"
        className="ib-iconbtn"
        onClick={onClose}
        aria-label={`Close ${attachment.name}`}
        title="Close"
      >
        <Icon name="x" />
      </button>
    )}
  </div>
);

/** The folded panel's button in the header; Escape on it closes the open sheet. */
export const CommentsButton = ({
  buttonRef,
  open,
  sheetId,
  count,
  onToggle,
  onEscape,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  sheetId: string;
  count: number;
  onToggle: () => void;
  onEscape: () => void;
}) => (
  <button
    type="button"
    ref={buttonRef}
    className={`ib-btn ib-sm ib-vcomments${open ? " ib-on" : ""}`}
    onClick={onToggle}
    onKeyDown={(event) => {
      if (event.key === "Escape" && open && !event.defaultPrevented) {
        event.preventDefault();
        onEscape();
      }
    }}
    aria-expanded={open}
    aria-controls={sheetId}
    aria-label={`Comments, ${count}`}
    title="Comments"
    data-annotations-sheet=""
  >
    <Icon name="comment" size={15} />
    {count}
  </button>
);

/** The folded panel's sheet: its own title and close (a phone's touch presentation has neither). */
export const SheetHead = ({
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

/** Which version is open, when it is not simply the file as the agent sent it. */
export const ChangedLine = ({
  attachment,
  shown,
  version,
  agent,
  onVersion,
}: {
  attachment: InboxAttachmentState;
  /** The attachment as the open view last read it. */
  shown: InboxAttachmentState;
  version: "current" | "sent";
  agent: string;
  onVersion: (version: "current" | "sent") => void;
}) => {
  const sentAt = whenTime(attachment.sent_at);
  const link = (next: "current" | "sent", words: string) => (
    <button
      type="button"
      className="ib-vlink"
      onClick={() => {
        onVersion(next);
      }}
    >
      {words}
    </button>
  );
  let line: ReactNode = null;
  if (attachment.unavailable) {
    line = `${attachment.unavailable.message} This is the version ${agent} sent at ${sentAt}.`;
  } else if (version === "sent") {
    line = (
      <>
        The version {agent} sent at {sentAt}.
        {link("current", "Open the file as it is now")}
      </>
    );
  } else if (shown.changed_since_sent) {
    line = (
      <>
        Changed since {agent} sent it at {sentAt}.
        {shown.current ? ` Edited ${whenTime(shown.current.mtime)}.` : ""}
        {link("sent", "Open the version it sent")}
      </>
    );
  }
  return line === null ? (
    <div />
  ) : (
    <div className="ib-changed" data-changed-line="">
      <Icon name="info" size={14} />
      {line}
    </div>
  );
};

/** What the person was about to do when a typed comment would have been lost: open `to` (a name), or close the file (null). */
export interface PendingLeave {
  to: string | null;
  go: () => void;
}

/** The question row: a typed comment would be lost by what the person just did. It takes focus on its first choice. */
export const StepGuard = ({
  guard,
  name,
  saving,
  onSave,
  onDiscard,
  onKeep,
}: {
  guard: PendingLeave;
  name: string;
  /** "Save it and go on" is waiting for the save to answer. */
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onKeep: () => void;
}) => {
  const row = useRef<HTMLFieldSetElement>(null);
  useOnChange(guard, () => {
    row.current?.querySelector<HTMLButtonElement>("[data-guard-save]")?.focus();
  });
  useListenerIn(row, "keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onKeep();
  });
  return (
    <fieldset
      className="ib-stepguard"
      aria-labelledby="ib-guard-text"
      ref={row}
      data-step-guard=""
    >
      <Icon name="comment" size={15} />
      <span className="ib-gt" id="ib-guard-text">
        Your comment on <b>{name}</b> is not saved yet.
      </span>
      <button
        type="button"
        className="ib-btn ib-sm ib-pri"
        onClick={onSave}
        disabled={saving}
        aria-busy={saving || undefined}
        data-guard-save=""
      >
        {guard.to === null ? "Save it and close" : "Save it and go on"}
      </button>
      <button
        type="button"
        className="ib-btn ib-sm"
        onClick={onDiscard}
        disabled={saving}
        data-guard-discard=""
      >
        {guard.to === null ? (
          "Discard and close the file"
        ) : (
          <span className="ib-gto">
            Discard and go to <FileName name={guard.to} />
          </span>
        )}
      </button>
      <button
        type="button"
        className="ib-btn ib-sm ib-ghost"
        onClick={onKeep}
        data-guard-keep=""
      >
        Keep writing
      </button>
    </fieldset>
  );
};

/** Full screen's strip, and a phone's: what rides the next Send, and the way back. */
export const SendStrip = ({
  agent,
  picks,
  annotations,
  phone,
  full,
  onBack,
  onWriteReply,
}: {
  agent: string;
  picks: number;
  annotations: number;
  phone: boolean;
  full: boolean;
  onBack: () => void;
  onWriteReply: () => void;
}) => {
  const riding = [
    picks > 0 ? `${picks} pick${picks === 1 ? "" : "s"}` : null,
    `${annotations} annotation${annotations === 1 ? "" : "s"}`,
  ]
    .filter(hasText)
    .join(", ");
  if (phone) {
    return (
      <div className="ib-vfoot-row" data-view-strip="">
        <span className="ib-rchip" data-strip-chip="">
          {riding}
        </span>
        <span className="ib-l ib-sp">ride your next Send</span>
        <button
          type="button"
          className="ib-btn ib-pri ib-sm"
          onClick={onWriteReply}
        >
          <Icon name="reply" size={14} />
          Write the reply
        </button>
      </div>
    );
  }
  return (
    <>
      <span className="ib-sp" />
      {full && (
        <span className="ib-vreply" data-view-strip="">
          <span className="ib-l">Reply to {agent}</span>
          <span className="ib-rchip" data-strip-chip="">
            {riding}
          </span>
          <span className="ib-l">ride your next Send.</span>
          <button type="button" className="ib-btn" onClick={onBack}>
            <Icon name="back" size={15} />
            Back to the thread
          </button>
          <button
            type="button"
            className="ib-btn ib-pri"
            onClick={onWriteReply}
          >
            <Icon name="reply" size={15} />
            Write the reply
          </button>
        </span>
      )}
    </>
  );
};
