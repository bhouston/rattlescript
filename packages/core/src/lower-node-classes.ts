import ts from 'typescript';
import { identitySort } from './declared-sorts.js';
import { platformFile, ambientModule } from './library.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { location } from './unsupported.js';

export function nodeClass(type: ts.Type, name: 'Agent' | 'AsyncLocalStorage') {
  const symbol = type.getSymbol();
  const mod = name === 'Agent' ? 'http' : 'async_hooks';
  return (
    symbol?.name === name &&
    !!symbol.declarations?.length &&
    symbol.declarations.every((d) => {
      const from = ts.findAncestor(d, ambientModule);
      return (
        !!from && platformFile(d.getSourceFile()) && [mod, 'node:' + mod].includes((from.name as ts.StringLiteral).text)
      );
    })
  );
}

/** A direct value import, checked against its declarations in @types/node. */
export function nodeImport(id: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(id)) return;
  const symbol = checker.getSymbolAtLocation(id);
  const binding = symbol?.declarations?.[0];
  if (!symbol || !binding || !(ts.isImportSpecifier(binding) || ts.isImportClause(binding))) return;
  const statement = ts.findAncestor(binding, ts.isImportDeclaration);
  const source = statement?.moduleSpecifier;
  if (!source || !ts.isStringLiteral(source) || statement.importClause?.phaseModifier) return;
  const declarations = checker.getAliasedSymbol(symbol).declarations;
  if (!declarations?.length || !declarations.every((d) => platformFile(d.getSourceFile()))) return;
  if (ts.isImportClause(binding)) return source.text === 'node:http' ? 'http' : undefined;
  if (binding.isTypeOnly) return;
  const key = (binding.propertyName ?? binding.name).text;
  if (source.text === 'node:stream' && key === 'Stream') return 'Stream';
  if (source.text === 'node:async_hooks' && key === 'AsyncLocalStorage') return 'AsyncLocalStorage';
}

function agent(node: ts.Node, checker: ts.TypeChecker) {
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    node.name.text === 'globalAgent' &&
    nodeImport(node.expression, checker) === 'http'
  );
}

export function nodeObject(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isNewExpression(node) && !ts.isBinaryExpression(node)) return;
  const { checker } = lowering;
  const loc = location(node);
  if (
    ts.isNewExpression(node) &&
    !node.arguments?.length &&
    nodeImport(node.expression, checker) === 'AsyncLocalStorage'
  )
    return {
      sort: identitySort,
      expr: { kind: 'apply', name: '#node.AsyncLocalStorage', args: [], fresh: true, sort: identitySort, loc },
    };
  // The module exposes a setter. Only adjacent reads in a comparison share a value.
  if (
    !ts.isBinaryExpression(node) ||
    !['===', '!=='].includes(node.operatorToken.getText()) ||
    !agent(node.right, checker)
  )
    return;
  let left = node.left;
  while (ts.isParenthesizedExpression(left)) left = left.expression;
  if (
    !ts.isBinaryExpression(left) ||
    left.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken ||
    !agent(left.right, checker)
  )
    return;
  const supplied = lowering.expression(left.left, scope, mode);
  if (supplied.sort !== identitySort + '|null') return;
  const equal = node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
  return {
    sort: 'boolean',
    expr: {
      kind: 'conditional',
      loc,
      test: { kind: 'binary', op: '===', left: supplied.expr, right: { kind: 'literal', value: null, loc }, loc },
      yes: { kind: 'literal', value: equal, loc },
      else: { kind: 'apply', name: '#node.http.agent', args: [], sort: 'boolean', fresh: true, loc },
    },
  };
}
