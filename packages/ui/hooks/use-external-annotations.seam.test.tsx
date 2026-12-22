/**
 * Seam test: ExternalAnnotationTransport override
 *   (setExternalAnnotationTransport / resetExternalAnnotationTransport).
 *
 * Contract:
 *  - On mount (enabled: true) → fake.subscribe() is called.
 *  - deleteExternalAnnotation() → fake.remove() called on the SAME transport
 *    instance (pins the already-landed split-transport fix: transportRef captures
 *    the transport once at mount, so CRUD and subscribe use the same backend).
 *  - resetExternalAnnotationTransport() restores the default.
 *
 * Requires DOM — runs under bun test (preloaded via bunfig.toml).
 *
 * IMPORTANT: function references are captured at module-load time (top-level)
 * so they remain valid even when configure.test.ts's mock.module() replaces
 * the module exports later during test execution.
 */
import { afterEach, describe, expect, test } from "bun:test";

import React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

import { actAndFlush } from "../test-setup/act";
import * as useExternalAnnotationsModule from "./use-external-annotations";
import type { ExternalAnnotationTransport } from "./use-external-annotations";

// Capture real function references at import time.
const { setExternalAnnotationTransport } = useExternalAnnotationsModule;
const { resetExternalAnnotationTransport } = useExternalAnnotationsModule;
const { useExternalAnnotations } = useExternalAnnotationsModule;

const hasDom = typeof document !== "undefined";

afterEach(() => {
  resetExternalAnnotationTransport();
  if (hasDom) {
    document.body.innerHTML = "";
  }
});

interface TestAnnotation {
  id: string;
  source?: string;
}

const sources: EventTarget[] = [];
class TestEventSource extends EventTarget {
  closed = false;
  constructor() {
    super();
    sources.push(this);
  }
  close() {
    this.closed = true;
  }
}
const installEventSource = () => {
  const original = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: TestEventSource });
  return () => {
    globalThis.EventSource = original;
  };
};
const emit = (event: unknown) => {
  sources
    .at(-1)
    ?.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(event) })
    );
};

type HookResult = ReturnType<typeof useExternalAnnotations<TestAnnotation>>;

const Harness = ({
  resultRef,
  enabled = true,
}: {
  resultRef: { current: HookResult | null };
  enabled?: boolean;
}) => {
  const result = useExternalAnnotations<TestAnnotation>({ enabled });
  React.useLayoutEffect(() => {
    resultRef.current = result;
  });
  return null;
};

const mountHook = async (
  enabled = true
): Promise<{
  result: { current: HookResult | null };
  unmount: () => Promise<void>;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  const resultRef: { current: HookResult | null } = { current: null };
  let root: Root;
  await actAndFlush(() => {
    root = createRoot(host);
    root.render(<Harness resultRef={resultRef} enabled={enabled} />);
  });
  return {
    result: resultRef,
    unmount: async () => {
      await actAndFlush(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe("ExternalAnnotationTransport seam", () => {
  test.skipIf(!hasDom)(
    "fake.subscribe() is called on mount when enabled",
    async () => {
      const subscribeCalls: number[] = [];

      const fakeTransport: ExternalAnnotationTransport<TestAnnotation> = {
        subscribe: (_onEvent, _onError) => {
          subscribeCalls.push(1);
          return () => {};
        },
        getSnapshot: async () => await Promise.resolve(null),
        add: async () => {},
        remove: async () => {},
        update: async () => {},
        clear: async () => {},
      };

      setExternalAnnotationTransport(fakeTransport);

      const session = await mountHook();

      expect(subscribeCalls.length).toBeGreaterThanOrEqual(1);

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "fake.remove() is called on the SAME transport instance (split-transport fix)",
    async () => {
      const removeIds: string[] = [];

      const fakeTransport: ExternalAnnotationTransport<TestAnnotation> = {
        subscribe: (_onEvent, _onError) => () => {},
        getSnapshot: async () => await Promise.resolve(null),
        add: async () => {},
        remove: async (id) => {
          removeIds.push(id);
          await Promise.resolve();
        },
        update: async () => {},
        clear: async () => {},
      };

      setExternalAnnotationTransport(fakeTransport);

      const session = await mountHook();

      await actAndFlush(async () => {
        if (!session.result.current) {
          throw new Error("hook result missing");
        }
        await session.result.current.deleteExternalAnnotation(
          "annotation-id-1"
        );
      });

      expect(removeIds).toContain("annotation-id-1");

      await session.unmount();
    }
  );

  test.skipIf(!hasDom)(
    "resetExternalAnnotationTransport restores the default (does not call the fake)",
    async () => {
      const subscribeCalls: number[] = [];
      const fake: ExternalAnnotationTransport<TestAnnotation> = {
        subscribe: () => {
          subscribeCalls.push(1);
          return () => {};
        },
        getSnapshot: async () => await Promise.resolve(null),
        add: async () => {},
        remove: async () => {},
        update: async () => {},
        clear: async () => {},
      };

      setExternalAnnotationTransport(fake);
      resetExternalAnnotationTransport();

      // Replace EventSource so the default SSE transport does not error.
      const restore = installEventSource();
      const session = await mountHook().finally(restore);

      // The fake must NOT have been subscribed; the reset reinstalled the default.
      expect(subscribeCalls).toHaveLength(0);

      await session.unmount();
    }
  );
});

// The failure: the agent closes the review and the tab never shows it, or the
// event is mistaken for an annotation change and clears the list.
describe("session-closed event", () => {
  test.skipIf(!hasDom)(
    "reaches onSessionClosed and leaves the annotations alone",
    async () => {
      const restore = installEventSource();
      const closed: { unsent: number; by: string | undefined }[] = [];
      const resultRef: { current: HookResult | null } = { current: null };
      const ClosingHarness = () => {
        const result = useExternalAnnotations<TestAnnotation>({
          enabled: true,
          onSessionClosed: (event) => {
            closed.push({ unsent: event.unsentAnnotations, by: event.by });
          },
        });
        React.useLayoutEffect(() => {
          resultRef.current = result;
        });
        return null;
      };
      const host = document.createElement("div");
      document.body.append(host);
      let root: Root;
      await actAndFlush(() => {
        root = createRoot(host);
        root.render(<ClosingHarness />);
      }).finally(restore);
      await actAndFlush(() => {
        emit({ type: "snapshot", annotations: [{ id: "x" }] });
        emit({ type: "session-closed", by: "agent", unsentAnnotations: 4 });
        // Plan mode / the agent session ended (Pi's plan review): not an agent close.
        emit({ type: "session-closed", by: "session", unsentAnnotations: 1 });
        // An unknown closer reads as the agent, as before the field had variants.
        emit({
          type: "session-closed",
          by: "later-kind",
          unsentAnnotations: 0,
        });
      });
      expect(closed).toEqual([
        { unsent: 4, by: "agent" },
        { unsent: 1, by: "session" },
        { unsent: 0, by: "agent" },
      ]);
      expect(resultRef.current?.externalAnnotations.map((a) => a.id)).toEqual([
        "x",
      ]);
      await actAndFlush(() => {
        root.unmount();
      });
    }
  );
});
