import type {
  SourceSaveResponse,
  SourceSaveCapability,
} from "@plannotator/shared/source-save";
import type {
  VersionInfo,
  VersionEntry,
} from "@plannotator/ui/hooks/use-plan-diff";
import type { AIProviderOption } from "@plannotator/ui/utils/ai-provider";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const readObject = async (response: Response) => {
  const value: unknown = await response.json();
  if (!isRecord(value)) {
    throw new TypeError("Expected an object response");
  }
  return value;
};

export const isVersionInfo = (value: unknown): value is VersionInfo =>
  isRecord(value) &&
  typeof value.version === "number" &&
  typeof value.totalVersions === "number" &&
  typeof value.project === "string";

export const isVersionEntry = (value: unknown): value is VersionEntry =>
  isRecord(value) &&
  typeof value.version === "number" &&
  typeof value.timestamp === "string";

const isProvider = (value: unknown): value is AIProviderOption =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string";

export const readCapabilities = async (response: Response) => {
  if (!response.ok) {
    return null;
  }
  const data = await readObject(response);
  const { providers, defaultProvider } = data;
  return {
    available: Boolean(data.available),
    providers:
      Array.isArray(providers) && providers.every(isProvider) ? providers : [],
    defaultProvider:
      typeof defaultProvider === "string" ? defaultProvider : null,
  };
};

export const readNoteResults = async (response: Response) => {
  const { results } = await readObject(response);
  const notes: Record<string, { success: boolean; error?: string }> = {};
  if (isRecord(results)) {
    for (const [key, result] of Object.entries(results)) {
      if (isRecord(result)) {
        notes[key] = {
          success: Boolean(result.success),
          ...(typeof result.error === "string" ? { error: result.error } : {}),
        };
      }
    }
  }
  return { results: notes };
};

const isEol = (value: unknown) =>
  value === "lf" || value === "crlf" || value === "mixed" || value === "none";
const hasMetadata = (data: Record<string, unknown>) =>
  typeof data.hash === "string" &&
  typeof data.mtimeMs === "number" &&
  typeof data.size === "number" &&
  isEol(data.eol);

export const isSourceSave = (value: unknown): value is SourceSaveCapability => {
  if (!isRecord(value)) {
    return false;
  }
  if (value.enabled === false) {
    return typeof value.reason === "string";
  }
  return (
    value.enabled === true &&
    value.kind === "local-text-file" &&
    (value.scope === "single-file" || value.scope === "folder-file") &&
    typeof value.path === "string" &&
    typeof value.basename === "string" &&
    (value.language === "markdown" ||
      value.language === "mdx" ||
      value.language === "text") &&
    hasMetadata(value)
  );
};

export const isSaveResponse = (
  data: Record<string, unknown>
): data is SourceSaveResponse => {
  if (data.ok === true) {
    return hasMetadata(data);
  }
  if (data.ok !== false || typeof data.message !== "string") {
    return false;
  }
  if (data.code === "conflict") {
    return (
      typeof data.currentText === "string" &&
      typeof data.currentHash === "string" &&
      typeof data.currentSize === "number" &&
      typeof data.currentMtimeMs === "number" &&
      isEol(data.currentEol)
    );
  }
  return (
    data.code === "not-writable" ||
    data.code === "write-failed" ||
    data.code === "invalid-request"
  );
};

export const readSaveResponse = async (response: Response) => {
  const data = await readObject(response);
  if (!isSaveResponse(data)) {
    throw new TypeError("Invalid save response");
  }
  return data;
};
