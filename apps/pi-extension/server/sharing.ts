import { loadConfig, resolveSharingEnabled } from "../generated/config.ts";
import { nonEmpty } from "../values.ts";

export interface SharingOptions {
  sharingEnabled?: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
}

/** How this session may share: the caller's options, else the config and environment. */
export const resolveSharing = (
  options: SharingOptions
): {
  sharingEnabled: boolean;
  shareBaseUrl: string | undefined;
  pasteApiUrl: string | undefined;
} => ({
  sharingEnabled: options.sharingEnabled ?? resolveSharingEnabled(loadConfig()),
  shareBaseUrl: nonEmpty(
    options.shareBaseUrl ?? process.env.PLANNOTATOR_SHARE_URL
  ),
  pasteApiUrl: nonEmpty(
    options.pasteApiUrl ?? process.env.PLANNOTATOR_PASTE_URL
  ),
});
