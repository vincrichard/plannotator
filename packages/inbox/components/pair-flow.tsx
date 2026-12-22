import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

import { inboxApi } from "../api";
import type {
  LanState,
  PairedDevice,
  PairingAttempt,
  PairingChecks,
  PairingOffer,
  PairingOfferView,
  TailnetState,
} from "../api";
import { Icon, TailscaleMark } from "../icons";
import type { IconName } from "../icons";
import { noCleanup, useOnChange, withCleanup } from "../lifecycle";
import {
  attemptNotes,
  canShowCode,
  continueHint,
  hasFailure,
  pairedVia,
  tailscaleCheckLines,
  tailscalePhoneNeeds,
  troubleshooting,
  waysOn,
  wifiCheckLines,
  wifiPhoneNeeds,
} from "../pairing";
import type { CheckLine } from "../pairing";
import { qrModules } from "../qr";
import { hasText } from "../values";

/** How often the code's screen looks for the phone that scanned it, and for what reached the door. */
const PAIRED_POLL_MS = 2000;

/** The pairing link as a QR code: black on white whatever the theme, so every camera reads it. */
const QrCode = ({ link }: { link: string }) => {
  const path = useMemo(() => qrModules(link), [link]);
  return (
    <svg
      className="ib-qr"
      viewBox={`-2 -2 ${path.size + 4} ${path.size + 4}`}
      role="img"
      aria-label="Pairing QR code"
      data-pair-qr=""
      shapeRendering="crispEdges"
    >
      <rect
        x={-2}
        y={-2}
        width={path.size + 4}
        height={path.size + 4}
        fill="#fff"
      />
      <path d={path.d} fill="#000" />
    </svg>
  );
};

const countdown = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const CHECK_ICON: Record<
  CheckLine["status"],
  { icon: IconName; word: string }
> = {
  ok: { icon: "checkCircle", word: "Ready" },
  warn: { icon: "excl", word: "Warning" },
  fail: { icon: "xCircle", word: "Problem" },
  later: { icon: "minus", word: "Not checked yet" },
};

const Checks = ({ lines }: { lines: CheckLine[] }) => (
  <ul className="ib-checks">
    {lines.map((line) => (
      <li
        key={line.text}
        className={`ib-ck-${line.status}`}
        data-check={line.status}
      >
        <Icon name={CHECK_ICON[line.status].icon} size={14} />
        <span>
          <span className="ib-sr">{CHECK_ICON[line.status].word}: </span>
          {line.text}
          {hasText(line.fix) && <span className="ib-fix">{line.fix}</span>}
        </span>
      </li>
    ))}
  </ul>
);

const Needs = ({ items }: { items: string[] }) => (
  <ul className="ib-checks">
    {items.map((item) => (
      <li key={item} className="ib-ck-need">
        <Icon name="phone" size={14} />
        <span>{item}</span>
      </li>
    ))}
  </ul>
);

export interface PairFlowProps {
  lan: LanState | null;
  tailnet: TailnetState | null;
  busy: boolean;
  /** The switches' last refusal (a way that could not be turned on), in the Inbox's words. */
  error: string | null;
  onSwitchLan: (on: boolean) => Promise<unknown>;
  onSwitchTailnet: (on: boolean) => Promise<unknown>;
  /** Read the ways again (after Check again). */
  onRefreshWays: () => void;
  readDevices: () => Promise<PairedDevice[]>;
  /** Done (step 3) or Cancel: back to Devices. */
  onClose: (paired: boolean) => void;
}

type Step = "reach" | "scan" | "paired";

const STEPS: readonly { id: Step; label: string }[] = [
  { id: "reach", label: "How it reaches" },
  { id: "scan", label: "Scan" },
  { id: "paired", label: "Paired" },
];

const StepsList = ({ step }: { step: Step }) => {
  const stepIndex = STEPS.findIndex((s) => s.id === step);
  return (
    <ol className="ib-steps" aria-label="Steps">
      {STEPS.map((s, i) => (
        <li
          key={s.id}
          aria-current={i === stepIndex ? "step" : undefined}
          className={i < stepIndex ? "ib-done" : undefined}
        >
          <span className="ib-n" aria-hidden="true">
            {i < stepIndex ? <Icon name="check" size={11} /> : i + 1}
          </span>
          {s.label}
          {i < stepIndex && <span className="ib-sr"> (done)</span>}
        </li>
      ))}
    </ol>
  );
};

