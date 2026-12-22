/**
 * VersionBrowser — Version list for plan diff
 *
 * Shows all versions of the current plan and allows selecting
 * which version to diff against.
 */

import React, { useEffect } from "react";

import type { VersionInfo, VersionEntry } from "../../hooks/use-plan-diff";

interface VersionBrowserProps {
  versionInfo: VersionInfo | null;
  versions: VersionEntry[];
  selectedBaseVersion: number | null;
  onSelectBaseVersion: (version: number) => void;
  isPlanDiffActive: boolean;
  hasPreviousVersion: boolean;
  onActivatePlanDiff: () => void;
  isLoading: boolean;
  isSelectingVersion: boolean;
  fetchingVersion: number | null;
  onFetchVersions: () => void;
}

const relativeTime = (timestamp: string): string => {
  if (!timestamp) {
    return "";
  }
  const now = Date.now();
  const then = new Date(timestamp).getTime();
  const diff = now - then;

  if (diff < 60_000) {
    return "just now";
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)}m ago`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)}h ago`;
  }
  if (diff < 604_800_000) {
    return `${Math.floor(diff / 86_400_000)}d ago`;
  }
  return new Date(timestamp).toLocaleDateString();
};

export const VersionBrowser: React.FC<VersionBrowserProps> = ({
  versionInfo,
  versions,
  selectedBaseVersion,
  onSelectBaseVersion,
  isPlanDiffActive,
  hasPreviousVersion,
  onActivatePlanDiff,
  isLoading,

  fetchingVersion,
  onFetchVersions,
}) => {
  // Fetch version list once versionInfo is available
  useEffect(() => {
    if (versionInfo && versions.length === 0) {
      onFetchVersions();
    }
  }, [versionInfo, versions.length, onFetchVersions]);

  if (!versionInfo) {
    return (
      <div className="text-muted-foreground p-4 text-center text-xs">
        No version history available.
      </div>
    );
  }

  const currentVersion = versionInfo.version;
  const { totalVersions } = versionInfo;

  return (
    <div className="p-3">
      {/* Current version info */}
      <div className="mb-3">
        <div className="text-muted-foreground mb-1 text-[10px] font-medium tracking-wider uppercase">
          Current Plan
        </div>
        <div className="text-foreground text-xs">
          Version {currentVersion} of {totalVersions}
        </div>
      </div>

      {/* Show Diff button if not active */}
      {hasPreviousVersion && !isPlanDiffActive && (
        <button
          type="button"
          onClick={onActivatePlanDiff}
          className="bg-primary/10 text-primary hover:bg-primary/20 border-primary/20 mb-3 w-full rounded-md border px-3 py-1.5 text-xs font-medium transition-colors"
        >
          Show Changes
        </button>
      )}

      {/* Version list */}
      {totalVersions > 1 && (
        <div className="mb-3">
          <div className="text-muted-foreground mb-2 text-[10px] font-medium tracking-wider uppercase">
            Compare Against
          </div>

          {isLoading ? (
            <div className="text-muted-foreground py-2 text-center text-xs">
              Loading...
            </div>
          ) : (
            <div className="space-y-0.5">
              {versions
                .filter((v) => v.version !== currentVersion)
                .toReversed()
                .map((v) => {
                  const isSelected = selectedBaseVersion === v.version;
                  return (
                    <button
                      aria-label={`Compare with version ${v.version}`}
                      type="button"
                      key={v.version}
                      onClick={() => {
                        onSelectBaseVersion(v.version);
                      }}
                      className={`w-full rounded px-2 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? "bg-primary/10 text-primary border-primary/30 border"
                          : "text-foreground hover:bg-muted/50 border border-transparent"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium">
                          v{v.version}
                          {v.version === currentVersion - 1 && (
                            <span className="text-muted-foreground ml-1 font-normal">
                              (previous)
                            </span>
                          )}
                        </span>
                        <span className="text-muted-foreground text-[10px]">
                          {fetchingVersion === v.version
                            ? "Loading..."
                            : relativeTime(v.timestamp)}
                        </span>
                      </div>
                    </button>
                  );
                })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
