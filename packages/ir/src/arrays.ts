import type { Arith, Bool, Context, FP, Seq, SMTArray } from 'z3-solver';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import { admitted, special, type GenericTerm } from './generics.js';
import {
  arrayOf,
  elementSort,
  isGeneric,
  isNullable,
  nullable,
  sortParts,
  type ArraySort,
  type Nullable,
  type Scalar,
  type Sort,
} from './ir.js';
import {
  bool,
  lifted,
  minusZero,
  safe,
  tags,
  unknownOf,
  type AnyTerm,
  type NullableTerm,
  type Term,
  type UnknownTerm,
} from './terms.js';

// The current state of an unaliased local array: its length, the cell values
// and, for safe-integer cells, the sign of zero. It lives in the environment,
// so branches merge it and loops forget it like any other local. Where a cell
// can hold anything, `parts` has each part of an unknown term, and nothing reads `values`.
export type Cells = {
  sort: 'cells';
  z: Arith;
  elem: ArraySort;
  values: SMTArray;
  signs?: SMTArray;
  nils?: Nils;
  parts?: Parts;
};
export type Parts = { [part: string]: SMTArray };

// A dense array value: its length and a pure read for any in-bounds index.
export type ArrayValue = {
  length: Arith;
  sort: Sort;
  read: (index: Arith) => AnyTerm;
  /** For the parts of a string between the matches of a separator: which ones, as the arguments of `slice`. */
  parts?: { of: Seq; separator: Seq; from: number; to?: number };
  /** The elements are parts of a string in their order, with at least `apart` code units between two of them. */
  within?: { of: Seq; apart: Arith };
};

export const maxLength = 0xffffffff;

/** Which cells hold null and which hold undefined, for each that the sort of the cells admits. */
export type Nils = { null?: SMTArray; undefined?: SMTArray };

export function freshNils(ctx: Context, sort: Sort, name: string, domain: Parameters<Context['Array']['const']>[1]) {
  if (!isNullable(sort) || isGeneric(sortParts(sort).base)) return;
  const { null: isNull, undefined: isUndefined } = sortParts(sort);
  // oxlint-disable-next-line unicorn/no-array-sort
  const flags = (nil: string) => ctx.Array.const(nil + name, domain, ctx.Bool.sort()) as unknown as SMTArray;
  return { ...(isNull && { null: flags('null') }), ...(isUndefined && { undefined: flags('undefined') }) };
}

/** The content of a cell. The undefined flag counts only where the null flag is false, so at most one is true. */
export function readNils(ctx: Context, nils: Nils, type: Nullable, index: Arith, value: Term): NullableTerm {
  const at = (flags: SMTArray | undefined) => (flags ? (flags.select(index) as Bool) : ctx.Bool.val(false));
  const isNull = at(nils.null);
  const isUndefined = nils.null && nils.undefined ? at(nils.undefined).and(isNull.not()) : at(nils.undefined);
  return { sort: 'nullable', type, null: isNull, undefined: isUndefined, value };
}

export function writeNils(nils: Nils | undefined, index: Arith, value: AnyTerm): Nils | undefined {
  const { null: isNull, undefined: isUndefined } = lifted(index.ctx, value);
  return (
    nils && {
      ...(nils.null && { null: nils.null.store(index, isNull) }),
      ...(nils.undefined && { undefined: nils.undefined.store(index, isUndefined) }),
    }
  );
}

/** What a read of a cell that can be missing gives: undefined where it is missing, and its content elsewhere. */
export function unlessMissing(
  ctx: Context,
  missing: Bool,
  content: AnyTerm,
  sort: Sort,
): NullableTerm | GenericTerm | UnknownTerm {
  if (content.sort === 'unknown')
    return { ...content, tag: ctx.If(missing, ctx.Int.val(tags.indexOf('undefined')), content.tag) };
  const { base, ...nil } = sortParts(sort);
  const type = nullable(base, { null: nil.null, undefined: true }) as Nullable;
  // A type parameter can stand for undefined, so an element can be undefined too.
  if (content.sort === 'generic')
    return { sort: 'generic', type, z: ctx.If(missing, ctx.Int.val(special.undefined), content.z) };
  const { null: isNull, undefined: isUndefined, value } = lifted(ctx, content);
  return {
    sort: 'nullable',
    type,
    null: nil.null ? missing.not().and(isNull) : isNull,
    undefined: nil.undefined ? missing.or(isUndefined) : missing,
    value,
  };
}

// An unconstrained dense array of the given sort. Number cells are
// projected to safe integers pointwise, including under quantifiers.
export function freshArray(ctx: Context, sort: ArraySort, name: string, length: Arith): ArrayValue {
  return view(ctx, freshCells(ctx, sort, name, length));
}

