import {
  Z3_decl_kind as Op,
  type Arith,
  type Bool,
  type Context,
  type Expr,
  type FP,
  type Seq,
  type Sort,
} from 'z3-solver';
import type { Coll } from './collections.js';
import { inRange, maxTime } from './dates.js';
import { dateTime, fromWhole, type FloatTerm, type IntegerTerm } from './float64.js';
import type { GenericTerm } from './generics.js';
import { isValue } from './generics.js';
import type { Nullable } from './ir.js';
import type { StringTerm } from './strings.js';

/** A reference. Equal terms denote one object, and null is a value of the same sort. */
export type ObjectTerm = { sort: 'object'; z: Expr };
/** An element of a view is the storage at the address of the view plus the index. An entry of a map has a key. */
export type Place = ObjectTerm & { index?: Arith; key?: Term };
/**
 * Pairs of references, as `Heap.pair` names them, that are distinct if a Boolean has this value.
 * An `exact` one compares a single pair, so it has this value whenever they are distinct.
 */
export type Apart = { yes?: readonly string[]; no?: readonly string[]; exact?: boolean };

/** The Z3 encoding of one value that is not an array or a collection. */
export type Term =
  | FloatTerm
  | { sort: 'boolean'; z: Bool; apart?: Apart }
  | IntegerTerm
  | StringTerm
  | ObjectTerm
  | GenericTerm;

/**
 * A value that can be null or undefined. At most one of the flags is true. `value` means something only if both are
 * false, and it is absent only if the sort has no base.
 */
export interface NullableTerm {
  sort: 'nullable';
  type: Nullable;
  null: Bool;
  undefined: Bool;
  value?: Term;
}
/** What typeof gives, but null has a tag of its own. The tag of a term is a position in this list. */
export const tags = ['undefined', 'null', 'boolean', 'number', 'bigint', 'string', 'symbol', 'function', 'object'];
/**
 * Any JavaScript value. A view means something only under its tag, and is absent if the value never has that tag.
 * Two symbols, functions or objects are one value if their tags and their identities are equal.
 */
export interface UnknownTerm {
  sort: 'unknown';
  tag: Arith;
  views: { [tag: string]: Term };
  identity?: Arith;
  /** Its time value is an integer for the solver, in a function that calculates with dates. */
  wholeTimes?: boolean;
}
export const hasTag = ({ tag }: UnknownTerm, ...names: string[]): Bool =>
  tag.ctx.Or(...names.map((name) => tag.eq(tags.indexOf(name))));

/**
 * `x instanceof Of`, `ArrayBuffer.isView(x)` or `Array.isArray(x)`. Nothing is known of the answer, except that one object always gets the same
 * one.
 */
export function classTest(value: UnknownTerm, test: string, of: string): Bool {
  const { ctx } = value.tag;
  if (!value.identity) return ctx.Bool.val(false);
  const answers = ctx.Array.const(`#${test} ${of}`, ctx.Int.sort(), ctx.Bool.sort());
  // The Proxy of an array has the type 'object' too.
  const kinds = test === 'isArray' || test === 'isView' ? ['object'] : ['object', 'function'];
  return hasTag(value, ...kinds).and(answers.select(value.identity) as Bool);
}
export const isDate = (value: UnknownTerm) => classTest(value, 'instanceof', 'Date');
/** The time value of an object, if it is a Date. Nothing changes a Date that is not local, so each object has one. */
export function timeOf({ tag: { ctx }, identity = ctx.Int.val(0), wholeTimes }: UnknownTerm): FloatTerm {
  if (!wholeTimes) {
    const times = ctx.Array.const('#time', ctx.Int.sort(), ctx.Float.sort64());
    return dateTime(times.select(identity) as FP);
  }
  const z = ctx.Array.const('#wholeTime', ctx.Int.sort(), ctx.Int.sort()).select(identity) as Arith;
  const valid = ctx.Array.const('#validTime', ctx.Int.sort(), ctx.Bool.sort()).select(identity) as Bool;
  return fromWhole({ valid: valid.and(inRange(z)), z, limit: maxTime });
}

