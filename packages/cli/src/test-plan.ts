import ts from 'typescript';

export type Shape =
  | 'number'
  | 'int'
  | 'bigint'
  | 'boolean'
  | 'string'
  | 'undefined'
  | 'null'
  | { literal: string | number | boolean }
  | { one: Shape[] }
  | { array: Shape }
  | { record: Record<string, Shape> };
export interface Plan {
  file: string;
  name: string;
  parameters: string[];
  shapes: Shape[];
  requires: string[];
  ensures: string[];
  bounds: number[];
  checks: string[];
}

function shape(node: ts.TypeNode, aliases: Map<string, ts.TypeNode>, depth = 0): Shape {
  const next = (n: ts.TypeNode) => shape(n, aliases, depth + 1);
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
  if (ts.isTypeLiteralNode(node)) {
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
    if (Number.isFinite(Number(node.getText()))) return { literal: Number(node.getText()) };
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

// Parse declarations alone. No import resolution or type checking of function bodies.
export function plans(file: string): Array<Plan | { file: string; name: string; reason: string }> {
  const text = ts.sys.readFile(file);
  if (text === undefined) throw new Error('Cannot read ' + file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const aliases = new Map(source.statements.filter(ts.isTypeAliasDeclaration).map((t) => [t.name.text, t.type]));
  const results: ReturnType<typeof plans> = [];
  for (const statement of source.statements) {
    if (
      !ts.canHaveModifiers(statement) ||
      !ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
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
      const name = ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
        ? 'default'
        : (entry.name?.getText() ?? 'default');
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
          return p.questionToken || p.initializer || tag?.isBracketed ? { one: ['undefined', value] } : value;
        });
        const bounds: number[] = [];
        const checks: string[] = [];
        for (const clause of [...requires, ...ensures]) {
          const parsed = ts.createSourceFile('clause.js', '(' + clause + ')', ts.ScriptTarget.Latest, true);
          let rewritten = clause;
          const starts: number[] = [];
          const visit = (n: ts.Node): void => {
            if (ts.isNumericLiteral(n) && Number.isSafeInteger(+n.text)) bounds.push(+n.text, -Number(n.text));
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text !== 'old')
              throw new Error('unsupported contract call ' + n.expression.text);
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'old') {
              if (n.arguments.length !== 1) throw new Error('expected old(expression)');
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
          parameters,
          shapes,
          requires,
          ensures,
          bounds,
          checks: checks.slice(requires.length),
        });
      } catch (error) {
        results.push({ file, name, reason: String(error) });
      }
    }
  }
  return results;
}
