import { builtIn } from './extensions.js';
import ts from 'typescript';
import { nilOf, allKinds, annotatedCollection, collectionSort, knownSort } from './declared-sorts.js';
import type { CollectionSort, Expr, Scalar, Shape, Sort, Stmt } from '@verifyscript/ir';
import {
  elementSort,
  presenceOf,
  arrayOf,
  collectionParts,
  isArray,
  isCollection,
  isNullable,
  nullable,
  numericRefinement,
  sortParts,
  resultArrays,
  leaves,
} from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { search } from './value-search.js';
import { firstField, inside, mapUses, read } from './lower-records.js';
import {
  isUndefined,
  narrowTo,
  plainName,
  convert,
  executable,
  nothing,
  once,
  type Lowering,
  type Mode,
} from './lowering.js';
import { numeric, type Typed } from './scalar.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';
import { commentType } from './syntax.js';
import { presentType } from './records.js';
import { namesOf } from './scopes.js';
import { valueSymbol } from './module-scope.js';

/** Reserve an empty collection plus a presence bit when the only assignment
 * starts an if block. All mutations must be in that block after the assignment. */
export function optionalCollection(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  id: ts.Identifier,
  scope: Scope,
): Stmt[] | undefined {
  const { checker, declaration } = lowering;
  if (
    !d.type ||
    !(d.parent.flags & ts.NodeFlags.Let) ||
    !lowering.fn.collectionResult ||
    !lowering.fn.missing ||
    d.parent.parent.parent !== declaration.body ||
    !lowering.nullable
  )
    return;
  const nil = nilOf(checker.getTypeFromTypeNode(d.type));
  const type = presentType(d.type, checker);
  if (!nil.undefined || nil.null || !type || !annotatedCollection(type, checker, lowering.policy, true)) return;
  const symbol = checker.getSymbolAtLocation(id)!;
  const [made, ...other] = lowering.assigned(symbol);
  if (!made || other.length || !ts.isNewExpression(made)) return;
  const store = made.parent;
  if (
    !ts.isBinaryExpression(store) ||
    store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isExpressionStatement(store.parent)
  )
    return;
  const block = store.parent.parent;
  if (
    !ts.isBlock(block) ||
    block.statements[0] !== store.parent ||
    !ts.isIfStatement(block.parent) ||
    block.parent.thenStatement !== block ||
    block.parent.parent !== declaration.body
  )
    return;
  for (const use of namesOf(d.getSourceFile()).get(id.text) ?? []) {
    if (use === id || use === store.left || valueSymbol(use, checker) !== symbol) continue;
    const access = use.parent;
    if (ts.isReturnStatement(access) && access.parent === declaration.body) continue;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== use ||
      !['add', 'set', 'clear', 'delete'].includes(access.name.text) ||
      !ts.isCallExpression(access.parent) ||
      access.parent.expression !== access ||
      !ts.isExpressionStatement(access.parent.parent) ||
      access.parent.parent.parent !== block
    )
      return;
  }
  const name = lowering.introduce(id, scope, true);
  const collection = newCollection(lowering, d, name, scope, made);
  if (!collection) fail(made, 'Expected a new Map or Set');
  const sort = 'boolean|undefined';
  lowering.admit(name, sort, scope);
  const loc = location(d);
  lowering.deferredCollections.set(store, {
    kind: 'assign',
    name: presenceOf(name),
    expr: convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, sort, store),
    loc: location(store),
  });
  return [...collection, { kind: 'let', name: presenceOf(name), expr: convert(nothing(undefined, loc), sort, d), loc }];
}

