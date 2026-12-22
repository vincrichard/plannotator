/**
 * External annotations (Pi/Node): PATCH ingest of `inReplyTo`.
 *
 * Node mirror of the PATCH describe in packages/server/external-annotations.test.ts:
 * PATCH merges arbitrary fields, so it was the one way to create an inReplyTo
 * self-reference or cycle; the invalid state is refused at ingest on both
 * runtimes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import {
  requireRecord,
  inOrder,
  fromCallback,
  records,
} from "../generated/ai/types.ts";
import { requireText, jsonRecord, at } from "../test-support.ts";
import { required } from "../values.ts";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import { requestUrl } from "./helpers.ts";

describe("pi external annotations: PATCH inReplyTo", () => {
  const handler = createExternalAnnotationHandler("plan");
  let server: Server;
  let base = "";

  const answer = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const handled = await handler.handle(req, res, requestUrl(req));
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      void answer(req, res);
    });
    await fromCallback((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no port");
    }
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(() => {
    server.close();
  });

  const patch = async (id: string, body: unknown) => {
    const res = await fetch(
      `${base}/api/external-annotations?id=${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    return {
      status: res.status,
      body: await jsonRecord(res),
    };
  };

  test("POST accepts a validated diagramAnchor and refuses a malformed one (Node mirror of the Bun case)", async () => {
    const post = async (body: unknown) => {
      const res = await fetch(`${base}/api/external-annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return {
        status: res.status,
        body: await jsonRecord(res),
      };
    };
    const anchor = {
      v: 1,
      family: "flowchart",
      kind: "node",
      id: "D",
      label: "Approve?",
      sourceLine: [7, 7],
    };
    const ok = await post({
      source: "review-bot",
      type: "COMMENT",
      text: "rename",
      originalText: "Approve?",
      diagramAnchor: anchor,
    });
    expect(ok.status).toBe(201);
    const response = await fetch(`${base}/api/external-annotations`);
    const snapshot = await jsonRecord(response);
    expect(
      records(snapshot.annotations).find(
        (a) => a.id === at(ok, "body", "ids", 0)
      )?.diagramAnchor
    ).toEqual(anchor);

    const bad = await post({
      source: "review-bot",
      type: "COMMENT",
      text: "rename",
      originalText: "Approve?",
      diagramAnchor: { kind: "node" },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("diagramAnchor");
  });

  test("refuses an inReplyTo that is self, missing, or would close a cycle; accepts a valid reply", async () => {
    const added = handler.addAnnotations({
      annotations: [
        { source: "tool", text: "first" },
        { source: "tool", text: "second" },
      ],
    });
    if ("error" in added) {
      throw new Error(added.error);
    }
    const [first, second] = added.ids;

    const response = await patch(required(first), { inReplyTo: first });
    expect(response.status).toBe(400);
    const nextResponse = await patch(required(first), { inReplyTo: "nope" });
    expect(nextResponse.status).toBe(400);
    const thirdResponse = await patch(required(first), { inReplyTo: 7 });
    expect(thirdResponse.status).toBe(400);

    const ok = await patch(required(second), { inReplyTo: first });
    expect(ok.status).toBe(200);
    expect(at(ok, "body", "annotation", "inReplyTo")).toBe(first);

    const cycle = await patch(required(first), { inReplyTo: second });
    expect(cycle.status).toBe(400);
    expect(cycle.body.error).toContain("cycle");

    const fourthResponse = await patch(required(second), { inReplyTo: null });
    expect(fourthResponse.status).toBe(200);
    const fifthResponse = await patch(required(second), { text: "still fine" });
    expect(fifthResponse.status).toBe(200);
  });
});

/**
 * Node mirror of the PATCH body-validation describe in
 * packages/server/external-annotations.test.ts (#1560 follow-up): PATCH used
 * to merge its body verbatim, so `{"diagramAnchor": null}` was answered 200
 * and then blanked the page when the renderer read `.family` off it.
 */
