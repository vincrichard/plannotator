/**
 * The surface (PLAN step S1): what a native shell loads to show one
 * attachment with Plannotator's annotation tools, or one guided review.
 * Built by apps/inbox's `build:surface` into a single file with no network
 * (CSP `connect-src 'none'`); every byte arrives over the bridge
 * (./bridge.ts, adr/implementation/inbox-mobile.md section 5).
 *
 * The shell draws every bar and sheet; the surface draws only the document
 * and its marks, with Plannotator's viewers (Viewer and its toolstrip,
 * HtmlViewer with pins, DiagramViewer, the guide chain). The composer is the
 * shell's: the viewers hand their drafts over (`onHostDraft`) and the shell
 * answers with `commit_annotation` once the door saved the comment.
 */

import type {
  InboxAnnotationRecord,
  SurfaceOpenAttachment,
  SurfaceOpenGuide,
  SurfaceShellMessage,
} from "@plannotator/core/inbox-types";
import {
  ThemeProvider,
  useTheme,
} from "@plannotator/ui/components/theme-provider";
import { configStore } from "@plannotator/ui/config";
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import { useCallback, useEffect, useRef, useState } from "react";

import { attachmentFeedback } from "../attachments";
import { noop } from "../values";
import { listenToShell, postToShell } from "./bridge";
import { SurfaceDocument } from "./surface-document";
import type { SurfaceDocumentHandle } from "./surface-document";
import { SurfaceGuide } from "./surface-guide";

declare const __APP_VERSION__: string;

// Nothing persists and nothing is fetched: settings live in memory for this
// load, and the shell decides the theme. A phone reads diffs unified and
// wrapped (6.2).
const memory = new Map<string, string>();
configurePlannotatorUI({
  serverSync: noop,
  webmcp: { enabled: false, namePrefix: "plannotator." },
  storageBackend: {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => {
      void memory.set(key, value);
    },
    removeItem: (key) => {
      void memory.delete(key);
    },
  },
  skillCatalogTransport: async () => await Promise.resolve([]),
  uploadTransport: {
    upload: async () =>
      await Promise.reject(
        new Error("Images cannot be added to a comment here.")
      ),
  },
});
configStore.set("diffStyle", "unified");
configStore.set("diffOverflow", "wrap");

type Open =
  | { kind: "attachment"; message: SurfaceOpenAttachment; seq: number }
  | { kind: "guide"; message: SurfaceOpenGuide; seq: number };

const upsert = (
  records: readonly InboxAnnotationRecord[],
  record: InboxAnnotationRecord
): InboxAnnotationRecord[] => {
  const at = records.findIndex((r) => r.id === record.id);
  if (at === -1) {
    return [...records, record];
  }
  const next = [...records];
  next[at] = record;
  return next;
};

const Surface = () => {
  const { setMode } = useTheme();
  const [open, setOpen] = useState<Open | null>(null);
  const [records, setRecords] = useState<InboxAnnotationRecord[]>([]);
  const [interact, setInteract] = useState(false);
  const [section, setSection] = useState<number | null>(null);
  const documentRef = useRef<SurfaceDocumentHandle>(null);
  const seq = useRef(0);

  const receive = useCallback(
    (message: SurfaceShellMessage) => {
      switch (message.type) {
        case "comment_selection": {
          if (documentRef.current?.takeSelection() !== true) {
            postToShell({ type: "selection", quote: null, draft: null });
          }
          break;
        }
        case "export_feedback": {
          const texts = new Map(
            message.texts.map((t) => [
              `${t.attachment_id}\0${t.version}`,
              t.text,
            ])
          );
          postToShell({
            type: "feedback",
            id: message.id,
            text: attachmentFeedback(
              message.annotations,
              message.attachments,
              texts,
              message.project_root
            ),
          });
          break;
        }
        case "open_attachment": {
          seq.current += 1;
          setRecords(message.annotations);
          setInteract(false);
          setOpen({ kind: "attachment", message, seq: seq.current });
          break;
        }
        case "open_guide": {
          seq.current += 1;
          setSection(null);
          setOpen({ kind: "guide", message, seq: seq.current });
          break;
        }
        case "open_section": {
          setSection(message.section);
          break;
        }
        case "set_wrap": {
          configStore.set("diffOverflow", message.wrap ? "wrap" : "scroll");
          break;
        }
        case "set_mode": {
          setInteract(message.mode === "interact");
          break;
        }
        case "step_pin": {
          documentRef.current?.stepPin(message.direction);
          break;
        }
        case "set_appearance": {
          setMode(message.theme);
          document.documentElement.style.setProperty(
            "--sf-text-scale",
            String(message.text_scale)
          );
          document.documentElement.style.setProperty(
            "--sf-text-adjust",
            `${((message.text_scale * 17) / 15) * 100}%`
          );
          document.documentElement.style.setProperty(
            "--sf-guide-adjust",
            `${message.text_scale * 112}%`
          );
          break;
        }
        case "commit_annotation": {
          setRecords((current) => upsert(current, message.annotation));
          documentRef.current?.commit(message.annotation);
          break;
        }
        case "remove_annotation": {
          setRecords((current) => current.filter((r) => r.id !== message.id));
          documentRef.current?.remove(message.id);
          break;
        }
        default: {
          break;
        }
      }
    },
    [setMode]
  );

  useEffect(() => {
    const stop = listenToShell(receive);
    postToShell({ type: "ready", bridge: 1, build: __APP_VERSION__ });
    return stop;
  }, [receive]);

  // Links in the content (markdown and text): the shell opens them in the
  // system browser. In-page `#` links stay with the viewer; a relative link
  // has nowhere to go without a file of its own, so it does nothing.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      // A person's tap only: a scripted click on the document is not one.
      if (!event.isTrusted) {
        return;
      }
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!link || event.defaultPrevented) {
        return;
      }
      const href = link.getAttribute("href") ?? "";
      if (href.startsWith("#")) {
        return;
      }
      event.preventDefault();
      if (/^(?:https?|mailto):/iu.test(href)) {
        postToShell({ type: "link", href });
      }
    };
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  if (open?.kind === "attachment") {
    return (
      <SurfaceDocument
        key={open.seq}
        ref={documentRef}
        open={open.message}
        records={records}
        interact={interact}
      />
    );
  }
  if (open?.kind === "guide") {
    return (
      <SurfaceGuide
        key={open.seq}
        open={open.message}
        section={section}
        onSection={(next, sections) => {
          setSection(next);
          postToShell({
            type: "section",
            message_id: open.message.message_id,
            section: next,
            sections,
          });
        }}
      />
    );
  }
  return null;
};

export const SurfaceApp = () => (
  <ThemeProvider defaultTheme="system">
    <div className="pn-surface">
      <Surface />
    </div>
  </ThemeProvider>
);