function storedArgument(
  lowering: Lowering,
  scope: Scope,
  name: string,
  at: ts.Expression,
  sort: Sort,
  i: number,
): Expr {
  let value = lowering.expected(at, scope, executable, sort);
  const loc = location(at);
  for (const refinement of new Set(lowering.collectionRanges.get(name)?.map((parts) => parts[i]))) {
    if (!refinement) continue;
    const slot = lowering.freshCallbackBinding();
    const expr = numericRefinement(refinement, slot, loc, false, sort);
    if (expr)
      value = {
        kind: 'binding',
        name: slot,
        value,
        check: { expr, refinement },
        body: { kind: 'var', name: slot, loc },
        loc,
      };
  }
  return value;
}

function inferredSet(checker: ts.TypeChecker, init: ts.NewExpression, policy: Lowering['policy']) {
  const [type] = checker.getTypeArguments(checker.getTypeAtLocation(init) as ts.TypeReference);
  const sort = type && knownSort(type);
  if (sort !== 'bigint' && sort !== 'boolean' && sort !== 'string' && sort !== 'float64') return;
  const key = sort === 'float64' ? policy.defaultSort : sort;
  return { sort: `Set<${key}>` as CollectionSort, ranges: [] };
}

// A private local collection. A literal initializer adds its elements in source order.
export function newCollection(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  scope: Scope,
  init = d.initializer!,
): Stmt[] | undefined {
  const { checker, policy, collections } = lowering;
  if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return;
  const constructor = init.expression.text;
  const global = builtIn(checker.getSymbolAtLocation(init.expression)?.declarations?.[0]);
  if ((constructor !== 'Map' && constructor !== 'Set') || !global) return;
  const declaredType = annotatedCollection(
    d.initializer ? (d.type ?? commentType(d)) : presentType(d.type, checker),
    checker,
    policy,
    true,
  );
  const list = constructor === 'Set' && init.arguments?.length === 1 && init.arguments[0]!;
  const elements = list && ts.isArrayLiteralExpression(list) ? list.elements : undefined;
  const inferred = elements && !init.typeArguments && !declaredType && inferredSet(checker, init, policy);
  const collection =
    inferred ||
    (init.typeArguments || !declaredType
      ? collectionSort(init.expression, init.typeArguments, checker, policy, true)!
      : declaredType);
  if (declaredType && declaredType.sort !== collection.sort) fail(d, 'Mismatched Map or Set type arguments');
  if (elements?.some((item) => ts.isOmittedExpression(item) || ts.isSpreadElement(item)))
    fail(init, 'List each Set element explicitly, without holes or spreads');
  if (init.arguments?.length && !elements) fail(init, 'Create an empty Map or Set and add entries with set or add');
  lowering.collectionRanges.set(name, [
    collection.ranges,
    ...(declaredType && declaredType !== collection ? [declaredType.ranges] : []),
  ]);
  const kind = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
  const statements: Stmt[] = [
    { loc: location(d), kind, name, expr: { kind: 'collection', loc: location(init), sort: collection.sort } },
  ];
  const { key } = collectionParts(collection.sort);
  for (const item of elements ?? []) {
    const loc = location(item);
    const input = storedArgument(lowering, scope, name, item, key, 0);
    statements.push({ kind: 'assign', name, loc, expr: { kind: 'update', loc, name, method: 'add', key: input } });
  }
  scope.set(name, collection.sort);
  collections.add(name);
  return statements;
}

/** Whether the value of `other` can be of another type than the values of a Map. */
function otherKind(lowering: Lowering, value: Sort, other: ts.Expression) {
  const base = numeric(value) ? 'float64' : value;
  const kinds = allKinds(lowering.checker.getTypeAtLocation(other));
  return lowering.nullable && (!kinds || kinds.some((kind) => kind !== base));
}

export type Lookup = { kind: 'plain' } | { kind: 'assert' } | { kind: 'coalesce'; fallback: ts.Expression };

