/**
 * Cheap content hash (djb2 xor variant) for diff-change detection. Replaces
 * patch-LENGTH proxies: a same-length different-content patch must still
 * remount the all-files list (fileSetKey) and must not collide in Pierre's
 * highlight / render caches (cacheKey). Not cryptographic — collision odds
 * for this purpose are fine.
 *
 * Shared by both review surfaces (AllFilesCodeView, DiffViewer) so their
 * cache keys are minted the same way.
 */
export const hashString = (value: string): string => {
  const hash = Uint32Array.of(5381);
  for (let i = 0; i < value.length; i += 1) {
    hash[0] = Math.imul(Atomics.load(hash, 0), 33);
    Atomics.xor(hash, 0, value.at(i)?.codePointAt(0) ?? 0);
  }
  return Atomics.load(hash, 0).toString(36);
};
