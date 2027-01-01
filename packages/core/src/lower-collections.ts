import { builtIn } from './extensions.js';
import ts from 'typescript';
import { allKinds, annotatedCollection, collectionSort } from './declared-sorts.js';
import type { Expr, Scalar, Shape, Sort, Stmt } from '@verifyscript/ir';
import {
  elementSort,
  arrayOf,
  collectionParts,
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
import { namesOf } from './scopes.js';
import { valueSymbol } from './module-scope.js';

/** The value is never observed. Only erase a store when its discarded object
 * literal cannot evaluate a call, an access, a spread or a computed key. */
function onlyMembership(d: ts.ParameterDeclaration | ts.VariableDeclaration, checker: ts.TypeChecker, stores = false) {
  if (!ts.isIdentifier(d.name)) return;
  const binding = checker.getSymbolAtLocation(d.name);
  if (!binding) return;
  for (const id of namesOf(d.getSourceFile()).get(d.name.text) ?? []) {
    if (id === d.name || valueSymbol(id, checker) !== binding) continue;
    const member = id.parent;
    if (
      !ts.isPropertyAccessExpression(member) ||
      member.expression !== id ||
      !ts.isCallExpression(member.parent) ||
      member.parent.expression !== member
    )
      return;
    if (member.name.text === 'has') continue;
    if (!stores || member.name.text !== 'set' || !ts.isExpressionStatement(member.parent.parent)) return;
    const value = member.parent.arguments[1];
    if (
      !value ||
      !ts.isObjectLiteralExpression(value) ||
      !value.properties.every(
        (p) =>
          ts.isPropertyAssignment(p) &&
          ts.isIdentifier(p.name) &&
          p.name.text !== '__proto__' &&
          (ts.isNumericLiteral(p.initializer) ||
            ts.isStringLiteral(p.initializer) ||
            p.initializer.kind === ts.SyntaxKind.TrueKeyword ||
            p.initializer.kind === ts.SyntaxKind.FalseKeyword),
      )
    )
      return;
  }
  return binding;
}

/** An opaque entry for a union of objects that no lookup reads. */
export function membershipMap(
  param: ts.ParameterDeclaration,
  type: ts.TypeNode,
  checker: ts.TypeChecker,
): Shape | undefined {
  if (
    !ts.isTypeReferenceNode(type) ||
    type.typeName.getText() !== 'ReadonlyMap' ||
    !builtIn(checker.getSymbolAtLocation(type.typeName)?.declarations?.[0]) ||
    type.typeArguments?.length !== 2 ||
    type.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword
  )
    return;
  const value = checker.getTypeFromTypeNode(type.typeArguments[1]!);
  if (!value.isUnion() || !value.types.every((t) => t.flags & ts.TypeFlags.Object) || !onlyMembership(param, checker))
    return;
  return [
    { name: 'key', sort: 'string' },
    { name: 'value', sort: '<#unionEntry>' },
  ];
}

/** Membership in a fresh index needs the projected keys, even when some of them repeat. */
function recordIndex(lowering: Lowering, d: ts.VariableDeclaration, init: ts.NewExpression) {
  const { checker } = lowering;
  if (
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !ts.isIdentifier(d.name) ||
    (init.typeArguments &&
      (init.typeArguments.length !== 2 ||
        init.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword ||
        !(checker.getTypeFromTypeNode(init.typeArguments[1]!).flags & ts.TypeFlags.Object))) ||
    init.arguments?.length !== 1
  )
    return;
  const map = init.arguments[0]!;
  if (
    !ts.isCallExpression(map) ||
    map.questionDotToken ||
    map.typeArguments ||
    map.arguments.length !== 1 ||
    !ts.isPropertyAccessExpression(map.expression) ||
    map.expression.questionDotToken ||
    map.expression.name.text !== 'map' ||
    !builtIn(checker.getResolvedSignature(map)?.declaration)
  )
    return;
  const source = map.expression.expression;
  if (!ts.isIdentifier(source) || lowering.missing(source)) return;
  const symbol = checker.getSymbolAtLocation(source);
  if (!symbol?.valueDeclaration || !ts.isParameter(symbol.valueDeclaration)) return;
  const path = lowering.recordParams.get(symbol);
  if (!path?.array || path.when || typeof path.sort === 'string') return;
  const fn = map.arguments[0]!;
  if (
    !ts.isArrowFunction(fn) ||
    fn.modifiers ||
    fn.typeParameters ||
    fn.type ||
    fn.parameters.length !== 1 ||
    !ts.isArrayLiteralExpression(fn.body) ||
    fn.body.elements.length !== 2
  )
    return;
  const param = fn.parameters[0]!;
  if (!ts.isIdentifier(param.name) || param.type || param.dotDotDotToken || param.initializer) return;
  const key = fn.body.elements[0]!;
  const value = fn.body.elements[1]!;
  if (
    !ts.isPropertyAccessExpression(key) ||
    !ts.isIdentifier(key.expression) ||
    key.expression.text !== param.name.text ||
    !ts.isIdentifier(value) ||
    value.text !== param.name.text
  )
    return;
  const field = path.sort.find((f) => f.name === key.name.text);
  if (
    !field ||
    field.when ||
    field.optional ||
    field.indexed ||
    field.nil ||
    typeof field.sort !== 'string' ||
    !['string', 'boolean', 'number', 'float64', 'bigint'].includes(field.sort)
  )
    return;
  const binding = onlyMembership(d, checker);
  if (!binding) return;
  lowering.reads(path.name);
  lowering.recordIndexes.set(binding, firstField({ ...path, sort: [field] }));
  return [];
}

// `const m = new Map<K, V>()` or `new Set<K>()`: an empty local that only this function can see.
export function newCollection(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  scope: Scope,
): Stmt[] | undefined {
  const { checker, policy, collections } = lowering;
  const init = d.initializer!;
  if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return;
  const constructor = init.expression.text;
  const global = builtIn(checker.getSymbolAtLocation(init.expression)?.declarations?.[0]);
  if ((constructor !== 'Map' && constructor !== 'Set') || !global) return;
  const declaredType = annotatedCollection(d.type ?? commentType(d), checker, policy, true);
  if (constructor === 'Map' && !declaredType) {
    const index = recordIndex(lowering, d, init);
    if (index) return index;
    const [key, value] = init.typeArguments ?? [];
    if (
      !init.arguments?.length &&
      key?.kind === ts.SyntaxKind.StringKeyword &&
      value &&
      ts.isTypeLiteralNode(value) &&
      value.members.every(
        (m) =>
          ts.isPropertySignature(m) &&
          !!m.type &&
          [ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.BooleanKeyword, ts.SyntaxKind.StringKeyword].includes(
            m.type.kind,
          ),
      ) &&
      d.parent.flags & ts.NodeFlags.Const &&
      onlyMembership(d, checker, true)
    ) {
      const sort = 'Map<string,boolean>';
      scope.set(name, sort);
      collections.add(name);
      lowering.membershipStores.add(checker.getSymbolAtLocation(d.name)!);
      return [{ loc: location(d), kind: 'const', name, expr: { kind: 'collection', loc: location(init), sort } }];
    }
  }
  const collection =
    init.typeArguments || !declaredType
      ? collectionSort(init.expression, init.typeArguments, checker, policy, true)!
      : declaredType;
  if (declaredType && declaredType.sort !== collection.sort) fail(d, 'Mismatched Map or Set type arguments');
  if (init.arguments?.length) fail(init, 'Create an empty Map or Set and add entries with set or add');
  scope.set(name, collection.sort);
  collections.add(name);
  lowering.collectionRanges.set(name, [
    collection.ranges,
    ...(declaredType && declaredType !== collection ? [declaredType.ranges] : []),
  ]);
  const kind = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
  return [{ loc: location(d), kind, name, expr: { kind: 'collection', loc: location(init), sort: collection.sort } }];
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

/** `m.size` or `m.has(k)` of a Map parameter. Any other use of its name has a message. */
export function mapRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (lowering.mapOf(node)) return fail(node, mapUses);
  const callee = ts.isCallExpression(node) ? node.expression : node;
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'has' &&
    ts.isIdentifier(callee.expression)
  ) {
    const index = lowering.recordIndexes.get(lowering.checker.getSymbolAtLocation(callee.expression)!);
    if (index) return search(lowering, node, scope, mode, index.name, index.sort, 'includes');
  }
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
  const argument = (at: ts.Expression, sort: Sort, i: number): Expr => {
    let value = lowering.expected(at, scope, executable, sort);
    if (method === 'delete') return value;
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
  };
  const loc = location(call);
  const expr: Expr = {
    kind: 'update',
    loc,
    name,
    method: method as 'set',
    ...(k && { key: argument(k, key, 0) }),
    ...(v && {
      value: lowering.membershipStores.has(lowering.checker.getSymbolAtLocation(callee.expression)!)
        ? { kind: 'literal' as const, value: true, loc }
        : argument(v, value!, 1),
    }),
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
