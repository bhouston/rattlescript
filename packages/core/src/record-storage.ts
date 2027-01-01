import ts from 'typescript';
import { interfaceForm } from './class-fields.js';
import { anything, hasDate, nilOf } from './declared-sorts.js';
import {
  byPlace,
  elementSort,
  identities,
  isArray,
  isGeneric,
  nullable,
  sortParts,
  type Expr,
  type Location,
  type Nullable,
  type Shape,
  type Stmt,
  numericRefinement,
  fieldArrays,
  leaves,
} from '@verifyscript/ir';
import { comparison } from './comparators.js';
import { informs } from './evaluation-order.js';
import { strip } from './inner-functions.js';
import type { Scope } from './loop-inference.js';
import {
  aliasing,
  checkRecordType,
  countElements,
  entriesUnnamed,
  iterate,
  noteElements,
  receiver,
  type Naming,
} from './lower-arrays.js';
import {
  arraysFor,
  bindPath,
  checkFields,
  dataFields,
  pairValues,
  elementPath,
  inside,
  isElement,
  nullableArgument,
  read,
  recordArgument,
  recordPath,
  there,
} from './lower-records.js';
import {
  executable,
  isUndefined,
  parameterName,
  type Lowering,
  type Mode,
  type RecordPath,
  localLists,
} from './lowering.js';
import { elementFields, isObject, maybeElement, maybeOf, objectShape, presentType } from './records.js';
import { common, convert, numeric } from './scalar.js';
import { elementsShape, taggedShape, wherePresent, withUnions } from './tagged-unions.js';
import { fail, holesUnsupported, location } from './unsupported.js';
import { commentType } from './syntax.js';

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
  const annotation = d.type ?? commentType(d);
  if (!annotation || lowering.methods) return;
  const type = checker.getTypeFromTypeNode(annotation);
  const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (element && checker.isArrayType(type)) {
    const sort = elementsShape(annotation, checker, policy);
    return sort && { sort, type: element };
  }
  if (hasDate(type) || !isObject(checker.getNonNullableType(type), checker)) return;
  const nil = nilOf(type);
  const own = presentType(annotation, checker);
  // presentType selects one non-missing member. A tagged union needs every member.
  const shape =
    taggedShape(annotation, checker, policy, true) ?? objectShape(own, checker, policy, withUnions(checker, policy));
  if (!shape) return;
  const sort = elementFields(shape, annotation);
  return { sort: nil.null ? maybeElement(sort, nullable('boolean', nil) as Nullable) : sort, type };
}

/** Whether an expression gives an array in which each element is an object or an array with a fixed length. */
export function holdsObjects(lowering: Lowering, node: ts.Expression): boolean {
  const { checker, methods } = lowering;
  if (methods) return false;
  const whole = checker.getTypeAtLocation(node);
  // Behind `xs?.` there is an `xs`.
  const type = ts.isOptionalChain(node) && !lowering.chains(node) ? checker.getNonNullableType(whole) : whole;
  const element = checker.isArrayType(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  // TypeScript gives `unknown` without null the type `{}`.
  if (!element || anything(element)) return false;
  const present = checker.getNonNullableType(element);
  return isObject(present, checker) || checker.isTupleType(present);
}

/** Whether an array literal lists arrays of one length, as in `[[a, b], [c, d]]`. Each one is an array with a fixed length. */
export function listsRows(literal: ts.ArrayLiteralExpression): boolean {
  const lengths = literal.elements.map((value) => {
    const row = strip(value);
    const plain =
      ts.isArrayLiteralExpression(row) && !row.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e));
    return plain ? row.elements.length : 0;
  });
  return !!lengths[0] && lengths.every((length) => length === lengths[0]);
}

/** The fields of a new object without a declared type, or of an object that has a name. */
function inferred(lowering: Lowering, given: ts.Expression, scope: Scope, mode: Mode): Shape {
  const node = strip(given);
  const path = recordPath(lowering, node, scope, mode);
  if (path && !path.array && typeof path.sort !== 'string') return path.sort;
  if (!isLiteral(node))
    return fail(node, 'Expected an object of an array, an object parameter or a new object with named fields');
  // An inner array has no scalar column. recordArgument still evaluates
  // every element for its effects and guards, like any unprojected field.
  return literalFields(node)
    .filter(([, value]) => !ts.isObjectLiteralExpression(node) || !ts.isArrayLiteralExpression(strip(value)))
    .map(([name, value]) => {
      const inner = strip(value);
      const object = isObject(lowering.checker.getTypeAtLocation(inner), lowering.checker);
      if (object) return { name, sort: inferred(lowering, inner, scope, mode) };
      const { sort } = lowering.expression(value, scope, mode);
      const { base } = sortParts(sort);
      if (!base || sort === 'unknown' || sort === 'object' || isArray(sort) || isGeneric(base))
        return fail(value, `Declare the type of the new object or array, which says what ${name} is`);
      return { name, sort: sort === 'number' && lowering.numbers.floats.has(value) ? 'float64' : sort };
    });
}

