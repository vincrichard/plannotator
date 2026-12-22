import { extractCandidateCodePaths } from "@plannotator/core/extract-code-paths";
import { isRecord, requireRecord } from "@plannotator/core/project";
import { useEffect, useMemo, useState } from "react";

import { hasText } from "../utils/values";
import { useChanged } from "./use-changed";

export type ValidationEntry =
  | { status: "found"; resolved: string }
  | { status: "ambiguous"; matches: string[] }
  | { status: "missing" }
  | { status: "unavailable" };

export type ValidatedMap = Map<string, ValidationEntry>;

/**
 * Extracts code-file path candidates from `markdown` and posts them to
 * `/api/doc/exists` once per markdown change. The server has typically
 * pre-warmed the file walk at plan/annotate load, so the response is fast.
 *
 * `validated` is empty until `ready` flips to true, at which point it holds
 * an entry for every candidate (including missing/unavailable ones). The
 * renderer dispatches on status — see InlineMarkdown.
 *
 * Empty candidate set short-circuits — no fetch, ready: true immediately.
 *
 * `baseDir` is the directory the active document lives in (linked-doc parent
 * or the annotate source file's parent). When set, the server tries
 * `<baseDir>/<input>` literal-resolve before its cwd walk so out-of-tree
 * relative references (e.g. `../script.ts` in `~/notes/foo.md`) don't get
 * demoted to plain text.
 */
export const useValidatedCodePaths = (
  markdown: string,
  baseDir?: string,
  disabled?: boolean
): { validated: ValidatedMap; ready: boolean } => {
  const [validated, setValidated] = useState<ValidatedMap>(new Map());
  const [ready, setReady] = useState<boolean>(false);

  const candidates = useMemo(
    () => (disabled === true ? [] : extractCandidateCodePaths(markdown)),
    [disabled, markdown]
  );
  if (useChanged(candidates, baseDir)) {
    setValidated(new Map());
    setReady(false);
  }
  useEffect((): (() => void) | undefined => {
    // Host opt-out (e.g. a backend with no /api/doc/exists). Default undefined
    // for Plannotator => unchanged. When disabled we never probe and leave
    // ready=false, so gateCodePath's no-validation fallback renders code links
    // optimistically (clickable) instead of demoting them to plain text.
    if (disabled === true) {
      return undefined;
    }

    if (candidates.length === 0) {
      return undefined;
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/doc/exists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            hasText(baseDir)
              ? { paths: candidates, base: baseDir }
              : { paths: candidates }
          ),
        });
        if (cancelled) {
          return;
        }
        if (!res.ok) {
          setReady(true);
          return;
        }
        const { results } = requireRecord(await res.json());
        if (cancelled) {
          return;
        }
        const next: ValidatedMap = new Map();
        for (const [k, v] of Object.entries(isRecord(results) ? results : {})) {
          if (isValidationEntry(v)) {
            next.set(k, v);
          }
        }
        setValidated(next);
        setReady(true);
      } catch {
        if (!cancelled) {
          setReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [candidates, baseDir, disabled]);

  // Stable reference: only changes when validated/ready actually change.
  // Without memoization, the parent provider's value is a fresh object every
  // render, forcing all context consumers (every InlineMarkdown) to re-render.
  const complete = ready || (disabled !== true && candidates.length === 0);
  return useMemo(() => ({ validated, ready: complete }), [validated, complete]);
};

const isValidationEntry = (value: unknown): value is ValidationEntry => {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.status) {
    case "found": {
      return typeof value.resolved === "string";
    }
    case "ambiguous": {
      return (
        Array.isArray(value.matches) &&
        value.matches.every((entry) => typeof entry === "string")
      );
    }
    default: {
      return value.status === "missing" || value.status === "unavailable";
    }
  }
};
