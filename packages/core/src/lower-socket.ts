import ts from 'typescript';
import type { Expr } from '@verifyscript/ir';
import { platformFile, platformGlobal } from './library.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

function callOf(node: ts.Node) {
  const value = ts.isExpressionStatement(node) ? node.expression : node;
  return ts.isCallExpression(value) && !ts.isOptionalChain(value) ? value : undefined;
}

function local(node: ts.Statement) {
  if (
    !ts.isVariableStatement(node) ||
    node.declarationList.declarations.length !== 1 ||
    node.declarationList.flags & ts.NodeFlags.Using ||
    !(node.declarationList.flags & ts.NodeFlags.Const)
  )
    return;
  const d = node.declarationList.declarations[0]!;
  const call = d.initializer && callOf(d.initializer);
  if (call && ts.isIdentifier(d.name)) return { id: d.name, call };
}

function importedNet(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(node)) return false;
  const d = checker.getSymbolAtLocation(node)?.declarations?.[0];
  if (!d || !(ts.isImportClause(d) || ts.isNamespaceImport(d))) return false;
  const spec = ts.findAncestor(d, ts.isImportDeclaration)?.moduleSpecifier;
  return !!spec && ts.isStringLiteral(spec) && spec.text === 'node:net';
}

/** The socket is local to one executor. No handler can mutate a captured value or pass the socket on. */
function probe(node: ts.NewExpression, checker: ts.TypeChecker) {
  if (!platformGlobal(node.expression, checker) || node.expression.text !== 'Promise' || node.arguments?.length !== 1)
    return;
  const executor = node.arguments[0]!;
  if (!ts.isArrowFunction(executor) || !ts.isBlock(executor.body) || executor.parameters.length !== 1) return;
  const resolver = executor.parameters[0]!;
  if (!ts.isIdentifier(resolver.name) || resolver.initializer || resolver.dotDotDotToken) return;
  const first = executor.body.statements.at(0);
  const rest = executor.body.statements.slice(1);
  const socket = first && local(first);
  if (!socket || socket.call.arguments.length !== 2) return;
  const callee = socket.call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'createConnection' ||
    !importedNet(callee.expression, checker)
  )
    return;
  const declarations = checker.getSymbolAtLocation(callee.name)?.declarations;
  if (!declarations?.length || !declarations.every((d) => platformFile(d.getSourceFile()))) return;
  const same = (use: ts.Node, binding: ts.Node) =>
    ts.isIdentifier(use) &&
    !!checker.getSymbolAtLocation(binding) &&
    checker.getSymbolAtLocation(use) === checker.getSymbolAtLocation(binding);
  const results = new Set<boolean>();
  const deadlines: ts.Identifier[] = [];
  const events = new Set<string>();
  let timeout: ts.Expression | undefined;
  let timer: ts.Identifier | undefined;
  // A second resolve cannot replace the first. Later cleanup is local even if a timer and a listener both run.
  function handler(callback: ts.Expression) {
    if (!ts.isArrowFunction(callback) || callback.parameters.length || callback.modifiers?.length) return false;
    const actions = ts.isBlock(callback.body) ? callback.body.statements : [callback.body];
    return sequence(actions);
  }
  function sequence(actions: readonly ts.Node[], before?: ts.Identifier): boolean {
    let settled = false;
    for (const action of actions) {
      if (ts.isIfStatement(action)) {
        if (
          before ||
          settled ||
          action !== actions.at(-1) ||
          !timed(action.expression, checker) ||
          !ts.isBlock(action.thenStatement) ||
          !action.elseStatement ||
          !ts.isBlock(action.elseStatement)
        )
          return false;
        return (
          sequence(action.thenStatement.statements, action.expression.right) &&
          sequence(action.elseStatement.statements)
        );
      }
      const call = callOf(action);
      if (!call) return false;
      const { expression: fn, arguments: args } = call;
      if (
        ts.isPropertyAccessExpression(fn) &&
        same(fn.expression, socket!.id) &&
        ['end', 'destroy'].includes(fn.name.text) &&
        !args.length
      )
        continue;
      if (
        timer &&
        platformGlobal(fn, checker) &&
        fn.text === 'clearTimeout' &&
        args.length === 1 &&
        same(args[0]!, timer)
      )
        continue;
      if (!same(fn, resolver.name) || args.length !== 1) return false;
      const value = args[0]!;
      if (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword) {
        if (!settled) {
          if (before && value.kind === ts.SyntaxKind.TrueKeyword) deadlines.push(before);
          else results.add(value.kind === ts.SyntaxKind.TrueKeyword);
        }
      } else if (timed(value, checker)) {
        // A connection and its timer can run in either order. Even the first connection can be late.
        if (!settled) {
          deadlines.push(value.right);
          results.add(false);
        }
      } else return false;
      settled = true;
    }
    return settled;
  }
  for (const statement of rest) {
    const bound = local(statement);
    const call = bound?.call ?? callOf(statement);
    if (!call || call.arguments.length !== 2) return;
    const fn = call.expression;
    const [key, callback] = call.arguments;
    if (platformGlobal(fn, checker) && fn.text === 'setTimeout') {
      if (timeout || !handler(key!)) return;
      timeout = callback;
      timer = bound?.id;
    } else {
      if (
        bound ||
        !ts.isPropertyAccessExpression(fn) ||
        fn.name.text !== 'once' ||
        !same(fn.expression, socket.id) ||
        !ts.isStringLiteral(key!) ||
        !['connect', 'error'].includes(key.text) ||
        events.has(key.text) ||
        !handler(callback!)
      )
        return;
      events.add(key.text);
    }
  }
  if (!timeout || events.size !== 2) return;
  return { connection: socket.call, timeout, results, deadlines };
}