/** Note the fields that are integers in the first of the new objects in an array, for `noteElements`. */
function countFields(lowering: Lowering, literal: ts.Expression, name: string, shape: Shape) {
  for (const field of fieldArrays(name, shape)) {
    let value: ts.Expression | undefined = literal;
    for (const key of field.name.slice(name.length + '[].'.length).split('.')) {
      const object: ts.Expression | undefined = value && strip(value);
      value = object && isLiteral(object) ? new Map(literalFields(object)).get(key) : undefined;
    }
    if (value) countElements(lowering, value, field.name, field.sort);
  }
}

/** The shape of an array for the object that a path leads to. No path to an element can also give a scalar. */
export const elementsLike = ({ sort, nil }: RecordPath): Shape =>
  nil ? maybeElement(sort as Shape, nil as Nullable) : (sort as Shape);

/** The same shape for elements that can be null or undefined, if the type of an array says so. */
function orMissing({ checker }: Lowering, sort: Shape, array: ts.Node): Shape {
  const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(array), ts.IndexKind.Number);
  const nil = element && nilOf(element);
  return !nil || !(nil.null || nil.undefined) || maybeOf(sort)
    ? sort
    : maybeElement(sort, nullable('boolean', nil) as Nullable);
}

const isMissing = (lowering: Lowering, node: ts.Expression, scope: Scope) =>
  node.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, node, scope);

export const objectFields = (lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode) =>
  elementFields(inferred(lowering, node, scope, mode), node);

type Literal = ts.ObjectLiteralExpression | ts.ArrayLiteralExpression;
const isLiteral = (node: ts.Expression): node is Literal =>
  ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node);
const literalFields = (node: Literal) => (ts.isArrayLiteralExpression(node) ? pairValues(node) : dataFields(node));

/** In [item, ...items] the element shape can contain lengths for arrays
 * that objectFields drops. Look up only the declaration, so that all
 * expressions are still evaluated in order by stored and receiver. */
function prefixedFields(
  lowering: Lowering,
  node: ts.Expression,
  values: readonly ts.Expression[],
  path?: RecordPath,
): Shape | undefined {
  if (!path || path.array || path.nil || typeof path.sort === 'string' || !path.sort.some((f) => f.array)) return;
  const { checker } = lowering;
  for (const spread of values) {
    if (!ts.isSpreadElement(spread) || !ts.isIdentifier(spread.expression)) continue;
    const symbol = checker.getSymbolAtLocation(spread.expression);
    const source = symbol && lowering.recordParams.get(symbol);
    if (
      !source?.array ||
      typeof source.sort === 'string' ||
      !source.sort.some((f) => typeof f.sort !== 'string' && f.sort[0]?.name === 'length')
    )
      continue;
    const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(spread.expression), ts.IndexKind.Number);
    if (element === checker.getTypeAtLocation(node)) return source.sort;
  }
}

/** The fields of the first new object in an array, where a number is a float64 if it is one in another new object. */
function widened(lowering: Lowering, shape: Shape, node: ts.Expression, scope: Scope): Shape {
  if (!isLiteral(node)) return shape;
  const values = new Map(literalFields(node));
  return shape.map((field) => {
    const value = values.get(field.name);
    if (!value) return field;
    if (typeof field.sort !== 'string') return { ...field, sort: widened(lowering, field.sort, strip(value), scope) };
    if (!numeric(field.sort)) return field;
    const { sort } = lowering.expression(value, scope, executable);
    return numeric(sort) ? { ...field, sort: common(field.sort, sort, value, fail) } : field;
  });
}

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
  const kind = type && lowering.checker.getNonNullableType(type);
  if (
    kind?.isClass() &&
    ts.isObjectLiteralExpression(node) &&
    !interfaceForm(kind.symbol.valueDeclaration, lowering.checker)
  )
    fail(
      node,
      `${kind.symbol.name} is a class, and an object literal is no instance of it. Give the value an object type`,
    );
  const path = recordPath(lowering, node, scope, mode);
  const loc = location(node);
  const maybe = maybeOf(sort);
  const values = maybe
    ? nullableArgument(lowering, node, { name: '', ...maybe }, scope, mode, unread, loc)
    : recordArgument(lowering, node, sort, scope, mode, undefined, unread);
  if (type) checkFields(lowering.checker, node, type);
  const fresh: Expr = { kind: 'apply', name: '#object', sort: 'bigint', args: place, fresh: true, loc };
  if (!path || !isElement(path)) return [...values, fresh];
  const id = read(identities(path.name.slice(0, -2)), path.index, loc);
  // An element that is missing has no identity.
  return [...values, maybe ? { kind: 'conditional', test: there(lowering, path, loc), yes: id, else: fresh, loc } : id];
}

