import { hasValue } from "@plannotator/core/project";
import type { EditorAnnotation } from "@plannotator/shared/types";
import { z } from "zod";

/**
 * Editor Annotations — ephemeral in-memory store for VS Code editor selections.
 *
 * The VS Code extension POSTs annotations from the editor; the webview app
 * polls to pick them up. The array lives in this closure and dies when the
 * server stops. No disk persistence.
 */

export type { EditorAnnotation } from "@plannotator/shared/types";

export interface EditorAnnotationHandler {
  handle: (req: Request, url: URL) => Promise<Response | null>;
}

export const createEditorAnnotationHandler = (): EditorAnnotationHandler => {
  const annotations: EditorAnnotation[] = [];

  return {
    async handle(req: Request, url: URL): Promise<Response | null> {
      // GET /api/editor-annotations — return all
      if (url.pathname === "/api/editor-annotations" && req.method === "GET") {
        return Response.json({ annotations });
      }

      // POST /api/editor-annotation — add one
      if (url.pathname === "/api/editor-annotation" && req.method === "POST") {
        try {
          const body = z
            .looseObject({
              filePath: z.string().optional(),
              selectedText: z.string().optional(),
              lineStart: z.number().optional(),
              lineEnd: z.number().optional(),
              comment: z.string().optional(),
            })
            .parse(await req.json());

          if (
            !hasValue(body.filePath) ||
            !hasValue(body.selectedText) ||
            !hasValue(body.lineStart) ||
            !hasValue(body.lineEnd)
          ) {
            return Response.json(
              { error: "Missing required fields" },
              { status: 400 }
            );
          }

          const annotation: EditorAnnotation = {
            id: crypto.randomUUID(),
            filePath: body.filePath,
            selectedText: body.selectedText,
            lineStart: body.lineStart,
            lineEnd: body.lineEnd,
            ...(body.comment === undefined ? {} : { comment: body.comment }),
            createdAt: Date.now(),
          };

          annotations.push(annotation);
          return Response.json({ id: annotation.id });
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 });
        }
      }

      // DELETE /api/editor-annotation?id=xxx — remove one
      if (
        url.pathname === "/api/editor-annotation" &&
        req.method === "DELETE"
      ) {
        const id = url.searchParams.get("id");
        if (!hasValue(id)) {
          return Response.json(
            { error: "Missing id parameter" },
            { status: 400 }
          );
        }
        const idx = annotations.findIndex((a) => a.id === id);
        if (idx !== -1) {
          annotations.splice(idx, 1);
        }
        return Response.json({ ok: true });
      }

      // Not handled
      return null;
    },
  };
};
