import { describe, expect, test } from "bun:test";

import {
  fetchPRArtifactContent,
  fetchPRArtifactDocument,
  isPRArtifactDocumentUrlAllowed,
} from "./pr-artifact-document";
import type {
  GithubPRMetadata,
  GitlabMRMetadata,
  PRContext,
  PRRuntime,
} from "./pr-types";
import { inOrder, fromCallback } from "./single-flight";
import { rejection, rethrown } from "./testing/helpers";

const context: PRContext = {
  body: [
    "[explainer](https://github.com/user-attachments/files/123/explainer.html)",
    "[source](https://raw.githubusercontent.com/acme/widgets/main/review.md)",
    "[committed](https://github.com/acme/widgets/blob/main/docs/review.html)",
    "![media](https://github.com/acme/widgets/blob/main/assets/demo.png)",
  ].join("\n"),
  state: "OPEN",
  isDraft: false,
  labels: [],
  reviewDecision: "",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  comments: [],
  reviews: [],
  reviewThreads: [],
  checks: [],
  linkedIssues: [],
};

const github: GithubPRMetadata = {
  platform: "github",
  host: "github.com",
  owner: "acme",
  repo: "widgets",
  number: 1,
  title: "Artifacts",
  author: "reviewer",
  baseBranch: "main",
  headBranch: "feature",
  baseSha: "base",
  headSha: "head",
  url: "https://github.com/acme/widgets/pull/1",
};

const gitlabMetadata: GitlabMRMetadata = {
  platform: "gitlab",
  host: "gitlab.example.com",
  projectPath: "acme/widgets",
  iid: 7,
  title: "Artifacts",
  author: "reviewer",
  baseBranch: "main",
  headBranch: "feature",
  baseSha: "base",
  headSha: "head",
  url: "https://gitlab.example.com/acme/widgets/-/merge_requests/7",
};

/** GitLab mints upload secrets as 32 lowercase hex characters; the rewrite requires that shape. */
const uploadSecret = "0123456789abcdef0123456789abcdef";

describe("isPRArtifactDocumentUrlAllowed", () => {
  test("allows referenced GitHub uploads and raw files from the active repository", () => {
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://github.com/user-attachments/files/123/explainer.html",
        github,
        context
      )
    ).toBe(true);
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://github.com/acme/widgets/blob/main/docs/review.html",
        github,
        context
      )
    ).toBe(true);
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://raw.githubusercontent.com/acme/widgets/main/review.md",
        github,
        context
      )
    ).toBe(true);
  });

  test("matches GitHub owner and repository casing without weakening the origin check", () => {
    const mixedCaseUrl =
      "https://github.com/ACME/Widgets/blob/main/docs/review.html";
    expect(
      isPRArtifactDocumentUrlAllowed(mixedCaseUrl, github, {
        ...context,
        body: `[review](${mixedCaseUrl})`,
      })
    ).toBe(true);
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://github.com:8443/ACME/Widgets/blob/main/docs/review.html",
        github,
        {
          ...context,
          body: "[review](https://github.com:8443/ACME/Widgets/blob/main/docs/review.html)",
        }
      )
    ).toBe(false);
  });

  test("rejects unreferenced URLs and raw files from a different repository", () => {
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://github.com/user-attachments/files/999/private.html",
        github,
        context
      )
    ).toBe(false);
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://raw.githubusercontent.com/other/widgets/main/review.md",
        github,
        {
          ...context,
          body: "[source](https://raw.githubusercontent.com/other/widgets/main/review.md)",
        }
      )
    ).toBe(false);
    expect(
      isPRArtifactDocumentUrlAllowed(
        "http://github.com/user-attachments/files/123/explainer.html",
        github,
        {
          ...context,
          body: "[explainer](http://github.com/user-attachments/files/123/explainer.html)",
        }
      )
    ).toBe(false);
  });

  test("allows a relative GitLab upload only when the active MR references it", () => {
    const gitlab: GitlabMRMetadata = {
      platform: "gitlab",
      host: "gitlab.example.com",
      projectPath: "acme/widgets",
      iid: 7,
      title: "Artifacts",
      author: "reviewer",
      baseBranch: "main",
      headBranch: "feature",
      baseSha: "base",
      headSha: "head",
      url: "https://gitlab.example.com/acme/widgets/-/merge_requests/7",
    };
    expect(
      isPRArtifactDocumentUrlAllowed(
        "https://gitlab.example.com/uploads/hash/explainer.html",
        gitlab,
        { ...context, body: "[explainer](/uploads/hash/explainer.html)" }
      )
    ).toBe(true);
  });
});

