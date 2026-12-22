/**
 * Cloudflare R2 GuideStore. Two objects per guide so neither the body nor the
 * metadata is bounded by R2's custom-metadata size limit:
 *
 *   g/<id>       the body (ciphertext or snapshot JSON)
 *   g/<id>.meta  the StoredGuideMeta record as JSON
 *
 * The meta object is written FIRST and deleted LAST, so a reader that finds a
 * body always finds its meta, and a half-deleted guide reads as absent rather
 * than as a body with no way to know its mode. Expired guides are deleted
 * lazily on read.
 */
import { isStoredGuideExpired } from "../core/storage";
import type { GuideStore, StoredGuideMeta } from "../core/storage";

/** The slice of `R2Bucket` this store touches; typed structurally so tests can hand in a fake without the Workers types. */
export interface R2GuideBucket {
  put: (
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string } }
  ) => Promise<unknown>;
  get: (key: string) => Promise<{ text: () => Promise<string> } | null>;
  delete: (keys: string | string[]) => Promise<void>;
}

const isMetadata = (value: unknown): value is StoredGuideMeta => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const meta: Record<string, unknown> = { ...value };
  if (meta.viewer !== undefined) {
    if (typeof meta.viewer !== "object" || meta.viewer === null) {
      return false;
    }
    const pin: Record<string, unknown> = { ...meta.viewer };
    if (
      typeof pin.js !== "string" ||
      typeof pin.css !== "string" ||
      [pin.jsIntegrity, pin.cssIntegrity].some(
        (v) => v !== undefined && typeof v !== "string"
      )
    ) {
      return false;
    }
    if (
      pin.langs !== undefined &&
      (typeof pin.langs !== "object" ||
        pin.langs === null ||
        !Object.values({ ...pin.langs }).every((v) => typeof v === "string"))
    ) {
      return false;
    }
  }
  return (
    (meta.mode === "encrypted" || meta.mode === "plain") &&
    typeof meta.createdAt === "string" &&
    (meta.expiresAt === undefined || typeof meta.expiresAt === "string") &&
    typeof meta.deleteTokenHash === "string" &&
    typeof meta.bytes === "number"
  );
};
export class R2GuideStore implements GuideStore {
  private readonly bucket: R2GuideBucket;
  private readonly now: () => number;
  constructor(bucket: R2GuideBucket, now: () => number = () => Date.now()) {
    this.bucket = bucket;
    this.now = now;
  }

  private static bodyKey(id: string): string {
    return `g/${id}`;
  }

  private static metaKey(id: string): string {
    return `g/${id}.meta`;
  }

  async put(id: string, body: string, meta: StoredGuideMeta): Promise<void> {
    await this.bucket.put(R2GuideStore.metaKey(id), JSON.stringify(meta), {
      httpMetadata: { contentType: "application/json" },
    });
    await this.bucket.put(R2GuideStore.bodyKey(id), body, {
      httpMetadata: {
        contentType: meta.mode === "plain" ? "application/json" : "text/plain",
      },
    });
  }

  async get(
    id: string
  ): Promise<{ body: string; meta: StoredGuideMeta } | null> {
    const metaObject = await this.bucket.get(R2GuideStore.metaKey(id));
    if (!metaObject) {
      return null;
    }
    let meta: StoredGuideMeta;
    try {
      const value: unknown = JSON.parse(await metaObject.text());
      if (!isMetadata(value)) {
        return null;
      }
      meta = value;
    } catch {
      return null;
    }
    if (isStoredGuideExpired(meta, this.now())) {
      await this.delete(id);
      return null;
    }
    const bodyObject = await this.bucket.get(R2GuideStore.bodyKey(id));
    if (!bodyObject) {
      return null;
    }
    return { body: await bodyObject.text(), meta };
  }

  async delete(id: string): Promise<void> {
    await this.bucket.delete([
      R2GuideStore.bodyKey(id),
      R2GuideStore.metaKey(id),
    ]);
  }
}
