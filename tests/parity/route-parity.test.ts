/**
 * Route Parity Test
 *
 * Extracts all API routes from Bun and Pi server files and asserts
 * they are identical per server (plan, review, annotate) plus shared
 * delegated handlers (editor annotations, AI endpoints).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { required } from "../helpers/values";

const { join } = nodePath;

const ROOT = join(import.meta.dir, "../..");

// --- Route extraction ---

/** Extract url.pathname === "/path" and url.pathname.startsWith("/path") */
const extractInlineRoutes = (filePath: string): string[] => {
  const src = readFileSync(filePath, "utf-8");
  const routes: string[] = [];
  const re =
    /url\.pathname\s*(?:===|\.startsWith\()\s*["'`](?<route>[^"'`]+)["'`]/gu;
  for (const m of src.matchAll(re)) {
    routes.push(required(m.groups?.route));
  }
  return routes;
};

/** Extract AI endpoint object keys: "/api/ai/foo": async ... */
const extractAIEndpointKeys = (filePath: string): string[] => {
  const src = readFileSync(filePath, "utf-8");
  const routes: string[] = [];
  const re = /"(?<route>\/api\/ai\/[^"]+)"\s*:\s*async/gu;
  for (const m of src.matchAll(re)) {
    routes.push(required(m.groups?.route));
  }
  return routes;
};

const unique = (routes: string[]): string[] => [...new Set(routes)].toSorted();

// --- File paths ---

const bun = {
  plan: join(ROOT, "packages/server/index.ts"),
  review: join(ROOT, "packages/server/review.ts"),
  annotate: join(ROOT, "packages/server/annotate.ts"),
  editorAnnotations: join(ROOT, "packages/server/editor-annotations.ts"),
};

const pi = {
  plan: join(ROOT, "apps/pi-extension/server/server-plan.ts"),
  review: join(ROOT, "apps/pi-extension/server/server-review.ts"),
  annotate: join(ROOT, "apps/pi-extension/server/server-annotate.ts"),
  editorAnnotations: join(ROOT, "apps/pi-extension/server/annotations.ts"),
};

const aiEndpointsFile = join(ROOT, "packages/ai/endpoints.ts");

// --- Tests ---

describe("route parity: Bun ↔ Pi", () => {
  test("plan server routes match", () => {
    const bunRoutes = unique(extractInlineRoutes(bun.plan));
    const piRoutes = unique(extractInlineRoutes(pi.plan));
    expect(piRoutes).toEqual(bunRoutes);
  });

  test("review server routes match", () => {
    const bunRoutes = unique(extractInlineRoutes(bun.review));
    const piRoutes = unique(extractInlineRoutes(pi.review));
    expect(piRoutes).toEqual(bunRoutes);
  });

  test("annotate server routes match", () => {
    const bunRoutes = unique(extractInlineRoutes(bun.annotate));
    const piRoutes = unique(extractInlineRoutes(pi.annotate));
    expect(piRoutes).toEqual(bunRoutes);
  });

  test("editor annotation routes match", () => {
    const bunRoutes = unique(extractInlineRoutes(bun.editorAnnotations));
    const piRoutes = unique(extractInlineRoutes(pi.editorAnnotations));
    expect(piRoutes).toEqual(bunRoutes);
  });

  test("AI endpoint keys are present (shared file)", () => {
    const routes = extractAIEndpointKeys(aiEndpointsFile);
    expect(routes.length).toBeGreaterThan(0);
    expect(routes).toContain("/api/ai/capabilities");
    expect(routes).toContain("/api/ai/session");
    expect(routes).toContain("/api/ai/query");
    expect(routes).toContain("/api/ai/abort");
    expect(routes).toContain("/api/ai/permission");
    expect(routes).toContain("/api/ai/sessions");
  });

  test("all routes across all servers match", () => {
    const bunAll = unique([
      ...extractInlineRoutes(bun.plan),
      ...extractInlineRoutes(bun.review),
      ...extractInlineRoutes(bun.annotate),
      ...extractInlineRoutes(bun.editorAnnotations),
      ...extractAIEndpointKeys(aiEndpointsFile),
    ]);

    const piAll = unique([
      ...extractInlineRoutes(pi.plan),
      ...extractInlineRoutes(pi.review),
      ...extractInlineRoutes(pi.annotate),
      ...extractInlineRoutes(pi.editorAnnotations),
      ...extractAIEndpointKeys(aiEndpointsFile),
    ]);

    expect(piAll).toEqual(bunAll);
  });
});
