/** Arrays grow by half again, not double: the slack is memory too. */
const grownLength = (current: number, need: number): number =>
  Math.max(need, Math.ceil(current * 1.5), 1024);

export const growInt32 = (
  array: Int32Array<ArrayBuffer>,
  need: number,
  fill = 0
): Int32Array<ArrayBuffer> => {
  if (need <= array.length) {
    return array;
  }
  const grown = new Int32Array(grownLength(array.length, need));
  grown.set(array);
  if (fill !== 0) {
    grown.fill(fill, array.length);
  }
  return grown;
};

export const growUint8 = (
  array: Uint8Array<ArrayBuffer>,
  need: number
): Uint8Array<ArrayBuffer> => {
  if (need <= array.length) {
    return array;
  }
  const grown = new Uint8Array(grownLength(array.length, need));
  grown.set(array);
  return grown;
};
/**
 * Arena block header. Every block: the next block, its capacity, the bytes
 * used. The first block of an id also: its last block, its last document,
 * its first document and its count.
 */
const HEADER = 24;
const NEXT = 0;
const CAPACITY = 4;
const USED = 6;
const TAIL = 8;
const LAST = 12;
const FIRST = 16;
const COUNT = 20;

/** `slot` value of an id with no document. */
const NONE = -1;

/**
 * Each id's documents, in increasing document order, in one Int32 per id: a
 * single document is the value itself; more are a block of the shared arena
 * (`-2 - offset`), delta varints chained from it.
 */
export class Postings {
  private slot = new Int32Array(1024).fill(NONE);
  private size = 0;
  private arena = new Uint8Array(2 ** 16);
  private view = new DataView(this.arena.buffer);
  private arenaLength = 0;

  count(id: number): number {
    if (id >= this.size) {
      return 0;
    }
    const v = this.slot[id] ?? NONE;
    if (v === NONE) {
      return 0;
    }
    if (v >= 0) {
      return 1;
    }
    return this.view.getInt32(-2 - v + COUNT, true);
  }

  private block(capacity: number): number {
    const need = HEADER + capacity;
    if (this.arenaLength + need > this.arena.length) {
      this.arena = growUint8(this.arena, this.arenaLength + need);
      this.view = new DataView(this.arena.buffer);
    }
    const at = this.arenaLength;
    this.view.setInt32(at + NEXT, -1, true);
    this.view.setUint16(at + CAPACITY, capacity, true);
    this.view.setUint16(at + USED, 0, true);
    this.arenaLength += need;
    return at;
  }

  /** Post `doc` (no smaller than any before) under `id`; a document already last under it is skipped (a word twice in one document). */
  add(id: number, doc: number): void {
    if (id >= this.slot.length) {
      this.slot = growInt32(this.slot, id + 1, NONE);
    }
    if (id >= this.size) {
      this.size = id + 1;
    }
    const v = this.slot[id] ?? NONE;
    if (v === NONE) {
      this.slot[id] = doc;
      return;
    }
    let head: number;
    let last: number;
    if (v >= 0) {
      if (v === doc) {
        return;
      }
      head = this.block(8);
      this.view.setInt32(head + TAIL, head, true);
      this.view.setInt32(head + FIRST, v, true);
      this.view.setInt32(head + COUNT, 1, true);
      this.slot[id] = -2 - head;
      last = v;
    } else {
      head = -2 - v;
      last = this.view.getInt32(head + LAST, true);
      if (last === doc) {
        return;
      }
    }
    let delta = doc - last;
    let tail = this.view.getInt32(head + TAIL, true);
    let used = this.view.getUint16(tail + USED, true);
    const capacity = this.view.getUint16(tail + CAPACITY, true);
    if (used + 5 > capacity) {
      const next = this.block(Math.min(1024, capacity * 2));
      this.view.setInt32(tail + NEXT, next, true);
      this.view.setInt32(head + TAIL, next, true);
      tail = next;
      used = 0;
    }
    const { arena } = this;
    let p = tail + HEADER + used;
    while (delta >= 0x80) {
      arena[p] = (delta % 128) + 128;
      p += 1;
      delta = Math.floor(delta / 128);
    }
    arena[p] = delta;
    p += 1;
    this.view.setUint16(tail + USED, p - tail - HEADER, true);
    this.view.setInt32(head + LAST, doc, true);
    this.view.setInt32(
      head + COUNT,
      this.view.getInt32(head + COUNT, true) + 1,
      true
    );
  }

  /** The documents under `id`, in increasing order. */
  list(id: number): Int32Array {
    const n = this.count(id);
    const out = new Int32Array(n);
    if (n === 0) {
      return out;
    }
    const v = this.slot[id] ?? NONE;
    if (v >= 0) {
      out[0] = v;
      return out;
    }
    const { arena } = this;
    const { view } = this;
    let doc = view.getInt32(-2 - v + FIRST, true);
    out[0] = doc;
    let k = 1;
    for (
      let at = -2 - v;
      at >= 0 && k < n;
      at = view.getInt32(at + NEXT, true)
    ) {
      let p = at + HEADER;
      const end = p + view.getUint16(at + USED, true);
      while (p < end) {
        let value = arena[p] ?? 0;
        p += 1;
        if (value >= 128) {
          value %= 128;
          let shift = 7;
          let b: number;
          do {
            b = arena[p] ?? 0;
            p += 1;
            value += (b % 128) * 2 ** shift;
            shift += 7;
          } while (b >= 128);
        }
        doc += value;
        out[k] = doc;
        k += 1;
      }
    }
    return out;
  }

  /** Give back the growth slack (after a build; later growth starts again from the trimmed size). */
  compact(): void {
    this.slot = this.slot.slice(0, this.size);
    this.arena = this.arena.slice(0, this.arenaLength);
    this.view = new DataView(this.arena.buffer);
  }

  /** Bytes held (capacity). */
  bytes(): number {
    return this.arena.byteLength + this.slot.byteLength;
  }
}