describe("pi external annotations: PATCH body validation", () => {
  const handler = createExternalAnnotationHandler("plan");
  const reviewHandler = createExternalAnnotationHandler("review");
  let server: Server;
  let base = "";

  const answer = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const url = requestUrl(req);
    const forReview = url.searchParams.get("mode") === "review";
    const target = forReview ? reviewHandler : handler;
    const handled = await target.handle(req, res, url);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      void answer(req, res);
    });
    await fromCallback((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no port");
    }
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(() => {
    server.close();
  });

  const seed = (target: typeof handler, body: unknown) => {
    const added = target.addAnnotations(body);
    if ("error" in added) {
      throw new Error(added.error);
    }
    return added.ids[0];
  };

  const patch = async (id: string, body: unknown, mode?: "review") => {
    const qs = mode ? `&mode=${mode}` : "";
    const res = await fetch(
      `${base}/api/external-annotations?id=${encodeURIComponent(id)}${qs}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    return {
      status: res.status,
      body: await jsonRecord(res),
    };
  };

  const VALID_ANCHOR = {
    v: 1,
    family: "flowchart",
    kind: "node",
    id: "D",
    label: "Approve?",
    sourceLine: [7, 7],
  };

  test("refuses every malformed diagramAnchor and leaves the stored one intact", async () => {
    const id = required(
      seed(handler, {
        source: "linter",
        type: "COMMENT",
        text: "external finding",
        originalText: "Approve?",
        diagramAnchor: VALID_ANCHOR,
      })
    );

    const nulled = await patch(id, { diagramAnchor: null });
    expect(nulled.status).toBe(400);
    expect(nulled.body.error).toContain("diagramAnchor");

    for await (const bad of inOrder([
      "nope",
      7,
      {},
      [],
      { ...VALID_ANCHOR, v: 2 },
      { ...VALID_ANCHOR, family: "not-a-family" },
    ])) {
      const response = await patch(id, { diagramAnchor: bad });
      expect(response.status).toBe(400);
    }

    const nextResponse = await fetch(`${base}/api/external-annotations`);
    const snapshot = await jsonRecord(nextResponse);
    expect(
      records(snapshot.annotations).find((a) => a.id === id)?.diagramAnchor
    ).toEqual(VALID_ANCHOR);
  });

  test("normalizes an accepted anchor and validates the other fields", async () => {
    const id = required(seed(handler, { source: "linter", text: "note" }));

    const ok = await patch(id, {
      diagramAnchor: {
        ...VALID_ANCHOR,
        label: "x".repeat(600),
        stowaway: "dropped",
      },
    });
    expect(ok.status).toBe(200);
    const stored = requireRecord(at(ok, "body", "annotation", "diagramAnchor"));
    expect(requireText(stored.label).length).toBe(400);
    expect(stored).not.toHaveProperty("stowaway");

    const response = await patch(id, {
      diagramAnchor: { ...VALID_ANCHOR, sourceLine: [-3, -3] },
    });
    expect(response.status).toBe(200);
    const nextResponse = await patch(id, { htmlAnchor: { tagName: "div" } });
    expect(nextResponse.status).toBe(400);
    const thirdResponse = await patch(id, {
      htmlAnchor: { selector: "#a", tagName: "div" },
    });
    expect(thirdResponse.status).toBe(200);
    const fourthResponse = await patch(id, {
      elementContext: { id: "no-tag" },
    });
    expect(fourthResponse.status).toBe(400);
    const fifthResponse = await patch(id, { images: [{ name: "a" }] });
    expect(fifthResponse.status).toBe(400);
    const sixthResponse = await patch(id, { type: "NOT_A_TYPE" });
    expect(sixthResponse.status).toBe(400);
    const seventhResponse = await patch(id, { text: 7 });
    expect(seventhResponse.status).toBe(400);
    const eighthResponse = await patch(id, [{ text: "x" }]);
    expect(eighthResponse.status).toBe(400);

    const dropped = await patch(id, {
      text: "edited",
      notAField: { deep: true },
    });
    expect(dropped.status).toBe(200);
    expect(at(dropped, "body", "annotation", "text")).toBe("edited");
    expect(dropped.body.annotation).not.toHaveProperty("notAField");
  });

  test("review mode keeps its own field set", async () => {
    const id = required(
      seed(reviewHandler, {
        source: "linter",
        filePath: "a.ts",
        lineStart: 1,
        lineEnd: 1,
        text: "note",
      })
    );
    const response = await patch(id, { severity: "catastrophic" }, "review");
    expect(response.status).toBe(400);
    const nextResponse = await patch(id, { severity: "nit" }, "review");
    expect(nextResponse.status).toBe(200);
    const thirdResponse = await patch(
      id,
      { decorations: ["explode"] },
      "review"
    );
    expect(thirdResponse.status).toBe(400);
    const fourthResponse = await patch(id, { lineStart: "3" }, "review");
    expect(fourthResponse.status).toBe(400);
  });
});