// Nullable entries need the ordinary ! or ?? lowering on the result of a plain read.
// A different fallback type also needs the ordinary coalescing conversion.
function lookup(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  intent: Lookup,
  sort: Sort,
  position: () => Typed,
  entry: (key: Expr) => { present: Expr; value: Expr },
): Typed | undefined {
  if (intent.kind !== 'plain' && isNullable(sort)) return;
  if (intent.kind === 'coalesce' && otherKind(lowering, sort, intent.fallback)) return;
  const loc = location(node);
  return once(lowering, position(), ({ expr }) => {
    const { present, value } = entry(expr);
    if (intent.kind === 'assert')
      return { sort, expr: checked(lowering.freshCallbackBinding(), value, present, 'Map key may be missing', loc) };
    const choose = (yes: Expr, no: Expr): Expr => ({ kind: 'conditional', test: present, yes, else: no, loc });
    if (intent.kind === 'coalesce')
      return { sort, expr: choose(value, lowering.expected(intent.fallback, scope, mode, sort)) };
    const parts = sortParts(sort);
    const missing = nullable(parts.base, { ...parts, undefined: true });
    return {
      sort: missing,
      expr: choose(convert({ sort, expr: value }, missing, node), convert(nothing(undefined, loc), missing, node)),
    };
  });
}

/** An ordered Map stores the key and value in parallel arrays at the same position. */
export function mapEntry(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  intent: Lookup = { kind: 'plain' },
): Typed | undefined {
  const callee = ts.isCallExpression(node) ? node.expression : node;
  const map = ts.isPropertyAccessExpression(callee) && lowering.mapOf(callee.expression);
  if (!map || !ts.isCallExpression(node) || callee.name.text !== 'get') return;
  if (lowering.skips(node) || lowering.skips(callee)) fail(node, `Expected ${map.name}.get(key)`);
  // `recordPath` gives the way to an object.
  if (typeof (map.sort as Shape)[1]!.sort !== 'string') return;
  const loc = location(node);
  const [key, value] = leaves(map.name + '[]', map.sort as Shape);
  return lookup(
    lowering,
    node,
    scope,
    mode,
    intent,
    value!.sort as Sort,
    () => search(lowering, node, scope, mode, key!.name, arrayOf(key!.sort as Scalar), 'position', true),
    (index) => ({
      present: inside({ name: map.name + '[]', sort: map.sort, index }, loc),
      value: read(value!.name, index, loc),
    }),
  );
}

/** A fresh iterator over an ordered Set starts at position zero. */
export function firstSetValue(lowering: Lowering, node: ts.Expression, scope: Scope): Typed | undefined {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'value' || ts.isOptionalChain(node)) return;
  const receiver = (call: ts.Expression, method: string) =>
    ts.isCallExpression(call) &&
    !call.arguments.length &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === method
      ? call.expression.expression
      : undefined;
  const next = receiver(node.expression, 'next');
  const set = next && receiver(next, 'values');
  if (!set || !ts.isIdentifier(set) || !lowering.isSet(set)) return;
  const name = lowering.irName(set);
  const array = scope.get(name);
  if (!isArray(array)) return;
  const loc = location(node);
  const index: Expr = { kind: 'literal', value: 0, loc };
  const first: Typed = { sort: elementSort(array), expr: { kind: 'index', name, index, loc } };
  const { base, ...nil } = sortParts(first.sort);
  const sort = nullable(base, { ...nil, undefined: true });
  return {
    sort,
    expr: {
      kind: 'conditional',
      test: { kind: 'binary', op: '<', left: index, right: { kind: 'length', name, loc }, loc },
      yes: convert(first, sort, node),
      else: convert(nothing(undefined, loc), sort, node),
      loc,
    },
  };
}

