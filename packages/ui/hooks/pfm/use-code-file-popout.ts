import { parseCodePath } from "@plannotator/core/code-file";
import { requireRecord } from "@plannotator/core/project";
import { useState, useCallback } from "react";

import { hasText } from "../../utils/values";

interface CodeFileState {
  filepath: string;
  contents: string;
  prerenderedHTML?: string | undefined;
  error?: string | undefined;
  requestedPath?: string | undefined;
  line?: number | undefined;
  lineEnd?: number | undefined;
}

interface UseCodeFilePopoutOptions {
  buildUrl: (codePath: string) => string;
}

export interface UseCodeFilePopoutReturn {
  open: (codePath: string) => void;
  close: () => void;
  isLoading: boolean;
  popoutProps: {
    open: boolean;
    onClose: () => void;
    filepath: string;
    contents: string;
    prerenderedHTML?: string | undefined;
    error?: string | undefined;
    requestedPath?: string | undefined;
    line?: number | undefined;
    lineEnd?: number | undefined;
  } | null;
}

export const useCodeFilePopout = (
  options: UseCodeFilePopoutOptions
): UseCodeFilePopoutReturn => {
  const { buildUrl } = options;
  const [state, setState] = useState<CodeFileState | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const close = useCallback(() => {
    setState(null);
    setIsLoading(false);
  }, []);

  const open = useCallback(
    async (codePath: string) => {
      setIsLoading(true);
      const parsed = parseCodePath(codePath);
      try {
        const res = await fetch(buildUrl(codePath));
        const data = readCodeFile(await res.json());
        if (
          !res.ok ||
          hasText(data.error) ||
          !(data.codeFile === true) ||
          typeof data.contents !== "string" ||
          !hasText(data.filepath)
        ) {
          setState({
            filepath: codePath,
            contents: "",
            error: data.error ?? `File not found in repo: ${codePath}`,
            requestedPath: codePath,
          });
          setIsLoading(false);
          return;
        }
        setState({
          filepath: data.filepath,
          contents: data.contents,
          prerenderedHTML: data.prerenderedHTML,
          line: data.line ?? parsed.line,
          lineEnd: data.lineEnd ?? parsed.lineEnd,
        });
        setIsLoading(false);
      } catch {
        setState({
          filepath: codePath,
          contents: "",
          error: `Failed to load: ${codePath}`,
          requestedPath: codePath,
        });
        setIsLoading(false);
      }
    },
    [buildUrl]
  );

  return {
    open: (codePath) => {
      void open(codePath);
    },
    close,
    isLoading,
    popoutProps: state
      ? {
          open: true,
          onClose: close,
          filepath: state.filepath,
          contents: state.contents,
          prerenderedHTML: state.prerenderedHTML,
          error: state.error,
          requestedPath: state.requestedPath,
          line: state.line,
          lineEnd: state.lineEnd,
        }
      : null,
  };
};

const readCodeFile = (input: unknown) => {
  const {
    codeFile,
    contents,
    filepath,
    prerenderedHTML,
    error,
    line,
    lineEnd,
  } = requireRecord(input);
  return {
    codeFile,
    contents,
    filepath: typeof filepath === "string" ? filepath : undefined,
    prerenderedHTML:
      typeof prerenderedHTML === "string" ? prerenderedHTML : undefined,
    error: typeof error === "string" ? error : undefined,
    line: typeof line === "number" ? line : undefined,
    lineEnd: typeof lineEnd === "number" ? lineEnd : undefined,
  };
};
