import { GuideSectionSkeleton } from "@plannotator/guide-viewer/guide-skeleton";
import { ElapsedTime } from "@plannotator/ui/components/agents-tab";
import type { AgentJobInfo } from "@plannotator/ui/types";
import { ChevronRight } from "lucide-react";
import React, { useMemo, useState } from "react";

import { useJobLogs } from "../../dock/job-logs-context";
import { hasText } from "../../utils/values";
import { LiveLogViewer } from "../live-log-viewer";

const STATUS_LABEL: Record<AgentJobInfo["status"], string> = {
  starting: "Starting",
  running: "Generating",
  done: "Done",
  failed: "Failed",
  killed: "Cancelled",
};

/** Keep only the last ~N lines of a live log tail — the guide's generating
 *  page is a glance, not the full job-detail log view. */
const tailLines = (content: string, maxLines = 200): string => {
  const lines = content.split("\n");
  if (lines.length <= maxLines) {
    return content;
  }
  return lines.slice(lines.length - maxLines).join("\n");
};

interface GuideGeneratingProps {
  job: AgentJobInfo;
  onCancel: () => void;
}

/**
 * Running/starting state for an in-flight guide job. Occupies the same
 * full-width page as the finished guide: the header zone shows status where
 * the guide title will land, and skeleton section cards fill the width below —
 * they're replaced by the real sections when the job completes. The live log
 * is progressive disclosure ("Show activity"), collapsed by default.
 */
export const GuideGenerating: React.FC<GuideGeneratingProps> = ({
  job,
  onCancel,
}) => {
  const { jobLogs } = useJobLogs();
  const [showActivity, setShowActivity] = useState(false);
  const logContent = useMemo(
    () => (showActivity ? tailLines(jobLogs.get(job.id) ?? "") : ""),
    [jobLogs, job.id, showActivity]
  );

  return (
    <div className="w-full px-10 py-8">
      {/* Header zone — replaced by the guide title when generation finishes */}
      <div className="flex items-center gap-2.5">
        <span className="relative flex h-2 w-2 flex-shrink-0">
          <span className="bg-primary absolute inline-flex h-full w-full animate-ping rounded-full opacity-40" />
          <span className="bg-primary relative inline-flex h-2 w-2 rounded-full" />
        </span>
        <h1 className="text-foreground text-[22px] font-semibold tracking-tight">
          {STATUS_LABEL[job.status]} your guide…
        </h1>
      </div>
      <p className="text-muted-foreground mt-1.5 max-w-[72ch] text-[13px] leading-relaxed">
        The agent is reading the changeset and organizing it into sections. The
        guide replaces this page when it&apos;s ready.
      </p>
      <p className="text-muted-foreground/60 mt-2 font-mono text-[11px]">
        {job.label}
        {hasText(job.model) ? ` · ${job.model}` : ""} ·{" "}
        <ElapsedTime startedAt={job.startedAt} />
      </p>

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="border-border/50 text-muted-foreground hover:bg-muted/40 hover:text-foreground rounded-md border px-3 py-1.5 text-xs transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            setShowActivity((v) => !v);
          }}
          aria-expanded={showActivity}
          className="text-muted-foreground/70 hover:text-foreground flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors"
        >
          <ChevronRight
            className={`transition-transform ${showActivity ? "rotate-90" : ""}`}
            size={12}
          />
          {showActivity ? "Hide activity" : "Show activity"}
        </button>
      </div>

      {showActivity && (
        // LiveLogViewer fills a BOUNDED parent (`h-full` inside) — an auto-height
        // wrapper lets it grow with content forever. Fixed height + its own
        // internal scroll (auto-following the tail unless the user scrolls up).
        <div className="mt-3 h-[300px] max-w-[760px]">
          <LiveLogViewer content={logContent} isLive className="h-full" />
        </div>
      )}

      <GuideSectionSkeleton />
    </div>
  );
};
