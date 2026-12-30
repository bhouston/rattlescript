import { packType } from './jsdoc-numeric.js';
import type { Expr, Location, Sort, ExternalMethod } from '@verifyscript/ir';
import { numericRefinement, numericSort } from '@verifyscript/ir';
import { expandLimits } from './numeric-limits.js';
import ts from 'typescript';
import { convert, scalar, type Typed } from './scalar.js';
import type { Library } from './library.js';
import { isVoidZero } from './scopes.js';

type Reject = (node: ts.Node, message: string) => never;

function primitive(node: ts.TypeNode | undefined, float64: boolean): Sort | undefined {
  const alias = numericSort(packType(node));
  if (alias) return alias;
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (node?.kind) {
    case ts.SyntaxKind.NumberKeyword:
      return float64 ? 'float64' : 'number';
    case ts.SyntaxKind.BooleanKeyword:
      return 'boolean';
    case ts.SyntaxKind.BigIntKeyword:
      return 'bigint';
    case ts.SyntaxKind.StringKeyword:
      return 'string';
  }
}

function refine(node: ts.TypeNode | undefined, key: string, targets: Expr[], optional?: boolean) {
  const type = packType(node);
  if (!node || !type) return;
  const source = node.getSourceFile();
  const pos = source.getLineAndCharacterOfPosition(node.getStart());
  const loc = { file: source.fileName, line: pos.line + 1, column: pos.character + 1 };
  const expr = numericRefinement(type, key, loc, false);
  if (!expr) return;
  const given: Expr = { kind: 'var', name: key + ' !== undefined', loc };
  const omitted: Expr = { kind: 'unary', op: '!', operand: given, loc };
  targets.push(optional ? { kind: 'binary', op: '||', left: omitted, right: expr, loc } : expr);
}

/** The types of a union, or the type itself. */
export const unionTypes = (type: ts.TypeNode | undefined): ts.TypeNode[] =>
  !type ? [] : ts.isUnionTypeNode(type) ? [...type.types] : [type];

