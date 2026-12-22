import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";

import * as ImageThumbnail from "./components/image-thumbnail";
import type { ImageSrcResolver } from "./components/image-thumbnail";
import * as InlineMarkdown from "./components/inline-markdown";
import type { DocPreviewFetcher } from "./components/inline-markdown";
import { configStore } from "./config";
import * as useAIChat from "./hooks/use-ai-chat";
import type { AITransport } from "./hooks/use-ai-chat";
import * as useAnnotationDraft from "./hooks/use-annotation-draft";
import type { DraftTransport } from "./hooks/use-annotation-draft";
import * as useExternalAnnotations from "./hooks/use-external-annotations";
import type { ExternalAnnotationTransport } from "./hooks/use-external-annotations";
import * as useFileBrowser from "./hooks/use-file-browser";
import type { FileTreeBackend } from "./hooks/use-file-browser";
import * as identity from "./utils/identity";
import type { IdentityProvider } from "./utils/identity";
import * as storage from "./utils/storage";
import type { StorageBackend } from "./utils/storage";
import * as upload from "./utils/upload";
import type { UploadTransport } from "./utils/upload";
import * as webmcpPolicy from "./webmcp/policy";

// Capture the REAL exports at module-evaluation time (top-level, before any
// mock.module() is installed). These are used to restore the module registry
// in afterAll so that any sibling test files run in the same Bun worker see
// the real exports when THEY evaluate after this file finishes.
const realSetImageSrcResolver = ImageThumbnail.setImageSrcResolver;
const realResetImageSrcResolver = ImageThumbnail.resetImageSrcResolver;
const realSetDocPreviewFetcher = InlineMarkdown.setDocPreviewFetcher;
const realResetDocPreviewFetcher = InlineMarkdown.resetDocPreviewFetcher;
const realSetStorageBackend = storage.setStorageBackend;
const realResetStorageBackend = storage.resetStorageBackend;
const realSetUploadTransport = upload.setUploadTransport;
const realResetUploadTransport = upload.resetUploadTransport;
const realSetIdentityProvider = identity.setIdentityProvider;
const realResetIdentityProvider = identity.resetIdentityProvider;
const realSetFileTreeBackend = useFileBrowser.setFileTreeBackend;
const realResetFileTreeBackend = useFileBrowser.resetFileTreeBackend;
const realSetDraftTransport = useAnnotationDraft.setDraftTransport;
const realResetDraftTransport = useAnnotationDraft.resetDraftTransport;
const realSetExternalAnnotationTransport =
  useExternalAnnotations.setExternalAnnotationTransport;
const realResetExternalAnnotationTransport =
  useExternalAnnotations.resetExternalAnnotationTransport;
const realSetAITransport = useAIChat.setAITransport;
const realResetAITransport = useAIChat.resetAITransport;
const realSetWebMcpPolicy = webmcpPolicy.setWebMcpPolicy;
const realResetWebMcpPolicy = webmcpPolicy.resetWebMcpPolicy;
const realGetWebMcpPolicy = webmcpPolicy.getWebMcpPolicy;

// Spy mocks — will be installed into the module registry in beforeAll.
const setImageSrcResolver = mock((_: ImageSrcResolver) => {});
const setDocPreviewFetcher = mock((_: DocPreviewFetcher) => {});
const setStorageBackend = mock((_: StorageBackend) => {});
const setUploadTransport = mock((_: UploadTransport) => {});
const setIdentityProvider = mock((_: IdentityProvider) => {});
const setFileTreeBackend = mock((_: FileTreeBackend) => {});
const setDraftTransport = mock((_: DraftTransport) => {});
const setExternalAnnotationTransport = mock(
  (_: ExternalAnnotationTransport<{ id: string; source?: string }>) => {}
);
const setAITransport = mock((_: AITransport) => {});
const setWebMcpPolicy = mock((_: webmcpPolicy.WebMcpPolicy) => {});

// configStore is shared with sibling suites — spy on the real instance methods
// instead of replacing the ./config module.
const setServerSync = spyOn(configStore, "setServerSync");
const loadFromBackend = spyOn(
  configStore,
  "loadFromBackend"
).mockImplementation(() => {});

// Shape-correct fakes (only need to satisfy the front door's optional fields).
const imageSrcResolver: ImageSrcResolver = (path) => path;
const docPreviewFetcher: DocPreviewFetcher = async () =>
  await Promise.resolve(null);
