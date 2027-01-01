import { builtIn } from './extensions.js';
import ts from 'typescript';
import {
  nilOf,
  stringSetIdentity,
  symbolOrText,
  allKinds,
  annotatedCollection,
  collectionSort,
  knownSort,
} from './declared-sorts.js';
import type { ArraySort, CollectionSort, Expr, Scalar, Shape, Sort, Stmt } from '@verifyscript/ir';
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

/** Infer only plain platform collections whose elements carry no refinement. */
export function inferredCollection(
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Lowering['policy'],
): { set?: ArraySort; map?: Shape } | undefined {
  const symbol = result.getSymbol();
  if (
    !symbol ||
    !(result.flags & ts.TypeFlags.Object) ||
    !symbol.declarations?.some(builtIn) ||
    result.aliasSymbol ||
    !['Map', 'ReadonlyMap', 'Set', 'ReadonlySet'].includes(symbol.name)
  )
    return;
  const [key, value] = checker.getTypeArguments(result as ts.TypeReference);
  if (key !== checker.getStringType()) return;
  if (symbol.name.endsWith('Set')) return { set: 'string[]' };
  if (value === checker.getNumberType())
    return {
      map: [
        { name: 'key', sort: 'string' },
        { name: 'value', sort: policy.defaultSort },
      ],
    };
}

/** The indexed pairs of a string array, or the strings themselves. Inserting
 * in order accounts for repeated keys and the last position stored for each. */
function fromStrings(lowering: Lowering, init: ts.NewExpression, name: string, scope: Scope): Stmt[] | undefined {
  const { checker, policy } = lowering;
  if (
    init.typeArguments ||
    init.arguments?.length !== 1 ||
    !ts.isIdentifier(init.expression) ||
    !builtIn(checker.getSymbolAtLocation(init.expression)?.declarations?.[0])
  )
    return;
  const map = init.expression.text === 'Map';
  if (!map && init.expression.text !== 'Set') return;
  let source = init.arguments[0]!;
  if (map) {
    if (
      !ts.isCallExpression(source) ||
      !ts.isPropertyAccessExpression(source.expression) ||
      source.expression.name.text !== 'map' ||
      source.arguments.length !== 1 ||
      source.typeArguments ||
      source.questionDotToken ||
      source.expression.questionDotToken ||
      !builtIn(checker.getResolvedSignature(source)?.declaration)
    )
      return;
    const fn = source.arguments[0]!;
    if (
      !ts.isArrowFunction(fn) ||
      fn.type ||
      fn.modifiers ||
      fn.typeParameters ||
      fn.parameters.length !== 2 ||
      !ts.isArrayLiteralExpression(fn.body) ||
      fn.body.elements.length !== 2
    )
      return;
    for (const [i, part] of fn.body.elements.entries()) {
      const param = fn.parameters[i]!;
      if (
        param.initializer ||
        param.type ||
        param.dotDotDotToken ||
        !ts.isIdentifier(param.name) ||
        !ts.isIdentifier(part) ||
        part.text !== param.name.text
      )
        return;
    }
    source = source.expression.expression;
  }
  if (!ts.isIdentifier(source) || lowering.isSet(source) || scope.get(lowering.nameOf(source)) !== 'string[]') return;
  const d = checker.getSymbolAtLocation(source)?.valueDeclaration;
  if (!d || !ts.isParameter(d) || d.parent !== lowering.declaration || lowering.missing(source)) return;
  if (!checker.isArrayType(checker.getTypeAtLocation(source))) return;
  const input = lowering.irName(source);
  const loc = location(init);
  const sort: CollectionSort = map ? `Map<string,${policy.defaultSort}>` : 'Set<string>';
  const counter = lowering.freshCallbackBinding();
  const i: Expr = { kind: 'var', name: counter, loc };
  const size: Expr = { kind: 'size', name, loc };
  const n: Expr = { kind: 'length', name: input, loc };
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const one: Expr = { kind: 'literal', value: 1, loc };
  const binary = (left: Expr, op: string, right: Expr): Expr => ({ kind: 'binary', left, op, right, loc });
  const put: Expr = {
    kind: 'update',
    name,
    key: read(input, i, loc),
    loc,
    method: map ? 'set' : 'add',
    ...(map && { value: convert({ sort: 'number', expr: i }, policy.defaultSort, init) }),
  };
  lowering.collections.add(name);
  scope.set(name, sort);
  return [
    { kind: 'const', name, expr: { kind: 'collection', sort, loc }, loc },
    { kind: 'let', name: counter, expr: zero, loc },
    {
      kind: 'while',
      loc,
      test: binary(i, '<', n),
      invariants: [
        binary(zero, '<=', i),
        binary(i, '<=', n),
        binary(size, '<=', i),
        binary(binary(i, '===', zero), '||', binary(size, '>', zero)),
      ],
      decreases: binary(n, '-', i),
      inferred: {},
      body: [
        { kind: 'assign', name, expr: put, loc },
        { kind: 'assign', name: counter, expr: binary(i, '+', one), loc },
      ],
      update: [],
    },
  ];
}