const messageOf = (error: unknown, otherwise: string): string =>
  error instanceof Error ? error.message : otherwise;

/** What each way is called, when it works, and what turning it on does. */
const WAYS = {
  wifi: {
    title: "This Wi-Fi",
    why: "Works while your phone is on the same Wi-Fi as this computer.",
    what: "Opens an encrypted listener on this network",
  },
  tailscale: {
    title: "Tailscale",
    why: "Works from anywhere your phone has Tailscale on, at home or away.",
    what: "Publishes the Inbox for phones on your tailnet only",
  },
} as const;

/** The foot of a way that is switched on: its address, or why it does not work. */
const WayOn = ({
  title,
  address,
  error,
  busy,
  onTurnOff,
}: {
  title: string;
  /** Null: switched on and not working. */
  address: string | null;
  error: string | null;
  busy: boolean;
  onTurnOff: () => void;
}) => (
  <>
    <span
      className={`ib-chip ${hasText(address) ? "ib-chip-on" : "ib-chip-err"}`}
      data-way-state={hasText(address) ? "on" : "not-working"}
    >
      {hasText(address) ? (
        <>
          <Icon name="check" size={12} /> On
        </>
      ) : (
        "Not working"
      )}
    </span>
    <span
      className={`ib-way-addr${hasText(address) ? "" : " ib-way-err"}`}
      title={address ?? undefined}
    >
      {hasText(address) ? (
        <code>{address}</code>
      ) : (
        (error ?? "Not reachable yet")
      )}
    </span>
    <span className="ib-way-btns">
      <button
        type="button"
        className="ib-btn ib-sm ib-ghost"
        disabled={busy}
        onClick={onTurnOff}
        aria-label={`Turn off ${title}`}
      >
        Turn off
      </button>
    </span>
  </>
);

/** One way in step 1: what it is, this computer's checks, what the phone needs, and its switch. */
const WayCard = ({
  kind,
  state,
  isOn,
  lines,
  needs,
  busy,
  checking,
  waiting,
  onCheckAgain,
  onSwitch,
  onSwitched,
}: {
  kind: "wifi" | "tailscale";
  state: LanState | TailnetState | null;
  isOn: boolean;
  lines: CheckLine[];
  needs: string[];
  busy: boolean;
  checking: boolean;
  /** Said in place of the checks until they have loaded. */
  waiting: string | null;
  onCheckAgain: () => void;
  onSwitch: (on: boolean) => Promise<unknown>;
  onSwitched: () => void;
}) => {
  const isWifi = kind === "wifi";
  const { title, why, what } = WAYS[kind];
  const failing = hasFailure(lines);
  const address = state?.address ?? null;
  const working = isOn && address !== null && !hasText(state?.error);
  const switchWay = async (next: boolean) => {
    await onSwitch(next);
    onSwitched();
  };
  return (
    <section
      className={`ib-way${isOn ? " ib-is-on" : ""}`}
      data-pair-way={kind}
      data-way-on={isOn ? "true" : "false"}
      aria-labelledby={`ib-way-${kind}`}
    >
      <div className="ib-way-h">
        <span className="ib-tile">
          {isWifi ? <Icon name="wifi" /> : <TailscaleMark />}
        </span>
        <span className="ib-txt">
          <b id={`ib-way-${kind}`}>{title}</b>
          <span className="ib-why">{why}</span>
        </span>
      </div>
      <div className="ib-way-sec">
        <h5>This computer</h5>
        {waiting === null ? (
          <Checks lines={lines} />
        ) : (
          <p className="ib-mut">{waiting}</p>
        )}
      </div>
      <div className="ib-way-sec">
        <h5>Your phone needs</h5>
        <Needs items={needs} />
      </div>
      <div className="ib-way-f">
        {isOn ? (
          <WayOn
            title={title}
            address={working ? address : null}
            error={state?.error ?? null}
            busy={busy}
            onTurnOff={() => {
              void switchWay(false);
            }}
          />
        ) : (
          <>
            <span className="ib-way-addr">
              {failing ? "Fix the item above, or turn it on anyway." : what}
            </span>
            <span className="ib-way-btns">
              {failing && (
                <button
                  type="button"
                  className="ib-btn ib-sm"
                  disabled={checking}
                  onClick={onCheckAgain}
                  data-check-again=""
                >
                  <Icon name="refresh" size={14} /> Check again
                </button>
              )}
              <button
                type="button"
                className="ib-btn ib-sm ib-pri"
                disabled={busy}
                onClick={() => {
                  void switchWay(true);
                }}
                aria-label={`Turn on ${title}`}
                data-turn-on={kind}
              >
                Turn on
              </button>
            </span>
          </>
        )}
      </div>
    </section>
  );
};

