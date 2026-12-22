import { describe, test, expect, beforeEach, afterEach } from "bun:test";

import { requireRecord } from "@plannotator/core/project";

import { scriptUrl, must, stubFetch } from "../test-setup/assert";
import { getCallbackConfig, executeCallback, CallbackAction } from "./callback";

// --- getCallbackConfig ---

const loc = (url: string): { search: string; hash: string } => {
  const parsed = new URL(url);
  return { search: parsed.search, hash: parsed.hash };
};

describe("getCallbackConfig", () => {
  test("returns null when no cb/ct params", () => {
    expect(
      getCallbackConfig(loc("https://share.plannotator.ai/#abc123"))
    ).toBeNull();
  });

  test("returns config with params before #", () => {
    const result = must(
      getCallbackConfig(
        loc(
          "https://share.plannotator.ai/?cb=https%3A%2F%2Flocalhost%3A9456%2Fplannotator-cb&ct=tok-123#abc"
        )
      ),
      "callback config"
    );
    expect(result.callbackUrl).toBe("https://localhost:9456/plannotator-cb");
    expect(result.token).toBe("tok-123");
  });

  test("returns config with params after # fragment", () => {
    const result = must(
      getCallbackConfig(
        loc(
          "https://share.plannotator.ai/#abc?cb=https%3A%2F%2Flocalhost%3A9456%2Fplannotator-cb&ct=tok-456"
        )
      ),
      "callback config"
    );
    expect(result.callbackUrl).toBe("https://localhost:9456/plannotator-cb");
    expect(result.token).toBe("tok-456");
  });

  test("returns null when only cb is present", () => {
    expect(
      getCallbackConfig(
        loc(
          "https://share.plannotator.ai/?cb=https%3A%2F%2Flocalhost%3A9456%2Fcb"
        )
      )
    ).toBeNull();
  });

  test("returns null when only ct is present", () => {
    expect(
      getCallbackConfig(loc("https://share.plannotator.ai/?ct=tok-789"))
    ).toBeNull();
  });

  test("decodes encoded callback URL", () => {
    const encoded = encodeURIComponent("https://bot.internal/plannotator-cb");
    const result = must(
      getCallbackConfig(
        loc(`https://share.plannotator.ai/?cb=${encoded}&ct=tok-abc#hash`)
      ),
      "callback config"
    );
    expect(result.callbackUrl).toBe("https://bot.internal/plannotator-cb");
  });

  test("returns null when params are empty strings", () => {
    expect(
      getCallbackConfig(loc("https://share.plannotator.ai/?cb=&ct="))
    ).toBeNull();
  });

  test("partial params in hash — only cb, no ct", () => {
    expect(
      getCallbackConfig(
        loc(
          "https://share.plannotator.ai/#abc?cb=https%3A%2F%2Flocalhost%3A9456%2Fcb"
        )
      )
    ).toBeNull();
  });

  test("K8s cluster URL (http) is accepted", () => {
    const k8sUrl = "http://plannotator-cb.svc.cluster.local:9456/callback";
    const result = must(
      getCallbackConfig(
        loc(
          `https://share.plannotator.ai/?cb=${encodeURIComponent(k8sUrl)}&ct=k8s-tok-xyz`
        )
      ),
      "callback config"
    );
    expect(result.callbackUrl).toBe(k8sUrl);
    expect(result.token).toBe("k8s-tok-xyz");
  });

  test("rejects non-http/https schemes", () => {
    expect(
      getCallbackConfig(
        loc(
          `https://share.plannotator.ai/?cb=${encodeURIComponent("file:///etc/passwd")}&ct=tok`
        )
      )
    ).toBeNull();
    expect(
      getCallbackConfig(
        loc(
          `https://share.plannotator.ai/?cb=${encodeURIComponent(scriptUrl("alert(1)"))}&ct=tok`
        )
      )
    ).toBeNull();
  });

  test("preserves percent-encoded chars in callback URL query params", () => {
    const presignedUrl =
      "https://s3.amazonaws.com/bucket/cb?X-Amz-Signature=abc%2Bdef%2Fghi%3D";
    const result = must(
      getCallbackConfig(
        loc(
          `https://share.plannotator.ai/?cb=${encodeURIComponent(presignedUrl)}&ct=tok-presigned`
        )
      ),
      "callback config"
    );
    expect(result.callbackUrl).toBe(presignedUrl);
    expect(result.token).toBe("tok-presigned");
  });

  test("rejects malformed URL", () => {
    expect(
      getCallbackConfig(
        loc(`https://share.plannotator.ai/?cb=not-a-url&ct=tok`)
      )
    ).toBeNull();
  });
});

