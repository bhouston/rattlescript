import { builtIn } from './extensions.js';
import ts from 'typescript';
import { allKinds, annotatedCollection, collectionSort } from './declared-sorts.js';
import { arrayOf, collectionParts, isCollection, isNullable, nullable, sortParts } from './ir.js';
import type { Expr, Scalar, Shape, Sort, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { search } from './lower-arrays.js';
import { firstField, inside, mapUses, read } from './lower-records.js';
import { convert, executable, nothing, once, type Lowering, type Mode } from './lowering.js';
import { leaves } from './records.js';
import { numeric, type Typed } from './scalar.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';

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
  const declaredType = annotatedCollection(d.type ?? ts.getJSDocType(d), checker, policy);
  const collection =
    init.typeArguments || !declaredType
      ? collectionSort(init.expression, init.typeArguments, checker, policy)!
      : declaredType;
  if (declaredType && declaredType.sort !== collection.sort) fail(d, 'Mismatched Map or Set type arguments');
  if (init.arguments?.length) fail(init, 'Create an empty Map or Set and add entries with set or add');
  scope.set(name, collection.sort);
  collections.add(name);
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
  const map = lowering.mapOf(callee.expression);
  if (!map) return;
  const { name, sort } = firstField(map);
  const skips = lowering.skips(callee) || (ts.isCallExpression(node) && lowering.skips(node));
  const used = ts.isPropertyAccessExpression(callee) && !skips && callee.name.text;
  if (used === 'size' && callee === node)
    return { sort: 'number', expr: { kind: 'length', name, loc: location(node) } };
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
  const loc = location(call);
  const expr: Expr = {
    kind: 'update',
    loc,
    name,
    method: method as 'set',
    ...(k && { key: lowering.expected(k, scope, executable, key) }),
    ...(v && { value: lowering.expected(v, scope, executable, value!) }),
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