/** How the phone that just paired reached this computer. */
const pairedWords = (
  via: PairingAttempt["via"] | null,
  network: string | null,
  tailscaleOn: boolean
): string => {
  if (via === "tailnet") {
    return "It reached this computer over Tailscale, at home or away.";
  }
  if (via !== "wifi") {
    return "It reached this computer on its own address.";
  }
  const where = hasText(network) ? `“${network}”` : "this Wi-Fi";
  const away = tailscaleOn
    ? "Away from home it uses Tailscale."
    : "It answers only on this Wi-Fi: turn on Tailscale to reach the Inbox away from home.";
  return `It reached this computer on ${where}. ${away}`;
};

/** Why a code no longer pairs. */
const CLOSED_WORDS = {
  replaced: {
    next: "Another window made a newer code, so this one no longer pairs. Make a new code here, or scan the one in that window.",
    short: "Replaced by a newer code.",
  },
  tries: {
    next: "The code closed after five wrong tries. Make a new code to try again.",
    short: "Closed after five wrong tries.",
  },
  expired: {
    next: "Make a new code to try again.",
    short: "Expired after 10 minutes.",
  },
} as const;

/** The six digits where they pair, or that this code is for scanning only. */
const HowToEnter = ({
  code,
  scanOnly,
}: {
  code: string | null;
  scanOnly: boolean;
}) => {
  if (code !== null) {
    return (
      <>
        <p>Or enter the code in the app:</p>
        <div
          className="ib-pair-code"
          data-pair-code={code}
          aria-label={`Pairing code ${code.replaceAll(/\B/gu, " ")}`}
        >
          {code.slice(0, 3)} {code.slice(3)}
        </div>
      </>
    );
  }
  return (
    scanOnly && (
      <p data-pair-scan-only="">Over Wi-Fi the phone pairs by scanning only.</p>
    )
  );
};

/** What the phone needs for the ways this code carries: nothing without an address to reach. */
const BeforeYouScan = ({
  wifi,
  tailscale,
  network,
  login,
}: {
  wifi: boolean;
  tailscale: boolean;
  network: string | null;
  login: string | null;
}) =>
  (wifi || tailscale) && (
    <div className="ib-before">
      <h5>Before you scan, on your phone</h5>
      <ul className="ib-checks">
        {wifi && (
          <li className="ib-ck-need">
            <Icon name="wifi" size={14} />
            <span>
              Your iPhone is on{" "}
              {hasText(network)
                ? `“${network}”`
                : "the same Wi-Fi as this computer"}
              {tailscale ? ", or" : "."}
            </span>
          </li>
        )}
        {tailscale && (
          <li className="ib-ck-need">
            <TailscaleMark size={14} />
            <span>
              Tailscale is on, signed in to the same tailnet
              {hasText(login) ? ` (${login})` : ""}.
            </span>
          </li>
        )}
      </ul>
    </div>
  );

/** The addresses the code carries, and the way back to change them. */
const CodeAddresses = ({
  lan,
  tailnet,
  onChange,
}: {
  lan: string | null;
  tailnet: string | null;
  onChange: () => void;
}) => (
  <div className="ib-reach">
    {hasText(lan) && (
      <span data-pair-address="wifi">
        <Icon name="wifi" size={14} /> This Wi-Fi <code>{lan}</code>
      </span>
    )}
    {hasText(tailnet) && (
      <span data-pair-address="tailscale">
        <TailscaleMark size={14} /> Tailscale <code>{tailnet}</code>
      </span>
    )}
    <button
      type="button"
      className="ib-lnk"
      onClick={onChange}
      data-pair-change=""
    >
      Change
    </button>
  </div>
);

