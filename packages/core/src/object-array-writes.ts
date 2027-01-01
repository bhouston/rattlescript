// Dense scalar arrays reached through a parameter that the function can change.
// Length is a field of the array, so aliases share it. The elements form a map
// keyed by array identity and integer index. Only in-bounds keys can be read.
import ts from 'typescript';
import { isGeneric, type Expr, type HeapField, type Shape, type Sort, type Stmt } from '@verifyscript/ir';
import { sortedNumbers } from './comparators.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

const item = '#dense element';
export { item as denseElement };
export const matrixRow = '#matrix row';
// An array of records has no readable cells here, but an empty one could also
// be passed as an array of scalars. Keep that restriction across callees.
const recordArrays = new WeakSet<HeapField[]>();
const mixedArrays = 'Use a required array field with scalar elements. An array of records could alias a scalar array';
const op = (operator: string, left: Expr, right: Expr): Expr => ({
  kind: 'binary',
  op: operator,
  left,
  right,
  loc: left.loc,
});
const number = (value: number, at: Expr): Expr => ({ kind: 'literal', value, loc: at.loc });
const size = (object: Expr, entry = false): Expr => ({
  kind: 'field',
  object,
  field: 'length',
  entry,
  loc: object.loc,
});
const inside = (index: Expr, length: Expr) => op('&&', op('>=', index, number(0, index)), op('<', index, length));

/** Arrays can alias even across different parameter names and object paths. */
export function declareArray(at: ts.Node, heap: HeapField[], sort: Sort, refined = false) {
  if (refined || (!isGeneric(sort) && !['bigint', 'string', 'boolean', 'float64', 'object'].includes(sort)))
    fail(
      at,
      'Use an array of bigint, string, boolean or number without a refinement in a function that changes an array',
    );
  if (recordArrays.has(heap)) fail(at, mixedArrays);
  const previous = heap.find((field) => field.name === item);
  if (previous && previous.sort !== sort)
    fail(at, 'Two arrays can be the same object. Give all arrays that can change one element type');
  if (!previous)
    heap.push(
      { name: 'length', sort: 'number', refinement: 'uint32', arrayLength: true },
      { name: item, sort, keys: 'number' },
    );
}

export function arrayFields(at: ts.Node, heap: HeapField[], shape: Shape) {
  for (const field of shape) {
    if (field.array && typeof field.sort !== 'string' && !field.nil && !field.optional) {
      if (heap.some((slot) => slot.name === item)) fail(at, mixedArrays);
      recordArrays.add(heap);
      continue;
    }
    if (field.array) {
      // ObjectWrites.field rejects access to a nullable array. When present it can
      // still alias another array, so check its element type with the others.
      if (typeof field.sort !== 'string' || field.optional) fail(at, 'Use a required array field with scalar elements');
      declareArray(at, heap, field.sort, !!field.refinement);
    } else if (typeof field.sort !== 'string') arrayFields(at, heap, field.sort);
  }
}

export function readArray(
  lowering: Lowering,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  scope: Scope,
  mode: Mode,
  object: Expr,
  sort: Sort,
  cell = item,
): Typed {
  if (ts.isPropertyAccessExpression(access)) {
    if (access.name.text !== 'length') fail(access, 'Read the length or an element of the array');
    return { sort: 'number', expr: size(object, mode.entry) };
  }
  const loc = location(access);
  const owner = lowering.freshCallbackBinding();
  const key = lowering.freshCallbackBinding();
  const array: Expr = { kind: 'var', name: owner, loc };
  const index: Expr = { kind: 'var', name: key, loc };
  const body: Expr = { kind: 'field', object: array, field: cell, index, loc, entry: mode.entry };
  const value = lowering.expected(access.argumentExpression, scope, mode, 'number');
  const check = { expr: inside(index, size(array, mode.entry)), message: 'Array index out of bounds' };
  return {
    sort,
    expr: {
      kind: 'binding',
      name: owner,
      value: object,
      loc,
      body: { kind: 'binding', name: key, value, loc, check, body },
    },
  };
}

