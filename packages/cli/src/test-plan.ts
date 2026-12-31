import { lowerImplications } from '@verifyscript/core/clause-syntax';
import ts from 'typescript';
import { type Limit, type Side, combine, limitOf } from '@verifyscript/core/generated-inputs';

export type Shape =
  | 'number'
  | 'int'
  | 'bigint'
  | 'boolean'
  | 'string'
  | 'undefined'
  | 'null'
  | { literal: string | number | boolean }
  | { bigint: string }
  | { one: Shape[] }
  | { array: Shape }
  | { record: Record<string, Shape> };
export interface Plan {
  file: string;
  name: string;
  local: string;
  parameters: string[];
  shapes: Shape[];
  requires: string[];
  ensures: string[];
  bounds: number[];
  limits: Limit[];
  /** Parameters that a precondition says are integers. */
  integers: string[];
  bigints: string[];
  strings: string[];
  checks: string[];
}

type Declaration = ts.TypeNode | ts.InterfaceDeclaration;
function shape(node: Declaration, aliases: Map<string, Declaration>, depth = 0): Shape {
  const next = (n: Declaration) => shape(n, aliases, depth + 1);
  if (depth > 12) throw new Error('recursive or deeply nested type');
  if (ts.isParenthesizedTypeNode(node)) return next(node.type);
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) return next(node.type);
  if (ts.isArrayTypeNode(node)) return { array: next(node.elementType) };
  if (ts.isUnionTypeNode(node)) return { one: node.types.map(next) };
  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    const alias = aliases.get(name);
    if (alias && !node.typeArguments) return next(alias);
    if ((name === 'Array' || name === 'ReadonlyArray') && node.typeArguments?.length === 1)
      return { array: next(node.typeArguments[0]!) };
  }
  if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node)) {
    if (ts.isInterfaceDeclaration(node) && (node.heritageClauses || node.typeParameters))
      throw new Error('unsupported interface ' + node.name.text);
    const record: Record<string, Shape> = Object.create(null);
    for (const field of node.members) {
      if (
        !ts.isPropertySignature(field) ||
        !field.type ||
        !(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name))
      )
        throw new Error('unsupported record member ' + field.getText());
      const type = next(field.type);
      record[field.name.text] = field.questionToken ? { one: ['undefined', type] } : type;
    }
    return { record };
  }
  if (ts.isLiteralTypeNode(node)) {
    if (ts.isStringLiteral(node.literal)) return { literal: node.literal.text };
    const value = ts.isPrefixUnaryExpression(node.literal) ? node.literal.operand : node.literal;
    const sign = ts.isPrefixUnaryExpression(node.literal) ? '-' : '';
    if (ts.isBigIntLiteral(value)) return { bigint: sign + BigInt(value.text.slice(0, -1)).toString() };
    if (ts.isNumericLiteral(value)) return { literal: Number(sign + value.text) };
    if (['true', 'false'].includes(node.getText())) return { literal: node.getText() === 'true' };
  }
  const text = node.getText();
  if (
    text === 'number' ||
    text === 'int' ||
    text === 'string' ||
    text === 'boolean' ||
    text === 'bigint' ||
    text === 'undefined' ||
    text === 'null'
  )
    return text;
  throw new Error('unsupported parameter type ' + text);
}

/** The comparisons between parameters and numbers that every accepted input satisfies. */
function limitsOf(requires: string[], parameters: string[]) {
  const integers: string[] = [];
  const side = (n: ts.Expression): Side | undefined => {
    if (ts.isBinaryExpression(n)) return combine(n.operatorToken.getText(), side(n.left), side(n.right));
    if (ts.isCallExpression(n) && n.expression.getText() === 'Math.abs' && n.arguments.length === 1)
      return combine('abs', side(n.arguments[0]!));
    if (ts.isPropertyAccessExpression(n)) {
      const base = side(n.expression);
      return typeof base === 'string' ? base + '.' + n.name.text : undefined;
    }
    if (ts.isParenthesizedExpression(n)) return side(n.expression);
    if (ts.isNumericLiteral(n)) return Number(n.text);
    if (ts.isIdentifier(n)) return parameters.includes(n.text) ? n.text : undefined;
    const value =
      ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken ? side(n.operand) : undefined;
    return typeof value === 'number' ? -value : combine('*', -1, value);
  };
  const visit = (n: ts.Node): Limit[] => {
    if (ts.isParenthesizedExpression(n)) return visit(n.expression);
    if (ts.isCallExpression(n) && n.expression.getText() === 'Number.isInteger')
      integers.push(...n.arguments.map((arg) => arg.getText()));
    if (!ts.isBinaryExpression(n)) return [];
    if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return [...visit(n.left), ...visit(n.right)];
    return limitOf(side(n.left), n.operatorToken.getText(), side(n.right));
  };
  const limits = requires.flatMap((clause) => {
    const [statement] = ts.createSourceFile('clause.js', '(' + clause + ')', ts.ScriptTarget.Latest, true).statements;
    return statement && ts.isExpressionStatement(statement) ? visit(statement.expression) : [];
  });
  return { limits, integers };
}