/** What this computer can say about each way, read when the flow opens and on Check again. */
const usePairingChecks = () => {
  const [checks, setChecks] = useState<PairingChecks | null>(null);
  const [checking, setChecking] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);
  const runChecks = useCallback(async (fresh = false) => {
    setChecking(true);
    await withCleanup(
      async () => {
        try {
          const answer = await inboxApi.pairingChecks(fresh);
          setChecks(answer.checks);
          setChecksError(null);
        } catch (error_) {
          setChecksError(messageOf(error_, String(error_)));
        }
      },
      () => {
        setChecking(false);
      }
    );
  }, []);

  useOnChange(runChecks, (run) => {
    void run();
  });
  return { checks, checking, checksError, runChecks };
};

/** Step 1: the two ways side by side, and the button that shows the code once one is on. */
const ReachStep = ({
  heading,
  lan,
  tailnet,
  busy,
  error,
  flowError,
  needWay,
  making,
  pairingChecks: { checks, checking, checksError, runChecks },
  network,
  login,
  onSwitchLan,
  onSwitchTailnet,
  onCheckAgain,
  onShowCode,
  onCancel,
}: Pick<
  PairFlowProps,
  "lan" | "tailnet" | "busy" | "error" | "onSwitchLan" | "onSwitchTailnet"
> & {
  heading: RefObject<HTMLHeadingElement | null>;
  flowError: string | null;
  needWay: boolean;
  making: boolean;
  pairingChecks: ReturnType<typeof usePairingChecks>;
  network: string | null;
  login: string | null;
  onCheckAgain: () => void;
  onShowCode: () => void;
  onCancel: () => void;
}) => {
  const on = waysOn(lan, tailnet);
  const gateOpen = canShowCode(lan, tailnet);
  const wifiLines = checks ? wifiCheckLines(checks.wifi) : [];
  const tailscaleLines = checks ? tailscaleCheckLines(checks.tailscale) : [];
  const neitherWorks =
    checks !== null &&
    !gateOpen &&
    hasFailure(wifiLines) &&
    hasFailure(tailscaleLines);
  const readyHint = on.wifi || on.tailscale ? "ready" : "none";
  const loading = hasText(checksError)
    ? `The checks did not load: ${checksError}`
    : "Checking…";
  const wayProps = {
    busy,
    checking,
    waiting: checks ? null : loading,
    onCheckAgain,
    // A switch changes what the checks can see (the mapping on 8443, the listener): read them again after it.
    onSwitched: () => {
      void runChecks(true);
    },
  };
  return (
    <>
      <h4 ref={heading} tabIndex={-1}>
        How will your phone reach this computer?
      </h4>
      <p className="ib-lead">
        The code you scan carries this computer&apos;s address, so turn on at
        least one way first. You can turn on both: the phone uses whichever
        works where it is.
      </p>
      <div className="ib-ways">
        <WayCard
          kind="wifi"
          state={lan}
          isOn={on.wifi}
          lines={wifiLines}
          needs={wifiPhoneNeeds(network)}
          {...wayProps}
          onSwitch={onSwitchLan}
        />
        <WayCard
          kind="tailscale"
          state={tailnet}
          isOn={on.tailscale}
          lines={tailscaleLines}
          needs={tailscalePhoneNeeds(login)}
          {...wayProps}
          onSwitch={onSwitchTailnet}
        />
      </div>
      {hasText(error) && (
        <div className="ib-callout ib-err" role="alert">
          <Icon name="xCircle" /> <span>{error}</span>
        </div>
      )}
      {neitherWorks && (
        <div className="ib-callout ib-err" data-neither-works="">
          <Icon name="xCircle" />
          <span>
            <b>Neither way works from this computer yet.</b> Fix one of the
            items above, then Check again. The code shows once a way is on.
          </span>
        </div>
      )}
      <div className="ib-flow-f">
        <output
          className="ib-hint"
          data-pair-hint={needWay ? "need-way" : readyHint}
        >
          {needWay
            ? "Turn on This Wi-Fi or Tailscale above first: the code carries the address your phone uses."
            : continueHint(on, network)}
        </output>
        <span className="ib-right">
          <button type="button" className="ib-btn ib-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`ib-btn ib-pri${gateOpen ? "" : " ib-dim"}`}
            aria-disabled={!gateOpen || making}
            data-show-code=""
            onClick={onShowCode}
          >
            {gateOpen ? "Continue to the code" : "Show the code"}
          </button>
        </span>
      </div>
      {hasText(flowError) && <div className="ib-error">{flowError}</div>}
      <p className="ib-later">
        <Icon name="globe" size={14} /> Away from home without Tailscale
        (through Plannotator&apos;s relay) is not available yet.
      </p>
    </>
  );
};

