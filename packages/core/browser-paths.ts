export const normalizeBrowserPath = (path: string): string => {
  const withForwardSlashes = path.replaceAll("\\", "/");
  const prefix = withForwardSlashes.startsWith("//") ? "//" : "";
  const collapsed =
    prefix + withForwardSlashes.slice(prefix.length).replaceAll(/\/+/gu, "/");
  if (collapsed === "/" || /^[A-Za-z]:\/$/u.test(collapsed)) {
    return collapsed;
  }
  return collapsed.replace(/\/+$/u, "");
};

export const dirnameBrowserPath = (path: string): string => {
  const normalized = normalizeBrowserPath(path);
  const driveRootMatch = /^(?<drive>[A-Za-z]:)\/[^/]+$/u.exec(normalized);
  if (driveRootMatch) {
    return `${driveRootMatch[1]}/`;
  }
  const index = normalized.lastIndexOf("/");
  if (index === -1) {
    return normalized;
  }
  if (index === 0) {
    return "/";
  }
  return normalized.slice(0, index);
};

export const pathIsInsideDir = (path: string, dir: string): boolean => {
  const normalizedPath = normalizeBrowserPath(path);
  const normalizedDir = normalizeBrowserPath(dir);
  if (!normalizedDir) {
    return normalizedPath === "";
  }
  const dirPrefix = normalizedDir.endsWith("/")
    ? normalizedDir
    : `${normalizedDir}/`;
  return (
    normalizedPath === normalizedDir || normalizedPath.startsWith(dirPrefix)
  );
};
