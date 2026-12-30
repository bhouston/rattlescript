import { validNormalizedValue } from '@verifyscript/ir';
import { fitsWindow } from './verified-ranges.js';
import { roundStoreValue } from './verified-rounding.js';
// Executable reference semantics for aligned, homogeneous fixed-length
// views. Use one store per backing buffer. Positions in the store are bytes.
const formats: Record<ViewFormat, { bytes: number; signed: boolean }> = {
  Float32: { bytes: 4, signed: true },
  Float64: { bytes: 8, signed: true },
  Int8: { bytes: 1, signed: true },
  Uint8: { bytes: 1, signed: false },
  Int16: { bytes: 2, signed: true },
  Uint16: { bytes: 2, signed: false },
  Int32: { bytes: 4, signed: true },
  Uint32: { bytes: 4, signed: false },
};
/** Element formats supported by a homogeneous backing store. */
export type ViewFormat = 'Float32' | 'Float64' | 'Int8' | 'Uint8' | 'Int16' | 'Uint16' | 'Int32' | 'Uint32';

function checkRange(start: number, count: number, limit: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || !fitsWindow(start, count, limit))
    throw new RangeError('Invalid typed view range');
}

/** Model a fixed-size typed buffer shared by one or more views. */
export class TypedStore {
  /** Bytes per element in this store. */
  readonly bytes: number;
  readonly #cells = new Map<number, number>();
  constructor(
    /** Element format shared by all views. */
    readonly format: ViewFormat,
    /** Size of the store in bytes. */
    readonly byteLength: number,
  ) {
    if (!Object.hasOwn(formats, format)) throw new Error('Unsupported typed view format');
    this.bytes = formats[format].bytes;
    checkRange(0, byteLength, Number.MAX_SAFE_INTEGER);
    if (byteLength % this.bytes) throw new RangeError('Unaligned store');
  }
  /** Create a shared view at an aligned byte offset with a length in elements. */
  view(byteOffset = 0, length = (this.byteLength - byteOffset) / this.bytes) {
    return new TypedView(this, byteOffset, length);
  }
  /** Read the element at an aligned byte position. Unwritten cells contain zero. */
  read(byte: number) {
    checkRange(byte, this.bytes, this.byteLength);
    if (byte % this.bytes) throw new RangeError('Unaligned read');
    return this.#cells.get(byte) ?? 0;
  }
  /** Convert and store a value at a byte position. Set normalized to scale unit values for integer formats. */
  write(byte: number, value: number, normalized = false) {
    let stored = value;
    checkRange(byte, this.bytes, this.byteLength);
    if (byte % this.bytes) throw new RangeError('Unaligned write');
    if (this.format === 'Float32') stored = roundStoreValue(stored);
    else if (this.format !== 'Float64') {
      const { signed } = formats[this.format];
      const modulus = 2 ** (8 * this.bytes);
      const limit = signed ? modulus / 2 : modulus;
      if (normalized) {
        if (!validNormalizedValue(stored, signed)) throw new RangeError('Invalid normalized value');
        stored = Math.round(stored * (limit - 1));
      }
      stored = Number.isFinite(stored) ? ((Math.trunc(stored) % modulus) + modulus) % modulus : 0;
      if (stored >= limit) stored -= modulus;
    }
    this.#cells.set(byte, stored);
  }
}

/** An aligned window into a TypedStore. Element indices are relative to this view. */
export class TypedView {
  constructor(
    /** Storage shared with other views. */
    readonly buffer: TypedStore,
    /** Byte position of the first element. */
    readonly byteOffset: number,
    /** Number of elements in this view. */
    readonly length: number,
  ) {
    checkRange(byteOffset, length * buffer.bytes, buffer.byteLength);
    if (byteOffset % buffer.bytes || !Number.isSafeInteger(length)) throw new RangeError('Invalid typed view layout');
  }
  private address(index: number) {
    checkRange(index, 1, this.length);
    return this.byteOffset + this.buffer.bytes * index;
  }
  /** Read the element at a zero-based index. */
  get(index: number) {
    return this.buffer.read(this.address(index));
  }
  /** Write an element by index, optionally scaling normalized integer input. */
  put(index: number, value: number, normalized = false) {
    this.buffer.write(this.address(index), value, normalized);
  }
  /** Share the elements from begin up to but excluding end. */
  subarray(begin: number, end = this.length) {
    checkRange(begin, end - begin, this.length);
    return this.buffer.view(this.byteOffset + begin * this.buffer.bytes, end - begin);
  }
  /** Copy the elements from begin up to but excluding end into independent storage. */
  slice(begin = 0, end = this.length) {
    const source = this.subarray(begin, end);
    const copy = new TypedStore(this.buffer.format, source.length * this.buffer.bytes).view();
    copy.set(source);
    return copy;
  }
  /** Copy a same-format view at an element offset, snapshotting the source before overlapping writes. */
  set(source: TypedView, offset = 0) {
    if (source.buffer.format !== this.buffer.format) throw new Error('Mixed-format copies unsupported');
    checkRange(offset, source.length, this.length);
    // Read the full source from entry state before any overlapping writes.
    const snapshot = Array.from({ length: source.length }, (_, i) => source.get(i));
    snapshot.forEach((value, i) => this.put(offset + i, value));
  }
}
