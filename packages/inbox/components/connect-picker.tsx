import { copyTextToClipboard } from "@plannotator/ui/utils/clipboard";
import { useState } from "react";

import { harnessPanel } from "../harnesses";
import type {
  Artefact,
  ConnectContext,
  Harness,
  HarnessId,
} from "../harnesses";
import { Icon, TabGlyph } from "../icons";
import { hasText } from "../values";

export const CopyButton = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyTextToClipboard(text)) {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 1500);
    }
  };
  return (
    <button
      type="button"
      className="ib-copy"
      onClick={() => {
        void copy();
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
};

/** A code box with Copy, under its file path when it has one. */
export const CodeBox = ({ text, label }: { text: string; label?: string }) => (
  <>
    {hasText(label) && <div className="ib-clab">{label}</div>}
    <div className="ib-cbox">
      <pre>{text}</pre>
      <CopyButton text={text} />
    </div>
  </>
);

const ArtefactView = ({ artefact }: { artefact: Artefact }) => {
  if (artefact.kind === "link") {
    return (
      <div>
        <a
          className="ib-btn ib-pri"
          href={artefact.href}
          style={{ textDecoration: "none" }}
        >
          <Icon name="external" size={15} />
          {artefact.label}
        </a>
      </div>
    );
  }
  return (
    <CodeBox
      text={artefact.text}
      {...(artefact.label === undefined ? {} : { label: artefact.label })}
    />
  );
};

const Another = ({ summary, body }: { summary: string; body?: Artefact }) => {
  const [open, setOpen] = useState(false);
  if (!body) {
    return (
      <div className="ib-another">
        <Icon name="chevR" size={13} />
        Another way<span className="ib-mut">{summary}</span>
      </div>
    );
  }
  return (
    <div>
      <button
        type="button"
        className="ib-another"
        onClick={() => {
          setOpen((v) => !v);
        }}
        aria-expanded={open}
      >
        <Icon name={open ? "chevD" : "chevR"} size={13} />
        Another way<span className="ib-mut">{summary}</span>
      </button>
      {open && (
        <div className="ib-another-body ib-cpanel">
          <ArtefactView artefact={body} />
        </div>
      )}
    </div>
  );
};

export interface ConnectPickerProps {
  harnesses: readonly Harness[];
  initial: HarnessId;
  context: ConnectContext;
  compact?: boolean;
  icons?: boolean;
}

/** Tabs per harness, then the one verified way to add the Inbox there and one note (Workspaces' ConnectAgentSheet shape). */
export const ConnectPicker = ({
  harnesses,
  initial,
  context,
  compact,
  icons,
}: ConnectPickerProps) => {
  const [selected, setSelected] = useState<HarnessId>(initial);
  const harness = harnesses.find((h) => h.id === selected) ?? harnesses[0];
  if (!harness) {
    return null;
  }
  const panel = harnessPanel(harness.id, context);
  return (
    <div className={`ib-connect${compact === true ? " ib-compact" : ""}`}>
      <div className="ib-ctabs" role="tablist" aria-label="Agent harness">
        {harnesses.map((h) => (
          <button
            key={h.id}
            type="button"
            role="tab"
            className="ib-ctab"
            aria-selected={h.id === harness.id}
            onClick={() => {
              setSelected(h.id);
            }}
          >
            {icons === true && <TabGlyph harness={h.id} />}
            {h.label}
          </button>
        ))}
      </div>
      <div className="ib-cpanel" role="tabpanel" aria-label={harness.label}>
        {panel.artefacts.map((artefact, i) => (
          <ArtefactView key={i} artefact={artefact} />
        ))}
        {hasText(panel.note) && <p className="ib-cnote">{panel.note}</p>}
        {panel.another && (
          <Another
            summary={panel.another.summary}
            {...(panel.another.body === undefined
              ? {}
              : { body: panel.another.body })}
          />
        )}
      </div>
    </div>
  );
};
