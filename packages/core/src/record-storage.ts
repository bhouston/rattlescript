import ts from 'typescript';
import { interfaceForm } from './class-fields.js';
import { nilOf } from './declared-sorts.js';
import {
  byPlace,
  elementSort,
  identities,
  isArray,
  isGeneric,
  sortParts,
  type Expr,
  type Location,
  type Shape,
  type Stmt,
} from './ir.js';
import { callbackArgument, strip } from './inner-functions.js';
import type { Scope } from './loop-inference.js';
import { aliasing, checkRecordType, iterate, receiver, type Naming } from './lower-arrays.js';
import {
  bindPath,
  checkFields,
  dataFields,
  inside,
  isElement,
  read,
  recordArgument,
  recordPath,
} from './lower-records.js';
import { executable, parameterName, type Lowering, type Mode, type RecordPath } from './lowering.js';
import { numericRefinement } from './numeric-refinement.js';
import { elementFields, fieldArrays, isObject, leaves, recordShape } from './records.js';
import { elementsShape, ifPresent, taggedShape } from './tagged-unions.js';
import { fail, holesUnsupported, location } from './unsupported.js';

// An array of objects is one array for each field, and one with a number for each object. See `fieldArrays`. A new array
// gets its own from what its elements have. No checked function that has one changes an object, so a copy of the fields
// stays right. A new object, or one from a parameter, gets a number that nothing is known about, so no proof can say
// whether it is one of the other objects.

/** The fields of the objects that an array gets, and their declared type, which each of them has to fit. */
export interface Declared {
  sort: Shape;
  type?: ts.Type;
}

/** What the declared type of a local says about the objects in it, or about the object that it is. */
export function declaredObjects(lowering: Lowering, d: ts.VariableDeclaration): Declared | undefined {
  const { checker, policy } = lowering;
  const annotation = d.type ?? ts.getJSDocType(d);
  if (!annotation || lowering.methods) return;
  const type = checker.getTypeFromTypeNode(annotation);
  const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (element && checker.isArrayType(type)) {
    const sort = elementsShape(annotation, checker, policy);
    return sort && { sort, type: element };
  }
  if (!isObject(type, checker)) return;
  const shape = taggedShape(annotation, checker, policy) ?? recordShape(annotation, checker, policy);
  return shape && { sort: elementFields(shape, annotation), type };
}

