import type { Arith, Bool, Context, FP, Seq, SMTArray } from 'z3-solver';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import { isValue, special } from './generics.js';
import { freshNils, readNils, writeNils, type ArrayValue, type Nils } from './arrays.js';
import { isGeneric, collectionParts, isNullable, sortParts, type CollectionSort, type Sort } from './ir.js';
import { bool, lifted, minusZero, safe, type AnyTerm, type Term } from './terms.js';

// A Map or Set: which normalized keys are present, their values and the size.
export type Coll = {
  sort: 'collection';
  z: Arith;
  type: CollectionSort;
  present: SMTArray;
  values?: SMTArray;
  signs?: SMTArray;
  nils?: Nils;
};

export function smtSort(ctx: Context, sort: Sort) {
  // oxlint-disable-next-line unicorn/no-array-sort
  if (sort === 'boolean') return ctx.Bool.sort();
  // oxlint-disable-next-line unicorn/no-array-sort
  if (sort === 'string' || (isNullable(sort) && sortParts(sort).base === 'string')) return ctx.String.sort();
  if (sort === 'float64' || sort === 'float32') return ctx.Float.sort64();
  // oxlint-disable-next-line unicorn/no-array-sort
  return ctx.Int.sort();
}

// An arbitrary Map or Set. Every real collection has a safe-integer size
// that is zero exactly when no key is present.
export function freshCollection(
  ctx: Context,
  type: CollectionSort,
  name: string,
  bound: string,
): { coll: Coll; facts: Bool } {
  const { key, value: content } = collectionParts(type);
  const value = content && sortParts(content).base;
  const domain = smtSort(ctx, key);
  const size = ctx.Int.const('size' + name);
  // oxlint-disable-next-line unicorn/no-array-sort
  const boolean = ctx.Bool.sort();
  const present = ctx.Array.const('present' + name, domain, boolean);
  const values = value && ctx.Array.const('values' + name, domain, smtSort(ctx, value));
  const signs = value === 'number' ? ctx.Array.const('zeros' + name, domain, boolean) : undefined;
  const nils = content && freshNils(ctx, content, name, domain);
  const coll: Coll = { sort: 'collection', z: size, type, present, values, signs, nils };
  const k = ctx.Const(bound, domain);
  let facts = size
    .ge(0)
    .and(size.le(Number.MAX_SAFE_INTEGER))
    .and(size.eq(0).eq(ctx.ForAll([k], (present.select(k) as Bool).not())));
  if (key === 'boolean') {
    const one = (b: boolean) => ctx.If(present.select(ctx.Bool.val(b)) as Bool, 1, 0);
    facts = facts.and(size.eq(one(true).add(one(false))));
  }
  return { coll, facts };
}

// SameValueZero: -0 and +0 are one key. SMT floating point has a single NaN,
// so every NaN is one key too. Safe-integer zero carries its sign separately.
export function keyOf(ctx: Context, value: AnyTerm) {
  if (value.sort === 'unknown') throw new Error('Expected a known collection key');
  if (value.sort === 'nullable') {
    // Reserve two distinct tags. Prefixing every string and doubling every
    // integer leaves the tags outside the image, even for unbounded bigints.
    const key = value.value!;
    if (key.sort === 'string')
      return ctx.If(
        value.null,
        ctx.String.val('n'),
        ctx.If(value.undefined, ctx.String.val('u'), ctx.String.val('s').concat(key.z)),
      );
    // NaN has no unique IEEE encoding. Give it one key and normalize both zeros.
    const code =
      key.sort === 'boolean'
        ? ctx.If(key.z, 1, 0)
        : key.sort === 'float64'
          ? ctx.If(
              key.z.isNaN(),
              ctx.Int.val(-1),
              ctx.If(key.z.isZero(), ctx.Int.val(0), ctx.BV2Int(key.z.toIEEEBV(), false)),
            )
          : (key.z as Arith);
    return ctx.If(value.null, ctx.Int.val(1), ctx.If(value.undefined, ctx.Int.val(3), code.mul(2)));
  }
  if (value.sort === 'generic') return ctx.If(isValue(value, '-0'), ctx.Int.val(special[0]), value.z);
  if (value.sort !== 'float64') return value.z;
  return ctx.If(value.z.isZero(), ctx.Float.val(0, ctx.Float.sort64()), value.z);
}

export function valueAt(ctx: Context, coll: Coll, key: unknown): AnyTerm {
  const sort = collectionParts(coll.type).value!;
  const value = plainValue(ctx, coll, sortParts(sort).base!, key);
  return isNullable(sort) ? readNils(ctx, coll.nils!, sort, key as Arith, value) : value;
}

