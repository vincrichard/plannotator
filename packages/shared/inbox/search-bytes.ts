/** A growable byte buffer for varints. */
export class Bytes {
  buf: Uint8Array;
  len = 0;
  constructor(size = 16) {
    this.buf = new Uint8Array(size);
  }
  push(value: number): void {
    if (this.len + 5 > this.buf.length) {
      const grown = new Uint8Array(
        Math.max(this.buf.length * 2, this.len + 16)
      );
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    let v = value;
    while (v >= 0x80) {
      this.buf[this.len] = (v % 128) + 128;
      this.len += 1;
      v = Math.floor(v / 128);
    }
    this.buf[this.len] = v;
    this.len += 1;
  }
  /** The bytes, trimmed to what was written (a copy). */
  take(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}
