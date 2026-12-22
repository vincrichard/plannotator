import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import nodePath from "node:path";

import {
  htmlAssetContentType,
  refusesHiddenHtmlAssetPath,
  rewriteCssAssetReferences,
  rewriteHtmlAssetReferences,
} from "./html-assets";
import { hasValue } from "./project.ts";

export const MAX_HTML_ASSET_BYTES = 50 * 1024 * 1024;

/**
 * Single source of truth for "is this file inside this root?" containment used
 * by every HTML asset / share-html sink (Bun route handler, share inliner, and
 * the Pi server via the vendored copy). Resolves symlinks on BOTH the root and
 * the target so an in-directory symlink pointing outside the root cannot escape.
 * Keep all sinks importing this — duplicating it is how the escape was missed in
 * one runtime before (#927/#929).
 */
export const isWithinDirectory = (filePath: string, root: string): boolean => {
  let resolvedRoot: string;
  try {
    resolvedRoot = realpathSync(nodePath.resolve(root));
  } catch {
    return false;
  }
  // Resolve symlinks on the asset so an in-directory symlink pointing outside
  // the root (e.g. evil.css -> ~/.ssh/id_rsa) is rejected, not followed. A
  // nonexistent target keeps the lexical path; the later read simply fails.
  let resolved = nodePath.resolve(filePath);
  try {
    resolved = realpathSync(resolved);
  } catch {
    // asset does not exist yet — fall through with the lexical path
  }
  const rel = nodePath.relative(resolvedRoot, resolved);
  return (
    rel === "" || (!!rel && !rel.startsWith("..") && !nodePath.isAbsolute(rel))
  );
};

/**
 * Where an HTML document's relative assets are served from. Normally the
 * document's own folder. In an annotate folder session (`folderPath`) a
 * document inside the selected folder gets the whole folder as its root, so
 * `../assets/x.css` from `lessons/page.html` resolves, with `basePath` naming
 * the document's folder under that root. `docDir` (that folder, absolute)
 * marks the wider root; `folderSessionAssetAllowed` then decides each asset.
 * A document that itself sits in a hidden folder (`.drafts/page.html`) is not
 * widened: its own folder stays its root, as for a single file.
 */
export const htmlAssetContext = (
  htmlFilePath: string,
  folderPath?: string
): { root: string; basePath: string; docDir: string | null } => {
  const directory = nodePath.dirname(nodePath.resolve(htmlFilePath));
  const ownFolder = { root: directory, basePath: "", docDir: null };
  if (!hasValue(folderPath) || !isWithinDirectory(htmlFilePath, folderPath)) {
    return ownFolder;
  }
  const root = realpathSync(folderPath);
  const documentDirectory = nodePath.dirname(realpathSync(htmlFilePath));
  const basePath = nodePath
    .relative(root, documentDirectory)
    .split(nodePath.sep)
    .join("/");
  if (basePath.split("/").some((segment) => segment.startsWith("."))) {
    return ownFolder;
  }
  return { root, basePath, docDir: documentDirectory };
};

/**
 * Whether `refuse` rejects an asset, judged on the path as requested AND on
 * where it really leads under the root, so an innocent name symlinked to a
 * hidden file is refused too. Shared by the Bun route, the Pi route and the
 * share-link inliner.
 */
export const htmlAssetPathRefused = (
  root: string,
  assetPath: string,
  refuse: (relativePath: string) => boolean
): boolean => {
  if (refuse(assetPath)) {
    return true;
  }
  let real = nodePath.resolve(root, assetPath);
  let realRoot = nodePath.resolve(root);
  try {
    real = realpathSync(real);
    realRoot = realpathSync(realRoot);
  } catch {
    // Not on disk: the read answers 404 (the inliner skips it).
  }
  return refuse(
    nodePath.relative(realRoot, real).split(nodePath.sep).join("/")
  );
};

/**
 * A folder session's rule for one asset (the caller has already checked it
 * stays inside the selected folder `root`): allowed when it resolves inside
 * the requesting document's own directory, hidden segments included, exactly
 * as when that directory was the root (v0.28.18); otherwise only when no
 * segment of its path under the folder, as requested and by realpath, is
 * hidden or in the dotenv family. A symlink in the document's directory that
 * leads elsewhere in the folder is judged by the second rule.
 */