function plainValue(ctx: Context, coll: Coll, value: Sort, key: unknown): Term {
  const raw = coll.values!.select(key as Arith);
  if (isGeneric(value)) return { sort: 'generic', type: value, z: raw as Arith };
  if (value === 'number') {
    const z = ctx.If(safe(raw as Arith), raw as Arith, ctx.Int.val(0));
    return { sort: 'number', z, negativeZero: z.eq(0).and(coll.signs!.select(key as Arith) as Bool) };
  }
  if (value === 'float64' || value === 'float32')
    return fp.floating(value === 'float32' ? fp.fround(raw as FP) : (raw as FP));
  if (value === 'boolean') return bool(raw as Bool);
  if (value === 'string') return { sort: 'string', z: raw as Seq };
  return { sort: 'bigint', z: raw as Arith };
}

// A collection of the same type without entries.
export function emptied(ctx: Context, coll: Coll): Coll {
  const { key } = collectionParts(coll.type);
  return {
    ...coll,
    z: ctx.Int.val(0),
    present: ctx.Array.K(smtSort(ctx, key), ctx.Bool.val(false)),
  };
}

export function has(coll: Coll, key: unknown): Bool {
  return coll.present.select(key as Arith) as Bool;
}

/** The position of a normalized key in the array of values or keys with this name. */
export const positionOf = (ctx: Context, name: string, key: Arith) =>
  // oxlint-disable-next-line unicorn/no-array-sort
  ctx.Function.declare('position' + name, key.sort, ctx.Int.sort()).call(key) as Arith;

/** Whether a value is not -0, which a Set stores as 0. `key` is its normalized key. */
const plain = (value: AnyTerm, key: Arith): Bool => {
  if (value.sort === 'unknown') throw new Error('Expected a known collection key');
  if (value.sort === 'nullable') {
    const item = value.value!;
    const sign =
      item.sort === 'number'
        ? minusZero(item)
        : item.sort === 'float64'
          ? item.z.isNegative().and(item.z.isZero())
          : key.ctx.Bool.val(false);
    return value.null.or(value.undefined).or(sign.not());
  }
  return value.sort === 'number' ? minusZero(value).not() : key.eq(value.z as Arith);
};

/** The values of a Set and the keys of a Map differ from each other, so each one has one position. None is -0. */
export function distinct(ctx: Context, array: ArrayValue, name: string): Bool {
  const i = ctx.Int.const('at' + name);
  const value = array.read(i);
  const key = keyOf(ctx, value) as Arith;
  const position = positionOf(ctx, name, key);
  return ctx.ForAll(
    [i],
    i
      .ge(0)
      .and(i.lt(array.length))
      .implies(position.eq(i).and(plain(value, key))),
  );
}

/** What makes an array the values of a Set: each one is present and not -0, and each present key has a position. */
export function ordered(ctx: Context, set: Coll, array: ArrayValue, name: string): Bool {
  const domain = smtSort(ctx, collectionParts(set.type).key);
  const i = ctx.Int.const('at' + name);
  const k = ctx.Const('key' + name, domain);
  const position = ctx.Array.const('positions' + name, domain, ctx.Int.sort()).select(k as Arith) as Arith;
  const inside = (index: Arith) => index.ge(0).and(index.lt(set.z));
  const key = (index: Arith) => keyOf(ctx, array.read(index)) as Arith;
  return ctx
    .ForAll([i], inside(i).implies(has(set, key(i)).and(plain(array.read(i), key(i)))))
    .and(ctx.ForAll([k], has(set, k).implies(inside(position).and(key(position).eq(k as Arith)))));
}

export function removed(ctx: Context, coll: Coll, key: unknown): Coll {
  const had = has(coll, key);
  return {
    ...coll,
    z: coll.z.sub(ctx.If(had, 1, 0)),
    present: coll.present.store(key as Arith, ctx.Bool.val(false)),
  };
}

// `value` is absent for a Set. `assume` receives a fact about the new size.
export function inserted(
  ctx: Context,
  coll: Coll,
  key: unknown,
  stored: AnyTerm | undefined,
  assume: (fact: Bool) => void,
): Coll {
  const had = has(coll, key);
  const z = coll.z.add(ctx.If(had, 0, 1));
  // No engine holds 2^53 entries; this bounds the size as it grows.
  assume(z.le(Number.MAX_SAFE_INTEGER));
  const next: Coll = { ...coll, z, present: coll.present.store(key as Arith, ctx.Bool.val(true)) };
  if (!stored) return next;
  const value = lifted(ctx, stored).value!;
  return {
    ...next,
    nils: writeNils(coll.nils, key as Arith, stored),
    values: coll.values!.store(key as Arith, value.z as Arith),
    signs: coll.signs?.store(key as Arith, minusZero(value as IntegerTerm)),
  };
}