/** What a call passes for an array of objects if the argument is a new array with only new objects and names of others. */
export function literalRows(
  lowering: Lowering,
  node: ts.ArrayLiteralExpression,
  sort: Shape,
  scope: Scope,
  mode: Mode,
  unread: Expr[],
): Expr[] {
  const before = unread.length;
  const rows = node.elements.map((element) => {
    if (ts.isOmittedExpression(element)) return fail(element, holesUnsupported);
    if (ts.isSpreadElement(element))
      return fail(element, 'Give an array with a spread a name before the call, as in const kept = [...xs, x]');
    return stored(lowering, strip(element), { sort }, scope, mode, unread);
  });
  // Each field is an argument, so the values of a second object would run after only some of those of the first.
  if (rows.length > 1 && [...rows.flat(), ...unread.slice(before)].some(informs))
    fail(node, 'Store the result of each call, and each new string, in a const before it goes into this array');
  return fieldArrays('', sort).map((field, i): Expr => {
    const values = rows.map((row) => row[i]!);
    return { kind: 'elements', values, sort: field.sort, loc: values[0]?.loc ?? location(node) };
  });
}

/** The arrays of a path in the order of `fieldArrays` for another shape. An integer of one object fits a field with any number. */
export const arraysOf = (lowering: Lowering, node: ts.Expression, path: RecordPath, wanted: Shape, what: string) =>
  arraysFor(lowering, node, path, wanted, (field, sort) => {
    const own = fieldArrays(path.name, path.sort as Shape).find(({ name }) => name === `${path.name}[].${field}`);
    if (!path.array && own?.sort === 'number[]' && sort === 'float64[]') {
      const loc = location(node);
      const element = lowering.freshCallbackBinding();
      const body = convert({ sort: 'number', expr: { kind: 'var', name: element, loc } }, 'float64', node, fail);
      return { kind: 'iterate', method: 'map', name: own.name, element, body, sort, loc };
    }
    return fail(
      node,
      `${what} need a field ${field} of type ${elementSort(sort)}. Declare it with the same type in both places`,
    );
  });

/** The same shape where each integer can be any number. */
export const anyNumbers = (shape: Shape): Shape =>
  shape.map((field) =>
    typeof field.sort !== 'string'
      ? { ...field, sort: anyNumbers(field.sort) }
      : field.sort === 'number' && !field.refinement
        ? { ...field, sort: 'float64' }
        : field,
  );

/** Whether an object has another number where the shape has an integer. */
export function needsAnyNumber(lowering: Lowering, given: ts.Expression, shape: Shape, scope: Scope): boolean {
  const node = strip(given);
  if (!ts.isObjectLiteralExpression(node)) {
    const path = recordPath(lowering, node, scope, executable);
    if (!path || path.array || typeof path.sort === 'string') return false;
    const other = (own: Shape, wanted: Shape): boolean =>
      wanted.some(({ name, sort }) => {
        const found = own.find((field) => field.name === name)?.sort;
        if (typeof sort === 'string' || typeof found === 'string') return sort === 'number' && found === 'float64';
        return !!found && other(found, sort);
      });
    return other(path.sort, shape);
  }
  return node.properties.some((p) => {
    const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
    const sort = shape.find(({ name }) => name === p.name?.getText())?.sort;
    if (!value || !sort) return false;
    if (typeof sort !== 'string') return needsAnyNumber(lowering, value, sort, scope);
    return sort === 'number' && lowering.expression(value, scope, executable).sort === 'float64';
  });
}