/** Equality to the set argument returned on every path is identity, not a contents comparison. */
export function returnedSetIdentity(lowering: Lowering, post: ts.Expression, result: ts.BindingName) {
  const { declaration, checker } = lowering;
  const body = declaration.body;
  if (!body || !ts.isBlock(body) || !ts.isIdentifier(result)) return;
  const ret = body.statements.at(-1);
  if (
    !ret ||
    !ts.isReturnStatement(ret) ||
    !ret.expression ||
    !ts.isIdentifier(ret.expression) ||
    !lowering.isSet(ret.expression)
  )
    return;
  const named = checker.getSymbolAtLocation(ret.expression);
  const arg = named?.valueDeclaration;
  if (!arg || !ts.isParameter(arg) || arg.parent !== declaration || lowering.missing(ret.expression)) return;
  const other = (n: ts.Node): boolean => (ts.isReturnStatement(n) ? n !== ret : !!ts.forEachChild(n, other));
  if (other(body)) return;
  const out = checker.getSymbolAtLocation(result);
  if (!out) return;
  function visit(n: ts.Node) {
    if (
      ts.isBinaryExpression(n) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        n.operatorToken.kind,
      ) &&
      ts.isIdentifier(n.left) &&
      ts.isIdentifier(n.right)
    ) {
      const left = checker.getSymbolAtLocation(n.left),
        right = checker.getSymbolAtLocation(n.right);
      if ((left === out && right === named) || (left === named && right === out))
        lowering.updates.set(n, {
          sort: 'boolean',
          expr: {
            kind: 'literal',
            value: n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken,
            loc: location(n),
          },
        });
    }
    ts.forEachChild(n, visit);
  }
  visit(post);
}

/** Only one input can carry object identity. A caller would have to forget
 * the old contents, so this signature cannot yet be used at a call. */
export function mapStoreParameter(param: ts.ParameterDeclaration, checker: ts.TypeChecker, policy: Lowering['policy']) {
  const fn = param.parent;
  if (
    (!ts.isFunctionDeclaration(fn) && !ts.isArrowFunction(fn)) ||
    !fn.body ||
    !ts.isBlock(fn.body) ||
    !(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)!).flags & ts.TypeFlags.Void) ||
    !ts.isIdentifier(param.name) ||
    !param.type ||
    !ts.isTypeReferenceNode(param.type) ||
    param.type.typeName.getText() !== 'Map' ||
    fn.parameters.some(
      (p) =>
        !!p.initializer ||
        !!p.questionToken ||
        !!p.dotDotDotToken ||
        !ts.isIdentifier(p.name) ||
        (p !== param &&
          (!p.type ||
            ![
              ts.SyntaxKind.StringKeyword,
              ts.SyntaxKind.NumberKeyword,
              ts.SyntaxKind.BooleanKeyword,
              ts.SyntaxKind.BigIntKeyword,
            ].includes(p.type.kind))),
    )
  )
    return;
  const name = checker.getSymbolAtLocation(param.name);
  const store = fn.body.statements.some((s) => {
    if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression)) return false;
    const call = s.expression.expression;
    return (
      ts.isPropertyAccessExpression(call) &&
      call.name.text === 'set' &&
      ts.isIdentifier(call.expression) &&
      checker.getSymbolAtLocation(call.expression) === name
    );
  });
  if (!store) return;
  return annotatedCollection(param.type, checker, policy)?.sort;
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
  if (!d.type && !commentType(d) && d.parent.flags & ts.NodeFlags.Const) {
    const made = fromStrings(lowering, init, name, scope);
    if (made) return made;
  }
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

