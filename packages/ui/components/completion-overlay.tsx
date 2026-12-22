import { useAutoClose } from "../hooks/use-auto-close";
import { nonEmpty } from "../utils/values";

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const CheckIcon = () => (
  <svg
    className="h-8 w-8"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2.5}
  >
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

const ChatBubbleIcon = () => (
  <svg
    className="h-8 w-8"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2.5}
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
    />
  </svg>
);

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface CompletionOverlayProps {
  /** `done`: the session finished with nothing sent (an annotate Done with
   *  no feedback). Neutral styling. `done` and `exited` (Close) send nothing,
   *  so neither shows the "response has been sent" line. */
  submitted:
    | "approved"
    | "denied"
    | "feedback"
    | "done"
    | "exited"
    | null
    | false;
  title: string;
  subtitle: string;
  agentLabel: string;
  /**
   * Optional destinations shown under the subtitle as ordinary links (opened
   * in a new tab by a real click, so no popup blocker applies) — e.g. the PR
   * a platform review was just posted to. Omitted or empty renders nothing.
   */
  links?: readonly { href: string; label: string }[];
}

export const CompletionOverlay = ({
  submitted,
  title,
  subtitle,
  agentLabel,
  links,
}: CompletionOverlayProps) => {
  const { state, enableAndStart } = useAutoClose(Boolean(submitted));

  if (!(nonEmpty(submitted) !== undefined)) {
    return null;
  }

  const isApproved = submitted === "approved";
  const isDone = submitted === "done";
  const sentNothing = isDone || submitted === "exited";

  const renderStateContent = () => {
    if (state.phase === "counting") {
      return (
        <>
          <p className="text-muted-foreground text-sm">
            This tab will close in{" "}
            <span className="text-foreground font-medium">
              {state.remaining}
            </span>{" "}
            second
            {state.remaining === 1 ? "" : "s"}...
          </p>
          <p className="text-muted-foreground/60 text-xs">
            You can change this in Settings.
          </p>
        </>
      );
    }
    if (state.phase === "closeFailed") {
      return (
        <>
          <p className="text-muted-foreground text-sm">
            Could not close this tab automatically. Please close it manually.
          </p>
          <p className="text-muted-foreground/60 text-xs">
            Auto-close works when the tab is opened by {agentLabel}.
          </p>
        </>
      );
    }
    const getStatePhaseContent = () => {
      if (state.phase === "prompt") {
        return (
          <>
            <label className="group flex cursor-pointer items-center justify-center gap-2">
              <input
                type="checkbox"
                checked={false}
                onChange={enableAndStart}
                className="accent-primary"
              />
              <span className="text-muted-foreground group-hover:text-foreground text-xs transition-colors">
                Auto-close this tab after 3 seconds
              </span>
            </label>
            <p className="text-muted-foreground/60 text-xs">
              You can change the delay in Settings.
            </p>
          </>
        );
      }
      if (sentNothing) {
        return null;
      }
      return (
        <p className="text-muted-foreground/60 text-xs">
          Your response has been sent.
        </p>
      );
    };
    return (
      <>
        <p className="text-muted-foreground text-sm">
          You can close this tab and return to{" "}
          <span className="text-foreground font-medium">{agentLabel}</span>.
        </p>
        {getStatePhaseContent()}
      </>
    );
  };
  const getIsApprovedClassName = () => {
    if (isApproved) {
      return "bg-success/20 text-success";
    }
    if (isDone) {
      return "bg-muted text-muted-foreground";
    }
    return "bg-accent/20 text-accent";
  };
  return (
    <div
      className="bg-background fixed inset-0 z-[100] flex items-center justify-center"
      data-completion-state={submitted}
    >
      <div className="max-w-md space-y-6 px-8 text-center">
        <div
          className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${getIsApprovedClassName()}`}
        >
          {isApproved || isDone ? <CheckIcon /> : <ChatBubbleIcon />}
        </div>

        <div className="space-y-2">
          <h2 className="text-foreground text-xl font-semibold">{title}</h2>
          <p className="text-muted-foreground">{subtitle}</p>
          {links && links.length > 0 && (
            <div className="flex flex-col items-center gap-1 pt-1">
              {links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-completion-link
                  className="text-primary text-sm font-medium break-all underline-offset-4 hover:underline"
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}
        </div>

        <div className="border-border space-y-2 border-t pt-4">
          {renderStateContent()}
        </div>
      </div>
    </div>
  );
};
