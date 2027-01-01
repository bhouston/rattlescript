// Fields that hold a Map, a Set, a WeakMap or a WeakSet. A map is an object with hidden fields: whether a key is
// present and its value, each by the reference and the key, and the size. So a store through one name of a map is seen
// through every other one.
import ts from 'typescript';
import { builtIn } from './extensions.js';
import { nullable, type Expr, type HeapField, type Sort, type Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { narrowTo, nothing, type Lowering, type Mode } from './lowering.js';
import type { ObjectType, Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

/** The declared type of a map. The sorts of the keys and the values name their hidden fields. */
export interface MapType {
  name: string;
  key?: Part;
  value?: Part;
  /** Arrays are opaque. A method can return the presence of a lookup. */
  list?: true;
  readonly?: true;
  /** Why the keys or the values are left out. The size and `clear` need neither of them. */
  problem?: string;
}
type Part = ObjectType & { sort: Sort; nullable?: boolean; refinement?: string };
type MapSlot = (field: string, declared: Omit<HeapField, 'name'>) => void;

const collections = /^(?:Readonly(?=Map$|Set$)|Weak)?(?:Map|Set)$/;

/** The type that `Map<K, V>` or `Set<K>` declares, or undefined for any other type. */
export function mapType(
  node: ts.TypeNode,
  number: Sort,
  partOf: (type: ts.TypeNode) => Part | undefined,
): MapType | undefined {
  if (!ts.isTypeReferenceNode(node) || !collections.test(node.typeName.getText())) return;
  const text = node.typeName.getText();
  const name = text.replace('Readonly', '');
  const map: MapType = { name, ...(text !== name && { readonly: true }) };
  const refuse = (problem: string): MapType => ({ ...map, problem });
  const [key, value] = node.typeArguments ?? [];
  if (!key || !!value !== name.endsWith('Map'))
    return refuse(`Declare the types in ${name}<${name.endsWith('Map') ? 'K, V' : 'K'}>`);
  const [keys, values] = [key, value].map((type) => {
    const part = type && partOf(type);
    if (!part || part.nullable || part.unsure || part.array || part.view) return;
    return part;
  });
  const only = (what: string, type: ts.TypeNode) =>
    `The ${what} of this ${name} have the type ${type.getText()}. Only number, bigint, string and a class that is found are supported here`;
  // Code that is not checked can store any key and any value. So no claim may depend on the list of all values of a
  // type, as of a boolean. The range of a key does not matter, because nothing says that a stored key has it.
  if (!keys || keys.sort === 'boolean') return refuse(only('keys', key));
  if (name.startsWith('Weak') && keys.sort !== 'object') return refuse(`The keys of a ${name} must be objects`);
  // Equal numbers of any two numeric types are one key.
  map.key = ['object', 'string', 'bigint'].includes(keys.sort) ? keys : { sort: number };
  if (value && ts.isArrayTypeNode(value)) map.list = true;
  if (value && (!values || values.sort === 'boolean' || values.refinement || values.sort === 'float32'))
    return refuse(only('values', value));
  return { ...map, ...(values && { value: values }) };
}

const literal = (value: number | boolean, loc: Expr['loc']): Expr => ({ kind: 'literal', value, loc });
const variable = (name: string, loc: Expr['loc']): Expr => ({ kind: 'var', name, loc });
const operation = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc: left.loc });

const sorts: Sort[] = ['object', 'string', 'bigint', 'number', 'float64'];
// A private field of a class can have any name without a space.
const sizeField = '#map size';
const hasField = (key: Sort) => '#has ' + key;
const valueField = (key: Sort, value: Sort) => `#value ${key} ${value}`;

/** Map entries and size are heap cells, so a wait invalidates them together with their owner. */
export const isMapSlot = (name: string) => name === sizeField || name.startsWith('#has ') || name.startsWith('#value ');

/** The size of any map. */
export function sizeOf(slot: MapSlot) {
  // No engine has a map with 2^32 entries.
  slot(sizeField, { sort: 'number', refinement: 'uint32' });
  return sizeField;
}

/** The hidden fields of a map for a use of its keys. */
function hidden({ key: keys, value, problem }: MapType, slot: MapSlot, node: ts.Node) {
  if (!keys) return fail(node, problem!);
  const key = keys.sort;
  const names = { key: keys, has: hasField(key), value: value ? valueField(key, value.sort) : '' };
  slot(names.has, { sort: 'boolean', keys: key });
  // Nothing says what code that is not checked stores, so an object can be null here.
  if (value) slot(names.value, { sort: value.sort, keys: key, ...(value.sort === 'object' && { nullable: true }) });
  return names;
}
const read = (object: Expr, field: string, index?: Expr, entry?: boolean): Expr => ({
  kind: 'field',
  object,
  field,
  loc: object.loc,
  ...(index && { index }),
  ...(entry && { entry }),
});