const storageBackend: StorageBackend = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const uploadTransport: UploadTransport = {
  upload: async () => await Promise.resolve({ path: "/tmp/x.png" }),
};
const identityProvider: IdentityProvider = {
  getIdentity: () => "tater",
  isCurrentUser: () => false,
};
const fileTreeBackend: FileTreeBackend = {
  loadTree: async () => await Promise.resolve(new Response("{}")),
  loadVaultTree: async () => await Promise.resolve(new Response("{}")),
  watchTrees: () => {},
};
const draftTransport: DraftTransport = {
  load: async () => await Promise.resolve({ data: null, generation: null }),
  save: async () => {},
  remove: async () => {},
};
const externalAnnotationTransport: ExternalAnnotationTransport<{
  id: string;
  source?: string;
}> = {
  subscribe: () => () => {},
  getSnapshot: async () => await Promise.resolve(null),
  add: async () => {},
  remove: async () => {},
  update: async () => {},
  clear: async () => {},
};
const aiTransport: AITransport = {
  session: async () => await Promise.resolve(new Response()),
  query: async () => await Promise.resolve(new Response()),
  abort: async () => {},
  permission: () => {},
};
const serverSync = (_payload: Record<string, unknown>) => {};

describe("configurePlannotatorUI routing", () => {
  // Install mock.module() replacements HERE (in beforeAll, not at top-level)
  // so that sibling seam test files' top-level captures (which happen at module
  // evaluation time, BEFORE this beforeAll runs) see the real exports.
  //
  // Bun runs test files sequentially: file A's top-level → file A's tests
  // (including beforeAll/afterAll) → file B's top-level → file B's tests.
  // Because configure.test.ts runs before the seam test files (alphabetical),
  // the seam files evaluate AFTER this file's afterAll — so they see whatever
  // state this afterAll leaves the module registry in. We MUST restore with
  // captured real functions (not `{ ...storage }`) because spreading the live
  // namespace after mock.module() returns the mocked version.
  beforeAll(() => {
    void mock.module("./components/image-thumbnail", () => ({
      ...ImageThumbnail,
      setImageSrcResolver,
      resetImageSrcResolver: realResetImageSrcResolver,
    }));
    void mock.module("./components/inline-markdown", () => ({
      ...InlineMarkdown,
      setDocPreviewFetcher,
      resetDocPreviewFetcher: realResetDocPreviewFetcher,
    }));
    void mock.module("./utils/storage", () => ({
      ...storage,
      setStorageBackend,
      resetStorageBackend: realResetStorageBackend,
    }));
    void mock.module("./utils/upload", () => ({
      ...upload,
      setUploadTransport,
      resetUploadTransport: realResetUploadTransport,
    }));
    void mock.module("./utils/identity", () => ({
      ...identity,
      setIdentityProvider,
      resetIdentityProvider: realResetIdentityProvider,
    }));
    void mock.module("./hooks/use-file-browser", () => ({
      ...useFileBrowser,
      setFileTreeBackend,
      resetFileTreeBackend: realResetFileTreeBackend,
    }));
    void mock.module("./hooks/use-annotation-draft", () => ({
      ...useAnnotationDraft,
      setDraftTransport,
      resetDraftTransport: realResetDraftTransport,
    }));
    void mock.module("./hooks/use-external-annotations", () => ({
      ...useExternalAnnotations,
      setExternalAnnotationTransport,
      resetExternalAnnotationTransport: realResetExternalAnnotationTransport,
    }));
    void mock.module("./hooks/use-ai-chat", () => ({
      ...useAIChat,
      setAITransport,
      resetAITransport: realResetAITransport,
    }));
    void mock.module("./webmcp/policy", () => ({
      ...webmcpPolicy,
      setWebMcpPolicy,
      resetWebMcpPolicy: realResetWebMcpPolicy,
      getWebMcpPolicy: realGetWebMcpPolicy,
    }));
  });

  afterAll(() => {
    mock.restore();
    // Restore using CAPTURED REAL FUNCTIONS (not `{ ...storage }` which would
    // spread the mocked namespace and leave spies in place for sibling files).
    void mock.module("./components/image-thumbnail", () => ({
      ...ImageThumbnail,
      setImageSrcResolver: realSetImageSrcResolver,
      resetImageSrcResolver: realResetImageSrcResolver,
    }));
    void mock.module("./components/inline-markdown", () => ({
      ...InlineMarkdown,
      setDocPreviewFetcher: realSetDocPreviewFetcher,
      resetDocPreviewFetcher: realResetDocPreviewFetcher,
    }));
    void mock.module("./utils/storage", () => ({
      ...storage,
      setStorageBackend: realSetStorageBackend,
      resetStorageBackend: realResetStorageBackend,
    }));
    void mock.module("./utils/upload", () => ({
      ...upload,
      setUploadTransport: realSetUploadTransport,
      resetUploadTransport: realResetUploadTransport,
    }));
    void mock.module("./utils/identity", () => ({
      ...identity,
      setIdentityProvider: realSetIdentityProvider,
      resetIdentityProvider: realResetIdentityProvider,
    }));
    void mock.module("./hooks/use-file-browser", () => ({
      ...useFileBrowser,
      setFileTreeBackend: realSetFileTreeBackend,
      resetFileTreeBackend: realResetFileTreeBackend,
    }));
    void mock.module("./hooks/use-annotation-draft", () => ({
      ...useAnnotationDraft,
      setDraftTransport: realSetDraftTransport,
      resetDraftTransport: realResetDraftTransport,
    }));
    void mock.module("./hooks/use-external-annotations", () => ({
      ...useExternalAnnotations,
      setExternalAnnotationTransport: realSetExternalAnnotationTransport,
      resetExternalAnnotationTransport: realResetExternalAnnotationTransport,
    }));
    void mock.module("./hooks/use-ai-chat", () => ({
      ...useAIChat,
      setAITransport: realSetAITransport,
      resetAITransport: realResetAITransport,
    }));
    void mock.module("./webmcp/policy", () => ({
      ...webmcpPolicy,
      setWebMcpPolicy: realSetWebMcpPolicy,
      resetWebMcpPolicy: realResetWebMcpPolicy,
      getWebMcpPolicy: realGetWebMcpPolicy,
    }));
  });

  it("routes each provided seam to its underlying setter", async () => {
    const { configurePlannotatorUI } = await import("./configure");

    configurePlannotatorUI({
      imageSrcResolver,
      storageBackend,
      uploadTransport,
      docPreviewFetcher,
      fileTreeBackend,
      identityProvider,
      draftTransport,
      externalAnnotationTransport,
      aiTransport,
      serverSync,
      webmcp: { enabled: false, namePrefix: "host." },
      loadSettingsFromBackend: true,
    });

    expect(setWebMcpPolicy).toHaveBeenCalledWith({
      enabled: false,
      namePrefix: "host.",
    });
    expect(setImageSrcResolver).toHaveBeenCalledWith(imageSrcResolver);
    expect(setDocPreviewFetcher).toHaveBeenCalledWith(docPreviewFetcher);
    expect(setStorageBackend).toHaveBeenCalledWith(storageBackend);
    expect(setUploadTransport).toHaveBeenCalledWith(uploadTransport);
    expect(setIdentityProvider).toHaveBeenCalledWith(identityProvider);
    expect(setFileTreeBackend).toHaveBeenCalledWith(fileTreeBackend);
    expect(setDraftTransport).toHaveBeenCalledWith(draftTransport);
    expect(setExternalAnnotationTransport).toHaveBeenCalledWith(
      externalAnnotationTransport
    );
    expect(setAITransport).toHaveBeenCalledWith(aiTransport);
    expect(setServerSync).toHaveBeenCalledWith(serverSync);
    expect(loadFromBackend).toHaveBeenCalledTimes(1);

    // load-bearing order: storageBackend installed before loadFromBackend re-hydrates.
    const [loadOrder] = loadFromBackend.mock.invocationCallOrder;
    if (loadOrder === undefined) {
      throw new Error("loadFromBackend was not called");
    }
    expect(setStorageBackend.mock.invocationCallOrder[0]).toBeLessThan(
      loadOrder
    );
  });

  it("skips setters for omitted fields", async () => {
    const { configurePlannotatorUI } = await import("./configure");

    for (const m of [
      setImageSrcResolver,
      setDocPreviewFetcher,
      setStorageBackend,
      setUploadTransport,
      setIdentityProvider,
      setFileTreeBackend,
      setDraftTransport,
      setExternalAnnotationTransport,
      setAITransport,
      setServerSync,
      loadFromBackend,
      setWebMcpPolicy,
    ]) {
      m.mockClear();
    }

    configurePlannotatorUI({ storageBackend });

    expect(setStorageBackend).toHaveBeenCalledTimes(1);
    expect(setWebMcpPolicy).not.toHaveBeenCalled();
    expect(setImageSrcResolver).not.toHaveBeenCalled();
    expect(setAITransport).not.toHaveBeenCalled();
    expect(loadFromBackend).not.toHaveBeenCalled();
  });
});