/** Why the code on screen no longer pairs (null while it does), and whether no phone reached the door while it showed. */
const closedState = (
  view: PairingOfferView | null,
  left: number,
  replaced: boolean
): { closed: keyof typeof CLOSED_WORDS | null; seenNothing: boolean } => {
  if (replaced) {
    return { closed: "replaced", seenNothing: false };
  }
  const seenNothing = (view?.attempts.length ?? 0) === 0;
  if (view?.state === "closed" && view.tries_left === 0) {
    return { closed: "tries", seenNothing };
  }
  const over =
    left <= 0 || view?.state === "expired" || view?.state === "closed";
  return over
    ? { closed: "expired", seenNothing }
    : { closed: null, seenNothing: false };
};

const CodeImage = ({
  link,
  closed,
}: {
  link: string;
  closed: keyof typeof CLOSED_WORDS | null;
}) => (
  <div className={`ib-qr-wrap${closed ? " ib-stale" : ""}`}>
    <QrCode link={link} />
    {closed && (
      <span className="ib-qr-over">
        {closed === "replaced" ? "This code was replaced" : "This code expired"}
      </span>
    )}
  </div>
);

/** After a code nobody used: what to look at, for the ways that were on. */
const Troubleshooting = ({
  wifi,
  tailscale,
  network,
  login,
}: {
  wifi: boolean;
  tailscale: boolean;
  network: string | null;
  login: string | null;
}) => (
  <div className="ib-trouble" data-pair-trouble="">
    <h5>
      <Icon name="excl" size={15} /> No phone reached this computer while the
      code showed
    </h5>
    <ol>
      {troubleshooting({ wifi, tailscale }, network, login).map((item) => (
        <li key={item.key}>
          <b>{item.title}</b> <span className="ib-mut">{item.text}</span>
        </li>
      ))}
    </ol>
  </div>
);

