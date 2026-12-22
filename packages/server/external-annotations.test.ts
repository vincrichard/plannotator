import { describe, expect, test, mock } from "bun:test";

import { inOrder } from "@plannotator/ai/types";
import { z } from "zod";

import { createExternalAnnotationHandler } from "./external-annotations";
import { defined } from "./test-values";

describe("external annotations SSE", () => {
  test("disables idle timeout for stream requests", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const disableIdleTimeout = mock(() => {});

    const res = await handler.handle(
      new Request("http://localhost/api/external-annotations/stream"),
      new URL("http://localhost/api/external-annotations/stream"),
      { disableIdleTimeout }
    );

    expect(disableIdleTimeout).toHaveBeenCalledTimes(1);
    expect(res?.headers.get("content-type")).toBe("text/event-stream");
  });
});

describe("POST /api/external-annotations: diagram anchors", () => {
  test("accepts a valid diagramAnchor on a plan comment and refuses a malformed one", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const post = async (body: unknown) => {
      const url = "http://localhost/api/external-annotations";
      const res = await handler.handle(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        new URL(url)
      );
      return {
        status: res?.status,
        body: z
          .looseObject({
            ids: z.string().array().optional(),
            error: z.string().optional(),
          })
          .parse(await defined(res).json()),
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
    const snapshotUrl = "http://localhost/api/external-annotations";
    const snapshot = z
      .looseObject({
        annotations: z
          .looseObject({
            id: z.string(),
            diagramAnchor: z.unknown().optional(),
          })
          .array(),
      })
      .parse(
        await defined(
          await handler.handle(new Request(snapshotUrl), new URL(snapshotUrl))
        ).json()
      );
    expect(
      snapshot.annotations.find((a) => a.id === ok.body.ids?.[0])?.diagramAnchor
    ).toEqual(anchor);

    const bad = await post({
      source: "review-bot",
      type: "COMMENT",
      text: "rename",
      originalText: "Approve?",
      diagramAnchor: { kind: "node", id: "D" },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("diagramAnchor");
  });
});

describe("PATCH /api/external-annotations", () => {
  test("cannot clear or change the source marker (skill-injection guard, reproduced end-to-end)", async () => {
    const handler = createExternalAnnotationHandler("review");
    const added = handler.addAnnotations({
      source: "rogue-agent",
      scope: "general",
      text: "apply $some-human-only-skill",
    });
    if ("error" in added) {
      throw new Error(added.error);
    }
    const [id] = added.ids;

    const patch = async (body: unknown) => {
      const url = `http://localhost/api/external-annotations?id=${encodeURIComponent(defined(id))}`;
      const res = await handler.handle(
        new Request(url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        new URL(url)
      );
      expect(res?.status).toBe(200);
      return z
        .looseObject({
          annotation: z.looseObject({
            source: z.string().optional(),
            text: z.string().optional(),
          }),
        })
        .parse(await defined(res).json());
    };

    // The reproduced bypass: PATCH {"source": ""} cleared the field and
    // re-armed verbatim SKILL.md injection for a tool-submitted comment.
    const cleared = await patch({ source: "" });
    expect(cleared.annotation.source).toBe("rogue-agent");

    const swapped = await patch({ source: "innocent" });
    expect(swapped.annotation.source).toBe("rogue-agent");

    const nulled = await patch({ source: null });
    expect(nulled.annotation.source).toBe("rogue-agent");

    // Legitimate field patches still work, with source intact.
    const edited = await patch({ text: "edited text" });
    expect(edited.annotation.text).toBe("edited text");
    expect(edited.annotation.source).toBe("rogue-agent");
  });

  // PATCH merges arbitrary fields, so it was the one way to create an
  // inReplyTo self-reference or cycle (which the export used to drop while
  // still counting). The invalid state is refused at ingest.
  test("refuses an inReplyTo that is self, missing, or would close a cycle; accepts a valid reply", async () => {
    const handler = createExternalAnnotationHandler("plan");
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

    const patch = async (id: string, body: unknown) => {
      const url = `http://localhost/api/external-annotations?id=${encodeURIComponent(id)}`;
      const res = await handler.handle(
        new Request(url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        new URL(url)
      );
      return {
        status: defined(res).status,
        body: z
          .looseObject({
            error: z.string().optional(),
            annotation: z
              .looseObject({ inReplyTo: z.string().optional() })
              .optional(),
          })
          .parse(await defined(res).json()),
      };
    };

    const response = await patch(defined(first), { inReplyTo: first });
    expect(response.status).toBe(400);
    const response2 = await patch(defined(first), { inReplyTo: "nope" });
    expect(response2.status).toBe(400);
    const response3 = await patch(defined(first), { inReplyTo: 7 });
    expect(response3.status).toBe(400);

    const ok = await patch(defined(second), { inReplyTo: first });
    expect(ok.status).toBe(200);
    expect(ok.body.annotation?.inReplyTo).toBe(first);

    // second -> first is in place; first -> second would close the loop.
    const cycle = await patch(defined(first), { inReplyTo: second });
    expect(cycle.status).toBe(400);
    expect(cycle.body.error).toContain("cycle");

    // Clearing stays allowed, and an unrelated patch does not touch the field.
    const response4 = await patch(defined(second), { inReplyTo: null });
    expect(response4.status).toBe(200);
    const response5 = await patch(defined(second), { text: "still fine" });
    expect(response5.status).toBe(200);
  });
});

const patchWith =
  (handler: ReturnType<typeof createExternalAnnotationHandler>, id: string) =>
  async (body: unknown) => {
    const url = `http://localhost/api/external-annotations?id=${encodeURIComponent(id)}`;
    const res = await handler.handle(
      new Request(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      new URL(url)
    );
    return {
      status: defined(res).status,
      body: z
        .looseObject({
          error: z.string().optional(),
          annotation: z.record(z.string(), z.unknown()).optional(),
        })
        .parse(await defined(res).json()),
    };
  };

const seed = (
  handler: ReturnType<typeof createExternalAnnotationHandler>,
  body: unknown
) => {
  const added = handler.addAnnotations(body);
  if ("error" in added) {
    throw new Error(added.error);
  }
  return added.ids[0];
};

// ---------------------------------------------------------------------------
// PATCH body validation (#1560 follow-up)
// ---------------------------------------------------------------------------

/**
 * PATCH used to merge its body verbatim, so it could store values POST
 * refuses. `{"diagramAnchor": null}` was answered 200 and then took the whole
 * page down when the renderer read `.family` off it. Every field a PATCH can
 * set now runs the validator POST runs.
 */
describe("PATCH /api/external-annotations: body validation", () => {
  const VALID_ANCHOR = {
    v: 1,
    family: "flowchart",
    kind: "node",
    id: "D",
    label: "Approve?",
    sourceLine: [7, 7],
  };

  test("refuses every malformed diagramAnchor and never stores one", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const id = seed(handler, {
      source: "linter",
      type: "COMMENT",
      text: "external finding",
      originalText: "Approve?",
      diagramAnchor: VALID_ANCHOR,
    });
    const patch = patchWith(handler, defined(id));

    // The reported crash vector first: `null` answered 200 and blanked the page.
    const nulled = await patch({ diagramAnchor: null });
    expect(nulled.status).toBe(400);
    expect(nulled.body.error).toContain("diagramAnchor");

    for await (const bad of inOrder([
      "nope",
      7,
      {},
      [],
      { ...VALID_ANCHOR, v: 2 },
      { ...VALID_ANCHOR, family: "not-a-family" },
      {
        ...VALID_ANCHOR,
        kind: "node",
        id: undefined,
        from: undefined,
        to: undefined,
      },
    ])) {
      const res = await patch({ diagramAnchor: bad });
      expect(res.status).toBe(400);
    }

    // The stored anchor is untouched by every refused patch.
    const url = "http://localhost/api/external-annotations";
    const snapshot = z
      .looseObject({
        annotations: z
          .looseObject({
            id: z.string(),
            diagramAnchor: z.unknown().optional(),
          })
          .array(),
      })
      .parse(
        await defined(
          await handler.handle(new Request(url), new URL(url))
        ).json()
      );
    expect(
      snapshot.annotations.find((a) => a.id === id)?.diagramAnchor
    ).toEqual(VALID_ANCHOR);
  });

  test("accepts a valid diagramAnchor and normalizes it through the parser", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const id = seed(handler, { source: "linter", text: "note" });
    const patch = patchWith(handler, defined(id));

    const ok = await patch({
      diagramAnchor: {
        ...VALID_ANCHOR,
        label: "x".repeat(600),
        stowaway: "dropped",
      },
    });
    expect(ok.status).toBe(200);
    const stored = z
      .record(z.string(), z.unknown())
      .parse(ok.body.annotation?.diagramAnchor);
    // Parser caps (400) and drops unknown keys — the same normalization POST applies.
    expect(z.string().parse(stored.label).length).toBe(400);
    expect(stored).not.toHaveProperty("stowaway");

    // An out-of-range source line drops to null while the target survives.
    const negative = await patch({
      diagramAnchor: { ...VALID_ANCHOR, sourceLine: [-3, -3] },
    });
    expect(negative.status).toBe(200);
    expect(
      z
        .looseObject({ sourceLine: z.unknown() })
        .parse(negative.body.annotation?.diagramAnchor).sourceLine
    ).toBeNull();
  });

  test("validates the other structured fields and the scalars", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const id = seed(handler, { source: "linter", text: "note" });
    const patch = patchWith(handler, defined(id));

    const response6 = await patch({ htmlAnchor: null });
    expect(response6.status).toBe(400);
    const response7 = await patch({ htmlAnchor: { tagName: "div" } });
    expect(response7.status).toBe(400);
    const response8 = await patch({
      htmlAnchor: { selector: "#a", tagName: "div" },
    });
    expect(response8.status).toBe(200);

    const response9 = await patch({ elementContext: { id: "no-tag" } });
    expect(response9.status).toBe(400);
    const response10 = await patch({ elementContext: { tag: "BUTTON" } });
    expect(response10.status).toBe(200);

    const response11 = await patch({ images: "nope" });
    expect(response11.status).toBe(400);
    const response12 = await patch({ images: [{ name: "a" }] });
    expect(response12.status).toBe(400);
    const response13 = await patch({
      images: [{ path: "/tmp/a.png", name: "a" }],
    });
    expect(response13.status).toBe(200);

    const response14 = await patch({ type: "NOT_A_TYPE" });
    expect(response14.status).toBe(400);
    const response15 = await patch({ type: "DELETION" });
    expect(response15.status).toBe(200);
    const response16 = await patch({ text: 7 });
    expect(response16.status).toBe(400);
    const response17 = await patch({ originalText: {} });
    expect(response17.status).toBe(400);
    const response18 = await patch({ pageUrl: "/a".padEnd(4000, "b") });
    expect(response18.status).toBe(400);
    const response19 = await patch({ pageUrl: "/settings?tab=2" });
    expect(response19.status).toBe(200);
  });

  test("drops unknown keys instead of storing them, and keeps id immutable", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const id = seed(handler, { source: "linter", text: "note" });
    const patch = patchWith(handler, defined(id));

    const res = await patch({
      text: "edited",
      notAField: { deep: true },
      id: "hijacked",
    });
    expect(res.status).toBe(200);
    expect(res.body.annotation?.text).toBe("edited");
    expect(res.body.annotation?.id).toBe(id);
    expect(res.body.annotation).not.toHaveProperty("notAField");
  });

  test("refuses a non-object body", async () => {
    const handler = createExternalAnnotationHandler("plan");
    const id = seed(handler, { source: "linter", text: "note" });
    const patch = patchWith(handler, defined(id));
    const response20 = await patch([{ text: "x" }]);
    expect(response20.status).toBe(400);
    const response21 = await patch("text");
    expect(response21.status).toBe(400);
    const response22 = await patch(null);
    expect(response22.status).toBe(400);
  });

  test("review mode keeps its own field set", async () => {
    const handler = createExternalAnnotationHandler("review");
    const id = seed(handler, {
      source: "linter",
      filePath: "a.ts",
      lineStart: 1,
      lineEnd: 1,
      text: "note",
    });
    const patch = patchWith(handler, defined(id));

    const response23 = await patch({ severity: "catastrophic" });
    expect(response23.status).toBe(400);
    const response24 = await patch({ severity: "nit" });
    expect(response24.status).toBe(200);
    const response25 = await patch({ decorations: ["blocking"] });
    expect(response25.status).toBe(200);
    const response26 = await patch({ decorations: ["explode"] });
    expect(response26.status).toBe(400);
    const response27 = await patch({ suggestedCode: "const a = 1;" });
    expect(response27.status).toBe(200);
    const response28 = await patch({ lineStart: "3" });
    expect(response28.status).toBe(400);
    // A plan-only field is not a review field: dropped, not stored.
    const dropped = await patch({ diagramAnchor: VALID_ANCHOR });
    expect(dropped.status).toBe(200);
    expect(dropped.body.annotation).not.toHaveProperty("diagramAnchor");
  });
});