/** What this module needs from the method that uses the map. */
export interface MapUse {
  lowering: Lowering;
  scope: Scope;
  slot: MapSlot;
  /** The value as one of the declared type. */
  assigned: (value: Typed, declared: Part, node: ts.Node) => Expr;
}

/** A key or a value for the map. */
const operand = ({ lowering, scope, assigned }: MapUse, node: ts.Expression, type: Part, mode: Mode = {}) =>
  assigned(lowering.expression(node, scope, mode), type, node);

const argumentsOf = (node: ts.CallExpression, count: number) =>
  node.arguments.length === count && !node.arguments.some(ts.isSpreadElement)
    ? node.arguments
    : fail(node, `Expected ${node.expression.getText()} with ${count} argument${count === 1 ? '' : 's'}`);

/** `m.size` or `m.has(k)`. Any other use has a message. */
export function mapRead(
  use: MapUse,
  node: ts.PropertyAccessExpression | ts.CallExpression,
  { expr, object }: Typed,
  mode: Mode,
): Typed {
  const map = object!.map!;
  if (ts.isPropertyAccessExpression(node)) {
    if (node.name.text !== 'size' || map.name.startsWith('Weak'))
      fail(node, `Unsupported use of ${node.name.text} of a ${map.name}`);
    return { sort: 'number', expr: read(expr, sizeOf(use.slot), undefined, mode.entry) };
  }
  const method = (node.expression as ts.PropertyAccessExpression).name.text;
  if (method === 'get') {
    const entry = mapEntry(use, node, { expr, object, sort: 'object' }, mode);
    return (
      entryValue(entry) ??
      fail(
        node,
        'The result of get can be undefined, and its type is a class here. A contract can compare it with a value, as in this.items.get(key) === value, and code can use has',
      )
    );
  }
  if (method !== 'has')
    fail(
      node,
      ['set', 'add', 'delete', 'clear'].includes(method)
        ? `Call ${method} of a ${map.name} only as a statement${method === 'delete' ? ', or where the statement always evaluates it first' : ''}`
        : `The method ${method} of a ${map.name} in a field is unsupported`,
    );
  return mapHas(use, node, { expr, object, sort: 'object' }, mode);
}

/** The presence of the key supplied to either has or get. */
export function mapHas(use: MapUse, node: ts.CallExpression, { expr, object }: Typed, mode: Mode): Typed {
  const { key, has } = hidden(object!.map!, use.slot, node);
  return { sort: 'boolean', expr: read(expr, has, operand(use, argumentsOf(node, 1)[0]!, key, mode), mode.entry) };
}

interface Entry {
  present: Expr;
  value: Typed;
}

/** The result of `m.get(k)`, with the supplied fallback for a missing key. Undefined if the values are objects. */
export function entryValue({ present, value }: Entry, fallback?: null): Typed | undefined {
  if (value.sort === 'object') return;
  const sort = nullable(value.sort, { null: fallback === null, undefined: fallback === undefined });
  const { loc } = present;
  const [yes, no] = [value, nothing(fallback, loc)].map((of) => narrowTo(of, sort).expr) as [Expr, Expr];
  return { sort, expr: { kind: 'conditional', test: present, yes, else: no, loc } };
}

/** The immediate first step of a fresh iterator. No iteration order is assumed. */
export function firstMapKey(use: MapUse, node: ts.PropertyAccessExpression, map: Typed): Expr {
  const type = map.object!.map!;
  if (type.name !== 'Map' || type.key?.sort !== 'string')
    return fail(node, 'Expected a Map field with string keys for keys().next().value');
  const loc = location(node);
  const size = read(map.expr, sizeOf(use.slot));
  return {
    kind: 'conditional',
    test: operation('===', size, literal(0, loc)),
    yes: { kind: 'literal', value: 1n, loc },
    else: { kind: 'apply', name: '#mapKeyKind', sort: 'bigint', args: [], fresh: true, loc },
    loc,
  };
}

