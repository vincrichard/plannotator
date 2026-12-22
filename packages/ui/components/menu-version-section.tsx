import type { Origin } from "@plannotator/core/agents";
import React, { useState } from "react";

import type { UpdateInfo } from "../hooks/use-update-check";
import { copyTextToClipboard } from "../utils/clipboard";
import { isWindows } from "../utils/platform";
import { requestUpdateNow } from "../utils/update-notice";

/** The command when the server sent none (an advert always carries one). */
const fallbackCommand = (origin?: Origin | null, isWSL = false): string => {
  if (origin === "pi") {
    return "pi update --extensions";
  }
  return isWindows && !isWSL
    ? "irm https://plannotator.ai/install.ps1 | iex"
    : "curl -fsSL https://plannotator.ai/install.sh | bash";
};

interface MenuVersionSectionProps {
  appVersion: string;
  updateInfo?: UpdateInfo | null | undefined;
  origin?: Origin | null | undefined;
  isWSL: boolean;
  closeMenu: () => void;
}

/**
 * The Options menu's version section: the running version and, when the
 * machine knows of a newer release, "X is available · What's new" with the
 * command for this host (remembered install flags included) and, for the
 * binary the install script manages, Update now.
 */
export const MenuVersionSection: React.FC<MenuVersionSectionProps> = ({
  appVersion,
  updateInfo,
  origin,
  isWSL,
  closeMenu,
}) => {
  const [copied, setCopied] = useState(false);
  const [updating, setUpdating] = useState<string>("idle");
  const hasUpdate = updateInfo?.updateAvailable === true;
  const command = updateInfo?.command ?? fallbackCommand(origin, isWSL);

  const handleCopy = async () => {
    if (await copyTextToClipboard(command)) {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    }
  };

  const handleUpdate = async () => {
    setUpdating("starting");
    const result = await requestUpdateNow();
    setUpdating("error" in result ? result.error : "started");
  };

  const renderUpdatingContent = () => {
    if (updating === "started") {
      return `Updating to ${updateInfo?.latestVersion}…`;
    }
    if (updating === "starting") {
      return "Starting…";
    }
    return "Update now";
  };
  return (
    <div className="space-y-2 px-3 py-2" data-menu-version="">
      <div className="flex items-center justify-between gap-3">
        <a
          href="https://github.com/backnotprop/plannotator"
          target="_blank"
          rel="noopener noreferrer"
          onClick={closeMenu}
          className="text-muted-foreground hover:text-foreground text-[10px] font-semibold tracking-wide transition-colors"
        >
          Plannotator
        </a>
        <span className="text-muted-foreground/70 font-mono text-[10px]">
          v{appVersion}
        </span>
      </div>
      <div className="flex flex-col items-start gap-1 text-[11px]">
        <span className="flex items-center gap-1.5">
          {hasUpdate && (
            <>
              <span className="text-foreground font-medium">
                {updateInfo.latestVersion} is available
              </span>
              <span className="text-muted-foreground/40">·</span>
            </>
          )}
          <a
            href={
              hasUpdate
                ? updateInfo.releaseUrl
                : "https://github.com/backnotprop/plannotator/releases"
            }
            target="_blank"
            rel="noopener noreferrer"
            onClick={closeMenu}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            {hasUpdate ? "What's new" : "Release notes"}
          </a>
        </span>
        {hasUpdate && (
          <>
            <div className="border-border bg-background mt-1 flex w-full items-center gap-1.5 rounded-md border px-2 py-1">
              <code className="text-foreground min-w-0 flex-1 overflow-x-auto font-mono text-[10px] whitespace-nowrap">
                {command}
              </code>
              <button
                type="button"
                onClick={() => {
                  void handleCopy();
                }}
                className="border-border hover:bg-muted shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors"
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            {updateInfo.action === "script" && (
              <button
                type="button"
                onClick={() => {
                  void handleUpdate();
                }}
                disabled={updating === "starting" || updating === "started"}
                className="bg-primary text-primary-foreground mt-1 w-full rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {renderUpdatingContent()}
              </button>
            )}
            {updating !== "idle" &&
              updating !== "starting" &&
              updating !== "started" && (
                <span className="text-destructive text-[10px]">{updating}</span>
              )}
          </>
        )}
      </div>
    </div>
  );
};
