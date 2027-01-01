import ts from 'typescript';
import { commentAfter, typeComment } from './jsdoc-numeric.js';
import { memberKey } from './module-writes.js';
import { commentType } from './syntax.js';

// The literals of a type such as `('low'|'high')`, or undefined for any other
// type. A string of this type is one of the listed values.
export function literalUnion(givenType: ts.TypeNode | undefined): string[] | undefined {
  let type = givenType;
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  if (!type) return;
  const literals: string[] = [];
  for (const t of ts.isUnionTypeNode(type) ? type.types : [type]) {
    if (!ts.isLiteralTypeNode(t) || !ts.isStringLiteral(t.literal)) return;
    literals.push(t.literal.text);
  }
  return literals;
}

/** A literal union as a refinement of a string: its values in JSON, as in `"high"|"low"`. */
export const listedValues = (type: ts.TypeNode | undefined) =>
  literalUnion(type)
    ?.toSorted()
    .map((value) => JSON.stringify(value))
    .join('|');

/**
 * A union of booleans and string literals, such as `boolean | 'class_only'`, as the refinement that `scalarUnion` gives
 * it, or undefined for any other type. A value of it has the sort 'unknown'.
 */
export function booleanOrLiterals(type: ts.TypeNode | undefined): string | undefined {
  const booleans = new Set<string>();
  const strings = new Set<string>();
  const add = (member: ts.TypeNode): boolean => {
    if (ts.isParenthesizedTypeNode(member)) return add(member.type);
    if (ts.isUnionTypeNode(member)) return member.types.every(add);
    if (member.kind === ts.SyntaxKind.BooleanKeyword) booleans.add('true').add('false');
    else if (!ts.isLiteralTypeNode(member)) return false;
    else if (ts.isStringLiteral(member.literal)) strings.add(JSON.stringify(member.literal.text));
    else if (member.literal.kind === ts.SyntaxKind.TrueKeyword) booleans.add('true');
    else if (member.literal.kind === ts.SyntaxKind.FalseKeyword) booleans.add('false');
    else return false;
    return true;
  };
  if (!type || !add(type) || !strings.size || !booleans.size) return;
  const listed = [...strings].toSorted();
  return (booleans.size === 2 ? ['boolean', ...listed] : [...listed, ...booleans]).join('|');
}

/** The two scalar kinds of a number-or-text method input. */
export function numberOrString(type: ts.TypeNode | undefined) {
  if (
    type &&
    ts.isUnionTypeNode(type) &&
    type.types.length === 2 &&
    type.types.some((t) => t.kind === ts.SyntaxKind.NumberKeyword) &&
    type.types.some((t) => t.kind === ts.SyntaxKind.StringKeyword)
  )
    return 'number|string';
}

export function isStringType(type: ts.TypeNode | undefined) {
  return type?.kind === ts.SyntaxKind.StringKeyword || !!literalUnion(type);
}

// The type a JSDoc comment gives a field, at its declaration or assignment.
// TypeScript drops a comment that follows other code on the same line.
// Reading such a field as undeclared would silently make it a number, so only
// types that agree with a number or with its initializer may be lost.
export function declaredType(node: ts.Node) {
  const type = commentType(node) ?? (ts.isExpressionStatement(node) ? commentType(node.expression) : undefined);
  if (type) return type;
  if (ts.isPropertyDeclaration(node) && node.type) return node.type;
  const { text } = node.getSourceFile();
  const before = [
    ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
    ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
  ];
  const lost = typeComment(node, before) ?? commentAfter(node);
  if (!lost || lost.type.trim() === 'number') return;
  const target = ts.isExpressionStatement(node) ? node.expression : node;
  const value = ts.isBinaryExpression(target)
    ? target.right
    : ts.isPropertyDeclaration(target) || ts.isPropertyAssignment(target)
      ? target.initializer
      : undefined;
  if (/^(Array<number>|number\[\])$/.test(lost.type.trim()) && value && ts.isArrayLiteralExpression(value)) return;
  throw new Error('Put the @type comment of ' + node.getText().split(/[=:;]/)[0]!.trim() + ' on its own line');
}

// Reject mixed strings when a method uses this field. The class-wide index
// below must remain usable by methods that only read other fields.
export function checkStringField(name: string, type: ts.TypeNode) {
  let inner = type;
  while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
  if (
    !isStringType(type) &&
    !booleanOrLiterals(type) &&
    (ts.isUnionTypeNode(inner) ? inner.types : [inner]).some(
      (t) => t.kind === ts.SyntaxKind.StringKeyword || (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)),
    )
  )
    throw new Error(
      'Only plain string fields and unions of string literals and booleans are supported. Check the type of ' + name,
    );
}

/** A direct copy of a string parameter at constructor entry also declares a string field. */
export function constructorFieldType(ctor: ts.ConstructorDeclaration, statement: ts.ExpressionStatement) {
  const explicit = declaredType(statement);
  const store = statement.expression;
  if (
    explicit ||
    ctor.body?.statements[0] !== statement ||
    !ts.isBinaryExpression(store) ||
    store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(store.right)
  )
    return explicit;
  const name = store.right.text;
  if (
    ctor.parameters.some((p) => !!p.initializer || !ts.isIdentifier(p.name)) ||
    ctor.body.statements.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === name)
  )
    return;
  const parameter = ctor.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name);
  if (
    !parameter ||
    parameter.initializer ||
    parameter.dotDotDotToken ||
    parameter.questionToken ||
    ts.getJSDocParameterTags(parameter).some((tag) => tag.isBracketed)
  )
    return;
  const type = commentType(parameter);
  if (type?.kind === ts.SyntaxKind.StringKeyword) return type;
}

export function stringFields(cls: ts.ClassDeclaration) {
  const fields = new Set<string>();
  const other = new Set<string>();
  const domains = new Map<string, string>();
  function declare(name: string, type: ts.TypeNode | undefined) {
    if (!type) return;
    const string = isStringType(type);
    const domain = String(listedValues(type));
    if ((string ? other : fields).has(name) || (string && (domains.get(name) ?? domain) !== domain))
      throw new Error('Conflicting field types for ' + name);
    if (string) domains.set(name, domain);
    (string ? fields : other).add(name);
  }
  for (const m of cls.members) {
    if (ts.isPropertyDeclaration(m) && !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static))
      declare(memberKey(m.name) ?? m.name.getText(), declaredType(m));
    if (!ts.isConstructorDeclaration(m)) continue;
    for (const s of m.body?.statements ?? []) {
      if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) continue;
      const target = s.expression.left;
      if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) continue;
      declare(target.name.text, constructorFieldType(m, s));
    }
  }
  return fields;
}

// Contracts describe arguments after defaults have been applied. An omitted
// string gets an existing, stable string field, without new side effects.
export function stringDefault(param: ts.ParameterDeclaration, fields: ReadonlySet<string>) {
  const value = param.initializer;
  return (
    value &&
    commentType(param)?.kind === ts.SyntaxKind.StringKeyword &&
    ts.isPropertyAccessExpression(value) &&
    !value.questionDotToken &&
    value.expression.kind === ts.SyntaxKind.ThisKeyword &&
    fields.has(value.name.text)
  );
}