export const folderSessionAssetAllowed = (
  root: string,
  docDir: string,
  assetPath: string
): boolean => {
  if (isWithinDirectory(nodePath.resolve(root, assetPath), docDir)) {
    return true;
  }
  return !htmlAssetPathRefused(root, assetPath, refusesHiddenHtmlAssetPath);
};

export const inlineHtmlLocalAssets = (
  html: string,
  htmlFilePath: string,
  folderPath?: string
): string => {
  if (/^https?:\/\//iu.test(htmlFilePath)) {
    return html;
  }

  try {
    const { root, basePath, docDir } = htmlAssetContext(
      htmlFilePath,
      folderPath
    );
    const activeCss = new Set<string>();

    const dataUrlFor = (assetPath: string): string | null => {
      try {
        const contentType = htmlAssetContentType(assetPath);
        if (!hasValue(contentType)) {
          return null;
        }

        const resolved = nodePath.resolve(root, assetPath);
        if (!isWithinDirectory(resolved, root)) {
          return null;
        }
        if (
          hasValue(docDir) &&
          !folderSessionAssetAllowed(root, docDir, assetPath)
        ) {
          return null;
        }
        if (!existsSync(resolved)) {
          return null;
        }

        const stat = statSync(resolved);
        if (!stat.isFile() || stat.size > MAX_HTML_ASSET_BYTES) {
          return null;
        }

        let bytes = readFileSync(resolved);
        if (contentType.startsWith("text/css") && !activeCss.has(assetPath)) {
          activeCss.add(assetPath);
          try {
            const cssBase = nodePath.posix.dirname(assetPath);
            const rewrittenCss = rewriteCssAssetReferences(
              bytes.toString("utf-8"),
              dataUrlFor,
              cssBase === "." ? "" : cssBase
            );
            bytes = Buffer.from(rewrittenCss, "utf-8");
          } finally {
            activeCss.delete(assetPath);
          }
        }

        return `data:${contentType.replaceAll(/;\s*/gu, ";")};base64,${Buffer.from(bytes).toString("base64")}`;
      } catch {
        return null;
      }
    };

    // Embedded local documents do not travel: a portable share carries one
    // file, and inlining a sibling page as a data: URL would lose that page's
    // own relative assets anyway. `inertBase` gives a document that HAS embeds
    // a base nothing resolves against, so an embed renders EMPTY on the share
    // portal instead of resolving onto the portal's own catch-all and rendering
    // the app inside the frame (which is exactly the bug this fixes locally).
    return rewriteHtmlAssetReferences(html, dataUrlFor, {
      inertBase: true,
      assetBasePath: basePath,
    });
  } catch {
    return html;
  }
};

/**
 * Resolve the absolute file an /api/open-in request may launch and confirm it
 * stays within an allowed root — the security boundary for the open-in
 * endpoints, shared by the Bun and Pi servers so the resolve + containment
 * can't drift between runtimes (same reason isWithinDirectory is single-sourced).
 *
 * `resolveRoot` may return one root or several: annotate scopes opens to the
 * same set of reference roots `/api/doc` serves from, so any linked doc the
 * user can view can also be opened. Root precedence: server-supplied root(s)
 * override the client `base`; then `base`; then an absolute `filePath`'s own
 * directory; then cwd. Each root resolves `filePath` independently, so a
 * relative path is resolved correctly per-root (not only against the first).
 * Returns the absolute path, or null when it escapes every allowed root.
 */
export const resolveOpenInTarget = (
  filePath: string,
  base: string | null,
  resolveRoot?: () => string | string[]
): string | null => {
  const provided = resolveRoot?.();
  const roots = (() => {
    if (provided === null || provided === undefined) {
      return [
        (() => {
          if (hasValue(base)) {
            return nodePath.resolve(base);
          }
          if (nodePath.isAbsolute(filePath)) {
            return nodePath.dirname(nodePath.resolve(filePath));
          }
          return nodePath.resolve(process.cwd());
        })(),
      ];
    }
    if (Array.isArray(provided)) {
      return provided;
    }
    return [provided];
  })()
    .filter((r): r is string => !!r)
    .map((r) => nodePath.resolve(r));
  // Resolve against each root and return the first that contains its own
  // resolution. For an absolute filePath the resolution is identical for every
  // root (a pure containment check); for a relative filePath this avoids the
  // duplicate-basename trap of resolving only against roots[0].
  for (const root of roots) {
    const abs = nodePath.resolve(root, filePath);
    if (isWithinDirectory(abs, root)) {
      return abs;
    }
  }
  return null;
};