/** Step 2: the code, what it carries, and what reached the door while it shows. */
const ScanStep = ({
  heading,
  offer,
  view,
  left,
  replaced,
  making,
  unreachableWhy,
  network,
  login,
  error,
  onChange,
  onNewCode,
  onCancel,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  offer: PairingOffer;
  view: PairingOfferView | null;
  /** Milliseconds until the code expires. */
  left: number;
  replaced: boolean;
  making: boolean;
  unreachableWhy: string | null;
  network: string | null;
  login: string | null;
  error: string | null;
  onChange: () => void;
  onNewCode: () => void;
  onCancel: () => void;
}) => {
  const notes = view ? attemptNotes(view.attempts) : [];
  const { closed, seenNothing } = closedState(view, left, replaced);
  const expired = closed !== null;
  const tailnetAddress = offer.addresses.tailnet;
  const lanAddress =
    hasText(offer.addresses.lan) && hasText(offer.addresses.fingerprint)
      ? offer.addresses.lan
      : null;
  return (
    <>
      <div
        className="ib-scan"
        data-pair-offer=""
        data-expired={expired ? "true" : "false"}
      >
        <CodeImage link={offer.link} closed={closed} />
        <div className="ib-scan-t">
          <h4 ref={heading} tabIndex={-1}>
            Scan with Plannotator on your iPhone
          </h4>
          {closed ? (
            <p data-pair-closed={closed}>
              {CLOSED_WORDS[closed].next}
              {seenNothing && closed === "expired"
                ? " Check the list below first."
                : ""}
            </p>
          ) : (
            <HowToEnter
              code={hasText(tailnetAddress) ? offer.offer.code : null}
              scanOnly={hasText(lanAddress)}
            />
          )}
          <CodeAddresses
            lan={lanAddress}
            tailnet={tailnetAddress}
            onChange={onChange}
          />
          {offer.reachable === false && (
            <div className="ib-callout ib-warn" data-pair-unreachable="">
              <Icon name="warn" />
              <span>
                <b>This code carries no address your phone can reach yet.</b>{" "}
                {unreachableWhy ?? "The way you turned on is not working."}{" "}
                Change how it reaches this computer, then make a new code.
              </span>
            </div>
          )}
          {!expired && (
            <BeforeYouScan
              wifi={hasText(lanAddress)}
              tailscale={hasText(tailnetAddress)}
              network={network}
              login={login}
            />
          )}
          <output className="ib-notes" data-pair-notes="">
            {notes.map((note) => (
              <div
                key={note.key}
                className="ib-callout ib-warn"
                data-pair-note={note.kind}
                data-via={note.via}
                data-tries-left={note.triesLeft}
              >
                <Icon name="warn" />
                <span>
                  <b>{note.title}</b> {note.text}
                </span>
              </div>
            ))}
          </output>
          <div className="ib-wait">
            {closed ? (
              <span>{CLOSED_WORDS[closed].short}</span>
            ) : (
              <>
                <span className="ib-spin" aria-hidden="true" />
                <span data-pair-left="">
                  Waiting for your phone · expires in {countdown(left)}
                </span>
              </>
            )}
            <span className="ib-right">
              <button
                type="button"
                className={`ib-btn ${expired ? "ib-pri" : ""}`}
                aria-disabled={making}
                onClick={onNewCode}
                data-pair-new=""
              >
                New code
              </button>
              <button
                type="button"
                className="ib-btn ib-ghost"
                onClick={onCancel}
              >
                Cancel
              </button>
            </span>
          </div>
          {hasText(error) && <div className="ib-error">{error}</div>}
        </div>
      </div>
      {seenNothing && (
        <Troubleshooting
          wifi={lanAddress !== null}
          tailscale={tailnetAddress !== null}
          network={network}
          login={login}
        />
      )}
    </>
  );
};

/** Step 3: the phone that paired. */
const PairedStep = ({
  heading,
  name,
  how,
  onDone,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  name: string;
  how: string;
  onDone: () => void;
}) => (
  <div className="ib-done-big" data-pair-done="">
    <span className="ib-ok-ring">
      <Icon name="check" />
    </span>
    <div>
      <h4 ref={heading} tabIndex={-1}>
        Paired with {name}
      </h4>
      <p>{how}</p>
      <button
        type="button"
        className="ib-btn ib-pri"
        onClick={onDone}
        data-pair-finish=""
      >
        Done
      </button>
    </div>
  </div>
);

/**
 * Pair a phone, inline in Devices (design of record
 * `.product/approved/inbox-settings-tabs/`, section 4): always starts at
 * step 1 (owner, decision 3), "How will your phone reach this computer?",
 * then the code, then Paired. The code is shown only once a way is switched
 * on; the checks beside each way never hold the person in step 1 (pairing.ts).
 */
