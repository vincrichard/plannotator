import type {
  CallFlowInstallStatus,
  CallFlowResponse,
} from "@plannotator/shared/call-flow-types";
import type {
  CodeNavResponse,
  CodeNavHoverResponse,
} from "@plannotator/shared/code-nav";
import type { SemanticDiffResponse } from "@plannotator/shared/semantic-diff-types";
import type { CommitHistoryPage } from "@plannotator/shared/types";

import type { ReviewDiscussionsSnapshot } from "../../core/review-discussions";
import type { PRSwitchResponse } from "../hooks/use-pr-stack";
import type { ReviewSnapshotResponse } from "../hooks/use-review-snapshot";
import { isRecord } from "./values";

export const readObject = async (response: Response) => {
  const data: unknown = await response.json();
  if (!isRecord(data)) {
    throw new TypeError("Expected a JSON object");
  }
  return data;
};

export const readResponse = async <T>(
  response: Response,
  valid: (data: Record<string, unknown>) => data is Record<string, unknown> & T
): Promise<T> => {
  const data = await readObject(response);
  if (!valid(data)) {
    throw new TypeError("Unexpected review response");
  }
  return data;
};

type Payload = Record<string, unknown>;
export const isCallFlow = (data: Payload): data is Payload & CallFlowResponse =>
  data.status === "ok"
    ? Array.isArray(data.trees) && typeof data.raw === "string"
    : typeof data.message === "string" && typeof data.status === "string";
export const isInstallStatus = (
  data: Payload
): data is Payload & CallFlowInstallStatus => {
  switch (data.state) {
    case "idle": {
      return true;
    }
    case "running": {
      return typeof data.stage === "string" && Array.isArray(data.languageIds);
    }
    case "done": {
      return Array.isArray(data.languageIds);
    }
    case "error": {
      return typeof data.error === "string";
    }
    default: {
      return false;
    }
  }
};
export const isSemantic = (
  data: Payload
): data is Payload & SemanticDiffResponse =>
  data.status === "ok"
    ? Array.isArray(data.changes) && isRecord(data.summary)
    : (data.status === "error" || data.status === "unavailable") &&
      typeof data.message === "string";
export const isNavigation = (
  data: Payload
): data is Payload & CodeNavResponse =>
  Array.isArray(data.definitions) && Array.isArray(data.references);
export const isHover = (
  data: Payload
): data is Payload & CodeNavHoverResponse =>
  typeof data.symbol === "string" && Array.isArray(data.references);
export const isContents = (
  data: Payload
): data is Payload & { oldContent: string | null; newContent: string | null } =>
  (data.oldContent === null || typeof data.oldContent === "string") &&
  (data.newContent === null || typeof data.newContent === "string");
export const isDiscussionSnapshot = (
  data: Payload
): data is Payload & ReviewDiscussionsSnapshot =>
  typeof data.available === "boolean" && Array.isArray(data.threads);
export const isCommits = (
  data: Payload
): data is Payload & CommitHistoryPage & { error?: string } =>
  Array.isArray(data.commits) && typeof data.hasMore === "boolean";
export const readCommits = async (response: Response) => {
  const data = await readObject(response);
  if (!isCommits(data)) {
    throw new Error(
      typeof data.error === "string" ? data.error : "Failed to load commits"
    );
  }
  return data;
};
export const isFreshness = (
  data: Payload
): data is Payload & {
  fresh: boolean;
  fingerprint?: string;
  agentCwd?: string | null;
  baseBehindRemote?: boolean;
} =>
  typeof data.fresh === "boolean" &&
  (data.fingerprint === undefined || typeof data.fingerprint === "string") &&
  (data.agentCwd === null ||
    data.agentCwd === undefined ||
    typeof data.agentCwd === "string");
export const isPRSwitch = (data: Payload): data is Payload & PRSwitchResponse =>
  typeof data.rawPatch === "string" && typeof data.gitRef === "string";
export const readPRSwitch = async (response: Response, fallback: string) => {
  const data = await readObject(response);
  if (!response.ok || !isPRSwitch(data)) {
    throw new Error(typeof data.error === "string" ? data.error : fallback);
  }
  return data;
};
export const isAdverts = (
  data: Payload
): data is Payload &
  Pick<ReviewSnapshotResponse, "semanticDiff" | "callFlow"> & {
    superseded?: boolean;
  } =>
  (data.semanticDiff === undefined ||
    (isRecord(data.semanticDiff) &&
      typeof data.semanticDiff.available === "boolean")) &&
  (data.callFlow === undefined ||
    (isRecord(data.callFlow) && typeof data.callFlow.available === "boolean"));
const isProvider = (
  item: unknown
): item is {
  id: string;
  name: string;
  capabilities: Record<string, boolean>;
} =>
  isRecord(item) &&
  typeof item.id === "string" &&
  typeof item.name === "string" &&
  isRecord(item.capabilities);
export const readProviders = async (response: Response) => {
  if (!response.ok) {
    return null;
  }
  const data = await readObject(response);
  return {
    available: data.available === true,
    providers:
      Array.isArray(data.providers) && data.providers.every(isProvider)
        ? data.providers
        : [],
    defaultProvider:
      typeof data.defaultProvider === "string" ? data.defaultProvider : null,
  };
};

export const isDiffSwitch = (
  data: Payload
): data is Payload &
  ReviewSnapshotResponse & {
    diffType: string;
    base?: string;
    gitContext?: import("@plannotator/shared/types").GitContext;
    diffOptions?: import("@plannotator/shared/types").DiffOption[];
    error?: string;
    superseded?: boolean;
  } =>
  typeof data.diffType === "string" &&
  typeof data.rawPatch === "string" &&
  (data.gitContext === undefined || isRecord(data.gitContext));

export const readFileContent = async (response: Response) => {
  const data = await readObject(response);
  return {
    oldContent: typeof data.oldContent === "string" ? data.oldContent : null,
    newContent: typeof data.newContent === "string" ? data.newContent : null,
  };
};
