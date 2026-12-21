import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Read-only hosts never render the annotation composer, the comment popover,
 * or a reviewer identity. Swap those modules for tiny stubs at RESOLVE time so
 * their dependency tails (markdown sanitizer, base-ui dialogs, the username
 * wordlist) stay out of the CDN entry. Keyed on the resolved absolute path, so
 * it is immune to how the importer spelled the specifier, and it only exists
 * in this build — the app's own import graph is untouched.
 */
const STUBS: Array<[target: string, stub: string]> = [
  ['packages/review-editor/components/toolbar-host.tsx', 'viewer/stubs/toolbar-host.tsx'],
  ['packages/ui/components/comment-popover.tsx', 'viewer/stubs/comment-popover.tsx'],
  ['packages/ui/utils/generate-identity.ts', 'viewer/stubs/generate-identity.ts'],
  ['packages/review-editor/components/inline-annotation.tsx', 'viewer/stubs/inline-annotation.tsx'],
  ['packages/review-editor/components/file-comment-banner.tsx', 'viewer/stubs/file-comment-banner.tsx'],
];

export function readOnlyStubsPlugin(): Plugin {
  const root = path.resolve(__dirname, '../../..');
  const app = path.resolve(__dirname, '..');
  const map = new Map(STUBS.map(([target, stub]) => [path.join(root, target), path.join(app, stub)]));
  return {
    name: 'guides-show-read-only-stubs',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith('\0')) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const cleanId = resolved.id.split('?')[0];
      const stub = cleanId !== undefined ? map.get(cleanId) : undefined;
      return stub ? { id: stub } : null;
    },
  };
}
