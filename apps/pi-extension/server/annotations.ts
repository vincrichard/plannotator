/**
 * Editor annotation handler (in-memory store for VS Code integration).
 * EditorAnnotation type, createEditorAnnotationHandler
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { hasText } from "../values.ts";
import { json, parseBody } from "./helpers.ts";

interface EditorAnnotation {
  id: string;
  filePath: string;
  selectedText: string;
  lineStart: number;
  lineEnd: number;
  comment?: string;
  createdAt: number;
}

/** A text field of the posted annotation; a number is taken as its digits. */
const scalarText = (value: unknown): string | undefined =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;

export const createEditorAnnotationHandler = () => {
  const annotations: EditorAnnotation[] = [];

  return {
    async handle(
      req: IncomingMessage,
      res: import("node:http").ServerResponse,
      url: URL
    ): Promise<boolean> {
      if (url.pathname === "/api/editor-annotations" && req.method === "GET") {
        json(res, { annotations });
        return true;
      }

      if (url.pathname === "/api/editor-annotation" && req.method === "POST") {
        try {
          const body = await parseBody(req);
          const filePath = scalarText(body.filePath);
          const selectedText = scalarText(body.selectedText);
          const lineStart = Number(body.lineStart ?? 0);
          const lineEnd = Number(body.lineEnd ?? 0);
          if (
            !hasText(filePath) ||
            !hasText(selectedText) ||
            lineStart === 0 ||
            lineEnd === 0
          ) {
            json(res, { error: "Missing required fields" }, 400);
            return true;
          }

          const annotation: EditorAnnotation = {
            id: randomUUID(),
            filePath,
            selectedText,
            lineStart,
            lineEnd,
            ...(typeof body.comment === "string"
              ? { comment: body.comment }
              : {}),
            createdAt: Date.now(),
          };

          annotations.push(annotation);
          json(res, { id: annotation.id });
        } catch {
          json(res, { error: "Invalid JSON" }, 400);
        }
        return true;
      }

      if (
        url.pathname === "/api/editor-annotation" &&
        req.method === "DELETE"
      ) {
        const id = url.searchParams.get("id");
        if (!hasText(id)) {
          json(res, { error: "Missing id parameter" }, 400);
          return true;
        }
        const idx = annotations.findIndex((annotation) => annotation.id === id);
        if (idx !== -1) {
          annotations.splice(idx, 1);
        }
        json(res, { ok: true });
        return true;
      }

      return false;
    },
  };
};