// Parse declarations alone. No import resolution or type checking of function bodies.
export function plans(file: string): Array<Plan | { file: string; name: string; reason: string }> {
  const text = ts.sys.readFile(file);
  if (text === undefined) throw new Error('Cannot read ' + file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, Declaration>();
  const exported = new Map<string, string>();
  for (const statement of source.statements) {
    if (ts.isTypeAliasDeclaration(statement)) aliases.set(statement.name.text, statement.type);
    if (ts.isInterfaceDeclaration(statement)) aliases.set(statement.name.text, statement);
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    )
      for (const e of statement.exportClause.elements)
        if (!e.isTypeOnly) exported.set((e.propertyName ?? e.name).text, e.name.text);
    if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression))
      exported.set(statement.expression.text, 'default');
  }
  const results: ReturnType<typeof plans> = [];
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    const direct = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const entries = ts.isFunctionDeclaration(statement)
      ? [statement]
      : ts.isVariableStatement(statement)
        ? [...statement.declarationList.declarations]
        : [];
    for (const entry of entries) {
      const fn = ts.isVariableDeclaration(entry) ? entry.initializer : entry;
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) continue;
      const tags = ts.getJSDocTags(entry);
      const clauses = (key: string) =>
        tags
          .filter((t) => t.tagName.text === key)
          .map(
            (t) =>
              ts
                .getTextOfJSDocComment(t.comment)
                ?.trim()
                .replace(/^[a-zA-Z_]\w*:\s*/, '') ?? '',
          );
      const requires = clauses('requires'),
        ensures = clauses('ensures');
      if (!requires.length && !ensures.length) continue;
      const local = entry.name?.getText() ?? 'default';
      const name = direct
        ? modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
          ? 'default'
          : local
        : exported.get(local);
      if (!name) continue;
      try {
        if (!ensures.length) throw new Error('missing @ensures');
        if (fn.asteriskToken || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword))
          throw new Error('async or generator function');
        const parameters = fn.parameters.map((p) => {
          if (!ts.isIdentifier(p.name) || p.dotDotDotToken || ['result', 'old'].includes(p.name.text))
            throw new Error('unsupported parameter ' + p.getText());
          return p.name.text;
        });
        const shapes = fn.parameters.map((p): Shape => {
          const tag = ts.getJSDocParameterTags(p).at(0);
          const type = p.type ?? tag?.typeExpression?.type;
          if (!type) throw new Error('missing type for ' + p.name.getText());
          const value = shape(type, aliases);
          // With an initializer, the body observes a computed default instead of undefined.
          // Exercise explicit arguments without evaluating the initializer outside the module.
          return !p.initializer && (p.questionToken || tag?.isBracketed) ? { one: ['undefined', value] } : value;
        });
        const bounds: number[] = [];
        const { limits, integers } = limitsOf(requires, parameters);
        const bigints: string[] = [];
        const strings: string[] = [];
        const checks: string[] = [];
        for (const [i, original] of [...requires, ...ensures].entries()) {
          const clause = lowerImplications(original);
          const parsed = ts.createSourceFile('clause.js', '(' + clause + ')', ts.ScriptTarget.Latest, true);
          let rewritten = clause;
          const starts: number[] = [];
          const visit = (n: ts.Node): void => {
            if (i < requires.length) {
              if (ts.isNumericLiteral(n) && Number.isFinite(+n.text)) bounds.push(+n.text, -Number(n.text));
              if (ts.isBigIntLiteral(n)) {
                const value = BigInt(n.text.slice(0, -1));
                bigints.push(String(value), String(-value));
              }
              if (ts.isStringLiteralLike(n)) strings.push(n.text);
            }
            if (
              (ts.isBinaryExpression(n) &&
                n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
                n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
              ts.isPostfixUnaryExpression(n) ||
              ts.isDeleteExpression(n) ||
              (ts.isPrefixUnaryExpression(n) &&
                (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken))
            )
              throw new Error('unsupported mutation in contract');
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text !== 'old')
              throw new Error('unsupported contract call ' + n.expression.text);
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'old') {
              if (i < requires.length || n.arguments.length !== 1)
                throw new Error('expected old(expression) in @ensures');
              starts.push(n.arguments[0]!.getStart() - 1);
            }
            ts.forEachChild(n, visit);
          };
          visit(parsed);
          for (const start of starts.toReversed())
            rewritten = rewritten.slice(0, start) + '(' + parameters.join(',') + ')=>' + rewritten.slice(start);
          checks.push(rewritten);
        }
        results.push({
          file,
          name,
          local,
          parameters,
          shapes,
          requires: checks.slice(0, requires.length),
          ensures,
          bounds,
          limits,
          integers,
          bigints,
          strings,
          checks: checks.slice(requires.length),
        });
      } catch (error) {
        results.push({ file, name, reason: String(error) });
      }
    }
  }
  return results;
}