/** Only a fresh clock sample and a primitive deadline parameter. No monotonicity or punctuality assumption. */
function timed(node: ts.Expression, checker: ts.TypeChecker): node is ts.BinaryExpression & { right: ts.Identifier } {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isIdentifier(node.right)
  )
    return false;
  const deadline = checker.getSymbolAtLocation(node.right)?.valueDeclaration;
  const call = callOf(node.left);
  return (
    !!deadline &&
    ts.isParameter(deadline) &&
    !deadline.initializer &&
    !!(checker.getTypeAtLocation(node.right).flags & ts.TypeFlags.NumberLike) &&
    !!call &&
    !call.arguments.length &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === 'now' &&
    platformGlobal(call.expression.expression, checker) &&
    call.expression.expression.text === 'performance'
  );
}

export function socketImport(id: ts.Identifier, checker: ts.TypeChecker) {
  const executor = ts.findAncestor(id, ts.isNewExpression);
  return !!executor && probe(executor, checker)?.connection.expression === id.parent;
}

/** Fulfillment is one of the first settlements. A setup failure rejects, and no path assumes the socket must settle. */
export function socketResult(lowering: Lowering, node: ts.NewExpression, scope: Scope, mode: Mode): Typed | undefined {
  const model = probe(node, lowering.checker);
  if (!model) return;
  const loc = location(node);
  const name = 'node:net.createConnection';
  const [port, host] = model.connection.arguments;
  const params = [port!, host!, model.timeout, ...model.deadlines].map((expr, i) => {
    if (!ts.isIdentifier(expr) && !ts.isNumericLiteral(expr) && !ts.isStringLiteral(expr))
      fail(expr, 'Use a scalar name or literal in socket setup');
    if (i >= 3 && lowering.checker.getSymbolAtLocation(expr)?.valueDeclaration?.parent !== lowering.declaration)
      fail(expr, 'Use a deadline parameter of the enclosing function');
    const value = lowering.expression(expr, scope, mode);
    if (i === 1 ? value.sort !== 'string' : !['number', 'float64'].includes(value.sort))
      fail(expr, 'Use a numeric port and timeout with a string host');
    return value;
  });
  const names = params.map((_, i) => ['port', 'host', 'timeout'][i] ?? 'deadline' + i);
  const ensures: Expr[] =
    !model.deadlines.length && model.results.size === 1
      ? [
          {
            kind: 'binary',
            op: '===',
            left: { kind: 'var', name: 'result', loc },
            right: { kind: 'literal', value: model.results.has(true), loc },
            loc,
          },
        ]
      : [];
  if (model.deadlines.length && !model.results.has(true)) {
    let possible: Expr = { kind: 'unary', op: '!', operand: { kind: 'var', name: 'result', loc }, loc };
    for (let i = 3; i < params.length; i++) {
      const positive: Expr = {
        kind: 'binary',
        op: '>',
        left: { kind: 'var', name: names[i]!, loc },
        right: { kind: 'literal', value: 0, floating: params[i]!.sort === 'float64', loc },
        loc,
      };
      possible = { kind: 'binary', op: '||', left: possible, right: positive, loc };
    }
    ensures.push(possible);
  }
  return {
    sort: 'boolean',
    expr: {
      kind: 'external',
      receiver: 'node:net',
      args: params.map((p) => p.expr),
      loc,
      spec: {
        name,
        sort: 'boolean',
        params: params.map((p, i) => ({ name: names[i]!, sort: p.sort })),
        fields: new Set(),
        float64: lowering.float64,
        throws: true,
        requires: [],
        ensures,
        declaration: {
          name,
          ...loc,
          declaration:
            'Socket creation may reject or stay pending. The first resolution by a connect, error or timeout callback wins.',
        },
      },
    },
  };
}
