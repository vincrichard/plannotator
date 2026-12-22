import { mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import nodePath from "node:path";

import type { PasteStore } from "../core/storage";

interface PasteFile {
  data: string;
  expiresAt: number;
}

const isPasteFile = (value: unknown): value is PasteFile =>
  typeof value === "object" &&
  value !== null &&
  "data" in value &&
  typeof value.data === "string" &&
  "expiresAt" in value &&
  typeof value.expiresAt === "number";
export class FsPasteStore implements PasteStore {
  private readonly resolvedDir: string;

  private readonly dataDir: string;
  constructor(dataDir: string) {
    this.dataDir = dataDir;

    mkdirSync(dataDir, { recursive: true });
    this.resolvedDir = nodePath.resolve(dataDir);
    this.sweep();
  }

  private safePath(id: string): string {
    const filePath = nodePath.resolve(
      nodePath.join(this.dataDir, `${id}.json`)
    );
    if (!filePath.startsWith(this.resolvedDir)) {
      throw new Error("Invalid paste ID");
    }
    return filePath;
  }

  async put(id: string, data: string, ttlSeconds: number): Promise<void> {
    const entry: PasteFile = {
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
    };
    await Bun.write(this.safePath(id), JSON.stringify(entry));
  }

  async get(id: string): Promise<string | null> {
    const path = this.safePath(id);
    try {
      const entry: unknown = JSON.parse(await Bun.file(path).text());
      if (!isPasteFile(entry)) {
        throw new Error("Invalid paste");
      }
      if (Date.now() > entry.expiresAt) {
        unlinkSync(path);
        return null;
      }
      return entry.data;
    } catch {
      return null;
    }
  }

  /** Delete expired pastes on startup */
  private sweep(): void {
    try {
      const files = readdirSync(this.dataDir).filter((f) =>
        f.endsWith(".json")
      );
      const now = Date.now();
      for (const file of files) {
        const path = nodePath.join(this.dataDir, file);
        try {
          const raw = readFileSync(path, "utf-8");
          const entry: unknown = JSON.parse(raw);
          if (!isPasteFile(entry)) {
            throw new Error("Invalid paste");
          }
          if (now > entry.expiresAt) {
            unlinkSync(path);
          }
        } catch {
          // skip malformed files
        }
      }
    } catch {
      // dataDir might not exist yet
    }
  }
}