/** `m.size` or `m.has(k)` of a Map parameter. Any other use of its name has a message. */
export function mapRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (lowering.mapOf(node)) return fail(node, mapUses);
  const callee = ts.isCallExpression(node) ? node.expression : node;
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
  const map = lowering.mapOf(callee.expression);
  if (!map) return;
  const { name, sort } = firstField(map);
  const skips = lowering.skips(callee) || (ts.isCallExpression(node) && lowering.skips(node));
  const used = ts.isPropertyAccessExpression(callee) && !skips && callee.name.text;
  if (used === 'size' && callee === node)
    return { sort: 'number', expr: { kind: 'length', name, loc: location(node) } };
  if (used === 'get' && ts.isCallExpression(node) && typeof (map.sort as Shape)[1]!.sort !== 'string') return;
  if (used === 'has' && ts.isCallExpression(node))
    return search(lowering, node, scope, mode, name, sort, 'includes', true);
  return fail(node, mapUses);
}

// `m.set(k, v)`, `s.add(k)`, `x.delete(k)` and `x.clear()` statements on a local Map or Set.
export function collectionUpdate(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const { collections } = lowering;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return;
  const name = lowering.irName(callee.expression);
  const sort = scope.get(name);
  if (!isCollection(sort)) return;
  const method = callee.name.text;
  const { key, value } = collectionParts(sort);
  const arity = { set: 2, add: 1, delete: 1, clear: 0 }[method];
  // Reports iteration and other unsupported methods with a specific message.
  if (arity === undefined) collectionRead(lowering, call, scope, executable);
  // TypeScript rejects mutation of a readonly parameter, so only locals remain.
  if (arity === undefined || !collections.has(name) || (method === 'set' && !value) || (method === 'add' && value))
    return;
  if (call.questionDotToken || callee.questionDotToken || call.arguments.length !== arity)
    fail(call, `Expected ${name}.${method}(${['key', 'value'].slice(0, arity).join(', ')})`);
  const [k, v] = call.arguments;
  // A delete only looks up its key. A set or add checks both annotations, even
  // on replacement, and evaluates each argument once in its original position.
  const argument = (at: ts.Expression, sort: Sort, i: number): Expr =>
    method === 'delete'
      ? lowering.expected(at, scope, executable, sort)
      : storedArgument(lowering, scope, name, at, sort, i);
  const loc = location(call);
  const expr: Expr = {
    kind: 'update',
    loc,
    name,
    method: method as 'set',
    ...(k && { key: argument(k, key, 0) }),
    ...(v && { value: argument(v, value!, 1) }),
  };
  return [{ loc, kind: 'assign', name, expr }];
}

// A keyed Map or Set read.
export function collectionRead(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  intent: Lookup = { kind: 'plain' },
): Typed | undefined {
  const callee = ts.isCallExpression(node) ? node.expression : node;
  const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
  const sort = ts.isIdentifier(receiver) ? scope.get(lowering.nameOf(receiver)) : undefined;
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(callee) || !isCollection(sort)) return;
  const name = lowering.irName(receiver as ts.Identifier);
  const method = callee.name.text;
  const { key: keySort, value } = collectionParts(sort);
  const loc = location(node);
  if (method !== 'has' && (method !== 'get' || !value))
    fail(
      node,
      ['forEach', 'keys', 'values', 'entries'].includes(method)
        ? value
          ? 'Visit a local Map with for (const [key, value] of map), map.keys() or map.values(), or copy its keys with [...map.keys()]'
          : 'Visit a local Set with for (const x of set), or copy its values with [...set]'
        : ['set', 'add', 'delete', 'clear'].includes(method)
          ? `Call ${method} only as a statement`
          : 'Unsupported Map or Set method ' + method,
    );
  if (node.questionDotToken || callee.questionDotToken || node.arguments.length !== 1)
    fail(node, `Expected ${name}.${method}(key)`);
  const argument = () => ({ sort: keySort, expr: lowering.expected(node.arguments[0]!, scope, mode, keySort) });
  const has = (key: Expr): Expr => ({ kind: 'has', loc, name, key });
  if (method === 'has') return { sort: 'boolean', expr: has(argument().expr) };
  if (intent.kind === 'plain' && !lowering.nullable)
    fail(
      node,
      `${name}.get(key) can be undefined. Write ${name}.get(key)! where ${name}.has(key) holds, or ${name}.get(key) ?? fallback`,
    );
  return lookup(lowering, node, scope, mode, intent, value!, argument, (key) => ({
    present: has(key),
    value: { kind: 'get', loc, name, key },
  }));
}