// --- executeCallback ---

const mockConfig = {
  callbackUrl: "https://localhost:9456/plannotator-cb",
  token: "tok-test",
};
const mockAnnotatedUrl = "https://share.plannotator.ai/#abc123";

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("executeCallback", () => {
  test("approve: 200 response returns success toast", async () => {
    globalThis.fetch = stubFetch(
      async () => await Promise.resolve(new Response("{}", { status: 200 }))
    );
    const result = await executeCallback(
      CallbackAction.Approve,
      mockConfig,
      mockAnnotatedUrl
    );
    expect(result?.type).toBe("success");
    expect(result?.message).toContain("approved");
  });

  test("feedback: 200 response returns success toast", async () => {
    globalThis.fetch = stubFetch(
      async () => await Promise.resolve(new Response("{}", { status: 200 }))
    );
    const result = await executeCallback(
      CallbackAction.Feedback,
      mockConfig,
      mockAnnotatedUrl
    );
    expect(result?.type).toBe("success");
    expect(result?.message).toContain("Feedback sent");
  });

  test("401 response returns expiry message", async () => {
    globalThis.fetch = stubFetch(
      async () => await Promise.resolve(new Response("{}", { status: 401 }))
    );
    const result = await executeCallback(
      CallbackAction.Approve,
      mockConfig,
      mockAnnotatedUrl
    );
    expect(result?.type).toBe("error");
    expect(result?.message).toContain("expired");
  });

  test("500 response returns generic failure message", async () => {
    globalThis.fetch = stubFetch(
      async () => await Promise.resolve(new Response("{}", { status: 500 }))
    );
    const result = await executeCallback(
      CallbackAction.Approve,
      mockConfig,
      mockAnnotatedUrl
    );
    expect(result?.type).toBe("error");
    expect(result?.message).toBe("Callback failed.");
  });

  test("network failure returns error toast", async () => {
    globalThis.fetch = stubFetch(
      async () => await Promise.reject(new Error("Network error"))
    );
    const result = await executeCallback(
      CallbackAction.Approve,
      mockConfig,
      mockAnnotatedUrl
    );
    expect(result?.type).toBe("error");
    expect(result?.message).toBe("Callback failed.");
  });

  test("POSTs correct JSON body for approve", async () => {
    const captured: { body: string | null } = { body: null };
    globalThis.fetch = stubFetch(async (_url, init) => {
      captured.body = typeof init?.body === "string" ? init.body : null;
      return await Promise.resolve(new Response("{}", { status: 200 }));
    });
    await executeCallback(CallbackAction.Approve, mockConfig, mockAnnotatedUrl);
    const body = requireRecord(JSON.parse(must(captured.body, "capturedBody")));
    expect(body.action).toBe("approve");
    expect(body.token).toBe("tok-test");
    expect(body.annotated_url).toBe(mockAnnotatedUrl);
  });

  test("POSTs correct JSON body for feedback", async () => {
    const captured: { body: string | null } = { body: null };
    globalThis.fetch = stubFetch(async (_url, init) => {
      captured.body = typeof init?.body === "string" ? init.body : null;
      return await Promise.resolve(new Response("{}", { status: 200 }));
    });
    await executeCallback(
      CallbackAction.Feedback,
      mockConfig,
      mockAnnotatedUrl
    );
    const body = requireRecord(JSON.parse(must(captured.body, "capturedBody")));
    expect(body.action).toBe("feedback");
    expect(body.token).toBe("tok-test");
    expect(body.annotated_url).toBe(mockAnnotatedUrl);
  });
});