/** What `m.get(k)` reads: whether the key is there, and its value. */
export function mapEntry(use: MapUse, node: ts.CallExpression, { expr, object }: Typed, mode: Mode): Entry {
  const map = object!.map!;
  if (!map.value) return fail(node, map.problem ?? `A ${map.name} has no get`);
  const names = hidden(map, use.slot, node);
  const key = operand(use, argumentsOf(node, 1)[0]!, names.key, mode);
  return {
    present: read(expr, names.has, key, mode.entry),
    value: { sort: map.value.sort, object: map.value, expr: read(expr, names.value, key, mode.entry) },
  };
}

/** `m.set(k, v)`, `m.add(k)`, `m.delete(k)` or `m.clear()` as a statement. `result` is a name for what delete returns. */
export function mapUpdate(
  use: MapUse,
  node: ts.CallExpression,
  { expr, object }: Typed,
  id: number,
  result?: string,
): Stmt[] {
  const map = object!.map!;
  const loc = location(node);
  const method = (node.expression as ts.PropertyAccessExpression).name.text;
  const weak = map.name.startsWith('Weak');
  const stores = method === (map.name.endsWith('Map') ? 'set' : 'add');
  if (map.readonly || !(stores || method === 'delete' || (method === 'clear' && !weak)))
    return fail(node, `Unsupported call of ${method} of a ${map.readonly ? 'Readonly' : ''}${map.name} in a field`);
  const [owner, key, value] = ['#map', '#key', '#given'].map((name) => variable(name + id, loc)) as [Expr, Expr, Expr];
  const hold = (local: Expr, given: Expr): Stmt => ({
    kind: 'const',
    name: (local as { name: string }).name,
    expr: given,
    loc,
  });
  const write = writer(owner);
  const size = read(owner, sizeOf(use.slot));
  if (method === 'clear') {
    argumentsOf(node, 0);
    return [hold(owner, expr), ...emptied(write)];
  }
  const names = hidden(map, use.slot, node);
  const [k, v] = argumentsOf(node, method === 'set' ? 2 : 1);
  // JavaScript evaluates the map, the key and the value before the store.
  const statements = [hold(owner, expr), hold(key, operand(use, k!, names.key))];
  if (v) statements.push(hold(value, operand(use, v, map.value ?? fail(node, map.problem!))));
  // A weak collection throws for a key that is no object.
  if (weak && stores) statements.push({ kind: 'assert', expr: operation('!==', key, { kind: 'null', loc }), loc });
  const had = read(owner, names.has, key);
  if (result) statements.push(hold(variable(result, loc), had));
  const has = result ? variable(result, loc) : had;
  const [yes, no] = stores
    ? [size, operation('+', size, literal(1, loc))]
    : [operation('-', size, literal(1, loc)), size];
  statements.push(
    write(sizeField, { kind: 'conditional', test: has, yes, else: no, loc }),
    write(names.has, literal(stores, loc), key),
  );
  if (!v) return statements;
  // A field with another type of value can hold the same map. Nothing is known of what it reads for this key then.
  const others = sorts.map((sort) => valueField(names.key.sort, sort)).filter((name) => name !== names.value);
  return [...statements, write(names.value, value, key), ...others.map((name) => write(name, undefined, key))];
}

const writer =
  (object: Expr) =>
  (field: string, value?: Expr, index?: Expr): Stmt => ({
    kind: 'write',
    object,
    field,
    loc: object.loc,
    ...(value && { value }),
    ...(index && { index }),
  });

/** A field with another type of key can hold the same map, so no key of any type is left. */
const emptied = (write: ReturnType<typeof writer>) => {
  const { loc } = write(sizeField);
  return [write(sizeField, literal(0, loc)), ...sorts.map((sort) => write(hasField(sort), literal(false, loc)))];
};

/** Make an empty map in a local of this name. */
export function newMap(
  checker: ts.TypeChecker,
  right: ts.Expression,
  map: MapType,
  name: string,
  slot: MapSlot,
): Stmt[] {
  const loc = location(right);
  let node = right;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  const constructor = ts.isNewExpression(node) && ts.isIdentifier(node.expression) ? node.expression : undefined;
  if (
    constructor?.text !== map.name ||
    !builtIn(checker.getSymbolAtLocation(constructor)?.declarations?.[0]) ||
    (node as ts.NewExpression).arguments?.length
  )
    fail(right, `Expected new ${map.name}() without arguments as the new value of this field`);
  sizeOf(slot);
  const write = writer(variable(name, loc));
  return [
    { kind: 'const', name, expr: { kind: 'new', loc }, loc },
    ...emptied(write),
    // No key has a value yet, so nothing can read these.
    ...sorts.flatMap((key) => sorts.map((value) => write(valueField(key, value)))),
  ];
}