/** Whether an expression gives an array in which each element is an object. */
export function holdsObjects({ checker, methods }: Lowering, node: ts.Expression): boolean {
  if (methods) return false;
  const type = checker.getTypeAtLocation(node);
  const element = checker.isArrayType(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (!element || !isObject(checker.getNonNullableType(element), checker)) return false;
  const nil = nilOf(element);
  if (nil.null || nil.undefined) fail(node, 'Elements that are objects cannot be null or undefined');
  return true;
}

/** The fields of a new object without a declared type, or of an object that has a name. */
function inferred(lowering: Lowering, given: ts.Expression, scope: Scope, mode: Mode): Shape {
  const node = strip(given);
  const path = recordPath(lowering, node, scope, mode);
  if (path && !path.array && typeof path.sort !== 'string') return path.sort;
  if (!ts.isObjectLiteralExpression(node))
    return fail(node, 'Expected an object of an array, an object parameter or a new object with named fields');
  return dataFields(node).map(([name, value]) => {
    const inner = strip(value);
    const object = isObject(lowering.checker.getTypeAtLocation(inner), lowering.checker);
    if (object) return { name, sort: inferred(lowering, inner, scope, mode) };
    const { sort } = lowering.expression(value, scope, mode);
    const { base } = sortParts(sort);
    if (!base || sort === 'unknown' || sort === 'object' || isArray(sort) || isGeneric(base))
      return fail(value, `Declare the type of the new object or array, which says what ${name} is`);
    return { name, sort };
  });
}

const objectFields = (lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode) =>
  elementFields(inferred(lowering, node, scope, mode), node);

/** What each array in `fieldArrays` gets for one object. In a callback, `place` is the position of the new object. */
function stored(
  lowering: Lowering,
  node: ts.Expression,
  { sort, type }: Declared,
  scope: Scope,
  mode: Mode,
  unread: Expr[],
  place: Expr[] = [],
): Expr[] {
  if (
    type?.isClass() &&
    ts.isObjectLiteralExpression(node) &&
    !interfaceForm(type.symbol.valueDeclaration, lowering.checker)
  )
    fail(
      node,
      `${type.symbol.name} is a class, and an object literal is no instance of it. Give the value an object type`,
    );
  const path = recordPath(lowering, node, scope, mode);
  const values = recordArgument(lowering, node, sort, scope, mode, undefined, unread);
  if (type) checkFields(lowering.checker, node, type);
  const loc = location(node);
  const id: Expr =
    path && isElement(path)
      ? read(identities(path.name.slice(0, -2)), path.index, loc)
      : { kind: 'apply', name: '#object', sort: 'bigint', args: place, fresh: true, loc };
  return [...values, id];
}

/** The arrays of a path in the order of `fieldArrays` for another shape. */
export function arraysOf(node: ts.Node, { name, sort }: RecordPath, wanted: Shape, what: string): string[] {
  const own = fieldArrays(name, sort as Shape);
  return fieldArrays('', wanted).map((field) => {
    const found = own.find((f) => f.name === name + field.name);
    if (found?.sort !== field.sort)
      return fail(
        node,
        `${what} need a field ${field.name.slice(3)} of type ${elementSort(field.sort)}. Declare it with the same type in both places`,
      );
    return found.name;
  });
}

/** What the declared types of the fields say about each object in an array. */
export const ranges = (name: string, shape: Shape, loc: Location) =>
  leaves(name + '[]', shape).flatMap(({ name: field, sort, refinement, when }) => {
    const all = refinement && numericRefinement(refinement, field, loc, true, sort);
    if (!all) return [];
    // Only an element whose tag gives it the field has a value there.
    const expr = when && all.kind === 'quantifier' ? { ...all, body: ifPresent(when, all.body, all.name) } : all;
    return [{ expr, refinement }];
  });

/** Prove that the objects in an array have the types that a declaration gives their fields. */
export const checkRanges = (name: string, declared: Declared | undefined, loc: Location): Stmt[] =>
  declared?.type ? ranges(name, declared.sort, loc).map((check) => ({ kind: 'assert', loc, ...check })) : [];

/** A new array of the objects that the expressions give, as in `[...xs, x, { id: 1 }]`. The statements go in `made`. */
export function listed(
  lowering: Lowering,
  values: readonly ts.Expression[],
  at: ts.Node,
  name: string,
  scope: Scope,
  naming: Naming,
  made: Stmt[],
  declared?: Declared,
): RecordPath {
  const loc = location(at);
  let sort = declared?.sort;
  const keep = (expr: Expr): Expr => {
    const own = '#kept' + lowering.freshCallbackBinding();
    made.push({ kind: 'const', name: own, expr, loc: expr.loc });
    return { kind: 'var', name: own, loc: expr.loc };
  };
  const parts: Expr[][] = [];
  for (const value of values) {
    if (ts.isOmittedExpression(value)) fail(value, holesUnsupported);
    if (ts.isSpreadElement(value)) {
      const node = strip(value.expression);
      const path = receiver(lowering, node, scope, executable, naming)?.records;
      if (!path)
        return fail(value, 'Expected to spread an array of objects by name, or a literal, map, filter, slice or call');
      sort ??= path.sort as Shape;
      if (declared?.type) checkFields(lowering.checker, node, declared.type, 'each');
      const names = arraysOf(value, path, sort, 'These objects');
      parts.push(names.map((array) => ({ kind: 'array', name: array, loc: location(value) })));
      continue;
    }
    const node = strip(value);
    const path = recordPath(lowering, node, scope, executable);
    // Each field reads the index, which JavaScript evaluates once.
    const bound = path?.index && !lowering.parts.has(node);
    if (bound) lowering.parts.set(node, { name: path.name, records: { ...path, index: keep(path.index!) } });
    sort ??= objectFields(lowering, node, scope, executable);
    const unread: Expr[] = [];
    const fields = stored(lowering, node, { ...declared, sort }, scope, executable, unread);
    if (bound) lowering.parts.delete(node);
    const kept = new Map(
      [...fields, ...unread].toSorted((a, b) => byPlace(a.loc, b.loc)).map((expr) => [expr, keep(expr)]),
    );
    const sorts = fieldArrays('', sort).map((field) => field.sort);
    parts.push(
      fields.map((field, i) => ({ kind: 'elements', values: [kept.get(field)!], sort: sorts[i]!, loc: field.loc })),
    );
  }
  if (!sort) return fail(at, 'Declare the type of an empty array of objects, as in const kept: Item[] = []');
  const single = values.length === 1 && !ts.isSpreadElement(values[0]!);
  fieldArrays(name, sort).forEach((field, i) => {
    const arrays = parts.map((part) => part[i]!);
    const expr: Expr = single
      ? arrays[0]!
      : arrays.length
        ? { kind: 'join', arrays, sort: field.sort, loc }
        : { kind: 'elements', values: [], sort: field.sort, loc };
    scope.set(field.name, field.sort);
    made.push({ kind: 'const', name: field.name, expr, loc });
  });
  made.push(...checkRanges(name, declared, loc));
  return { name, sort, array: true };
}

/** The array that `xs.map((x) => ({ id: x.id }))` makes. The callback can also return an element. */
export function mapped(
  lowering: Lowering,
  call: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  name: string,
  scope: Scope,
  naming: Naming,
  made: Stmt[],
  declared?: Declared,
): RecordPath | undefined {
  const source = receiver(lowering, call.expression.expression, scope, executable, naming);
  const own = source && scope.get(source.name);
  if (!isArray(own)) return;
  type Make = NonNullable<Parameters<typeof iterate>[9]>;
  const each = (make: Make) => {
    const arms: Make = (given, inner, mode, place) => {
      const node = strip(given);
      if (!ts.isConditionalExpression(node)) return make(node, inner, mode, place);
      const test = lowering.condition(node.condition, inner, mode);
      const [yes, no] = [node.whenTrue, node.whenFalse].map((arm) => arms(arm, inner, mode, place));
      return {
        sort: yes!.sort,
        expr: { kind: 'conditional', test, yes: yes!.expr, else: no!.expr, loc: location(node) },
      };
    };
    return iterate(lowering, call, scope, executable, source!.name, own, 'map', undefined, source!.records, arms);
  };
  let sort = declared?.sort;
  // The first object that the callback returns shows the fields.
  if (!sort)
    each((node, inner, mode) => {
      sort ??= objectFields(lowering, node, inner, mode);
      return { sort: 'boolean', expr: { kind: 'literal', value: true, loc: location(node) } };
    });
  const loc = location(call);
  fieldArrays(name, sort!).forEach((field, i) => {
    const { expr } = each((node, inner, mode, place) => {
      const unread: Expr[] = [];
      const values = stored(lowering, node, { ...declared, sort: sort! }, inner, mode, unread, [place]);
      if (unread.length)
        fail(node, 'Return an object with only the fields that its declared type has, each of a type that can be read');
      return { sort: elementSort(field.sort), expr: values[i]! };
    });
    scope.set(field.name, field.sort);
    made.push({ kind: 'const', name: field.name, expr, loc });
  });
  made.push(...checkRanges(name, declared, loc));
  return { name, sort: sort!, array: true };
}

/** The object at a place in an array that `listed` has made, for each of its arrays. */
const cells = ({ name, sort }: RecordPath, count: number, loc: Location) =>
  fieldArrays(name, sort as Shape).map((field) => ({
    sort: field.sort,
    values: [...Array(count).keys()].map((k) => read(field.name, { kind: 'literal', value: k, loc }, loc)),
  }));

/** `const kept: Item[] = []` for an array that `kept.push(...)` changes later. */
export function growing(
  lowering: Lowering,
  first: RecordPath,
  count: number,
  name: string,
  node: ts.Node,
  scope: Scope,
) {
  const loc = location(node);
  const sort = first.sort as Shape;
  const values = cells(first, count, loc);
  const made = fieldArrays(name, sort).map((field, i): Stmt => {
    scope.set(field.name, field.sort);
    return { kind: 'const', name: field.name, expr: { kind: 'fresh', ...values[i]!, loc }, loc };
  });
  lowering.mutable.add(name);
  lowering.newArrays.add(name);
  return { path: { name, sort, array: true as const }, made };
}

/** `kept.push(x, { id: 1 })` for an array of objects. Undefined for any other call. */
export function pushObjects(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  naming: (before: Stmt[]) => Naming,
): Stmt[] | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'push' || !ts.isIdentifier(callee.expression))
    return;
  const path = recordPath(lowering, callee.expression, scope, executable);
  if (!path?.array) return;
  if (!lowering.mutable.has(path.name) || call.questionDotToken || callee.questionDotToken)
    return fail(call, aliasing('push'));
  for (const value of call.arguments)
    if (ts.isSpreadElement(value)) fail(value, 'Spread arguments to push are unsupported');
  const { valueDeclaration: d } = lowering.checker.getSymbolAtLocation(callee.expression)!;
  const made: Stmt[] = [];
  if (!call.arguments.length) return made;
  const loc = location(call);
  const sort = path.sort as Shape;
  const declared = declaredObjects(lowering, d as ts.VariableDeclaration) ?? { sort };
  const added = '#pushed' + lowering.freshCallbackBinding();
  const given = listed(lowering, call.arguments, call, added, scope, naming(made), made, declared);
  const values = cells(given, call.arguments.length, loc);
  const pushed = fieldArrays(path.name, sort).map(({ name }, i): Stmt => ({
    kind: 'assign',
    name,
    expr: { kind: 'push', name, values: values[i]!.values, loc },
    loc,
  }));
  return [...made, ...pushed];
}