/** The method of an array that a call names, if a function can call it on an array parameter to change the array. */
export function arrayChange(node: ts.Node): 'pop' | 'push' | 'reverse' | 'splice' | 'sort' | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const name = node.expression.name.text;
  if (name === 'sort' && node.arguments.length && ts.isExpressionStatement(node.parent)) return name;
  return name === 'pop' || name === 'push' || name === 'reverse' || name === 'splice' ? name : undefined;
}

/** `xs.pop()`, `xs.reverse()` or `xs.splice(start, count, ...items)` as a statement. */
export function moveElements(
  lowering: Lowering,
  scope: Scope,
  object: Expr,
  sort: Sort,
  call: ts.CallExpression,
  records?: Shape,
): Stmt[] {
  const loc = location(call);
  const statements: Stmt[] = [];
  const save = (expr: Expr): Expr => {
    const name = lowering.freshCallbackBinding();
    statements.push({ kind: 'const', name, expr, loc });
    return { kind: 'var', name, loc };
  };
  const spread = call.arguments.find(ts.isSpreadElement);
  if (spread) fail(spread, 'Give splice each element as an argument of its own');
  const array = save(object);
  const zero = number(0, array);
  const move = (from: Expr, offset: Expr, reversed?: true) =>
    statements.push({ kind: 'write', object: array, field: item, moved: { from, offset, reversed }, loc });
  const choose = (test: Expr, yes: Expr, no: Expr): Expr => ({ kind: 'conditional', test, yes, else: no, loc });
  if (arrayChange(call) === 'pop') {
    if (call.arguments.length) fail(call, 'Call pop without arguments');
    const length = size(array);
    const value = choose(op('>', length, zero), op('-', length, number(1, array)), zero);
    statements.push({ kind: 'write', object: array, field: 'length', value, loc });
    return statements;
  }
  if (arrayChange(call) === 'sort') {
    const comparator = call.arguments[0];
    if (
      sort !== 'float64' ||
      !comparator ||
      !ts.isArrowFunction(comparator) ||
      comparator.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
    )
      fail(call, 'Sort a numeric parameter with a pure comparison, as in xs.sort((a, b) => a - b)');
    // Validate the comparator with the same checks as a sort on a copy.
    sortedNumbers(
      lowering,
      call as Parameters<typeof sortedNumbers>[1],
      '#sorted',
      new Map(scope).set('#sorted', 'float64[]'),
    );
    statements.push({ kind: 'write', object: array, field: item, reordered: size(array), loc });
    return statements;
  }
  if (arrayChange(call) === 'reverse') {
    move(zero, op('-', size(array), number(1, array)), true);
    return statements;
  }
  const [start, count, ...items] = call.arguments;
  if (!start) return statements;
  // JavaScript evaluates every argument before it reads the length.
  const given = save(lowering.expected(start, scope, {}, 'number'));
  const wanted = count && save(lowering.expected(count, scope, {}, 'number'));
  const values = items.map((value) =>
    records
      ? recordLiteral(lowering, scope, records, value, statements)
      : save(lowering.expected(value, scope, {}, sort)),
  );
  const length = save(size(array));
  // A negative start counts from the end, and both numbers stop at the ends of the array.
  const fromEnd = op('+', length, given);
  const first = save(
    choose(
      op('<', given, zero),
      choose(op('<', fromEnd, zero), zero, fromEnd),
      choose(op('<', given, length), given, length),
    ),
  );
  const rest = save(op('-', length, first));
  const removed = wanted
    ? save(choose(op('<', wanted, zero), zero, choose(op('<', wanted, rest), wanted, rest)))
    : rest;
  const added = number(items.length, array);
  const next = save(op('+', op('-', length, removed), added));
  if (items.length)
    statements.push({ kind: 'assert', expr: op('<=', next, number(0xffffffff, next)), refinement: 'uint32', loc });
  move(op('+', first, added), op('-', removed, added));
  values.forEach((value, i) =>
    statements.push({
      kind: 'write',
      object: array,
      field: item,
      index: op('+', first, number(i, array)),
      value,
      loc,
    }),
  );
  statements.push({ kind: 'write', object: array, field: 'length', value: next, loc });
  return statements;
}