/** What the declared types of the fields say about each object in an array. */
export const ranges = (name: string, shape: Shape, loc: Location) =>
  leaves(name + '[]', shape).flatMap(({ name: field, sort, refinement, when }, _, fields) => {
    const all = refinement && numericRefinement(refinement, field, loc, true, sort);
    return all ? [{ expr: wherePresent(when, all, fields), refinement }] : [];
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
  onto = name,
): RecordPath {
  const loc = location(at);
  let sort = declared?.sort;
  const keep = (expr: Expr): Expr => {
    const own = '#kept' + lowering.freshCallbackBinding();
    made.push({ kind: 'const', name: own, expr, loc: expr.loc });
    return { kind: 'var', name: own, loc: expr.loc };
  };
  const parts: Expr[][] = [];
  // The arrays that decide whether a field holds integers: this one, or those before a new object.
  const arrays = [onto];
  for (const value of values) {
    if (ts.isOmittedExpression(value)) fail(value, holesUnsupported);
    if (ts.isSpreadElement(value)) {
      const node = strip(value.expression);
      if (lowering.mapOf(node) || localLists(lowering, node, scope)?.lists[1]) fail(value, entriesUnnamed);
      const path = receiver(lowering, node, scope, executable, naming)?.records;
      if (!path)
        return fail(value, 'Expected to spread an array of objects by name, or a literal, map, filter, slice or call');
      sort ??= orMissing(lowering, path.sort as Shape, at);
      arrays.push(path.name);
      if (declared?.type) checkFields(lowering.checker, node, declared.type, 'each');
      parts.push(arraysOf(lowering, value, path, sort, 'These objects'));
      continue;
    }
    const node = strip(value);
    const path = recordPath(lowering, node, scope, executable);
    // Each field reads the index, which JavaScript evaluates once.
    const bound = path?.index && !lowering.parts.has(node);
    if (bound) lowering.parts.set(node, { name: path.name, records: { ...path, index: keep(path.index!) } });
    if (!sort) {
      const others = isLiteral(node) ? values.slice(values.indexOf(value) + 1).map(strip) : [];
      const first = prefixedFields(lowering, node, values, path) ?? objectFields(lowering, node, scope, executable);
      const fields = others.reduce((all, one) => widened(lowering, all, one, scope), first);
      sort = orMissing(lowering, fields, at);
      if (ts.isArrayLiteralExpression(at) && ts.isVariableDeclaration(at.parent) && ts.isIdentifier(at.parent.name))
        countFields(lowering, node, name, sort);
    }
    const unread: Expr[] = [];
    const fields = stored(lowering, node, { ...declared, sort }, scope, executable, unread);
    if (bound) lowering.parts.delete(node);
    const kept = new Map(
      [...fields, ...unread].toSorted((a, b) => byPlace(a.loc, b.loc)).map((expr) => [expr, keep(expr)]),
    );
    for (const own of arrays)
      fieldArrays(own, sort).forEach((field, i) => noteElements(lowering, field.name, [fields[i]!]));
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
      if (!isMissing(lowering, node, inner))
        sort ??= orMissing(lowering, objectFields(lowering, node, inner, mode), call);
      return { sort: 'boolean', expr: { kind: 'literal', value: true, loc: location(node) } };
    });
  if (!sort) fail(call, 'Declare the type of the new array, which says what its objects are');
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
  const { names } = lowering.numbers;
  const before = fieldArrays(first.name, sort);
  const made = fieldArrays(name, sort).map((field, i): Stmt => {
    scope.set(field.name, field.sort);
    for (const [d, id] of names) if (id === before[i]!.name) names.set(d, field.name);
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
  const given = listed(lowering, call.arguments, call, added, scope, naming(made), made, declared, path.name);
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
  node: ts.Expression,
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
  const source: RecordPath = { name: from.name.slice(0, -2), sort: elementsLike(from), array: true };
  const made: Stmt[] = [{ kind: 'const', name: at.name, expr: from.index!, loc }];
  const names = arraysOf(lowering, node, source, sort, 'The objects').map((expr) => {
    if (expr.kind === 'array') return expr.name;
    const name = '#kept' + lowering.freshCallbackBinding();
    made.push({ kind: 'const', name, expr, loc });
    return name;
  });
  return [
    ...made,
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
  const message = 'Expected toSorted((a, b) => a.x - b.x) or toSorted((a, b) => b.x - a.x), where x is a number field';
  const loc = location(call);
  const inner = new Map(scope);
  const { field, descending, unordered } = comparison(
    lowering,
    call,
    scope,
    message,
    // No name in the source starts with a digit, so these say which of the two objects a side reads.
    (param, i) => {
      checkRecordType(lowering, param, call.expression.expression);
      const index: Expr = { kind: 'literal', value: 0, loc };
      bindPath(lowering, parameterName(param), elementPath({ name: String(i), sort }, index), inner);
    },
    (side) => {
      let root = side;
      while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) root = strip(root.expression);
      const path = ts.isIdentifier(root) ? recordPath(lowering, side, inner, executable) : undefined;
      if (!path || !/^[01]\[/.test(path.name) || path.when) return;
      if (path.sort !== 'number' && path.sort !== 'float64' && path.sort !== 'float32') return;
      return { second: path.name[0] === '1', field: path.name.slice(1) };
    },
    (side) => {
      if (!ts.isPropertyAccessExpression(side) || !ts.isIdentifier(side.expression) || side.questionDotToken)
        return false;
      const path = recordPath(lowering, side, inner, executable);
      return !!path && /^[01]\[/.test(path.name) && !path.when && path.sort === 'string';
    },
  );
  return { kind: 'sorted', name: name + field, descending, unordered, loc };
}
