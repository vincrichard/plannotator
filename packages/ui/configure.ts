import { setAlertIconRenderer } from "./components/blocks/alert-block";
import type { AlertIconRenderer } from "./components/blocks/alert-block";
import { setImageSrcResolver } from "./components/image-thumbnail";
import type { ImageSrcResolver } from "./components/image-thumbnail";
import { setDocPreviewFetcher } from "./components/inline-markdown";
import type { DocPreviewFetcher } from "./components/inline-markdown";
import { configStore } from "./config";
import type { ServerSyncFn } from "./config/config-store";
import { setAITransport } from "./hooks/use-ai-chat";
import type { AITransport } from "./hooks/use-ai-chat";
import { setDraftTransport } from "./hooks/use-annotation-draft";
import type { DraftTransport } from "./hooks/use-annotation-draft";
import { setExternalAnnotationTransport } from "./hooks/use-external-annotations";
import type { ExternalAnnotationTransport } from "./hooks/use-external-annotations";
import { setFileTreeBackend } from "./hooks/use-file-browser";
import type { FileTreeBackend } from "./hooks/use-file-browser";
import { setIdentityGenerator } from "./utils/generate-identity";
import type { IdentityGenerator } from "./utils/generate-identity";
import { setIdentityProvider } from "./utils/identity";
import type { IdentityProvider } from "./utils/identity";
import { setMathRendererLoader } from "./utils/math";
import type { MathRendererLoader } from "./utils/math";
import {
  setSkillCatalogTransport,
  setSkillContentTransport,
} from "./utils/skill-catalog";
import type {
  SkillCatalogTransport,
  SkillContentTransport,
} from "./utils/skill-catalog";
import { setStorageBackend } from "./utils/storage";
import type { StorageBackend } from "./utils/storage";
import { setFenceThemeResolver } from "./utils/syntax-theme";
import type { FenceThemeResolver } from "./utils/syntax-theme";
import { setUploadTransport } from "./utils/upload";
import type { UploadTransport } from "./utils/upload";
import { setWebMcpPolicy } from "./webmcp/policy";
import type { WebMcpPolicy } from "./webmcp/policy";

// One-stop type barrel: every seam contract a host implements is importable
// from this module, next to configurePlannotatorUI itself.
export type { AlertIconRenderer } from "./components/blocks/alert-block";
export type { ImageSrcResolver } from "./components/image-thumbnail";
export type {
  DocPreviewFetcher,
  DocPreviewResult,
} from "./components/inline-markdown";
export type { ServerSyncFn } from "./config/config-store";
export type { AITransport } from "./hooks/use-ai-chat";
export type { DraftTransport } from "./hooks/use-annotation-draft";
export type { ExternalAnnotationTransport } from "./hooks/use-external-annotations";
export type { FileTreeBackend } from "./hooks/use-file-browser";
export type { ExternalAnnotationEvent, VaultNode } from "./types";
export type { IdentityGenerator } from "./utils/generate-identity";
export type { IdentityProvider } from "./utils/identity";
export type { MathRenderer, MathRendererLoader } from "./utils/math";
export type {
  SkillCatalogTransport,
  SkillContentTransport,
} from "./utils/skill-catalog";
export type { StorageBackend } from "./utils/storage";
export type { FenceThemeResolver } from "./utils/syntax-theme";
export type { UploadTransport, UploadResult } from "./utils/upload";
export type { WebMcpPolicy } from "./webmcp/policy";

interface ExternalAnnotationBase {
  id: string;
  source?: string;
}