export function externalMethod(
  name: string,
  member: ts.MethodSignature | ts.AccessorDeclaration,
  lib: Library,
  reject: Reject,
  /** For a setter, the type that a read of the field gives. */
  read?: ts.TypeNode,
): ExternalMethod {
  if (member.typeParameters || member.modifiers) reject(member, 'Expected a simple method signature');
  const tags = ts.getJSDocTags(member);
  const modes = tags.filter((tag) => tag.tagName.text === 'float64');
  if (modes.length && (!lib.intrinsics || modes.length > 1 || modes[0].comment))
    reject(member, 'Expected a single @float64 marker on a static method');
  // A setter can take library objects too. They come after the scalar type.
  const typeOf = (p: ts.ParameterDeclaration) => (ts.isSetAccessor(member) ? unionTypes(p.type)[0] : p.type);
  const types = [member.type, ...member.parameters.map(typeOf)].map((t) => primitive(t, modes.length === 1));
  const float64 = modes.length === 1 || types.some((t) => t === 'float64' || t === 'float32');
  const mixed = types.includes('number') && float64;
  const sort =
    ts.isSetAccessor(member) || member.type?.kind === ts.SyntaxKind.VoidKeyword
      ? 'void'
      : primitive(member.type, modes.length === 1);
  if (!sort) return reject(member, 'Expected a scalar or void return type');
  const scope = new Map<string, Sort>();
  const params = member.parameters.map((p) => {
    const type = primitive(typeOf(p), modes.length === 1);
    if (!type || !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.modifiers)
      return reject(p, 'Expected a simple scalar parameter');
    const key = p.name.text;
    if (key === 'this' || key === 'result' || scope.has(key)) reject(p, 'Reserved or duplicate parameter ' + key);
    scope.set(key, type);
    return { name: key, sort: type, ...(p.questionToken && { optional: true }) };
  });
  const spec: ExternalMethod = { name, params, sort, float64, fields: new Set(), requires: [], ensures: [] };
  member.parameters.forEach((p, i) => refine(typeOf(p), params[i].name, spec.requires, params[i].optional));
  refine(member.type, 'result', spec.ensures);
  for (const tag of tags) {
    if (tag.tagName.text === 'float64') continue;
    const kind = tag.tagName.text;
    if (kind !== 'requires' && kind !== 'ensures') return reject(tag, 'Expected @requires or @ensures');
    const after = kind === 'ensures' && ts.isSetAccessor(member) ? primitive(read, false) : undefined;
    if (kind === 'ensures' && sort === 'void' && !after)
      reject(tag, ts.isSetAccessor(member) ? 'Expected get for the same field' : 'Void methods only support @requires');
    const text = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
    if (!text || /[;\r\n\u2028\u2029]|\/[/*]/u.test(text)) reject(tag, 'Expected one expression after @' + kind);
    const ast = ts.createSourceFile('predicate.ts', expandLimits(text), ts.ScriptTarget.ES2022, true);
    const statement = ast.statements[0];
    // The parser recovers malformed input. Never trust a recovered expression.
    const { parseDiagnostics } = ast as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    if (parseDiagnostics.length || ast.statements.length !== 1 || !ts.isExpressionStatement(statement))
      return reject(tag, 'Invalid @' + kind + ' expression');
    const source = tag.getSourceFile();
    const position = source.getLineAndCharacterOfPosition(tag.getStart());
    const loc: Location = { file: source.fileName, line: position.line + 1, column: position.character + 1 };
    function expression(node: ts.Expression): Typed {
      if (
        ts.isBinaryExpression(node) &&
        /^[!=]==$/.test(node.operatorToken.getText()) &&
        (isVoidZero(node.right) || (ts.isIdentifier(node.right) && node.right.text === 'undefined'))
      ) {
        const key = ts.isIdentifier(node.left) ? node.left.text : '';
        if (!params.some((p) => p.name === key && p.optional))
          reject(tag, 'Expected an optional parameter before undefined');
        const given: Expr = { kind: 'var', name: key + ' !== undefined', loc };
        const omitted: Expr = { kind: 'unary', op: '!', operand: given, loc };
        return { sort: 'boolean', expr: node.operatorToken.getText() === '!==' ? given : omitted };
      }
      const refuse = (_: ts.Node, message: string) => reject(tag, message);
      const condition = (test: ts.Expression) => convert(expression(test), 'boolean', test, refuse);
      const simple = scalar(node, loc, float64, mixed, expression, condition, refuse);
      if (simple) return simple;
      if (ts.isStringLiteral(node)) return { sort: 'string', expr: { kind: 'literal', value: node.text, loc } };
      if (ts.isIdentifier(node)) {
        const key = node.text;
        const type = key === 'result' && kind === 'ensures' ? sort : scope.get(key);
        const guard = params.some((p) => p.name === key && p.optional) && [key + ' !== undefined'];
        if (type && type !== 'void')
          return { sort: type, expr: { kind: 'var', name: key, loc, ...(guard && { guard }) } };
      }
      // The field itself, after the write.
      if (after && node.getText() === 'this.' + member.name.getText())
        return { sort: after, expr: { kind: 'var', name: 'result', loc } };
      if (
        ts.isPropertyAccessExpression(node) &&
        !node.questionDotToken &&
        node.expression.kind === ts.SyntaxKind.ThisKeyword &&
        lib.fields.has(node.name.text) &&
        !lib.fields.get(node.name.text)!.nullable
      ) {
        spec.fields.add(node.name.text);
        return {
          sort: lib.fields.get(node.name.text)!.sort,
          expr: { kind: 'var', name: 'this.' + node.name.text, loc },
        };
      }
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'length') {
        const text = expression(node.expression);
        if (text.sort === 'string')
          return { sort: 'number', expr: { kind: 'string', method: 'length', args: [text.expr], loc } };
      }
      // Some browsers keep only a float32.
      if (ts.isCallExpression(node) && node.expression.getText() === 'Math.fround' && node.arguments.length === 1) {
        const x = expression(node.arguments[0]!);
        if (x.sort === 'float64')
          return { sort: 'float64', expr: { kind: 'math', method: 'fround', args: [x.expr], loc } };
      }
      return reject(tag, 'Unsupported expression in @' + kind + ': ' + node.getText());
    }
    const value = expression(statement.expression);
    if (value.sort !== 'boolean') reject(tag, 'Expected a boolean @' + kind + ' expression');
    spec[kind].push(value.expr);
  }
  return spec;
}