/** Any value, made of a term for each of its parts. A number that is no tag stands for undefined. */
export function unknownOf(ctx: Context, part: (name: string, sort: Sort) => Expr): UnknownTerm {
  const { Int, Bool, Float, String } = ctx;
  const tag = part('tag', Int.sort()) as Arith;
  return {
    sort: 'unknown',
    tag: ctx.If(tag.ge(0).and(tag.lt(tags.length)), tag, Int.val(tags.indexOf('undefined'))),
    views: {
      boolean: bool(part('boolean', Bool.sort()) as Bool),
      number: { sort: 'float64', z: part('number', Float.sort64()) as FP },
      bigint: { sort: 'bigint', z: part('bigint', Int.sort()) as Arith },
      string: { sort: 'string', z: part('string', String.sort()) as Seq },
    },
    identity: part('identity', Int.sort()) as Arith,
  };
}

/**
 * The value as one that can be anything. Equal values have equal parts. Of any other value than the special ones, the
 * parts say nothing, not even that they differ from those of another value.
 */
export function anyValue(value: GenericTerm): UnknownTerm {
  const { z } = value;
  const { ctx } = z;
  const { Int, Float } = ctx;
  const own = unknownOf(ctx, (part, sort) => ctx.Array.const('#generic ' + part, Int.sort(), sort).select(z));
  const is = (special: Parameters<typeof isValue>[1]) => isValue(value, special);
  const tag = (name: string) => Int.val(tags.indexOf(name));
  const float = (x: number) => Float.val(x, Float.sort64());
  // Only the distinguished codes denote null, undefined or NaN. A coalescing operation
  // must see the same special values before and after conversion to unknown.
  const ordinary = ctx.If(hasTag(own, 'null', 'undefined'), tag('object'), own.tag);
  const raw = own.views.number!.z as FP;
  const zero = ctx.If(is(0), float(0), ctx.If(is('-0'), float(-0), ctx.If(raw.isNaN(), float(1), raw)));
  const number = ctx.Or(is('NaN'), is(0), is('-0'));
  return {
    ...own,
    tag: ctx.If(
      is('undefined'),
      tag('undefined'),
      ctx.If(is('null'), tag('null'), ctx.If(number, tag('number'), ordinary)),
    ),
    views: { ...own.views, number: { sort: 'float64', z: ctx.If(is('NaN'), float(NaN), zero) } },
  };
}

/**
 * What `x.length` gives. It can be any value for an object or a function, but one object always gives the same: checked
 * code cannot write to a field with this name. A string gives a number, and other values have no such property.
 */
export function lengthOf(value: UnknownTerm): UnknownTerm {
  const { ctx } = value.tag;
  const { Int, String } = ctx;
  const text = value.views.string?.z as Seq | undefined;
  const isText = hasTag(value, 'string');
  const identity = value.identity ?? Int.val(0);
  const key = text && (ctx.Function.declare('#text', String.sort(), Int.sort()).call(text) as Arith);
  const at = key ? ctx.If(isText, key, identity) : identity;
  const own = (part: string, sort: Sort) => ctx.Array.const('#length ' + part, Int.sort(), sort).select(at);
  const held = unknownOf(ctx, own);
  const [none, number] = ['undefined', 'number'].map((name) => Int.val(tags.indexOf(name)));
  const tag = ctx.If(isText, number!, ctx.If(hasTag(value, 'object', 'function'), held.tag, none!));
  return { ...held, tag };
}

/**
 * What `x[i]` gives for an array x of which nothing else is known: any value, also undefined where x has no such
 * element. Checked code cannot change x, so the same array and index always give the same.
 */
export function elementOf({ tag: { ctx }, identity = ctx.Int.val(0) }: UnknownTerm, index: Arith): UnknownTerm {
  const { Int } = ctx;
  return unknownOf(ctx, (part, sort) =>
    ctx.Function.declare('#element ' + part, Int.sort(), Int.sort(), sort).call(identity, index),
  );
}

