import { appendFileSync, readFileSync } from "node:fs";

import { isRecord } from "../project.ts";

interface DeviceCommand {
  v: 1;
  at: string;
  device_id: string;
  key: string;
  method: string;
  path: string;
  status: number;
  body: unknown;
}
const isDeviceCommand = (line: unknown): line is DeviceCommand =>
  isRecord(line) &&
  line.v === 1 &&
  typeof line.at === "string" &&
  typeof line.device_id === "string" &&
  typeof line.key === "string" &&
  typeof line.method === "string" &&
  typeof line.path === "string" &&
  typeof line.status === "number";
/**
 * Append-only JSON lines with the store's torn-line rule: a file whose last
 * line was cut short gets a newline before the next write.
 */
export class JsonLines<T> {
  private torn = false;
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }
  /** Read the command log, or provide the decoder for another line format. */
  read(this: JsonLines<DeviceCommand>): DeviceCommand[];
  read(isLine: (value: unknown) => value is T): T[];
  read(
    isLine: (value: unknown) => value is T | DeviceCommand = isDeviceCommand
  ): (T | DeviceCommand)[] {
    let text: string;
    try {
      text = readFileSync(this.path, "utf-8");
    } catch {
      return [];
    }
    this.torn = text.length > 0 && !text.endsWith("\n");

    const out: (T | DeviceCommand)[] = [];
    for (const raw of text.split("\n")) {
      if (!raw.trim()) {
        continue;
      }
      try {
        const value: unknown = JSON.parse(raw);
        if (isLine(value)) {
          out.push(value);
        }
      } catch {
        // A torn line: skipped.
      }
    }
    return out;
  }

  append(line: T): void {
    const prefix = this.torn ? "\n" : "";
    try {
      appendFileSync(this.path, `${prefix}${JSON.stringify(line)}\n`, {
        mode: 0o600,
      });
    } catch (error) {
      this.torn = true;
      throw error;
    }
    this.torn = false;
  }
}
