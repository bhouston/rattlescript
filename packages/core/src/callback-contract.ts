import ts from 'typescript';
import { clauseSyntax } from './clause-syntax.js';
import { tagExpression, trustedBody } from './contract-expression.js';
import type { CallbackContract, Expr } from '@verifyscript/ir';
import { scalar, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

export function callbackTags(node: ts.TypeAliasDeclaration) {
  return ts.getJSDocTags(node).filter(({ tagName }) => ['requires', 'ensures'].includes(tagName.text));
}

// Only a local type alias used directly for a callback parameter can carry these tags.
// In particular a type on a const arrow must still get the ordinary misplaced-tag diagnostic.
export function callbackAlias(node: ts.TypeAliasDeclaration) {
  return (
    ts.isFunctionTypeNode(node.type) &&
    node
      .getSourceFile()
      .statements.some(
        (s) =>
          ts.isFunctionDeclaration(s) &&
          s.parameters.some(
            (p) =>
              p.type &&
              ts.isTypeReferenceNode(p.type) &&
              ts.isIdentifier(p.type.typeName) &&
              p.type.typeName.text === node.name.text,
          ),
      )
  );
}

function readContract(node: ts.TypeAliasDeclaration, tags: ts.JSDocTag[]): CallbackContract {
  const type = node.type;
  if (
    !ts.isFunctionTypeNode(type) ||
    node.modifiers?.length ||
    node.typeParameters ||
    type.typeParameters ||
    type.parameters.length !== 1 ||
    type.type.kind !== ts.SyntaxKind.BigIntKeyword
  )
    fail(node, 'Expected a local unary bigint callback type alias');
  const [p] = type.parameters;
  if (
    !ts.isIdentifier(p.name) ||
    p.name.text === 'result' ||
    p.type?.kind !== ts.SyntaxKind.BigIntKeyword ||
    p.questionToken ||
    p.dotDotDotToken ||
    p.initializer
  )
    fail(p, 'Expected one required bigint callback parameter with a name other than result');
  const input = p.name.text;
  const requires: Expr[] = [];
  const ensures: Expr[] = [];
  for (const tag of tags) {
    const post = tag.tagName.text === 'ensures';
    const raw = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
    const text = post ? raw.replace(/^[A-Za-z_]\w*[ \t]*:/, '') : raw;
    const clause = clauseSyntax(text, tag);
    if (!tagExpression(clause)) fail(tag, 'Expected a callback contract expression');
    const { source } = clause;
    const loc = location(tag);
    // Contract formals are lexical binders. No variable of the receiver or candidate is visible here.
    function expression(value: ts.Expression): Typed {
      if (ts.isIdentifier(value) && (value.text === input || (post && value.text === 'result')))
        return { sort: 'bigint', expr: { kind: 'var', name: value.text, loc } };
      if (ts.isBinaryExpression(value) && ['/', '%'].includes(value.operatorToken.getText()))
        fail(tag, 'Callback contracts cannot divide or take a remainder');
      const part = scalar(value, loc, false, false, expression, condition, (_, message) => fail(tag, message));
      if (!part || (part.sort !== 'bigint' && part.sort !== 'boolean'))
        fail(tag, 'Use only the callback input, result, bigint arithmetic and boolean tests');
      return part;
    }
    function condition(value: ts.Expression): Expr {
      const part = expression(value);
      if (part.sort !== 'boolean') fail(tag, 'Expected a boolean callback condition');
      return part.expr;
    }
    (post ? ensures : requires).push(condition((source.statements[0] as ts.ExpressionStatement).expression));
  }
  if (!ensures.length) fail(node, 'A callback contract needs an @ensures clause');
  return { name: node.name.text, input, requires, ensures };
}

/** Find every place where a function can receive a value of the contracted type.
 * Keep those callers in a project check even when they have no contract of their own. */
export function callbackContracts(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  contracts: Map<ts.ParameterDeclaration, CallbackContract>,
  required: Set<ts.Node>,
) {
  const aliases = new Map<ts.TypeAliasDeclaration, CallbackContract>();
  for (const node of file.statements) {
    if (!ts.isTypeAliasDeclaration(node) || !ts.isFunctionTypeNode(node.type)) continue;
    const tags = callbackTags(node);
    if (tags.length && callbackAlias(node)) aliases.set(node, readContract(node, tags));
  }
  if (!aliases.size) return;
  const receivers = new Set<ts.FunctionDeclaration>();
  const bound = new Set<ts.TypeAliasDeclaration>();
  function bind(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      const alias = checker.getSymbolAtLocation(node)?.declarations?.[0];
      if (alias && ts.isTypeAliasDeclaration(alias) && aliases.has(alias) && node !== alias.name) {
        const param = node.parent.parent;
        if (
          !ts.isTypeReferenceNode(node.parent) ||
          !ts.isParameter(param) ||
          param.type !== node.parent ||
          !ts.isFunctionDeclaration(param.parent) ||
          param.parent.parent !== file ||
          !param.parent.body ||
          param.parent.parameters[0] !== param ||
          param.parent.modifiers?.length ||
          trustedBody(param.parent)
        )
          fail(node, 'A callback alias must type the first parameter of a private function in this module');
        bound.add(alias);
        contracts.set(param, aliases.get(alias)!);
        receivers.add(param.parent);
        required.add(param.parent);
      }
    }
    ts.forEachChild(node, bind);
  }
  bind(file);
  for (const alias of aliases.keys())
    if (!bound.has(alias)) fail(alias, 'Use the contracted callback type directly on a parameter in this module');
  function uses(node: ts.Node) {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : ts.isExportSpecifier(parent)
          ? checker.getExportSpecifierLocalTargetSymbol(parent)
          : checker.getSymbolAtLocation(node);
      const fn = symbol?.valueDeclaration;
      if (fn && ts.isFunctionDeclaration(fn) && receivers.has(fn) && node !== fn.name) {
        const caller = ts.findAncestor(node, ts.isFunctionDeclaration);
        if (
          !ts.isCallExpression(parent) ||
          parent.expression !== node ||
          !caller ||
          caller.parent !== file ||
          trustedBody(caller)
        )
          fail(node, 'Call a callback receiver directly inside a checked function in this module');
        required.add(caller);
      }
    }
    ts.forEachChild(node, uses);
  }
  uses(file);
}
