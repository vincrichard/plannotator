import { startAnnotateServer } from "./annotate";
/**
 * Bun annotate server: several files reviewed as one (`annotate-bundle`). The
 * scenarios are shared with the Pi mirror, see annotate-bundle.scenarios.ts.
 */
import { defineAnnotateBundleScenarios } from "./annotate-bundle.scenarios";

defineAnnotateBundleScenarios("bun", async (options) => {
  const server = await startAnnotateServer({
    ...options,
    htmlContent: "<html><body>Plannotator</body></html>",
  });
  return { url: server.url, stop: server.stop };
});
