/**
 * Inline approve/deny card for AI tool permission requests.
 *
 * When the Claude provider's session wants to use a tool (e.g. Read a file),
 * it emits a permission_request event. The AI sidebar renders one of these
 * cards for each pending request. The user's decision is sent back via
 * respondToPermission → /api/ai/permission → session.respondToPermission.
 */
import React, { useState } from "react";

import { textOr, hasText } from "../utils/values";

interface PermissionCardProps {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  displayName?: string;
  description?: string;
  onRespond: (requestId: string, allow: boolean) => void;
}

const TOOL_ICONS: Record<string, string> = {
  Bash: "$ ",
  Read: "",
  Write: "",
  Edit: "",
  Glob: "",
  Grep: "",
  WebSearch: "",
  WebFetch: "",
};

const formatToolInput = (
  toolName: string,
  input: Record<string, unknown>
): string => {
  if (toolName === "Bash" && typeof input.command === "string") {
    return input.command;
  }
  if (
    (toolName === "Read" || toolName === "Write" || toolName === "Edit") &&
    typeof input.file_path === "string"
  ) {
    return input.file_path;
  }
  if (toolName === "Glob" && typeof input.pattern === "string") {
    return input.pattern;
  }
  if (toolName === "Grep" && typeof input.pattern === "string") {
    return input.pattern;
  }
  return JSON.stringify(input).slice(0, 100);
};

export const PermissionCard: React.FC<PermissionCardProps> = ({
  requestId,
  toolName,
  toolInput,
  title,
  displayName,
  description,
  onRespond,
}) => {
  const [decided, setDecided] = useState<"allow" | "deny" | null>(null);
  const [loading, setLoading] = useState(false);

  const handleDecision = (allow: boolean) => {
    setLoading(true);
    setDecided(allow ? "allow" : "deny");
    onRespond(requestId, allow);
  };

  const label =
    textOr(title, textOr(displayName, "")) ||
    `${toolName}: ${formatToolInput(toolName, toolInput)}`;
  const prefix = TOOL_ICONS[toolName] ?? "";

  return (
    <div className="border-warning/30 bg-warning/5 rounded-lg border p-2.5">
      <div className="flex items-start gap-2">
        <div className="bg-warning/10 mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded">
          <svg
            className="text-warning h-3 w-3"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-warning mb-1 text-[10px] font-medium tracking-wider uppercase">
            Permission Request
          </p>
          <p className="text-foreground/80 font-mono text-xs break-all">
            {prefix}
            {label}
          </p>
          {hasText(description) && (
            <p className="text-muted-foreground mt-0.5 text-[10px]">
              {description}
            </p>
          )}
        </div>
      </div>

      {decided ? (
        <div
          className={`mt-2 flex items-center gap-1 text-[10px] font-medium ${decided === "allow" ? "text-success" : "text-destructive"}`}
        >
          {decided === "allow" ? (
            <>
              <svg
                className="h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M5 13l4 4L19 7"
                />
              </svg>
              Allowed
            </>
          ) : (
            <>
              <svg
                className="h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
              Denied
            </>
          )}
        </div>
      ) : (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={() => {
              handleDecision(true);
            }}
            disabled={loading}
            className="review-toolbar-btn primary flex-1 text-[10px] disabled:opacity-50"
          >
            Allow
          </button>
          <button
            type="button"
            onClick={() => {
              handleDecision(false);
            }}
            disabled={loading}
            className="review-toolbar-btn flex-1 text-[10px]"
          >
            Deny
          </button>
        </div>
      )}
    </div>
  );
};
