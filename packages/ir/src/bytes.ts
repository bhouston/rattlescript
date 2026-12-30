import type { Arith, Bool, Context } from 'z3-solver';
import type { ReadMethod } from './ir.js';

function assemble(digits: Arith[]) {
  return digits.reduce((acc, byte) => acc.mul(256).add(byte));
}

/** Decode an integer over stable view-relative bytes. The caller proves bounds. */
export function decode(
  ctx: Context,
  spec: ReadMethod,
  offset: Arith,
  endian: Bool | undefined,
  byteAt: (i: Arith) => Arith,
): Arith {
  if (!spec.encoding) throw new Error('Byte decoding requires @encoding');
  const bytes = Array.from({ length: spec.width }, (_, i) => byteAt(i === 0 ? offset : offset.add(i)));
  // DataView defaults to big endian when its optional flag is omitted.
  const value =
    spec.encoding === 'view' && endian
      ? ctx.If(endian, assemble(bytes.toReversed()), assemble(bytes))
      : assemble(spec.encoding === 'le' ? bytes.toReversed() : bytes);
  if (spec.min === 0) return value;
  const modulus = 256 ** spec.width;
  return ctx.If(value.ge(modulus / 2), value.sub(modulus), value);
}
