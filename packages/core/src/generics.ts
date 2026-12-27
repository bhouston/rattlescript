import type { Arith, Bool } from 'z3-solver';
import { arrayOf, elementSort, excluded, isArray, isGeneric, isNullable, nullable, sortParts } from './ir.js';
import type { Fn, Generic, Param, Sort } from './ir.js';

/** The sorts that a call gives to the type parameters of a function. */
export type TypeArguments = { [parameter: Generic]: Sort };

/**
 * A value of a type parameter. It can be any JavaScript value, so all that is known of two of them is whether they are
 * one value. Two numbers are equal exactly if Object.is holds for the values.
 */
export interface GenericTerm {
  sort: 'generic';
  /** A type parameter, possibly with null or undefined beside it. They are values here, because it can stand for them. */
  type: Sort;
  z: Arith;
}

/** The values that `===`, null checks and Number.isNaN tell from the others. Every other integer is some other value. */
export const special = { undefined: -1, null: -2, NaN: -3, 0: -4, '-0': -5 } as const;
export const isValue = ({ z }: GenericTerm, value: keyof typeof special): Bool => z.eq(special[value]);

/** The name of the type parameter of a sort such as `<T without null>|undefined`. */
export const parameterOf = (type: Sort) => type.replace(/^<(\S+?)(?: .*)?>.*$/, '$1');

const plain = ['number', 'float64', 'bigint', 'boolean', 'string'];

/**
 * The sort of an object that a call gives to a type parameter, as in `<{id:number,name:string} without null, undefined,
 * number>`. It lists the fields, so two types with the same fields have one sort, and no type parameter has its name.
 * Undefined if a field has no plain scalar sort or a name that the sort cannot hold.
 */
export function recordSort(fields: { name: string; sort: unknown }[]): Generic | undefined {
  if (!fields.length || !fields.every(({ name, sort }) => /^[\w$]+$/.test(name) && plain.includes(sort as string)))
    return;
  const names = fields.map(({ name, sort }) => `${name}:${sort as string}`).toSorted();
  return `<{${names.join(',')}} without null, undefined, number>`;
}

/** The fields of such a sort, or undefined for any other sort. */
export function recordFields(sort: string | undefined): { name: string; sort: Sort }[] | undefined {
  const listed = /^<\{(.*)\} without null, undefined, number>$/.exec(sort ?? '')?.[1];
  return listed?.split(',').map((field) => {
    const [name, own] = field.split(':');
    return { name: name!, sort: own as Sort };
  });
}

/** What a sort says about its values. */
export function admitted(type: Sort, z: Arith): Bool {
  const { base, ...nil } = sortParts(type);
  const without = excluded(base as Generic);
  const never = [
    ...(['null', 'undefined'] as const).filter((value) => without.includes(value) && !nil[value]),
    ...(without.includes('number') ? (['NaN', 0, '-0'] as const) : []),
  ];
  return z.ctx.And(z.ctx.Bool.val(true), ...never.map((value) => z.neq(special[value])));
}

/** `a === b`. NaN differs from itself, and 0 equals -0. */
export function strictlyEqual(a: GenericTerm, b: GenericTerm): Bool {
  const same = a.z.eq(b.z);
  // Without a number, both are the same relation.
  if ([a, b].some(({ type }) => excluded(sortParts(type).base as Generic).includes('number'))) return same;
  const zero = (x: GenericTerm) => isValue(x, 0).or(isValue(x, '-0'));
  return same.and(isValue(a, 'NaN').not()).or(zero(a).and(zero(b)));
}

/** A value in a counterexample. Values with different numbers are different. */
export function showGeneric(code: bigint) {
  const found = Object.entries(special).find(([, value]) => BigInt(value) === code);
  return found ? found[0] : 'value ' + code;
}

/** An array of T where T can be null or undefined. Such arrays have no encoding. */
export class NullableElements extends Error {
  constructor() {
    super('Arrays of a type parameter are unsupported in a call where the type can be null or undefined');
  }
}

/** The sort with the type arguments of a call in place of the type parameters. */
export function instantiateSort<S extends Param['sort']>(sort: S, types: TypeArguments): S;
export function instantiateSort(sort: Param['sort'], types: TypeArguments): string {
  if (isArray(sort)) {
    if (!isGeneric(sortParts(elementSort(sort)).base)) return sort;
    const element = instantiateSort(elementSort(sort), types);
    // Only a type parameter has null and undefined among the values of its elements.
    if (isNullable(element) && !isGeneric(sortParts(element).base)) throw new NullableElements();
    return arrayOf(element as Exclude<Sort, 'object' | 'unknown'>);
  }
  const { base, ...nil } = sortParts(sort as Sort);
  const given = isGeneric(base) && types[base];
  if (!given) return sort;
  const own = sortParts(given);
  return nullable(own.base, { null: own.null || nil.null, undefined: own.undefined || nil.undefined });
}

const sorts = new Set(['sort', 'target', 'arrayResult']);
const instances = new WeakMap<Fn, Map<string, Fn>>();

/**
 * The function as a call with these type arguments sees it. Nothing in it depends on what a type parameter is, so what
 * was proved for every value holds for these. The same call gets the same object, because loops are known by identity.
 */
export function instantiate(fn: Fn, types: TypeArguments): Fn {
  const known = instances.get(fn) ?? new Map<string, Fn>();
  instances.set(fn, known);
  const inner = (given: TypeArguments) =>
    Object.fromEntries(Object.entries(given).map(([parameter, sort]) => [parameter, instantiateSort(sort, types)]));
  const copy = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(copy);
    if (!node || Object.getPrototypeOf(node) !== Object.prototype) return node;
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => {
        if (typeof value === 'string') return [key, sorts.has(key) ? instantiateSort(value as Sort, types) : value];
        if (key === 'types' && (node as { kind?: string }).kind === 'call') return [key, inner(value as TypeArguments)];
        return [key, copy(value)];
      }),
    );
  };
  const key = JSON.stringify(types);
  if (!known.has(key)) known.set(key, copy(fn) as Fn);
  return known.get(key)!;
}
