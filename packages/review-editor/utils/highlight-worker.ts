import type {
  InitializeWorkerRequest,
  WorkerRequest,
  WorkerResponse,
} from "@pierre/diffs/worker";

import { hasNumber } from "./values";

// The library defaults to 100,000 lines. A full AST has a node per token on
// both sides, including folded context. Above this, Pierre paints plain rows
// on demand with the normal diff gutters, selection and context expansion.
export const MAX_HIGHLIGHT_LINES = 4096;

const parked = () =>
  // Herdr keeps some off-screen Chromium windows "visible". Its existing
  // pause marker is present only while it has parked this review's polls.
  document.hidden ||
  Boolean(Reflect.get(window, Symbol.for("herdr.webtab.reviewPolls")));

/**
 * Pierre sends one render per worker, but can send a theme change while a
 * render is running. Serialize those messages so a stuck synchronous regexp
 * can be interrupted without losing the theme change or wedging the pool.
 */
type HighlightTransport = Pick<Worker, "terminate" | "addEventListener"> & {
  postMessage: (request: WorkerRequest, transfer: Transferable[]) => void;
};
export class ReviewHighlightWorker extends EventTarget implements Worker {
  onmessage: Worker["onmessage"] = null;
  onmessageerror: Worker["onmessageerror"] = null;
  onerror: Worker["onerror"] = null;
  private readonly paused: () => boolean;
  private readonly budgetMs: number;
  private readonly idleMs: number;
  private worker: HighlightTransport | undefined;
  private setup: InitializeWorkerRequest | undefined;
  private queue: WorkerRequest[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private restoring = false;
  private plain = false;

  private readonly create: () => HighlightTransport;
  constructor(
    create: () => HighlightTransport,
    paused = parked,
    budgetMs = 1800,
    idleMs = 30_000
  ) {
    super();
    this.create = create;
    this.paused = paused;
    this.budgetMs = budgetMs;
    this.idleMs = idleMs;
  }

  postMessage(
    request: WorkerRequest,
    _transfer?: Transferable[] | StructuredSerializeOptions
  ) {
    this.queue.push(request);
    if (this.queue.length === 1) {
      this.run();
    }
  }

  terminate() {
    this.stop();
    this.queue = [];
    this.setup = undefined;
  }

  private stop() {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = undefined;
    this.restoring = false;
  }

  private startWorker(): boolean {
    let worker: HighlightTransport;
    try {
      this.worker = this.create();
      ({ worker } = this);
    } catch (error) {
      this.fail(String(error));
      return false;
    }
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<WorkerResponse>) => {
        if (worker !== this.worker) {
          return;
        }
        if (this.restoring) {
          this.restoring = false;
          if (data.type === "error") {
            this.fail(data.error);
          } else {
            this.run();
          }
        } else if (data.id === this.queue[0]?.id) {
          this.finish(data);
        }
      }
    );
    worker.addEventListener("error", (event) => {
      if (this.worker === worker) {
        this.fail(event.message);
      }
    });
    if (this.setup) {
      this.restoring = true;
      this.send(this.setup);
      return false;
    }
    return true;
  }
  private run() {
    clearTimeout(this.timer);
    const [request] = this.queue;
    if (!request) {
      // Reclaim the worker heap even for a visible review left open for days.
      this.timer = setTimeout(() => {
        this.stop();
      }, this.idleMs);
      return;
    }
    const render = request.type === "diff" || request.type === "file";
    if (render && this.paused()) {
      this.stop();
      // Only an outstanding render needs a wakeup. The host may resume
      // without a visibilitychange event.
      this.timer = setTimeout(() => {
        this.run();
      }, 500);
      return;
    }
    if (!this.worker && !this.startWorker()) {
      return;
    }
    this.dispatch(request);
  }
  private dispatch(request: WorkerRequest) {
    const render = request.type === "diff" || request.type === "file";
    // The pool tracks which grammars it has already sent. Remember just
    // those and the current settings, never a completed file or diff.
    if (request.type === "initialize") {
      this.setup = { ...request };
    } else if (this.setup && request.type === "set-render-options") {
      this.setup.renderOptions = request.renderOptions;
      if (request.resolvedThemes.length) {
        this.setup.resolvedThemes = request.resolvedThemes;
      }
    } else if (this.setup && render) {
      if (!this.plain && hasNumber(request.resolvedLanguages?.length)) {
        this.setup.resolvedLanguages = [
          ...(this.setup.resolvedLanguages ?? []),
          ...request.resolvedLanguages,
        ];
      }
      if (
        request.customExtensionsVersion !== null &&
        request.customExtensionsVersion !== undefined
      ) {
        this.setup.customExtensionsVersion = request.customExtensionsVersion;
        if (request.customExtensionMap === undefined) {
          delete this.setup.customExtensionMap;
        } else {
          this.setup.customExtensionMap = request.customExtensionMap;
        }
      }
      if (this.plain) {
        // Reuse Pierre's renderer and result cache, preserving line numbers
        // and diff decorations. Don't change the original snapshot or retry
        // the same grammar every time this file scrolls back into view.
        this.send(
          request.type === "diff"
            ? { ...request, diff: { ...request.diff, lang: "text" } }
            : { ...request, file: { ...request.file, lang: "text" } }
        );
        return;
      }
    }
    this.send(request);
  }

  private send(request: WorkerRequest) {
    const canRetry =
      !this.plain && (request.type === "diff" || request.type === "file");
    this.timer = setTimeout(
      () => {
        if (!canRetry) {
          this.fail("Highlight worker did not respond");
          return;
        }
        this.stop();
        this.plain = true;
        this.run();
      },
      canRetry ? this.budgetMs : 5000
    );
    try {
      if (!this.worker) {
        this.fail("Highlight worker not initialized");
        return;
      }
      this.worker.postMessage(request, []);
    } catch (error) {
      this.fail(String(error));
    }
  }

  private fail(error: string) {
    this.stop();
    const [current] = this.queue;
    if (!current) {
      return;
    }
    this.finish({ type: "error", id: current.id, error });
  }

  private finish(data: WorkerResponse) {
    clearTimeout(this.timer);
    this.plain = false;
    // A listener may synchronously enqueue work or terminate the pool.
    const event = new MessageEvent("message", { data });
    this.onmessage?.(event);
    this.dispatchEvent(event);
    this.queue.shift();
    if (this.setup || this.queue.length) {
      this.run();
    }
  }
}
