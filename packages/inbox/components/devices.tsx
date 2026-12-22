import { useCallback, useEffect, useRef, useState } from "react";

import { inboxApi } from "../api";
import type {
  LanState,
  PairedDevice,
  TailnetState,
  TailscaleSettings,
} from "../api";
import { shortTime } from "../format";
import { Icon, TailscaleMark } from "../icons";
import { noCleanup, useOnChange, withCleanup } from "../lifecycle";
import { hasText, noop } from "../values";
import { PairFlow } from "./pair-flow";

const PLATFORM: Record<string, string> = { ios: "iPhone", android: "Android" };

/** The certificate's SHA-256 in groups of four, for a person comparing it by eye. */
const grouped = (hex: string): string =>
  hex.match(/.{1,4}/gu)?.join(" ") ?? hex;

const messageOf = (error: unknown, otherwise: string): string =>
  error instanceof Error ? error.message : otherwise;

/** Remove, asked twice like Delete thread: "Remove? Click again", then the phone's token stops working. */
const RemoveLink = ({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => Promise<void>;
}) => {
  const [state, setState] = useState<"idle" | "confirm" | "busy">("idle");
  useEffect(() => {
    if (state !== "confirm") {
      return noCleanup;
    }
    const timer = setTimeout(() => {
      setState("idle");
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);
  return (
    <button
      type="button"
      className={`ib-del-l${state === "confirm" ? " ib-confirm" : ""}`}
      disabled={state === "busy"}
      aria-label={
        state === "confirm"
          ? `Remove ${name}: click again to remove`
          : `Remove ${name}`
      }
      onClick={() => {
        if (state === "idle") {
          setState("confirm");
          return;
        }
        if (state !== "confirm") {
          return;
        }
        setState("busy");
        void withCleanup(onRemove, () => {
          setState("idle");
        });
      }}
    >
      {state === "confirm" ? "Remove? Click again" : "Remove"}
    </button>
  );
};

export interface PhonesState {
  devices: PairedDevice[] | null;
  lan: LanState | null;
  tailnet: TailnetState | null;
  busy: boolean;
  error: string | null;
  readDevices: () => Promise<PairedDevice[]>;
  refreshWays: () => void;
  switchLan: (on: boolean) => Promise<boolean>;
  switchTailnet: (on: boolean) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  clearError: () => void;
}

/**
 * The phones' state for Settings: the paired phones and the two ways a phone
 * reaches this computer. Read while Settings is open (the nav's Devices dot
 * needs it on every section), only when the Inbox serves phones.
 */
export const usePhones = (enabled: boolean): PhonesState => {
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  const [tailnet, setTailnet] = useState<TailnetState | null>(null);
  const [lan, setLan] = useState<LanState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readDevices = useCallback(async () => {
    const { devices: next } = await inboxApi.devices();
    setDevices(next);
    return next;
  }, []);

  const refreshWays = useCallback(() => {
    const readTailnet = async () => {
      const { tailnet: state } = await inboxApi.tailnet();
      setTailnet(state);
    };
    const readLan = async () => {
      const { lan: state } = await inboxApi.lan();
      setLan(state);
    };
    // A way that cannot be read keeps what it last showed.
    readTailnet().catch(noop);
    readLan().catch(noop);
  }, []);

  const readDevicesFirst = async () => {
    try {
      await readDevices();
    } catch (error_) {
      setError(messageOf(error_, String(error_)));
    }
  };
  useOnChange(enabled, (serves) => {
    if (serves) {
      void readDevicesFirst();
      refreshWays();
    }
  });

  /** Save one switch; false, with the reason in `error`, when it was refused. */
  const save = async (work: () => Promise<void>, onRefused: () => void) => {
    setError(null);
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error_) {
      onRefused();
      setError(messageOf(error_, "The switch was not saved."));
      return false;
    }
  };

  const switchTailnet = async (on: boolean) =>
    await withCleanup(
      async () =>
        await save(
          async () => {
            const { tailnet: state } = await inboxApi.setTailnet(on);
            setTailnet(state);
          },
          () => {
            // A refused turn on leaves the switch off; a refused turn off leaves it on (the Inbox kept it).
            if (on) {
              setTailnet((current) =>
                current ? { ...current, on: false, address: null } : current
              );
            }
          }
        ),
      () => {
        setBusy(false);
      }
    );

  const switchLan = async (on: boolean) =>
    await withCleanup(
      async () =>
        await save(
          async () => {
            const { lan: state } = await inboxApi.setLan(on);
            setLan(state);
          },
          () => {
            if (on) {
              setLan((current) =>
                current
                  ? {
                      ...current,
                      on: false,
                      address: null,
                      fingerprint: null,
                      bonjour: false,
                    }
                  : current
              );
            }
          }
        ),
      () => {
        setBusy(false);
      }
    );

  const remove = async (id: string) => {
    setError(null);
    try {
      await inboxApi.removeDevice(id);
    } catch (error_) {
      setError(messageOf(error_, "The phone was not removed."));
    }
    await readDevices().catch(noop);
  };

  return {
    devices,
    lan,
    tailnet,
    busy,
    error,
    readDevices,
    refreshWays,
    switchLan,
    switchTailnet,
    remove,
    clearError: () => {
      setError(null);
    },
  };
};

const wayFailing = (state: LanState | TailnetState | null): boolean =>
  state?.on === true && (state.error !== null || state.address === null);

/** A way a phone reaches this computer, or Over your tailnet, is switched on and not working: the nav's Devices dot. */
export const devicesNeedAttention = (
  phones: PhonesState | null,
  tailscale: TailscaleSettings | undefined
): boolean => {
  const browser = tailscale
    ? (tailscale.on && tailscale.error !== null) ||
      (tailscale.exposed?.length ?? 0) > 0
    : false;
  return (
    wayFailing(phones?.lan ?? null) ||
    wayFailing(phones?.tailnet ?? null) ||
    browser
  );
};

/** A switch whose name is its row's visible title (label in name). */
const Switch = ({
  on,
  labelledBy,
  disabled,
  onClick,
  label,
}: {
  on: boolean;
  labelledBy?: string;
  label?: string;
  disabled?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    role="switch"
    className="ib-sw"
    aria-checked={on}
    aria-labelledby={labelledBy}
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
  />
);

/** The address the Inbox is served at, or that it is off, and who can open it. */
const TailnetAddress = ({
  url,
  on,
  who,
  colon,
}: {
  url: string | null;
  on: boolean;
  who: string;
  colon: string;
}) => {
  if (hasText(url)) {
    return (
      <>
        On ·{" "}
        <a href={url} target="_blank" rel="noreferrer">
          {url}
        </a>{" "}
        · only {who} can open it
        {colon}
      </>
    );
  }
  return on ? "On · not published" : `Off · only ${who} could open it${colon}`;
};

/** The address and who can open it; several logins go one per line, never one long sentence of addresses. */
const TailnetWho = ({ state }: { state: TailscaleSettings }) => {
  const who =
    state.allowed.length > 0
      ? state.allowed.join(", ")
      : (state.owner ?? "the Tailscale login that owns this computer");
  const logins = state.allowed.length > 1 ? state.allowed : null;
  return (
    <span className="ib-desc" data-tailscale-url={state.url ?? ""}>
      <TailnetAddress
        url={state.url}
        on={state.on}
        who={logins ? "these logins" : who}
        colon={logins ? ":" : ""}
      />
      {logins && (hasText(state.url) || !state.on) && (
        <span className="ib-logins" data-tailscale-logins="">
          {logins.map((login) => (
            <span key={login}>{login}</span>
          ))}
        </span>
      )}
    </span>
  );
};

/** What the switch covers, or why it cannot be changed here. */
const TailnetNote = ({
  state,
  remote,
  busy,
  onKeep,
}: {
  state: TailscaleSettings;
  remote: boolean;
  busy: boolean;
  onKeep: () => void;
}) => {
  if (state.env !== null) {
    return `PLANNOTATOR_INBOX_TAILSCALE is set in this Inbox's environment, so it stays ${state.env ? "on" : "off"}.`;
  }
  if (remote) {
    return "You opened this page over your tailnet. Turning this off ends that connection; turn it on again from this computer.";
  }
  if (state.source !== "flag") {
    return "Applies now and at every start. What you send from there becomes a turn in an agent session on this computer.";
  }
  return (
    <span>
      On for this run (plannotator inbox --tailscale).{" "}
      <button
        type="button"
        className="ib-lnk"
        data-tailscale-keep=""
        disabled={busy}
        onClick={onKeep}
      >
        Keep it on at every start
      </button>
    </span>
  );
};

/** The Inbox's own port is reachable through a hand-made mapping: say so, and offer the safe address. */
const ExposedWarning = ({
  ports,
  busy,
  onReplace,
}: {
  ports: readonly number[];
  busy: boolean;
  /** Null where it cannot be replaced from (a page over the tailnet, or the env var decides). */
  onReplace: (() => void) | null;
}) => (
  <div className="ib-callout ib-warn ib-in-card" data-tailscale-exposed="">
    <Icon name="warn" />
    <span>
      A tailscale serve mapping
      {ports.length > 0 ? ` on port ${ports.join(", ")}` : ""} points at the
      Inbox&apos;s own port. It exposes the whole Inbox, agent tools included,
      to everyone on your tailnet, so the Inbox refuses every request that comes
      through it.{" "}
      {onReplace && (
        <button
          type="button"
          className="ib-lnk"
          data-tailscale-replace=""
          disabled={busy}
          onClick={onReplace}
        >
          Replace it with the owner-only address
        </button>
      )}
    </span>
  </div>
);

/**
 * Over your tailnet, in Devices: the browser on your other devices, which
 * the phone app does not need (owner, decision 2: written out). One switch,
 * saved to config.json and applied at once. It shows the person's choice
 * even while publishing fails, so a click turns it off. It cannot be turned
 * on from a page that came through the tailnet, and the env var locks it.
 */
const OverYourTailnet = ({
  state,
  via,
  busy,
  onToggle,
}: {
  state: TailscaleSettings;
  via: "local" | "tailnet";
  busy: boolean;
  onToggle: (next: boolean, replaceExposed?: boolean) => void;
}) => {
  const exposedPorts = (state.exposed ?? [])
    .map((e) => e.https_port)
    .filter((p): p is number => p !== null);
  const remote = via === "tailnet";
  const locked = state.env !== null;
  const exposed = (state.exposed?.length ?? 0) > 0;
  const failing = state.on && hasText(state.error) && !exposed;
  return (
    <section
      className="ib-sgroup"
      data-settings-tailscale={state.on ? "on" : "off"}
      aria-labelledby="ib-g-tailscale"
    >
      <h2 id="ib-g-tailscale">Over your tailnet</h2>
      <p>
        Open the Inbox window in a browser on your laptop or tablet, through
        Tailscale, over HTTPS. Your phone&apos;s app does not need this.
      </p>
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-tile">
            <Icon name="globe" />
          </span>
          <span className="ib-txt">
            <span className="ib-l">
              <span id="ib-ts-label">Reach the Inbox over Tailscale</span>
              {exposed && <span className="ib-chip ib-chip-warn">Exposed</span>}
              {failing && (
                <span className="ib-chip ib-chip-err">Not working</span>
              )}
            </span>
            <TailnetWho state={state} />
          </span>
          <span className="ib-ctl">
            <Switch
              on={state.on}
              labelledBy="ib-ts-label"
              disabled={busy || locked || (remote && !state.on)}
              onClick={() => {
                onToggle(!state.on);
              }}
            />
          </span>
        </div>
        {exposed && (
          <ExposedWarning
            ports={exposedPorts}
            busy={busy}
            onReplace={
              remote || locked
                ? null
                : () => {
                    onToggle(true, true);
                  }
            }
          />
        )}
        {failing && (
          <div className="ib-callout ib-err ib-in-card" data-tailscale-error="">
            <Icon name="xCircle" />
            <span>{state.error}</span>
          </div>
        )}
      </div>
      <div className="ib-note">
        <Icon name="info" />
        <TailnetNote
          state={state}
          remote={remote}
          busy={busy}
          onKeep={() => {
            onToggle(true);
          }}
        />
      </div>
    </section>
  );
};

/** Each way's name and what it says while it is off. */
const WAYS = {
  wifi: {
    title: "This Wi-Fi",
    off: "Off · phones on the same Wi-Fi, over an encrypted connection they check",
  },
  tailscale: {
    title: "Tailscale",
    off: "Off · phones with Tailscale, at home or away, without opening this computer to the internet",
  },
} as const;

const WayCallouts = ({
  noBonjour,
  failing,
}: {
  noBonjour: boolean;
  failing: boolean;
}) => (
  <>
    {noBonjour && (
      <div className="ib-callout ib-in-card" data-lan-no-bonjour="">
        <Icon name="info" />
        <span>
          Phones will not see this computer in their nearby list (no dns-sd or
          avahi-publish). Scanning the code still pairs them.
        </span>
      </div>
    )}
    {failing && (
      <div className="ib-callout ib-err ib-in-card">
        <Icon name="xCircle" />
        <span>
          The switch stays on so one click turns it off. Turn it off and on
          again to try once more.
        </span>
      </div>
    )}
  </>
);

/** What tells the two ways apart: the icon, and the row's data attributes. */
const wayMarks = (
  kind: "wifi" | "tailscale",
  onOff: "on" | "off",
  address: string
) =>
  kind === "wifi"
    ? {
        icon: <Icon name="wifi" />,
        row: { "data-lan": onOff },
        address: { "data-lan-address": address },
      }
    : {
        icon: <TailscaleMark />,
        row: { "data-tailnet": onOff },
        address: { "data-tailnet-address": address },
      };

/** Why a way that is on does not work yet; null for one that is off. */
const idleWords = (state: LanState | TailnetState | null): string | null =>
  state?.on === true ? (state.error ?? "Not reachable yet") : null;

/** One way a phone reaches this computer, as a row with its switch, address and, when not working, why. */
const WayRow = ({
  way,
  busy,
  onSwitch,
}: {
  way:
    | { kind: "wifi"; state: LanState | null }
    | { kind: "tailscale"; state: TailnetState | null };
  busy: boolean;
  onSwitch: (on: boolean) => void;
}) => {
  const { kind, state } = way;
  const on = state?.on === true;
  const working = on && !wayFailing(state) && !hasText(state.error);
  const lan = way.kind === "wifi" ? way.state : null;
  const id = `ib-way-row-${kind}`;
  const { title, off } = WAYS[kind];
  const onOff = on ? "on" : "off";
  const address = state?.address ?? "";
  const marks = wayMarks(kind, onOff, address);
  return (
    <>
      <div className="ib-prow" {...marks.row}>
        <span className="ib-tile">{marks.icon}</span>
        <span className="ib-txt">
          <span className="ib-l">
            <span id={id}>{title}</span>
            {on && !working && (
              <span className="ib-chip ib-chip-err">Not working</span>
            )}
          </span>
          <span className="ib-desc" {...marks.address}>
            {working ? `On · ${address}` : (idleWords(state) ?? off)}
            {working && <Certificate fingerprint={lan?.fingerprint ?? null} />}
          </span>
        </span>
        <span className="ib-ctl">
          <Switch
            on={on}
            labelledBy={id}
            disabled={!state || busy}
            onClick={() => {
              onSwitch(!on);
            }}
          />
        </span>
      </div>
      <WayCallouts
        noBonjour={working && lan?.bonjour === false}
        failing={on && !working && hasText(state.error)}
      />
    </>
  );
};

/** The Wi-Fi listener's certificate, shortened, whole in its title. */
const Certificate = ({ fingerprint }: { fingerprint: string | null }) =>
  hasText(fingerprint) && (
    <span data-lan-fingerprint={fingerprint}>
      {" "}
      · certificate{" "}
      <span className="ib-sfp" title={grouped(fingerprint)}>
        {grouped(fingerprint).slice(0, 19)}…
      </span>
    </span>
  );

export interface DevicesSectionProps {
  /** Null: this Inbox does not serve phones (PLANNOTATOR_INBOX_PHONES off), so Devices shows Over your tailnet only. */
  phones: PhonesState | null;
  tailscale: TailscaleSettings | undefined;
  via: "local" | "tailnet";
  tailscaleBusy: boolean;
  onToggleTailscale: (next: boolean, replaceExposed?: boolean) => void;
  /** `#settings/devices/pair`: Pair a phone is open. */
  pairing: boolean;
  onPairing: (open: boolean) => void;
}

/**
 * Devices (design of record `.product/approved/inbox-settings-tabs/`):
 * phones, how a phone reaches this computer (This Wi-Fi, Tailscale), and
 * Over your tailnet for browsers on other devices, the difference written
 * out (owner, decision 2).
 */
export const DevicesSection = ({
  phones,
  tailscale,
  via,
  tailscaleBusy,
  onToggleTailscale,
  pairing,
  onPairing,
}: DevicesSectionProps) => {
  const remote = via === "tailnet";
  const pairButton = useRef<HTMLButtonElement>(null);
  const [justPaired, setJustPaired] = useState(false);
  const wasPairing = useRef(pairing);
  // Leaving the flow puts focus back on the button that opened it.
  useEffect(() => {
    if (wasPairing.current && !pairing) {
      pairButton.current?.focus();
    }
    wasPairing.current = pairing;
  }, [pairing]);
  const devices = phones?.devices ?? [];
  const switchLan = async (next: boolean) => await phones?.switchLan(next);
  const switchTailnet = async (next: boolean) =>
    await phones?.switchTailnet(next);
  const refreshWays = () => {
    phones?.refreshWays();
  };
  return (
    <>
      {phones && (
        <>
          <section
            className="ib-sgroup"
            data-settings-phones=""
            aria-labelledby="ib-g-phones"
          >
            <h2 id="ib-g-phones">Phones</h2>
            <p>
              Read and answer the Inbox from Plannotator on your phone. Each
              phone gets its own key, and Remove takes it back.
            </p>
            {remote && (
              <div className="ib-callout" data-pair-remote="">
                <Icon name="lock" />
                <span>
                  You opened this page over your tailnet. Pair a phone and its
                  switches work only from this computer&apos;s own screen, so a
                  code is never shown to another device.
                </span>
              </div>
            )}
            {pairing && !remote ? (
              <PairFlow
                lan={phones.lan}
                tailnet={phones.tailnet}
                busy={phones.busy}
                error={phones.error}
                onSwitchLan={switchLan}
                onSwitchTailnet={switchTailnet}
                onRefreshWays={refreshWays}
                readDevices={phones.readDevices}
                onClose={(paired) => {
                  phones.clearError();
                  setJustPaired(paired);
                  onPairing(false);
                }}
              />
            ) : (
              <div className="ib-card" aria-label="Paired phones">
                {devices.map((device) => (
                  <div
                    className="ib-prow"
                    key={device.id}
                    data-device={device.id}
                  >
                    <span className="ib-tile">
                      <Icon name="phone" />
                    </span>
                    <span className="ib-txt">
                      <span className="ib-l">{device.name}</span>
                      <span className="ib-desc">
                        {PLATFORM[device.platform] ?? device.platform} · last
                        seen {shortTime(device.last_seen_at)}
                      </span>
                    </span>
                    <span className="ib-ctl">
                      <RemoveLink
                        name={device.name}
                        onRemove={async () => {
                          await phones.remove(device.id);
                        }}
                      />
                    </span>
                  </div>
                ))}
                <div className="ib-prow">
                  <span className="ib-txt">
                    <span className="ib-l">
                      {devices.length > 0
                        ? "Pair another phone"
                        : "No phone paired yet"}
                    </span>
                    {devices.length === 0 && (
                      <span className="ib-desc">
                        Pair one to read and answer from your phone.
                      </span>
                    )}
                    {justPaired && (
                      <output className="ib-desc ib-paired" data-paired="">
                        <Icon name="check" size={13} /> Paired with{" "}
                        {devices[0]?.name ?? "your phone"}.
                      </output>
                    )}
                  </span>
                  <span className="ib-ctl">
                    <button
                      ref={pairButton}
                      type="button"
                      className={`ib-btn${devices.length === 0 ? " ib-pri" : ""}`}
                      disabled={remote}
                      onClick={() => {
                        setJustPaired(false);
                        onPairing(true);
                      }}
                      data-pair-start=""
                    >
                      Pair a phone
                    </button>
                  </span>
                </div>
              </div>
            )}
            {hasText(phones.error) && !pairing && (
              <div className="ib-callout ib-err" role="alert">
                <Icon name="xCircle" />
                <span>{phones.error}</span>
              </div>
            )}
          </section>
          {/* While pairing, step 1 holds the two ways and their switches: one thing in one place. */}
          {!(pairing && !remote) && (
            <section
              className="ib-sgroup"
              data-settings-ways=""
              aria-labelledby="ib-g-ways"
            >
              <h2 id="ib-g-ways">How your phone reaches this computer</h2>
              <p>
                Turn on one or both. The phone uses whichever works where it is.
              </p>
              <div className="ib-card">
                <WayRow
                  way={{ kind: "wifi", state: phones.lan }}
                  busy={phones.busy || remote}
                  onSwitch={(on) => {
                    void phones.switchLan(on);
                  }}
                />
                <WayRow
                  way={{ kind: "tailscale", state: phones.tailnet }}
                  busy={phones.busy || remote}
                  onSwitch={(on) => {
                    void phones.switchTailnet(on);
                  }}
                />
              </div>
            </section>
          )}
        </>
      )}
      {tailscale && (
        <OverYourTailnet
          state={tailscale}
          via={via}
          busy={tailscaleBusy}
          onToggle={onToggleTailscale}
        />
      )}
    </>
  );
};
