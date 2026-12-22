/**
 * Test script for Plannotator server
 *
 * Usage:
 *   bun run tests/manual/test-server.ts [origin]
 *
 * Examples:
 *   bun run tests/manual/test-server.ts              # defaults to claude-code
 *   bun run tests/manual/test-server.ts opencode     # tests opencode origin
 *
 * Reads plan from stdin if provided, otherwise uses a sample plan.
 */

import { AGENT_CONFIG } from "@plannotator/core/agents";
import type { Origin } from "@plannotator/core/agents";
import { startPlannotatorServer, handleServerReady } from "@plannotator/server";

import html from "../../apps/hook/dist/index.html" with { type: "text" };
import { checked, isText } from "../helpers/values";

const isOrigin = (value: string): value is Origin =>
  Object.hasOwn(AGENT_CONFIG, value);

const rawOrigin = process.argv[2] ?? "";
const origin: Origin = isOrigin(rawOrigin) ? rawOrigin : "claude-code";
const sharingEnabled = process.env.PLANNOTATOR_SHARE !== "disabled";

// Use sample plan (stdin reading was blocking)
const plan = `# Test Plan: Sample Feature

## Overview
This is a sample plan for testing the Plannotator UI.

## Implementation

\`\`\`typescript
function hello() {
  console.log("Hello, world!");
}
\`\`\`

## Checklist
- [ ] Step 1
- [ ] Step 2
- [x] Step 3
`;

console.error(`Starting Plannotator server with origin: ${origin}`);

const server = await startPlannotatorServer({
  plan,
  origin,
  sharingEnabled,
  htmlContent: checked(isText, html),
  onReady: async (url, isRemote, port) => {
    await handleServerReady(url, isRemote, port);
  },
});

const result = await server.waitForDecision();
await Bun.sleep(1500);
await server.stop();

console.log(JSON.stringify(result, null, 2));
process.exit(0);