export type AnyTerm = Term | NullableTerm | UnknownTerm;

/** The parts of a value as one that could be null or undefined. */
export function lifted(ctx: Context, term: AnyTerm): Pick<NullableTerm, 'null' | 'undefined' | 'value'> {
  if (term.sort === 'unknown') throw new Error('Expected a value of a known type');
  if (term.sort === 'generic')
    return { null: isValue(term, 'null'), undefined: isValue(term, 'undefined'), value: term };
  const never = ctx.Bool.val(false);
  return term.sort === 'nullable' ? term : { null: never, undefined: never, value: term };
}

export function bool(z: Bool, apart?: Apart): Term {
  return { sort: 'boolean', z, ...(apart && { apart }) };
}

export function safe(x: Arith): Bool {
  return x.ge(Number.MIN_SAFE_INTEGER).and(x.le(Number.MAX_SAFE_INTEGER));
}

/** The start or end that `slice` takes for a relative position in `length` items (ECMA-262 §23.1.3.28, §22.1.3.22). */
export function slicePosition(x: Arith, length: Arith): Arith {
  const { ctx } = x;
  return ctx.If(x.lt(0), ctx.If(x.add(length).lt(0), ctx.Int.val(0), x.add(length)), ctx.If(x.gt(length), length, x));
}

/**
 * The difference of two integers if it is the same for every input. `known` has the value of each term that a
 * precondition states, by its number.
 */
export function difference(a: Arith, b: Arith, known: ReadonlyMap<number, bigint>): bigint | undefined {
  const { ctx } = a;
  let constant = 0n;
  const parts = new Map<number, bigint>();
  const value = (z: Arith) => difference(z, ctx.Int.val(0), known);
  const add = (z: Arith, scale: bigint): void => {
    const stated = known.get(z.id());
    const kind = z.decl().kind();
    const operands = z.children() as Arith[];
    if (stated !== undefined) constant += scale * stated;
    else if (ctx.isIntVal(z)) constant += scale * z.value();
    else if (kind === Op.Z3_OP_ADD) operands.forEach((child) => add(child, scale));
    else if (kind === Op.Z3_OP_SUB) operands.forEach((child, i) => add(child, i ? -scale : scale));
    else {
      const factors = kind === Op.Z3_OP_MUL ? operands.map(value) : [];
      const rest = operands.filter((_, i) => factors[i] === undefined);
      const factor = factors.reduce<bigint>((x, y) => x * (y ?? 1n), scale);
      if (factors.length && rest.length < 2) {
        if (rest[0] && factor) add(rest[0], factor);
        else constant += rest[0] ? 0n : factor;
      } else parts.set(z.id(), (parts.get(z.id()) ?? 0n) + scale);
    }
  };
  add(a, 1n);
  add(b, -1n);
  return [...parts.values()].some(Boolean) ? undefined : constant;
}

/** Encode the code units of a JS string, never its code points. */
export function stringLiteral(ctx: Context, value: string): Seq {
  let text = '';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    text += c >= 0x20 && c <= 0x7e && c !== 0x5c && c !== 0x22 ? value[i] : '\\u{' + c.toString(16) + '}';
  }
  return ctx.String.val(text);
}

export function minusZero(value: IntegerTerm) {
  return value.negativeZero ?? value.z.ctx.Bool.val(false);
}

/**
 * The identity of an object. It is a word so that Z3 can use its solver for binary64, where an abstract sort
 * needs the general one. There are always more words than references, so nothing forces two to be equal.
 * Z3 likes to choose zero, so a number for each reference keeps unrelated objects apart in a counterexample.
 */
export const reference = (ctx: Context, name: string, number = 0): Expr =>
  ctx.BitVec.const(name, 32).xor(ctx.BitVec.val(number, 32));

/** The string that a value can be. */
export function stringIn(term: AnyTerm | Coll): StringTerm | undefined {
  const value = term.sort === 'nullable' ? term.value : term.sort === 'unknown' ? term.views.string : term;
  return value?.sort === 'string' ? value : undefined;
}
