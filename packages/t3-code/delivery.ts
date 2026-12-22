import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import * as z from "zod";

import { privateWrite } from "./auth";
import type { T3Credentials } from "./auth";
import { T3DeliveryRefused } from "./delivery-refused";
import { hasValue } from "./required.ts";
import type { T3Thread, T3SentMessage } from "./t3-client";
import { sentMessage } from "./thread";

export { T3DeliveryRefused } from "./delivery-refused";
const { join } = nodePath;
const deliverySchema = z.object({
  thread: z.string(),
  requestId: z.string(),
  text: z.string(),
  epoch: z.string(),
  receipt: sentMessage.optional(),
});
type Delivery = z.infer<typeof deliverySchema>;

export class T3Delivery {
  readonly directory: string;
  readonly credentials: T3Credentials;
  readonly thread: T3Thread;
  constructor(thread: T3Thread, credentials: T3Credentials) {
    this.credentials = credentials;
    this.thread = thread;
    this.directory = join(
      credentials.directory,
      "deliveries",
      createHash("sha256").update(thread.id).digest("hex")
    );
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
  }

  /**
   * Send once, idempotently. The grant ("epoch") is read at each send, so a
   * new `plannotator t3 login` applies without restarting the worker; only a
   * send that was already attempted under an older grant is refused, because
   * T3's retry namespace changed with the grant.
   */
  async send(text: string, requestId: string): Promise<T3SentMessage> {
    const epoch = this.credentials.read()?.epoch;
    if (!hasValue(epoch)) {
      throw new Error("Sign in to T3 before sending.");
    }
    const path = join(
      this.directory,
      `${createHash("sha256").update(requestId).digest("hex")}.json`
    );
    const previous = existsSync(path)
      ? deliverySchema.parse(JSON.parse(readFileSync(path, "utf-8")))
      : undefined;
    if (
      previous &&
      (previous.thread !== this.thread.id ||
        previous.requestId !== requestId ||
        previous.text !== text)
    ) {
      throw new T3DeliveryRefused(
        "A T3 delivery retry changed its scope or content."
      );
    }
    if (previous?.receipt) {
      return previous.receipt;
    }
    // A new OAuth grant changes T3's retry namespace. Never replay an uncertain send under it.
    if (previous && previous.epoch !== epoch) {
      throw new T3DeliveryRefused(
        "This delivery is uncertain after T3 reauthorization. Check the T3 thread before retrying it."
      );
    }
    const delivery: Delivery = previous ?? {
      thread: this.thread.id,
      requestId,
      text,
      epoch,
    };
    privateWrite(path, delivery);
    const receipt = await this.thread.send(text, requestId);
    privateWrite(path, { ...delivery, receipt });
    return receipt;
  }
}