/** Take a snapshot at return, using the same key and value arrays as a collection parameter. */
export function returnedCollection(lowering: Lowering, value: ts.Expression, scope: Scope): Stmt[] {
  const { fn, checker, policy } = lowering;
  const node = plainName(value);
  const loc = location(value);
  const parts = resultArrays(fn);
  const map = fn.collectionResult === 'Map';
  const none = node.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, node, scope);
  const before: Stmt[] = [];
  let name = '';
  let local = false;
  let presence: Typed = { sort: 'boolean', expr: { kind: 'literal', loc, value: true } };
  if (none) {
    if (!fn.missing) fail(value, 'Expected a Map or Set');
    presence = nothing(node.kind === ts.SyntaxKind.NullKeyword ? null : undefined, loc);
  } else if (ts.isNewExpression(node)) {
    if (
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== fn.collectionResult ||
      !builtIn(checker.getSymbolAtLocation(node.expression)?.declarations?.[0])
    )
      fail(node, 'Return a new Map or Set of the declared type');
    if (node.arguments?.length) fail(node, 'Create an empty Map or Set and add entries with set or add');
    const type = node.typeArguments && collectionSort(node.expression, node.typeArguments, checker, policy);
    if (type) {
      const { key, value: entry } = collectionParts(type.sort);
      if (key !== elementSort(parts[0]!.sort) || (map && entry !== elementSort(parts[1]!.sort)))
        fail(node, 'Mismatched Map or Set type arguments');
    }
  } else {
    if (!ts.isIdentifier(node)) fail(node, 'Return a new Map or Set, a local collection or a parameter by name');
    name = lowering.nameOf(node);
    const sort = scope.get(name);
    local = isCollection(sort);
    const path = lowering.mapNamed(node);
    const given = isCollection(sort)
      ? collectionParts(sort)
      : path
        ? { key: (path.sort as Shape)[0]!.sort, value: (path.sort as Shape)[1]!.sort }
        : lowering.isSet(node) && sort && sort === fn.arrayResult
          ? { key: elementSort(sort), value: undefined }
          : undefined;
    if (
      !given ||
      !!given.value !== map ||
      given.key !== elementSort(parts[0]!.sort) ||
      (map && given.value !== elementSort(parts[1]!.sort))
    )
      fail(node, 'Return a Map or Set with matching key and value types');
    const missing = lowering.missing(node);
    if (missing) presence = lowering.presence(missing, loc);
  }
  const arrays = parts.map(({ name: suffix, sort }, i): Expr =>
    !name
      ? { kind: 'elements', values: [], sort, loc }
      : local
        ? { kind: 'array', name, of: i === 0 ? 'key' : i === 1 ? 'value' : 'identity', loc }
        : { kind: 'array', name: name + suffix, loc },
  );
  const fields = fn.missing ? [narrowTo(presence, fn.missing, 'The collection can be null or undefined').expr] : [];
  if (!fn.missing && presence.sort !== 'boolean')
    before.push({
      kind: 'const',
      name: lowering.freshCallbackBinding(),
      loc,
      expr: narrowTo(presence, 'boolean', 'The collection can be null or undefined').expr,
    });
  if (!map) return [...before, { kind: 'return', loc, expr: arrays[0]!, fields }];
  const expr: Expr = !name
    ? { kind: 'literal', value: 0, loc }
    : local
      ? { kind: 'size', name, loc }
      : { kind: 'length', name: name + parts[0]!.name, loc };
  return [...before, { kind: 'return', loc, expr, fields: [...arrays, ...fields] }];
}