/** An opaque set has a fixed membership relation. The inner argument runs
 * only on a hit, just as with an optional property access. */
function nestedMembership(
  lowering: Lowering,
  node: ts.CallExpression,
  member: ts.PropertyAccessExpression,
  scope: Scope,
  mode: Mode,
) {
  const get = member.expression;
  if (
    !member.questionDotToken ||
    node.questionDotToken ||
    member.name.text !== 'has' ||
    !ts.isCallExpression(get) ||
    !ts.isPropertyAccessExpression(get.expression) ||
    get.expression.name.text !== 'get' ||
    get.questionDotToken ||
    get.expression.questionDotToken
  )
    return;
  const map = lowering.mapOf(get.expression.expression);
  if (!map || (map.sort as Shape)[1]?.sort !== stringSetIdentity) return;
  if (node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0]!))
    fail(node, 'Expected has(name) with one string argument');
  const loc = location(node);
  const [key, value] = leaves(map.name + '[]', map.sort as Shape);
  return lookup(
    lowering,
    node,
    scope,
    mode,
    { kind: 'plain' },
    'boolean',
    () => search(lowering, get, scope, mode, key!.name, arrayOf(key!.sort as Scalar), 'position', true),
    (index) => ({
      present: inside({ name: map.name + '[]', sort: map.sort, index }, loc),
      value: {
        kind: 'apply',
        sort: 'boolean',
        name: '#stringSetHas',
        args: [read(value!.name, index, loc), lowering.expected(node.arguments[0]!, scope, mode, 'string')],
        loc,
      },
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
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'has' &&
    ts.isIdentifier(callee.expression)
  ) {
    const index = lowering.recordIndexes.get(lowering.checker.getSymbolAtLocation(callee.expression)!);
    if (index) return search(lowering, node, scope, mode, index.name, index.sort, 'includes');
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(callee)) {
    const nested = nestedMembership(lowering, node, callee, scope, mode);
    if (nested) return nested;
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
  // Only local collections and the single writable Map parameter can change.
  if (arity === undefined || !collections.has(name) || (method === 'set' && !value) || (method === 'add' && value))
    return;
  if (call.questionDotToken || callee.questionDotToken || call.arguments.length !== arity)
    fail(call, `Expected ${name}.${method}(${['key', 'value'].slice(0, arity).join(', ')})`);
  const [k, v] = call.arguments;
  // A delete only looks up its key. A set or add checks both annotations, even
  // on replacement, and evaluates each argument once in its original position.
  const argument = (at: ts.Expression, sort: Sort, i: number): Expr => {
    if (sort === symbolOrText) {
      const loc = location(at);
      const slot = lowering.freshCallbackBinding();
      const refinement = 'string|symbol';
      return {
        kind: 'binding',
        name: slot,
        value: lowering.expected(at, scope, executable, 'unknown'),
        check: { expr: numericRefinement(refinement, slot, loc, false, 'unknown')!, refinement },
        body: { kind: 'apply', name: '#entry', sort, args: [], fresh: true, loc },
        loc,
      };
    }
    return method === 'delete'
      ? lowering.expected(at, scope, executable, sort)
      : storedArgument(lowering, scope, name, at, sort, i);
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
    if (node.arguments?.length) {
      name = lowering.freshCallbackBinding();
      const made = fromStrings(lowering, node, name, scope);
      if (!made || parts[0]?.sort !== 'string[]' || (map && parts[1]?.sort !== arrayOf(policy.defaultSort)))
        fail(node, 'Create an empty Map or Set and add entries with set or add');
      before.push(...made);
      local = true;
    }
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