/**
 * `best = ys[i]` for a let that has an array of its own with the object, or with none for undefined. `path` is that
 * array and `from` the new object.
 */
export function moveTo(
  lowering: Lowering,
  path: RecordPath,
  from: RecordPath | undefined,
  node: ts.Node,
  scope: Scope,
): Stmt[] {
  const loc = location(node);
  const sort = path.sort as Shape;
  const assign = (values: (i: number) => Expr[]) =>
    fieldArrays(path.name, sort).map((field, i): Stmt => ({
      kind: 'assign',
      name: field.name,
      expr: { kind: 'fresh', values: values(i), sort: field.sort, loc },
      loc,
    }));
  if (!from) return assign(() => []);
  const at: Expr = { kind: 'var', name: '#at' + lowering.freshCallbackBinding(), loc };
  scope.set(at.name, 'number');
  const names = arraysOf(node, { ...from, name: from.name.slice(0, -2) }, sort, 'The objects');
  return [
    { kind: 'const', name: at.name, expr: from.index!, loc },
    {
      kind: 'if',
      loc,
      test: inside({ ...from, index: at }, loc),
      yes: assign((i) => [read(names[i]!, at, loc)]),
      else: assign(() => []),
    },
  ];
}

/** The positions of the objects in `xs.toSorted((a, b) => a.price - b.price)`, in the order of the new array. */
export function sortedPositions(
  lowering: Lowering,
  call: ts.CallExpression & { expression: ts.PropertyAccessExpression },
  { name, sort }: RecordPath,
  scope: Scope,
): Expr {
  const refuse = () =>
    fail(call, 'Expected toSorted((a, b) => a.x - b.x) or toSorted((a, b) => b.x - a.x), where x is a number field');
  const arrow = callbackArgument(lowering, call.arguments[0], scope);
  if (!arrow || !ts.isArrowFunction(arrow) || arrow.parameters.length !== 2) return refuse();
  const body = strip(arrow.body as ts.Expression);
  if (!ts.isBinaryExpression(body) || body.operatorToken.kind !== ts.SyntaxKind.MinusToken) return refuse();
  const loc = location(call);
  const inner = new Map(scope);
  // No name in the source starts with a digit, so these say which of the two objects a side reads.
  arrow.parameters.forEach((param, i) => {
    checkRecordType(lowering, param, call.expression.expression);
    const index: Expr = { kind: 'literal', value: 0, loc };
    bindPath(lowering, parameterName(param), { name: `${i}[]`, sort, index }, inner);
  });
  const [left, right] = [body.left, body.right].map((side) => recordPath(lowering, side, inner, executable));
  const field = left?.name.slice(1);
  const same = right?.name === (left?.name[0] === '0' ? '1' : '0') + field;
  if (!left || !right || !same || !/^[01]\[/.test(left.name) || left.when) return refuse();
  if (left.sort !== 'number' && left.sort !== 'float64' && left.sort !== 'float32') return refuse();
  return { kind: 'sorted', name: name + field, descending: left.name[0] === '1', loc };
}