export const PairFlow = ({
  lan,
  tailnet,
  busy,
  error,
  onSwitchLan,
  onSwitchTailnet,
  onRefreshWays,
  readDevices,
  onClose,
}: PairFlowProps) => {
  const [step, setStep] = useState<Step>("reach");
  const pairingChecks = usePairingChecks();
  const { checks, runChecks } = pairingChecks;
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [view, setView] = useState<PairingOfferView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [making, setMaking] = useState(false);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [paired, setPaired] = useState<{
    name: string;
    via: PairingAttempt["via"] | null;
  } | null>(null);
  /** "Show the code" pressed with no way on: say so beside the button (the gate). */
  const [needWay, setNeedWay] = useState(false);
  /** Another window made a newer code: this one is closed. */
  const [replaced, setReplaced] = useState(false);
  const known = useRef<Set<string> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  // Each step's heading takes focus, so a keyboard or screen reader lands on what changed.
  useOnChange(step, () => {
    heading.current?.focus({ preventScroll: firstStep.current });
    firstStep.current = false;
  });

  const gateOpen = canShowCode(lan, tailnet);
  if (gateOpen && needWay) {
    setNeedWay(false);
  }

  // A ref, not state: two presses in one frame both see the state from before the first.
  const makingRef = useRef(false);
  const makeCode = async () => {
    if (makingRef.current) {
      return;
    }
    makingRef.current = true;
    setFlowError(null);
    setMaking(true);
    await withCleanup(
      async () => {
        try {
          const before = await readDevices();
          known.current = new Set(before.map((d) => d.id));
          const made = await inboxApi.pairPhone();
          setOffer(made);
          setView(null);
          setReplaced(false);
          setNow(Date.now());
          setStep("scan");
        } catch (error_) {
          setFlowError(messageOf(error_, "No pairing code was made."));
        }
      },
      () => {
        makingRef.current = false;
        setMaking(false);
      }
    );
  };

  const showCode = () => {
    // One code at a time (makeCode's guard): a second press while the first is being made would open a
    // second offer, and the answers could land out of order, showing a code the Inbox already closed.
    if (!gateOpen) {
      setNeedWay(true);
      return;
    }
    void makeCode();
  };

  // While the code shows: the countdown, what reached the door, and the phone that redeems it.
  useEffect(() => {
    if (step !== "scan" || !offer) {
      return noCleanup;
    }
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    const poll = async () => {
      try {
        const [list, read] = await Promise.all([
          readDevices(),
          inboxApi.pairingOffer().catch(() => null),
        ]);
        // The Inbox keeps one offer: another window's New code replaces this one. Its state and attempts are not ours.
        if (read) {
          setReplaced(
            read.offer !== null &&
              read.offer.expires_at !== offer.offer.expires_at
          );
        }
        if (read) {
          setView(
            read.offer && read.offer.expires_at === offer.offer.expires_at
              ? read.offer
              : null
          );
        }
        const fresh = list.find((d) => known.current?.has(d.id) !== true);
        known.current = new Set(list.map((d) => d.id));
        if (fresh) {
          setPaired({
            name: fresh.name,
            via: read?.offer ? pairedVia(read.offer.attempts) : null,
          });
          setStep("paired");
        }
      } catch {
        // The next poll tries again.
      }
    };
    const timer = setInterval(() => {
      void poll();
    }, PAIRED_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(timer);
    };
  }, [step, offer, readDevices]);

  const network = checks?.wifi.network ?? null;
  const login = checks?.tailscale.login ?? null;
  return (
    <div className="ib-flow" data-pair-flow="" data-pair-step={step}>
      <div className="ib-flow-head">
        <h3>Pair a phone</h3>
        <StepsList step={step} />
      </div>
      <div className="ib-flow-body">
        {step === "reach" && (
          <ReachStep
            heading={heading}
            lan={lan}
            tailnet={tailnet}
            busy={busy}
            error={error}
            flowError={flowError}
            needWay={needWay}
            making={making}
            pairingChecks={pairingChecks}
            network={network}
            login={login}
            onSwitchLan={onSwitchLan}
            onSwitchTailnet={onSwitchTailnet}
            onCheckAgain={() => {
              onRefreshWays();
              void runChecks(true);
            }}
            onShowCode={showCode}
            onCancel={() => {
              onClose(false);
            }}
          />
        )}

        {step === "scan" && offer && (
          <ScanStep
            heading={heading}
            offer={offer}
            view={view}
            left={Date.parse(offer.offer.expires_at) - now}
            replaced={replaced}
            making={making}
            unreachableWhy={lan?.error ?? tailnet?.error ?? null}
            network={network}
            login={login}
            error={flowError}
            onChange={() => {
              setStep("reach");
            }}
            onNewCode={() => {
              if (!making) {
                void makeCode();
              }
            }}
            onCancel={() => {
              onClose(false);
            }}
          />
        )}

        {step === "paired" && paired && (
          <PairedStep
            heading={heading}
            name={paired.name}
            how={pairedWords(
              paired.via,
              network,
              waysOn(lan, tailnet).tailscale
            )}
            onDone={() => {
              onClose(true);
            }}
          />
        )}
      </div>
    </div>
  );
};