export function freshCells(ctx: Context, elem: ArraySort, name: string, length: Arith): Cells {
  const sort = elementSort(elem);
  const base = sortParts(sort).base!;
  // Z3's sort() constructs a logical sort, unrelated to Array.prototype.sort.
  // oxlint-disable-next-line unicorn/no-array-sort
  const intSort = ctx.Int.sort();
  const floating = base === 'float64' || base === 'float32';
  const valueSort =
    base === 'string'
      ? ctx.String.sort()
      : base === 'boolean'
        ? ctx.Bool.sort()
        : floating
          ? ctx.Float.sort64()
          : intSort;
  const values = ctx.Array.const('cells' + name, intSort, valueSort);
  // oxlint-disable-next-line unicorn/no-array-sort
  const signs = base === 'number' ? ctx.Array.const('signs' + name, intSort, ctx.Bool.sort()) : undefined;
  const parts: Parts = {};
  if (base === 'unknown')
    unknownOf(ctx, (part, own) => {
      parts[part] = ctx.Array.const(`${part} of cells${name}`, intSort, own) as unknown as SMTArray;
      return parts[part].select(ctx.Int.val(0));
    });
  const nils = freshNils(ctx, sort, name, intSort);
  return { sort: 'cells', z: length, elem, values, signs, nils, ...(base === 'unknown' && { parts }) };
}

export function view(ctx: Context, cells: Cells): ArrayValue {
  const { z: length, elem, values, signs, nils, parts } = cells;
  const sort = elementSort(elem);
  if (parts)
    return {
      length,
      sort,
      read: (index) => unknownOf(ctx, (part) => parts[part]!.select(index)),
    };
  // Null and undefined are values of a type parameter, so they need no flags.
  if (isGeneric(sortParts(sort).base))
    return {
      length,
      sort,
      read: (index) => {
        const raw = values.select(index) as Arith;
        // Zero is a value that every type parameter can have.
        return { sort: 'generic', type: sort, z: ctx.If(admitted(sort, raw), raw, ctx.Int.val(0)) };
      },
    };
  if (isNullable(sort)) {
    const inner = view(ctx, { ...cells, elem: arrayOf(sortParts(sort).base as Scalar) });
    return { length, sort, read: (index) => readNils(ctx, nils!, sort, index, inner.read(index) as Term) };
  }
  if (elem === 'float64[]' || elem === 'float32[]') {
    return {
      length,
      sort: elem === 'float32[]' ? 'float32' : 'float64',
      read: (index) => {
        const raw = values.select(index) as FP;
        return elem === 'float32[]' ? { ...fp.floating(fp.fround(raw)), binary32: true } : fp.floating(raw);
      },
    };
  }
  if (elem === 'string[]')
    return { length, sort: 'string', read: (index) => ({ sort: 'string', z: values.select(index) as Seq }) };
  if (elem === 'boolean[]') return { length, sort: 'boolean', read: (index) => bool(values.select(index) as Bool) };
  return {
    length,
    sort: elem === 'bigint[]' ? 'bigint' : 'number',
    read: (index) => {
      const raw = values.select(index) as Arith;
      if (elem === 'bigint[]') return { sort: 'bigint', z: raw };
      const value = ctx.If(safe(raw), raw, ctx.Int.val(0));
      return { sort: 'number', z: value, negativeZero: value.eq(0).and(signs!.select(index) as Bool) };
    },
  };
}

// Write one element of a local array. The frontend converts the value to
// the element sort. Stored numbers are already safe integers, so the
// projection in `view` returns them unchanged.
export function write(cells: Cells, index: Arith, stored: AnyTerm): Cells {
  if (stored.sort === 'unknown') {
    // Nothing reads a part that the value does not have.
    const parts = { ...cells.parts };
    const own = { ...stored.views, tag: { z: stored.tag }, identity: { z: stored.identity } };
    for (const [part, { z }] of Object.entries(own)) if (z) parts[part] = parts[part]!.store(index, z as Arith);
    return { ...cells, parts };
  }
  const value = lifted(index.ctx, stored).value!;
  return {
    ...cells,
    nils: writeNils(cells.nils, index, stored),
    values: cells.values.store(index, value.z as Arith),
    signs: cells.signs?.store(index, minusZero(value as IntegerTerm)),
  };
}

// A callback evaluated once, at an arbitrary index of the array that is in range.
type Visit = { array: ArrayValue; index: Arith; range: Bool };

