/** The Decisions page's project and its decisions. */

import type { InboxDecision } from "@plannotator/core/inbox-types";
import { useCallback, useMemo, useState } from "react";

import { inboxApi } from "../api";
import type { DecisionsModel, ListModel } from "../api";
import { useOnChange } from "../lifecycle";
import { errorWords, hasText, sorted } from "../values";
import { writeRoute } from "./route";
import type { Route } from "./route";

/** The Decisions page's project: the route's, else the one with the newest activity. */
const projectOf = (route: Route, model: ListModel | null): string | null => {
  if (route.page !== "decisions") {
    return null;
  }
  if (hasText(route.project)) {
    return route.project;
  }
  const [newest] = sorted(
    (model?.sections ?? []).flatMap((s) => s.threads),
    (a, b) => b.last_at.localeCompare(a.last_at)
  );
  return newest?.project.id ?? model?.projects.at(0)?.id ?? null;
};

export const useDecisions = (route: Route, latest: ListModel | null) => {
  const [model, setModel] = useState<DecisionsModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async (projectId: string | null) => {
    if (!hasText(projectId)) {
      return;
    }
    try {
      setModel(await inboxApi.decisions(projectId));
      setError(null);
    } catch (error_) {
      setError(errorWords(error_));
    }
  }, []);
  const project = projectOf(route, latest);
  useOnChange(project, (projectId) => {
    void refresh(projectId);
  });
  // The Decisions switch's counts: every project's, from the last Decisions read of any project,
  // so they stay on screen while another project's decisions load.
  const counts = useMemo(() => {
    const list = model?.project_counts;
    return list ? new Map(list.map((c) => [c.project_id, c])) : null;
  }, [model]);
  return {
    model,
    error,
    project,
    refresh,
    counts,
    retire: async (decision: InboxDecision) => {
      await inboxApi.retireDecision(decision.id, decision.version);
      await refresh(decision.project_id);
    },
    replace: async (decision: InboxDecision, text: string, reason: string) => {
      const result = await inboxApi.replaceDecision(decision.id, {
        version: decision.version,
        text,
        reason,
      });
      await refresh(decision.project_id);
      writeRoute({
        page: "decisions",
        project: decision.project_id,
        thread: null,
        decision: result.decision.id,
      });
    },
  };
};

export type DecisionsState = ReturnType<typeof useDecisions>;
