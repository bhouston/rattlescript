import ts from 'typescript';
import { builtIn } from './extensions.js';
import type { Expr, Shape, Stmt } from '@verifyscript/ir';
import type { Scope } from './loop-inference.js';
import { executable, isUndefined, type Lowering } from './lowering.js';
import { fail, location } from './unsupported.js';
import { returnedCollection } from './lower-collections.js';

// The key identifies a fresh bucket. Its length is an exact integer.
// No bucket or alias can escape the loop before the result is returned.
export function bucketShape(type: ts.TypeNode | undefined, checker: ts.TypeChecker): Shape | undefined {
  if (
    !type ||
    !ts.isTypeReferenceNode(type) ||
    !ts.isIdentifier(type.typeName) ||
    type.typeName.text !== 'Map' ||
    !builtIn(checker.getSymbolAtLocation(type.typeName)?.declarations?.[0])
  )
    return;
  const [k, v] = type.typeArguments ?? [];
  if (k?.kind !== ts.SyntaxKind.StringKeyword || !v || !ts.isArrayTypeNode(v)) return;
  return [
    { name: 'key', sort: 'string' },
    { name: 'value', sort: 'bigint' },
  ];
}

export function bucketReads(checker: ts.TypeChecker, node: ts.Node, param: ts.ParameterDeclaration) {
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol || !ts.isIdentifier(param.name)) fail(param, 'Name the Map result');
  function visit(n: ts.Node): void {
    if (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === symbol) {
      const read = n.parent;
      if (!ts.isPropertyAccessExpression(read) || read.expression !== n || !['size', 'has'].includes(read.name.text))
        fail(n, 'Read size or has on the returned bucket Map');
    }
    ts.forEachChild(n, visit);
  }
  visit(node);
}
function binding(node: ts.Statement) {
  const list = ts.isVariableStatement(node) && node.declarationList;
  const d = list && list.declarations[0];
  if (
    !d ||
    !(list.flags & ts.NodeFlags.Const) ||
    list.declarations.length !== 1 ||
    !ts.isIdentifier(d.name) ||
    !d.initializer
  )
    fail(node, 'Expected a single const binding');
  return { id: d.name, value: d.initializer };
}
function callOf(statement: ts.Statement | undefined) {
  const node =
    statement && ts.isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
  if (node && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) return node.expression;
}
function method(
  checker: ts.TypeChecker,
  node: ts.Expression | undefined,
  receiver: ts.Identifier,
  name: string,
  n: number,
) {
  if (
    !node ||
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== name ||
    node.arguments.length !== n ||
    !ts.isIdentifier(node.expression.expression) ||
    checker.getSymbolAtLocation(node.expression.expression) !== checker.getSymbolAtLocation(receiver)
  )
    return;
  return node.arguments;
}
export function bucketBody(lowering: Lowering, scope: Scope, body: readonly ts.Statement[]): Stmt[] {
  const { checker } = lowering;
  const { id, value } = binding(body[0]!);
  const last = body.at(-1)!;
  const loop = body.at(-2);
  if (
    !ts.isNewExpression(value) ||
    !ts.isIdentifier(value.expression) ||
    value.expression.text !== 'Map' ||
    !builtIn(checker.getSymbolAtLocation(value.expression)?.declarations?.[0]) ||
    value.arguments?.length ||
    !loop ||
    !ts.isForOfStatement(loop) ||
    !ts.isIdentifier(loop.expression) ||
    !ts.isReturnStatement(last) ||
    !last.expression ||
    !ts.isIdentifier(last.expression) ||
    checker.getSymbolAtLocation(id) !== checker.getSymbolAtLocation(last.expression)
  )
    fail(value, 'Build a fresh Map with a for-of loop and return it by name');
  const name = lowering.introduce(id, scope);
  const sort = 'Map<string,bigint>';
  scope.set(name, sort);
  lowering.collections.add(name);
  const loc = location(id);
  const made: Stmt[] = [{ kind: 'const', name, loc, expr: { kind: 'collection', sort, loc } }];
  for (const statement of body.slice(1, -2)) {
    const args = method(checker, callOf(statement), id, 'set', 2);
    const row = args?.[1];
    if (!args || !row || !ts.isArrayLiteralExpression(row) || row.elements.length)
      fail(statement, 'Initialize each bucket with a fresh empty array');
    if (!ts.isStringLiteral(args[0]!)) fail(statement, 'Use a literal string for an initial empty bucket');
    const key = lowering.expected(args[0]!, scope, executable, 'string');
    made.push({
      kind: 'assign',
      name,
      loc,
      expr: { kind: 'update', name, method: 'set', key, value: { kind: 'literal', value: 0n, loc }, loc },
    });
  }
  lowering.bucket = id;
  made.push(...lowering.statement(loop, scope));
  lowering.bucket = undefined;
  return [...made, ...returnedCollection(lowering, last.expression, scope)];
}