export interface PlannotatorUIConfig {
  imageSrcResolver?: ImageSrcResolver;
  storageBackend?: StorageBackend;
  uploadTransport?: UploadTransport;
  docPreviewFetcher?: DocPreviewFetcher;
  fileTreeBackend?: FileTreeBackend;
  identityProvider?: IdentityProvider;
  draftTransport?: DraftTransport;
  /**
   * Base-constraint transport. If your annotation type extends the base
   * constraint ({ id: string; source?: string }) with extra fields, call
   * setExternalAnnotationTransport<YourType>() directly for full type safety —
   * this front-door field intentionally pins the base constraint for ergonomics.
   */
  externalAnnotationTransport?: ExternalAnnotationTransport<ExternalAnnotationBase>;
  aiTransport?: AITransport;
  /** Skill-reference catalog request. Default: `GET /api/skills` on the page origin. */
  skillCatalogTransport?: SkillCatalogTransport;
  /** Human-only skill contents request for feedback injection. Default: `GET /api/skills/content?name=` on the page origin. */
  skillContentTransport?: SkillContentTransport;
  serverSync?: ServerSyncFn;
  /**
   * WebMCP provider policy: `{ enabled, namePrefix }`. Default: enabled
   * whenever the browser exposes `document.modelContext`, with the
   * `plannotator.` prefix. There is no confirmation seam because the catalog
   * exposes nothing consequential: no tool decides, submits or closes.
   */
  webmcp?: WebMcpPolicy;
  /**
   * How the math renderer is loaded when no renderer is registered before the
   * first math node renders. Default: `import('katex')` (JS only; the
   * stylesheet stays the host's job). A host that wants KaTeX and its CSS on
   * one lazy chunk passes a loader that imports both. Hosts that want math
   * typeset on the first commit instead import `@plannotator/ui/utils/math-eager`.
   */
  mathRendererLoader?: MathRendererLoader;
  /**
   * Synchronous generator for the default "tater" display name, used only when
   * no `identityProvider` is installed. Default: a small built-in pool of the
   * same `adjective-noun-tater` shape. Plannotator registers the full
   * dictionary by importing `@plannotator/ui/utils/identity-tater`.
   */
  identityGenerator?: IdentityGenerator;
  /**
   * Resolve a GitHub alert title line's `<!-- icon: name -->` to a React node.
   * Default: null for every name, so alerts keep the type's own icon exactly as
   * today; the package bundles no icon set. A host with one registers a renderer.
   */
  alertIconRenderer?: AlertIconRenderer;
  /**
   * Pick the Shiki theme code fences render in, per (palette id, resolved
   * mode). Return `undefined` to keep the default resolution (the palette's
   * `SHIKI_THEME_MAP` entry, else `pierre-dark` / `pierre-light`). Applies to
   * every fence-style surface (Viewer fences, the code-file hover preview, the
   * plan diff view, code review suggestion snippets); the code-review diff
   * pane keeps its own pair. An unknown theme name renders plain text.
   */
  fenceTheme?: FenceThemeResolver;
  /** Re-hydrate settings from the installed (SYNCHRONOUS) storageBackend after install. */
  loadSettingsFromBackend?: boolean;
}

export const configurePlannotatorUI = (config: PlannotatorUIConfig): void => {
  if (config.imageSrcResolver) {
    setImageSrcResolver(config.imageSrcResolver);
  }
  if (config.storageBackend) {
    setStorageBackend(config.storageBackend);
  }
  if (config.uploadTransport) {
    setUploadTransport(config.uploadTransport);
  }
  if (config.docPreviewFetcher) {
    setDocPreviewFetcher(config.docPreviewFetcher);
  }
  if (config.fileTreeBackend) {
    setFileTreeBackend(config.fileTreeBackend);
  }
  if (config.identityProvider) {
    setIdentityProvider(config.identityProvider);
  }
  if (config.draftTransport) {
    setDraftTransport(config.draftTransport);
  }
  if (config.externalAnnotationTransport) {
    setExternalAnnotationTransport(config.externalAnnotationTransport);
  }
  if (config.aiTransport) {
    setAITransport(config.aiTransport);
  }
  if (config.skillCatalogTransport) {
    setSkillCatalogTransport(config.skillCatalogTransport);
  }
  if (config.skillContentTransport) {
    setSkillContentTransport(config.skillContentTransport);
  }
  if (config.serverSync) {
    configStore.setServerSync(config.serverSync);
  }
  if (config.webmcp) {
    setWebMcpPolicy(config.webmcp);
  }
  if (config.mathRendererLoader) {
    setMathRendererLoader(config.mathRendererLoader);
  }
  if (config.identityGenerator) {
    setIdentityGenerator(config.identityGenerator);
  }
  if (config.alertIconRenderer) {
    setAlertIconRenderer(config.alertIconRenderer);
  }
  if (config.fenceTheme) {
    setFenceThemeResolver(config.fenceTheme);
  }
  // Re-hydrate AFTER storageBackend is installed (load-bearing order — gated last).
  if (config.loadSettingsFromBackend === true) {
    configStore.loadFromBackend();
  }
};
