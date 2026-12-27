import { builtIn } from './extensions.js';
import ts from 'typescript';
import { allKinds, annotatedCollection, collectionSort } from './declared-sorts.js';
import { collectionParts, isCollection, isNullable, nullable, sortParts } from './ir.js';
import type { Expr, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { executable, type Lowering, type Mode } from './lowering.js';
import { numeric, type Typed } from './scalar.js';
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

// A Map or Set read: `m.has(k)`, `m.get(k)`, `m.get(k)!` or `m.get(k) ?? fallback`. The last two pass null or the
// fallback, and return undefined for a Map whose values can be null or undefined, or for a fallback of another
// type. Such a read is one of `m.get(k)`.
export function collectionRead(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  fallback?: ts.Expression,
): Typed | undefined {
  const callee = ts.isCallExpression(node) ? node.expression : node;
  const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
  const sort = ts.isIdentifier(receiver) ? scope.get(lowering.irName(receiver)) : undefined;
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(callee) || !isCollection(sort)) return;
  const name = lowering.irName(receiver as ts.Identifier);
  const method = callee.name.text;
  const { key, value } = collectionParts(sort);
  const loc = location(node);
  if (method !== 'has' && (method !== 'get' || !value))
    fail(
      node,
      ['forEach', 'keys', 'values', 'entries'].includes(method)
        ? 'Iterating a Map or Set is unsupported because insertion order is not modeled'
        : ['set', 'add', 'delete', 'clear'].includes(method)
          ? `Call ${method} only as a statement`
          : 'Unsupported Map or Set method ' + method,
    );
  if (node.questionDotToken || callee.questionDotToken || node.arguments.length !== 1)
    fail(node, `Expected ${name}.${method}(key)`);
  if (method === 'get' && fallback !== undefined) {
    const base = numeric(value!) ? 'float64' : value;
    const kinds = fallback ? allKinds(lowering.checker.getTypeAtLocation(fallback)) : [];
    const others = lowering.nullable && (!kinds || kinds.some((kind) => kind !== base));
    if (isNullable(value) || others) return;
  }
  const k = lowering.expected(node.arguments[0]!, scope, mode, key);
  if (method === 'has') return { sort: 'boolean', expr: { kind: 'has', loc, name, key: k } };
  if (fallback === undefined && lowering.nullable)
    return {
      sort: nullable(sortParts(value!).base, { null: sortParts(value!).null, undefined: true }),
      expr: { kind: 'get', loc, name, key: k, optional: true },
    };
  if (fallback === undefined)
    fail(
      node,
      `${name}.get(key) can be undefined. Write ${name}.get(key)! where ${name}.has(key) holds, or ${name}.get(key) ?? fallback`,
    );
  const expr: Expr = {
    kind: 'get',
    loc,
    name,
    key: k,
    ...(fallback && { fallback: lowering.expected(fallback, scope, mode, value!) }),
  };
  return { sort: value!, expr };
}