// The alias is used immediately, before any other map update. A present
// bucket keeps its key and gets one more element. Even on duplicate keys
// the length cannot exceed the number of visited elements (at most uint32).
export function bucketStep(
  lowering: Lowering,
  scope: Scope,
  node: ts.IterationStatement,
  body: readonly ts.Statement[],
  map: ts.Identifier,
): Stmt[] {
  const { checker } = lowering;
  const [decl, branch] = body;
  if (
    !ts.isForOfStatement(node) ||
    !ts.isVariableDeclarationList(node.initializer) ||
    !decl ||
    !branch ||
    body.length !== 2 ||
    !ts.isIfStatement(branch)
  )
    fail(node, 'Read one bucket and test whether it is undefined');
  const item = node.initializer.declarations[0]!.name;
  const { id, value } = binding(decl);
  const get = method(checker, value, map, 'get', 1);
  const test = branch.expression;
  const same = (n: ts.Node | undefined, target: ts.Node) =>
    !!n && ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === checker.getSymbolAtLocation(target);
  if (
    !get ||
    !ts.isIdentifier(item) ||
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !same(test.left, id) ||
    !isUndefined(lowering, test.right, scope)
  )
    fail(branch, 'Test the result of Map.get against undefined');
  const set = method(checker, callOf(branch.thenStatement), map, 'set', 2);
  const push = method(checker, callOf(branch.elseStatement), id, 'push', 1);
  const row = set?.[1];
  if (
    !set ||
    !row ||
    !ts.isArrayLiteralExpression(row) ||
    row.elements.length !== 1 ||
    !same(row.elements[0], item) ||
    !same(push?.[0], item)
  )
    fail(branch, 'Set a singleton bucket or push the current element into the existing bucket');
  const name = lowering.irName(map);
  const loc = location(branch);
  for (const arg of [get[0]!, set[0]!])
    if (
      !ts.isStringLiteral(arg) &&
      !same(arg, item) &&
      !(ts.isPropertyAccessExpression(arg) && same(arg.expression, item))
    )
      fail(arg, 'Group by a string element or one of its fields');
  const key = lowering.expected(get[0]!, scope, executable, 'string');
  const insert = lowering.expected(set[0]!, scope, executable, 'string');
  const one: Expr = { kind: 'literal', value: 1n, loc };
  const updated = (at: Expr, v: Expr): Stmt => ({
    kind: 'assign',
    name,
    loc,
    expr: { kind: 'update', method: 'set', name, key: at, value: v, loc },
  });
  const saved = lowering.freshCallbackBinding();
  const at: Expr = { kind: 'var', name: saved, loc };
  const next: Expr = { kind: 'binary', op: '+', left: { kind: 'get', name, key: at, loc }, right: one, loc };
  return [
    { kind: 'const', name: saved, expr: key, loc },
    {
      kind: 'if',
      test: { kind: 'has', name, key: at, loc },
      yes: [updated(at, next)],
      else: [updated(insert, one)],
      loc,
    },
  ];
}
