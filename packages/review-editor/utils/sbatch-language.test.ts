import { expect, test } from "bun:test";

import { getFiletypeFromFileName, getSharedHighlighter } from "@pierre/diffs";

import "./sbatch-language";

test("Slurm scripts distinguish scheduler directives, comments and shell commands", async () => {
  expect(getFiletypeFromFileName("jobs/train.sbatch")).toBe("sbatch");
  expect(getFiletypeFromFileName("jobs/train.slurm")).toBe("sbatch");
  const theme = "github-dark";
  const highlighter = await getSharedHighlighter({
    langs: ["sbatch"],
    themes: [theme],
    preferredHighlighter: "shiki-js",
  });
  const script =
    '# comment\n#SBATCH --time=01:00:00\n#SBATCH -N2\necho "$SLURM_JOB_ID"';
  const [comment, long, short, shell] = highlighter.codeToTokens(script, {
    lang: "sbatch",
    theme,
  }).tokens;
  if (!comment || !long || !short || !shell) {
    throw new Error("Expected 4 tokenized lines");
  }
  expect(long.find((t) => t.content === "#SBATCH")?.color).toBeTruthy();
  expect(long[0]?.color).not.toBe(comment[0]?.color);
  expect(long.map((t) => t.content)).toContain("--time");
  expect(short.map((t) => t.content)).toContain("-N");
  expect(new Set(shell.map((t) => t.color)).size).toBeGreaterThan(1);
});