describe("fetchPRArtifactDocument", () => {
  test("fetches a GitHub blob link from its raw-content URL", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        requestedUrl = input instanceof Request ? input.url : String(input);
        return await Promise.resolve(
          new Response("<main>Review</main>", {
            headers: { "content-type": "text/html" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        github,
        context,
        "https://github.com/acme/widgets/blob/main/docs/review.html"
      );
      expect(result.content).toBe("<main>Review</main>");
      expect(requestedUrl).toBe(
        "https://raw.githubusercontent.com/acme/widgets/main/docs/review.html"
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("supports an exact self-hosted provider origin including its port", async () => {
    const enterprise: GithubPRMetadata = {
      ...github,
      host: "github.example.com:8443",
      url: "https://github.example.com:8443/acme/widgets/pull/1",
    };
    const artifactUrl =
      "https://github.example.com:8443/acme/widgets/blob/main/review.md";
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "enterprise-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let receivedToken = "";
    let requestedUrl = "";
    globalThis.fetch = Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        requestedUrl = input instanceof Request ? input.url : String(input);
        receivedToken = new Headers(init?.headers).get("authorization") ?? "";
        return await Promise.resolve(
          new Response("# Review", {
            headers: { "content-type": "text/markdown" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        enterprise,
        { ...context, body: `[review](${artifactUrl})` },
        artifactUrl
      );
      expect(result.content).toBe("# Review");
      expect(requestedUrl).toBe(
        "https://github.example.com:8443/acme/widgets/raw/main/review.md"
      );
      expect(receivedToken).toBe("Bearer enterprise-token");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("does not forward provider credentials to a redirect on another port", async () => {
    const artifactUrl =
      "https://github.com/user-attachments/files/123/explainer.html";
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    const authorizations: string[] = [];
    globalThis.fetch = Object.assign(
      async (
        _input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        authorizations.push(
          new Headers(init?.headers).get("authorization") ?? ""
        );
        if (authorizations.length === 1) {
          return new Response(null, {
            status: 302,
            headers: {
              location: "https://github.com:8443/download/explainer.html",
            },
          });
        }
        return await Promise.resolve(
          new Response("<main>Review</main>", {
            headers: { "content-type": "text/html" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        github,
        context,
        artifactUrl
      );
      expect(result.content).toBe("<main>Review</main>");
      expect(authorizations).toEqual(["Bearer test-token", ""]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("reads GitLab credentials with the supported per-host config command", async () => {
    const gitlab: GitlabMRMetadata = {
      platform: "gitlab",
      host: "gitlab.example.com",
      projectPath: "acme/widgets",
      iid: 7,
      title: "Artifacts",
      author: "reviewer",
      baseBranch: "main",
      headBranch: "feature",
      baseSha: "base",
      headSha: "head",
      url: "https://gitlab.example.com/acme/widgets/-/merge_requests/7",
    };
    const commands: string[] = [];
    const runtime: PRRuntime = {
      async runCommand(command, args) {
        commands.push([command, ...args].join(" "));
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let receivedToken = "";
    globalThis.fetch = Object.assign(
      async (
        _input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        receivedToken = new Headers(init?.headers).get("PRIVATE-TOKEN") ?? "";
        return await Promise.resolve(
          new Response("# Review", {
            headers: { "content-type": "text/markdown" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        gitlab,
        { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
      );
      expect(result.content).toBe("# Review");
      expect(receivedToken).toBe("test-token");
      expect(commands).toEqual([
        "glab config get token --host gitlab.example.com",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetches GitLab uploads through the token-readable uploads API", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        requestedUrls.push(
          input instanceof Request ? input.url : String(input)
        );
        return await Promise.resolve(
          new Response("# Review", {
            headers: { "content-type": "text/markdown" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      await inOrder(
        [
          `https://gitlab.example.com/uploads/${uploadSecret}/review.md`,
          `https://gitlab.example.com/acme/widgets/uploads/${uploadSecret}/review.md`,
        ],
        async (rawUrl) => {
          const result = await fetchPRArtifactDocument(
            runtime,
            gitlabMetadata,
            {
              ...context,
              body: [
                `[a](/uploads/${uploadSecret}/review.md)`,
                `[b](/acme/widgets/uploads/${uploadSecret}/review.md)`,
              ].join("\n"),
            },
            rawUrl
          );
          expect(result.content).toBe("# Review");
        }
      );
      expect(requestedUrls).toEqual([
        `https://gitlab.example.com/api/v4/projects/acme%2Fwidgets/uploads/${uploadSecret}/review.md`,
        `https://gitlab.example.com/api/v4/projects/acme%2Fwidgets/uploads/${uploadSecret}/review.md`,
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("rewrites only real upload paths, so a crafted MR link cannot steer the credentialed GET", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        requestedUrls.push(
          input instanceof Request ? input.url : String(input)
        );
        return await Promise.resolve(
          new Response("# Review", {
            headers: { "content-type": "text/markdown" },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    const crafted = [
      // Secrets GitLab could never have minted: too short, and not lowercase hex.
      "https://gitlab.example.com/uploads/hash/review.md",
      `https://gitlab.example.com/uploads/${uploadSecret.toUpperCase()}/review.md`,
      // A multi-segment remainder would otherwise append an attacker-chosen path
      // to the /api/v4 URL the token is sent to.
      `https://gitlab.example.com/uploads/${uploadSecret}/nested/review.md`,
    ];
    try {
      await inOrder(crafted, async (rawUrl) => {
        await fetchPRArtifactDocument(
          runtime,
          gitlabMetadata,
          { ...context, body: `[review](${rawUrl})` },
          rawUrl
        );
      });
      // Left alone: fetched verbatim as the ordinary web route, never rewritten.
      expect(requestedUrls).toEqual(crafted);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("refines the opaque content type the GitLab uploads API returns", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () =>
        await Promise.resolve(
          new Response(Uint8Array.from([137, 80, 78, 71]), {
            headers: { "content-type": "application/octet-stream" },
          })
        ),
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactContent(
        runtime,
        gitlabMetadata,
        {
          ...context,
          body: `![shot](/uploads/${uploadSecret}/screenshot.png)`,
        },
        `https://gitlab.example.com/uploads/${uploadSecret}/screenshot.png`
      );
      expect(result.contentType).toBe("image/png");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("never refines an opaque upload into an active content type", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () =>
        await Promise.resolve(
          new Response("<script>alert(1)</script>", {
            headers: { "content-type": "application/octet-stream" },
          })
        ),
      { preconnect: fetch.preconnect }
    );
    try {
      // An HTML artifact is read through the document route, which always serves
      // text/plain, so refining these here would only put an active type on the media
      // route and leave its safety resting on a CSP header.
      await inOrder(["payload.html", "payload.js"], async (filename) => {
        const result = await fetchPRArtifactContent(
          runtime,
          gitlabMetadata,
          { ...context, body: `[x](/uploads/${uploadSecret}/${filename})` },
          `https://gitlab.example.com/uploads/${uploadSecret}/${filename}`
        );
        expect(result.contentType).toBe("application/octet-stream");
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("retries the original upload route once when the uploads API route is absent", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const url = input instanceof Request ? input.url : String(input);
        requestedUrls.push(url);
        // Pre-17.4 self-hosted GitLab: the uploads API route does not exist, while the
        // original web route serves a public project without a session.
        return await Promise.resolve(
          url.includes("/api/v4/")
            ? new Response('{"error":"404 Not Found"}', { status: 404 })
            : new Response("# Review", {
                headers: { "content-type": "text/markdown" },
              })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        gitlabMetadata,
        { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
      );
      expect(result.content).toBe("# Review");
      expect(requestedUrls).toEqual([
        `https://gitlab.example.com/api/v4/projects/acme%2Fwidgets/uploads/${uploadSecret}/review.md`,
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`,
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("reports the transport status when the fallback route also 404s, without retrying again", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = Object.assign(
      async () => {
        requests += 1;
        return await Promise.resolve(new Response("missing", { status: 404 }));
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const promise = fetchPRArtifactDocument(
        runtime,
        gitlabMetadata,
        { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
      );
      expect(await rejection(promise)).toMatchObject({ status: 502 });
      expect(requests).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("diagnoses a direct 401 or 403 from the GitLab API as a missing login", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({ stdout: "", stderr: "", exitCode: 1 });
      },
    };
    const originalFetch = globalThis.fetch;
    try {
      await inOrder([401, 403], async (status) => {
        globalThis.fetch = Object.assign(
          async () =>
            await Promise.resolve(
              new Response('{"message":"401 Unauthorized"}', {
                status,
                headers: { "content-type": "application/json" },
              })
            ),
          { preconnect: fetch.preconnect }
        );
        const promise = fetchPRArtifactDocument(
          runtime,
          gitlabMetadata,
          { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
          `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
        );
        // The actionable outcome: the reader is told to log in, not that HTTP 401 happened.
        expect(await rejection(promise)).toMatchObject({ status: 401 });
        expect(await rethrown(promise)).toThrow(
          /glab auth login --hostname gitlab\.example\.com/u
        );
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("leaves a GitHub 403 as a transport status, since it also covers rate limits", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () =>
        await Promise.resolve(new Response("rate limited", { status: 403 })),
      { preconnect: fetch.preconnect }
    );
    try {
      const promise = fetchPRArtifactDocument(
        runtime,
        github,
        context,
        "https://github.com/acme/widgets/blob/main/docs/review.html"
      );
      expect(await rejection(promise)).toMatchObject({ status: 502 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("does not forward the GitLab token to a cross-origin redirect after the upload rewrite", async () => {
    // The module-global auth cache is keyed by platform and host with a 5 minute TTL, so
    // this deliberately resolves the same `test-token` every other gitlab test in this file
    // does: whether the cache is cold or warm, request one carries that exact token.
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    const tokens: string[] = [];
    const signedUrl =
      "https://objects.example.net/gitlab/review.md?signature=abc";
    globalThis.fetch = Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        requestedUrls.push(
          input instanceof Request ? input.url : String(input)
        );
        tokens.push(new Headers(init?.headers).get("private-token") ?? "");
        // Object storage hands an upload off to a signed URL on an unrelated host.
        return await Promise.resolve(
          requestedUrls.length === 1
            ? new Response(null, {
                status: 302,
                headers: { location: signedUrl },
              })
            : new Response("# Review", {
                headers: { "content-type": "text/markdown" },
              })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactDocument(
        runtime,
        gitlabMetadata,
        { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
      );
      expect(result.content).toBe("# Review");
      expect(requestedUrls[0]).toContain(
        "/api/v4/projects/acme%2Fwidgets/uploads/"
      );
      expect(requestedUrls[1]).toBe(signedUrl);
      // The invariant: routing uploads through the API must not widen where the
      // credential travels. The token stops at the provider's own origin.
      expect(tokens).toEqual(["test-token", ""]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fails loudly instead of rendering a provider sign-in page", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({ stdout: "", stderr: "", exitCode: 1 });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) =>
        await Promise.resolve(
          (input instanceof Request ? input.url : String(input)).includes(
            "/api/v4/"
          )
            ? new Response(null, {
                status: 302,
                headers: {
                  location: "https://gitlab.example.com/users/auth/saml",
                },
              })
            : new Response('<form action="/users/auth/saml">', {
                headers: { "content-type": "text/html" },
              })
        ),
      { preconnect: fetch.preconnect }
    );
    try {
      const promise = fetchPRArtifactDocument(
        runtime,
        gitlabMetadata,
        { ...context, body: `[review](/uploads/${uploadSecret}/review.md)` },
        `https://gitlab.example.com/uploads/${uploadSecret}/review.md`
      );
      expect(await rethrown(promise)).toThrow(/requires authentication/u);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("fetchPRArtifactContent", () => {
  test("normalizes provider blob media, preserves bytes, and forwards a valid range", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    let receivedRange = "";
    globalThis.fetch = Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        requestedUrl = input instanceof Request ? input.url : String(input);
        receivedRange = new Headers(init?.headers).get("range") ?? "";
        return await Promise.resolve(
          new Response(Uint8Array.from([0, 1, 2, 255]), {
            status: 206,
            headers: {
              "content-type": "image/png",
              "content-range": "bytes 0-3/4",
              "accept-ranges": "bytes",
            },
          })
        );
      },
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactContent(
        runtime,
        github,
        context,
        "https://github.com/acme/widgets/blob/main/assets/demo.png",
        { range: "bytes=0-3" }
      );
      expect(requestedUrl).toBe(
        "https://raw.githubusercontent.com/acme/widgets/main/assets/demo.png"
      );
      expect(receivedRange).toBe("bytes=0-3");
      expect([...result.content]).toEqual([0, 1, 2, 255]);
      expect(result).toMatchObject({
        status: 206,
        contentType: "image/png",
        contentRange: "bytes 0-3/4",
        acceptRanges: "bytes",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("allows a provider resource derived from a referenced document and rewrites CSS assets", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () =>
        await Promise.resolve(
          new Response(
            [
              ".hero { background: url(../images/hero.png); }",
              ".icon { background: url(https://cdn.example.com/icon.svg); }",
            ].join("\n"),
            { headers: { "content-type": "text/css" } }
          )
        ),
      { preconnect: fetch.preconnect }
    );
    try {
      const result = await fetchPRArtifactContent(
        runtime,
        github,
        context,
        "https://raw.githubusercontent.com/acme/widgets/main/styles/review.css",
        {
          sourceUrl:
            "https://github.com/acme/widgets/blob/main/docs/review.html",
        }
      );
      const css = new TextDecoder().decode(result.content);
      expect(css).toContain("/api/pr-artifact-content?");
      expect(css).toContain("hero.png");
      expect(css).toContain("source=");
      expect(css).toContain("url(https://cdn.example.com/icon.svg)");
      expect(css).not.toContain("url=https%3A%2F%2Fcdn.example.com");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("buffers the complete bounded response before returning it", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({
          stdout: "test-token\n",
          stderr: "",
          exitCode: 0,
        });
      },
    };
    const originalFetch = globalThis.fetch;
    let finishBody: (() => void) | undefined;
    let markBodyStarted: (() => void) | undefined;
    const bodyStarted = fromCallback((resolve) => {
      markBodyStarted = resolve;
    });
    globalThis.fetch = Object.assign(
      async () =>
        await Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(Uint8Array.from([1, 2]));
                finishBody = () => {
                  controller.enqueue(Uint8Array.from([3, 4]));
                  controller.close();
                };
                markBodyStarted?.();
              },
            }),
            { headers: { "content-type": "video/mp4" } }
          )
        ),
      { preconnect: fetch.preconnect }
    );
    try {
      let settled = false;
      const pending = fetchPRArtifactContent(
        runtime,
        github,
        context,
        "https://github.com/acme/widgets/blob/main/assets/demo.png"
      ).then((result) => {
        settled = true;
        return result;
      });
      await bodyStarted;
      expect(settled).toBe(false);
      if (finishBody === undefined) {
        throw new Error("Expected response body controller");
      }
      finishBody();
      const result = await pending;
      expect([...result.content]).toEqual([1, 2, 3, 4]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("rejects an unreferenced provider resource without a referenced source document", async () => {
    const runtime: PRRuntime = {
      async runCommand() {
        return await Promise.resolve({ stdout: "", stderr: "", exitCode: 1 });
      },
    };
    expect(
      await rejection(
        fetchPRArtifactContent(
          runtime,
          github,
          context,
          "https://raw.githubusercontent.com/acme/widgets/main/private/secret.png"
        )
      )
    ).toMatchObject({ status: 403 });
  });
});
