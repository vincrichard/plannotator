import type { SourceSaveCapability } from "@plannotator/shared/source-save";

import { readObject, isSourceSave, isVersionInfo } from "./api-responses";

type EnabledSourceSaveCapability = Extract<
  SourceSaveCapability,
  { enabled: true }
>;

export type SourceSaveProbeResult =
  | { status: "ok"; sourceSave: EnabledSourceSaveCapability }
  | { status: "missing" }
  | { status: "unavailable" };

export interface HtmlVersionDiffFields {
  /** The previous-version page rendered with inline ins/del highlights. */
  diffHtml?: string;
  previousPlan?: string | null;
  versionInfo?: { version: number; totalVersions: number; project: string };
}

interface SourceDocumentResponse extends HtmlVersionDiffFields {
  markdown?: string;
  rawHtml?: string;
  filepath?: string;
  sourceSave?: SourceSaveCapability;
  renderAs?: "markdown" | "html";
}

const isSourceDocument = (
  data: Record<string, unknown>
): data is Record<string, unknown> & SourceDocumentResponse =>
  ["markdown", "rawHtml", "filepath", "diffHtml", "previousPlan"].every(
    (key) =>
      data[key] === undefined ||
      data[key] === null ||
      typeof data[key] === "string"
  ) &&
  (data.sourceSave === undefined || isSourceSave(data.sourceSave)) &&
  (data.versionInfo === undefined || isVersionInfo(data.versionInfo)) &&
  (data.renderAs === undefined || typeof data.renderAs === "string");
type SourceDocumentFetchResult =
  | { status: "ok"; data: SourceDocumentResponse }
  | { status: "missing" }
  | { status: "unavailable" };

export interface SourceDocumentSnapshot {
  markdown: string;
  sourceSave: EnabledSourceSaveCapability;
}

export type SourceDocumentSnapshotResult =
  | { status: "ok"; snapshot: SourceDocumentSnapshot }
  | { status: "missing" }
  | { status: "unavailable" };

/**
 * A rendered-HTML document read from /api/doc. The version-diff fields are
 * present only when the server served the session's ROOT document (it
 * recomputes them against the bytes just read); linked docs carry none.
 */
export interface HtmlDocumentSnapshot extends HtmlVersionDiffFields {
  rawHtml: string;
  filepath: string;
}

export type HtmlDocumentSnapshotResult =
  | { status: "ok"; snapshot: HtmlDocumentSnapshot }
  | { status: "missing" }
  | { status: "unavailable" };

const fetchSourceDocument = async (
  path: string
): Promise<SourceDocumentFetchResult> => {
  try {
    const res = await fetch(`/api/doc?path=${encodeURIComponent(path)}`);
    if (res.status === 404) {
      return { status: "missing" };
    }
    if (!res.ok) {
      return { status: "unavailable" };
    }
    const data = await readObject(res);
    if (!isSourceDocument(data)) {
      return { status: "unavailable" };
    }
    return { status: "ok", data };
  } catch {
    return { status: "unavailable" };
  }
};

export const probeSourceSave = async (
  path: string
): Promise<SourceSaveProbeResult> => {
  const result = await fetchSourceDocument(path);
  if (result.status !== "ok") {
    return { status: result.status };
  }

  const { sourceSave } = result.data;
  if (sourceSave?.enabled === true) {
    return { status: "ok", sourceSave };
  }
  if (sourceSave?.enabled === false && sourceSave.reason === "missing-file") {
    return { status: "missing" };
  }
  return { status: "unavailable" };
};

export const fetchSourceDocumentSnapshot = async (
  path: string
): Promise<SourceDocumentSnapshotResult> => {
  const result = await fetchSourceDocument(path);
  if (result.status !== "ok") {
    return { status: result.status };
  }

  const { markdown, renderAs, sourceSave } = result.data;
  if (sourceSave?.enabled === false && sourceSave.reason === "missing-file") {
    return { status: "missing" };
  }
  if (
    renderAs === "html" ||
    typeof markdown !== "string" ||
    sourceSave?.enabled !== true
  ) {
    return { status: "unavailable" };
  }
  return { status: "ok", snapshot: { markdown, sourceSave } };
};

export const fetchHtmlDocumentSnapshot = async (
  path: string
): Promise<HtmlDocumentSnapshotResult> => {
  const result = await fetchSourceDocument(path);
  if (result.status !== "ok") {
    return { status: result.status };
  }

  const { filepath, rawHtml, renderAs, diffHtml, previousPlan, versionInfo } =
    result.data;
  if (
    renderAs !== "html" ||
    typeof rawHtml !== "string" ||
    typeof filepath !== "string"
  ) {
    return { status: "unavailable" };
  }
  return {
    status: "ok",
    snapshot: {
      rawHtml,
      filepath,
      ...(typeof diffHtml === "string" ? { diffHtml } : {}),
      ...(previousPlan === undefined ? {} : { previousPlan }),
      ...(versionInfo ? { versionInfo } : {}),
    },
  };
};
