import ts from 'typescript';
import type { Expr, ExternalMethod } from '@verifyscript/ir';
import { platformFile } from './library.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

/** Match the local binding and the declaration behind the export, including named aliases. */
export function pathMember(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  const root = ts.isPropertyAccessExpression(node) && !node.questionDotToken ? node.expression : node;
  if (!ts.isIdentifier(root)) return;
  const binding = checker.getSymbolAtLocation(root)?.declarations?.[0];
  if (!binding || !(ts.isImportSpecifier(binding) || ts.isNamespaceImport(binding) || ts.isImportClause(binding)))
    return;
  const statement = ts.findAncestor(binding, ts.isImportDeclaration);
  if (
    !statement ||
    !ts.isStringLiteral(statement.moduleSpecifier) ||
    statement.moduleSpecifier.text !== 'node:path' ||
    statement.importClause?.phaseModifier
  )
    return;
  const key =
    ts.isImportSpecifier(binding) && !binding.isTypeOnly && root === node
      ? (binding.propertyName ?? binding.name).text
      : (ts.isNamespaceImport(binding) || ts.isImportClause(binding)) && ts.isPropertyAccessExpression(node)
        ? node.name.text
        : undefined;
  if (!key || !['sep', 'isAbsolute', 'basename', 'dirname', 'join', 'resolve', 'relative'].includes(key)) return;
  const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : root);
  const declarations =
    symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).declarations;
  if (declarations?.length && declarations.every((d) => platformFile(d.getSourceFile()))) return key;
}

// A Windows UNC share can acquire a trailing separator. Require an ordinary relative first component.
// A file extension on the final component prevents normalization as "." or "..".
function extension(args: readonly ts.Expression[]) {
  const first = args.at(0);
  const last = args.at(-1);
  if (args.length < 2 || !first || !ts.isStringLiteral(first) || !/^[.\w-]+$/.test(first.text) || !last) return;
  const suffix = ts.isBinaryExpression(last) && last.operatorToken.kind === ts.SyntaxKind.PlusToken ? last.right : last;
  return ts.isStringLiteral(suffix) ? /\.[a-zA-Z0-9]+$/.exec(suffix.text)?.[0] : undefined;
}

export function pathValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  // Method lowering also visits defaults from a different declaration. Those
  // nodes do not belong to the caller's checker and cannot name its imports.
  if (lowering.methods) return;
  const access = ts.isCallExpression(node) ? node.expression : node;
  const key = pathMember(access, lowering.checker);
  if (!key) return;
  const loc = location(node);
  const text = (value: string): Expr => ({ kind: 'literal', value, loc });
  if (key === 'sep' && access === node)
    return {
      sort: 'string',
      expr: {
        kind: 'conditional',
        loc,
        test: { kind: 'apply', name: '#node.path.win32', sort: 'boolean', args: [], loc },
        yes: text('\\'),
        else: text('/'),
      },
    };
  if (!ts.isCallExpression(node) || node.questionDotToken || key === 'sep')
    fail(node, 'Call the imported path function directly');
  if (lowering.proofContext(mode) || mode.quantified) fail(node, 'Use path operations in executable code');
  const size = node.arguments.length;
  const variable = key === 'resolve' || key === 'join';
  if (
    (!variable && size !== (key === 'relative' ? 2 : 1) && !(key === 'basename' && size === 2)) ||
    node.arguments.some(ts.isSpreadElement)
  )
    fail(node, 'Invalid arguments for path.' + key);
  const args = node.arguments.map((arg) => lowering.expected(arg, scope, mode, 'string'));
  const name = 'node:path.' + key;
  const sort = key === 'isAbsolute' ? 'boolean' : 'string';
  const pack = lowering.libs.get('NodePath')?.external.get(key);
  const spec: ExternalMethod =
    pack && (!variable || size === 2)
      ? { ...pack, ensures: [...pack.ensures] }
      : {
          name,
          params: args.map((_, i) => ({ name: 'arg' + i, sort: 'string' })),
          fields: new Set(),
          float64: false,
          sort,
          requires: [],
          ensures: [],
        };
  const result: Expr = { kind: 'var', name: 'result', loc };
  const suffix = key === 'join' && extension(node.arguments);
  if (suffix) spec.ensures.push({ kind: 'string', method: 'endsWith', loc, args: [result, text(suffix)] });
  if (key === 'basename' && size === 1)
    spec.ensures.push({
      kind: 'unary',
      op: '!',
      loc,
      operand: { kind: 'string', loc, method: 'includes', args: [result, text('/')] },
    });
  if (key === 'resolve' || key === 'relative') spec.throws = true;
  spec.declaration = {
    name,
    ...loc,
    declaration: node.expression.getText() + ' on string paths' + (suffix ? ' preserves ' + suffix : ''),
  };
  return { sort, expr: { kind: 'external', loc, receiver: 'node:path', spec, args } };
}