export function shortenArray(lowering: Lowering, scope: Scope, object: Expr, right: ts.Expression): Stmt[] {
  const loc = location(right);
  const owner = lowering.freshCallbackBinding();
  const length = lowering.freshCallbackBinding();
  const array: Expr = { kind: 'var', name: owner, loc };
  const value: Expr = { kind: 'var', name: length, loc };
  const expr = op('&&', op('>=', value, number(0, value)), op('<=', value, size(array)));
  return [
    { kind: 'const', name: owner, expr: object, loc },
    { kind: 'const', name: length, expr: lowering.expected(right, scope, {}, 'number'), loc },
    { kind: 'assert', expr, refinement: 'length between zero and the current array length', loc },
    { kind: 'write', object: array, field: 'length', value, loc },
  ];
}

// Evaluate literal properties in source order and give each literal its own identity.
function recordLiteral(lowering: Lowering, scope: Scope, shape: Shape, node: ts.Expression, statements: Stmt[]): Expr {
  if (!ts.isObjectLiteralExpression(node)) fail(node, 'Store an object literal with one value per field');
  const loc = location(node);
  const name = lowering.freshCallbackBinding();
  const record: Expr = { kind: 'var', name, loc };
  statements.push({ kind: 'const', name, expr: { kind: 'new', loc }, loc });
  const missing = new Map(shape.map((field) => [field.name, field.sort]));
  for (const property of node.properties) {
    if (
      !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) ||
      !ts.isIdentifier(property.name)
    )
      fail(property, 'Write each field of the record by name');
    const field = property.name.text;
    const sort = missing.get(field);
    if (typeof sort !== 'string') fail(property, 'Give each field of the record once');
    missing.delete(field);
    const from = ts.isPropertyAssignment(property) ? property.initializer : property.name;
    const value = lowering.expected(from, scope, {}, sort);
    statements.push({ kind: 'write', object: record, field, value, loc });
  }
  if (missing.size) fail(node, 'Give a value for every field of the record');
  return record;
}

/** Evaluate the reference, index and right hand side in order. A call in
 * the arguments can affect the array before push reads its length. */
export function writeArray(
  lowering: Lowering,
  scope: Scope,
  object: Expr,
  sort: Sort,
  right: readonly ts.Expression[],
  at?: ts.Expression,
  append = false,
  records?: Shape,
): Stmt[] {
  const loc = object.loc;
  const before: Stmt[] = [];
  const save = (expr: Expr): Expr => {
    const name = lowering.freshCallbackBinding();
    before.push({ kind: 'const', name, expr, loc });
    return { kind: 'var', name, loc };
  };
  const array = save(object);
  const key = at && save(lowering.expected(at, scope, {}, 'number'));
  const values = right.map((arg) => {
    if (ts.isSpreadElement(arg)) fail(arg, 'Give push each element as an argument of its own');
    return records
      ? recordLiteral(lowering, scope, records, arg, before)
      : save(lowering.expected(arg, scope, {}, sort));
  });
  if (!values.length) return before;
  const length = save(size(array));
  const next = op('+', length, number(values.length, length));
  // In xs[xs.length] = rhs the key is computed before rhs, unlike push.
  if (append && key)
    before.push({ kind: 'assert', expr: op('===', key, length), refinement: 'unchanged array length', loc });
  const overwrite = !append && key;
  const test = overwrite ? inside(overwrite, length) : op('<=', next, number(0xffffffff, length));
  // projectedRecords admits exactly one push per input record.
  const source = !at && lowering.fn.records?.find((record) => record.array);
  const refinement = overwrite
    ? 'array index in bounds'
    : append
      ? 'uint32. To append at the length, prove that the array length is less than 4294967295'
      : source && object.kind === 'var'
        ? `uint32. To push one value per record, prove ${object.name}.length + ${source.name}.length <= 4294967295 before the loop`
        : `uint32. Before push, prove that the array length is at most ${0xffffffff - values.length}`;
  before.push({ kind: 'assert', expr: test, refinement, loc });
  values.forEach((value, i) => {
    const index = key ?? (i ? op('+', length, number(i, length)) : length);
    before.push({ kind: 'write', object: array, field: item, index, value, loc });
  });
  if (!overwrite) before.push({ kind: 'write', object: array, field: 'length', value: next, loc });
  return before;
}
