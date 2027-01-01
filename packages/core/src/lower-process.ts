import ts from 'typescript';
import { platformFile, platformGlobal } from './library.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

/** Only the Node binding itself, including a renamed default import. */
export function processBinding(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(node)) return false;
  if (node.text === 'process' && platformGlobal(node, checker)) return true;
  const symbol = checker.getSymbolAtLocation(node);
  const binding = symbol?.declarations?.[0];
  if (!symbol || !binding || !ts.isImportClause(binding) || binding.phaseModifier) return false;
  const source = binding.parent.moduleSpecifier;
  if (!ts.isStringLiteral(source) || source.text !== 'node:process') return false;
  const parts = checker.getAliasedSymbol(symbol).declarations;
  return !!parts?.length && parts.every((d) => platformFile(d.getSourceFile()));
}

export function processValue(lowering: Lowering, node: ts.Expression, mode: Mode): Typed | undefined {
  const access = ts.isCallExpression(node) ? node.expression : node;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.questionDotToken ||
    !processBinding(access.expression, lowering.checker)
  )
    return;
  const loc = location(node);
  if (access === node && access.name.text === 'platform')
    return { sort: 'string', expr: { kind: 'apply', name: '#process.platform', sort: 'string', args: [], loc } };
  if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length || access.name.text !== 'cwd')
    return;
  if (lowering.proofContext(mode) || mode.quantified) fail(node, 'Read process.cwd() in executable code');
  const name = 'process.cwd';
  return {
    sort: 'string',
    expr: {
      kind: 'external',
      loc,
      receiver: 'process',
      args: [],
      spec: {
        name,
        sort: 'string',
        params: [],
        fields: new Set(),
        float64: false,
        requires: [],
        ensures: [],
        throws: true,
        declaration: { name, ...loc, declaration: 'process.cwd() returns a string or throws' },
      },
    },
  };
}

/** Scheduling an empty callback cannot expose or modify any checked state. */
export function emptyTick(lowering: Lowering, call: ts.CallExpression) {
  const access = call.expression;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.name.text !== 'nextTick' ||
    !processBinding(access.expression, lowering.checker)
  )
    return false;
  const [callback] = call.arguments;
  if (
    ts.isOptionalChain(call) ||
    call.arguments.length !== 1 ||
    !callback ||
    !ts.isArrowFunction(callback) ||
    callback.parameters.length ||
    !ts.isBlock(callback.body) ||
    callback.body.statements.length ||
    lowering.fn.spec ||
    lowering.fn.lemma
  )
    fail(call, 'Use process.nextTick only with an empty arrow callback in executable code');
  return true;
}