// The kept elements in order: a strictly increasing map from result
// positions to source indices that hit every matching index exactly once.
// This definition has exactly one solution, so it can be assumed outright.
export function filtered(
  ctx: Context,
  { array, index, range }: Visit,
  test: Bool,
  id: number,
  bound: string,
): { length: Arith; at: (i: Arith) => Arith; facts: Bool } {
  // oxlint-disable-next-line unicorn/no-array-sort
  const intSort = ctx.Int.sort();
  const length = ctx.Int.const('kept' + id);
  const source = ctx.Array.const('keep' + id, intSort, intSort);
  const rank = ctx.Array.const('rank' + id, intSort, intSort);
  const k = ctx.Int.const(bound);
  const at = (i: Arith) => source.select(i);
  const kept = (i: Arith) => ctx.substitute(test, [index, i]) as Bool;
  const n = array.length;
  const inside = k.ge(0).and(k.lt(length));
  const facts = [
    length.ge(0),
    length.le(n),
    ctx.ForAll([k], inside.implies(ctx.And(at(k).ge(k), at(k).lt(n), at(k).le(n.sub(length).add(k)), kept(at(k))))),
    ctx.ForAll(
      [k],
      k
        .ge(0)
        .and(k.add(1).lt(length))
        .implies(at(k).lt(at(k.add(1)))),
    ),
    // Completeness, Skolemized: each matching index has a result position.
    ctx.ForAll(
      [index],
      range.and(test).implies(
        rank
          .select(index)
          .ge(0)
          .and(rank.select(index).lt(length))
          .and(at(rank.select(index)).eq(index)),
      ),
    ),
    // A consequence of the definition that needs a counting argument.
    length.eq(n).eq(ctx.ForAll([index], range.implies(test))),
  ];
  return { length, at, facts: ctx.And(...facts) };
}

// The positions of the numbers in an array after a stable sort. Every sort gives each position once. JavaScript says
// what the order is only for a comparison without contradictions, and a difference is one if no number is NaN.
export function sorted(
  ctx: Context,
  { length, read }: ArrayValue,
  id: number,
  descending: boolean,
  unordered = false,
): { at: (i: Arith) => Arith; facts: Bool } {
  // oxlint-disable-next-line unicorn/no-array-sort
  const intSort = ctx.Int.sort();
  const [source, rank] = ['sorted', 'rank'].map((name) => ctx.Array.const(name + id, intSort, intSort));
  const at = (i: Arith) => source!.select(i) as Arith;
  const place = (i: Arith) => rank!.select(i) as Arith;
  const [i, j] = ['i', 'j'].map((name) => ctx.Int.const(`bound ${name}${id}`)) as [Arith, Arith];
  const inside = (index: Arith) => index.ge(0).and(index.lt(length));
  if (unordered)
    return {
      at,
      facts: ctx.And(
        ctx.ForAll([i], inside(i).implies(inside(at(i)).and(place(at(i)).eq(i)))),
        ctx.ForAll([i], inside(i).implies(inside(place(i)).and(at(place(i)).eq(i)))),
      ),
    };
  const value = (index: Arith) => (read(index) as Term).z as FP;
  const [low, high] = descending ? [j, i] : [i, j];
  const [a, b] = [value(at(low)), value(at(high))];
  const known =
    read(i).sort === 'number' ? ctx.Bool.val(true) : ctx.ForAll([i], inside(i).implies(value(i).isNaN().not()));
  const ordered = a.le(b).and(b.le(a).implies(at(i).lt(at(j))));
  const facts = ctx.And(
    ctx.ForAll([i], inside(i).implies(inside(at(i)).and(place(at(i)).eq(i)))),
    // The second value adds nothing, but the solver uses the fact for each object whose number it meets.
    ctx.ForAll([i], inside(i).implies(ctx.And(inside(place(i)), at(place(i)).eq(i), value(at(place(i))).eq(value(i))))),
    known.implies(ctx.ForAll([i, j], ctx.And(i.ge(0), i.lt(j), j.lt(length)).implies(ordered))),
  );
  return { at, facts };
}

// find and findIndex: the least matching index, or -1. findLast and findLastIndex: the greatest one. This definition
// has exactly one solution for every array, so it can be assumed outright.
export function firstMatch(
  ctx: Context,
  { array, index, range }: Visit,
  test: Bool,
  found: Arith,
  last: boolean,
): Bool {
  const missing = found.eq(-1).and(ctx.ForAll([index], range.implies(test.not())));
  const first = found
    .ge(0)
    .and(found.lt(array.length))
    .and(
      ctx.ForAll(
        [index],
        (last ? index.ge(found).and(index.lt(array.length)) : index.ge(0).and(index.le(found))).implies(
          test.eq(index.eq(found)),
        ),
      ),
    );
  return missing.or(first);
}
