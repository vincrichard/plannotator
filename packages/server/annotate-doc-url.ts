import nodePath from "node:path";

const { dirname } = nodePath;

export const applyAnnotateDocSessionParams = (
  requestUrl: string,
  sourceFilePath: string,
  convertHtml: boolean
): { url: string; changed: boolean } => {
  const docUrl = new URL(requestUrl);
  let changed = false;

  if (
    !docUrl.searchParams.has("base") &&
    !/^https?:\/\//iu.test(sourceFilePath)
  ) {
    docUrl.searchParams.set("base", dirname(sourceFilePath));
    changed = true;
  }

  if (convertHtml && !docUrl.searchParams.has("convert")) {
    docUrl.searchParams.set("convert", "1");
    changed = true;
  }

  return { url: docUrl.toString(), changed };
};
