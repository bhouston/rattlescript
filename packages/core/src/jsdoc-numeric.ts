import { mathConstant } from './numeric-limits.js';
import { integerInRange } from './verified-es.js';
import { integerDomain } from '@verifyscript/ir';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** Editor types that declare the numeric names globally. */
export const globalTypes = fileURLToPath(new URL('../jsdoc.d.ts', import.meta.url));

const names = new Set([
  'int',
  'float32',
  'float64',
  'uint8',
  'uint32',
  'NonNegativeInteger',
  'FiniteNumber',
  'NormalizedFloat',
]);

const numericWord = new RegExp('\\b(?:' + [...names].join('|') + ')\\b', 'g');

/** The JSDoc type of a name in a file. */
export function typedef({ file, name }: { file: ts.SourceFile; name: string }) {
  for (const node of [...file.statements, file.endOfFileToken])
    for (const doc of node.getChildren(file).filter(ts.isJSDoc))
      for (const tag of doc.tags ?? [])
        if ((ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) && tag.name?.getText() === name) return tag;
}

/** The code whose name an `@enum`, or a `@typedef` or `@callback` without a name, gives to a type. */
export function unnamedType(node: ts.Node) {
  const unnamed =
    ts.isJSDocEnumTag(node) || ((ts.isJSDocTypedefTag(node) || ts.isJSDocCallbackTag(node)) && !node.fullName);
  return unnamed ? ts.getNameOfJSDocTypedef(node as ts.JSDocTypedefTag) : undefined;
}

const bindings = new WeakMap<ts.SourceFile, Set<string>>();
// Every type name the module binds.
function boundTypes(source: ts.SourceFile) {
  const cached = bindings.get(source);
  if (cached) return cached;
  const bound = new Set<string>();
  bindings.set(source, bound);
  function add(name: ts.MemberName | undefined) {
    if (name) bound.add(name.text);
  }
  function imports(clause: ts.ImportClause | undefined) {
    add(clause?.name);
    const bindings = clause?.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) add(bindings.name);
    else for (const member of bindings.elements) add(member.name);
  }
  // Any comment can declare a type, also one inside a function.
  function declared(node: ts.Node) {
    if (ts.isClassDeclaration(node)) add(node.name);
    if (ts.isJSDocTypedefTag(node) || ts.isJSDocCallbackTag(node)) add(node.name);
    add(unnamedType(node));
    if (ts.isTypeParameterDeclaration(node)) add(node.name);
    if (ts.isJSDocImportTag(node)) imports(node.importClause);
    node.getChildren(source).forEach(declared);
  }
  for (const statement of [...source.statements, source.endOfFileToken]) {
    if (ts.isImportDeclaration(statement)) imports(statement.importClause);
    declared(statement);
  }
  return bound;
}

// A name introduced for code: a variable, parameter, import, function, class,
// enum or namespace. Property names, labels and types introduce none.
export function bindingName(node: ts.Identifier) {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassLike(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isModuleDeclaration(parent) ||
      ts.isImportEqualsDeclaration(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportSpecifier(parent)) &&
    parent.name === node
  );
}

const values = new WeakMap<ts.SourceFile, Set<string>>();
// The names that top-level code binds. In JavaScript, `require`, an enum tag and a function that is a constructor make a
// type of one. TypeScript decides which, so each counts where a type is expected, except a function without a sign of that.
function boundValues(source: ts.SourceFile) {
  const cached = values.get(source);
  if (cached) return cached;
  const bound = new Set<string>();
  values.set(source, bound);
  function visit(node: ts.Node) {
    const plain = (fn: ts.FunctionDeclaration, name: string) =>
      !/\bthis\b|@(?:class|constructor)\b/.test(fn.getFullText(source)) &&
      !new RegExp('(?<![\\w$])' + name.replaceAll('$', '\\$') + '\\s*[.[]').test(source.text);
    if (ts.isIdentifier(node) && bindingName(node))
      if (!ts.isFunctionDeclaration(node.parent) || !plain(node.parent, node.text)) bound.add(node.text);
    if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, visit);
    else if (node.name) visit(node.name);
  }
  visit(source);
  return bound;
}

function shadowed(name: string) {
  return new Error(
    'Shadowed ' + (names.has(name) ? 'numeric' : 'library') + ' type ' + name + ' is unsupported in isolated mode',
  );
}

// An isolated projection drops imports, classes, typedefs and other code. Reject
// one that uses a name they bind before a user-defined type can be mistaken for
// a numeric type or for a type of a contract pack or of TypeScript. The projection
// must already hold its contract clauses as code, since comments are ignored
// apart from their JSDoc types.
export function checkNumericBindings(
  file: string,
  projection: string,
  sources: Iterable<ts.SourceFile>,
  packTypes: ReadonlySet<string> = new Set(),
): void {
  const known = (name: string) => names.has(name) || packTypes.has(name);
  const bound = new Set([...sources].flatMap((source) => [...boundTypes(source)].filter(known)));
  const used = new Set([...sources].flatMap((source) => [...boundValues(source)].filter(known)));
  if (!bound.size && !used.size) return;
  const parse = (text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const docs: string[] = [];
  function comment(pos: number, end: number) {
    if (projection.startsWith('/**', pos)) docs.push(projection.slice(pos, end));
  }
  function visit(node: ts.Node, givenProse: boolean) {
    let prose = givenProse;
    if (ts.isJSDoc(node)) prose = true;
    else if (ts.isTypeNode(node)) prose = false;
    // Numeric names exist only as types. A pack can also declare a value, such
    // as a constructor, so every identifier with the name of a pack type counts.
    if (
      ts.isIdentifier(node) &&
      ((bound.has(node.text) && packTypes.has(node.text) && !prose) ||
        ((bound.has(node.text) || used.has(node.text)) && ts.isTypeReferenceNode(node.parent)))
    )
      throw shadowed(node.text);
    for (const child of node.getChildren()) visit(child, prose);
  }
  function collect(node: ts.Node) {
    if (ts.isJSDoc(node)) return;
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(projection, node.pos, comment);
      ts.forEachTrailingCommentRange(projection, node.end, comment);
    }
    for (const child of node.getChildren()) collect(child);
  }
  const code = parse(projection);
  visit(code, false);
  // TypeScript leaves JSDoc on the same line as the preceding token unattached.
  // Parsed on their own, all the comments attach to the end of the file.
  collect(code);
  visit(parse(docs.join('\n')), true);
}

/** The identifiers that a name or a pattern binds. */
export const boundNames = (name: ts.BindingName): ts.Identifier[] =>
  ts.isIdentifier(name)
    ? [name]
    : [...name.elements].flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));

// The names of the variables and functions at the top level of a module.
function topLevelValues(source: ts.SourceFile) {
  const values = new Set<string>();
  const add = (name: ts.BindingName) => boundNames(name).forEach(({ text }) => values.add(text));
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) add(statement.name);
    if (ts.isVariableStatement(statement)) for (const { name } of statement.declarationList.declarations) add(name);
  }
  return values;
}

// Module-local types keep ordinary TS files and their diagnostics untouched.
// Append rather than prepend so that original source locations remain valid.
// TypeScript exports every typedef but no import, so an import cannot reach another module.
// Only a typedef can share its name with an exported value. `generatedType` recognizes its uses elsewhere.
const generated = new WeakMap<ts.SourceFile, number>();
export function withNumericTypes(
  source: ts.SourceFile,
  options: ts.ScriptTarget | ts.CreateSourceFileOptions = ts.ScriptTarget.ES2022,
): ts.SourceFile {
  const needed = new Set(source.text.match(numericWord));
  if (!needed.size) return source;
  for (const name of boundTypes(source)) needed.delete(name);
  if (!needed.size) return source;
  const values = topLevelValues(source);
  const text =
    source.text +
    [...needed]
      .map((name) =>
        values.has(name)
          ? '\n/** @typedef {number} ' + name + ' */'
          : '\n/** @import { ' + name + " } from '@verifyscript/core' */",
      )
      .join('');
  const result = ts.createSourceFile(source.fileName, text, options, true, ts.ScriptKind.JS);
  generated.set(result, source.text.length);
  return result;
}

/** Whether a declaration is a numeric type that `withNumericTypes` added to its file. */
export function generatedType(declaration: ts.Declaration) {
  const start = generated.get(declaration.getSourceFile());
  return ts.isJSDocTypedefTag(declaration) && start !== undefined && declaration.pos >= start;
}

export function knownNumericType(name: string) {
  return names.has(name) ? name : undefined;
}

export function packType(type: ts.TypeNode | undefined) {
  if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments)
    return knownNumericType(type.typeName.text);
}

const commentsAfter = (node: ts.Node, pos: number) =>
  // The file may start with a comment, which TypeScript does attach.
  (pos ? ts.getTrailingCommentRanges(node.getSourceFile().text, pos) : undefined) ?? [];

// The first of the JSDoc comments that has one of the tags, with the type it names.
// A tag starts its line or has its type in braces. Anything else is prose.
export function typeComment(node: ts.Node, comments: readonly ts.TextRange[], tags = 'type') {
  const { text } = node.getSourceFile();
  const tag = new RegExp('(?:^/?[\\s*]*|\\s(?=@\\w+\\s*\\{))@(' + tags + ')(?![\\w-])\\s*(?:\\{([^}]*)\\})?', 'm');
  for (const { pos, end } of comments) {
    const comment = text.slice(pos, end);
    const match = comment.startsWith('/**') && tag.exec(comment);
    if (!match) continue;
    // A one-line comment with only a line break or a closing brace after it is about the code before it.
    const trails = !comment.includes('\n') && /^[ \t]*(?:[\r\n}]|$)/.test(text.slice(end));
    return { tag: match[1]!, type: match[2] ?? '', trails };
  }
}

export function commentAfter(node: ts.Node) {
  const found = typeComment(node, commentsAfter(node, node.end));
  return found?.trails ? found : undefined;
}

// TypeScript reads only the last of several JSDoc comments, except those that define a type or an overload. The last one
// can replace the type of an earlier one. If it has none, a numeric type is lost.
function hiddenType(node: ts.Node, tags: string): string | undefined {
  const comments = (node as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc ?? [];
  if (comments.length < 2 || typeComment(node, comments.slice(-1), tags)) return;
  const own = comments.filter(({ tags }) => !tags?.some((t) => /^(typedef|callback|overload)$/.test(t.tagName.text)));
  const found = own.map((comment) => typeComment(node, [comment], tags)).find((type) => type?.type.match(numericWord));
  return found && `Only the last JSDoc comment before a declaration is read. Put the @${found.tag} in that one`;
}

// TypeScript attaches a comment to a declaration only if it starts on its own
// line, so a type after `{` or `;` would be ignored. Find one that belongs to a
// checked function. Comments directly before a name, a parameter or a cast are attached.
export function lostSignature(fn: ts.SignatureDeclaration): string | undefined {
  const arrow = ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent);
  const tags = 'param|arg|argument|returns?' + (arrow || ts.isAccessor(fn) ? '|type' : '');
  const owner = arrow ? fn.parent.parent.parent : fn;
  // A parameter without a type is an error of its own.
  const hidden = hiddenType(owner, 'returns?' + (ts.isAccessor(fn) ? '|type' : ''));
  if (hidden) return hidden;
  const found = typeComment(fn, commentsAfter(fn, owner.pos), tags);
  if (!found) return;
  const name = (arrow ? (fn.parent as ts.VariableDeclaration) : fn).name?.getText() ?? 'the constructor';
  return 'Put the @' + found.tag + ' comment of ' + name + ' on its own line';
}

const general = 'Put the @type comment on its own line before the declaration';

/** The numeric type in an annotation that says more than `number` does, such as `uint8` in `uint8 | null`. */
export function numericClaim(type: ts.Node | undefined): string | undefined {
  if (!type) return;
  const name = ts.isImportTypeNode(type) ? jsdocNumericName(type) : packType(type as ts.TypeNode);
  if (name) return name === 'float64' ? undefined : name;
  const alias =
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    typedef({ file: type.getSourceFile(), name: type.typeName.text });
  const meaning = alias && ts.isJSDocTypedefTag(alias) && alias.typeExpression;
  // The fields of an object have checks of their own. TypeScript rejects an alias of itself in any other type.
  if (meaning && ts.isJSDocTypeExpression(meaning) && !ts.isTypeLiteralNode(meaning.type))
    return numericClaim(meaning.type);
  return ts.forEachChild(type, numericClaim);
}

/** The value of an expression of literals and operators. */
function closedValue(node: ts.Expression): number {
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isParenthesizedExpression(node)) return closedValue(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) return -closedValue(node.operand);
  const constant = mathConstant(node);
  if (constant !== undefined) return constant;
  if (!ts.isBinaryExpression(node)) throw new Error('Expected a closed numeric expression');
  const [left, right] = [closedValue(node.left), closedValue(node.right)];
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- a closed expression has no other operators
  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.PlusToken:
      return left + right;
    case ts.SyntaxKind.MinusToken:
      return left - right;
    case ts.SyntaxKind.AsteriskToken:
      return left * right;
    case ts.SyntaxKind.SlashToken:
      return left / right;
    case ts.SyntaxKind.LessThanLessThanToken:
      return left << right;
    case ts.SyntaxKind.BarToken:
      return left | right;
    default:
      throw new Error('Expected a closed numeric expression');
  }
}

/** Whether a number is a value of a numeric type. */
function fits(value: number, type: string) {
  const domain = integerDomain(type);
  if (domain) return integerInRange(value, domain.min, domain.max);
  if (type === 'float32') return Object.is(Math.fround(value), value);
  return Number.isFinite(value) && (type === 'FiniteNumber' || (0 <= value && value <= 1));
}

/** Whether an expression of literals and operators has a value of a numeric type, or undefined for any other one. */
export function constantFits(node: ts.Expression, type: string): boolean | undefined {
  try {
    return fits(closedValue(node), type);
  } catch {
    return undefined;
  }
}

/** Whether each value of a numeric type is one of another. */
export function typeFits(from: string, to: string) {
  const [own, other] = [integerDomain(from), integerDomain(to)];
  if (own) return other ? other.min <= own.min && own.max <= other.max : to === 'FiniteNumber';
  return from === to || (from === 'NormalizedFloat' && to === 'FiniteNumber');
}

/** Why the declared type of a module constant is wrong or lost. The text of its value is closed. */
export function constantClaim(d: ts.VariableDeclaration, text: string): string | undefined {
  const name = numericClaim(ts.getJSDocType(d) ?? ts.getJSDocSatisfiesTag(d)?.typeExpression.type);
  const lost = lostStatementType(d.parent.parent as ts.VariableStatement);
  if (!name) return lost;
  const [statement] = ts.createSourceFile('value.js', `(${text})`, ts.ScriptTarget.ES2022, true).statements;
  const value = closedValue((statement as ts.ExpressionStatement).expression);
  return fits(value, name) ? lost : `${d.name.getText()} is ${value}, which is not a value of ${name}`;
}

// TypeScript accepts any number for these types, and no check covers a cast.
function uncheckedCast(node: ts.Node): string | undefined {
  const cast = ts.isParenthesizedExpression(node) && ts.getJSDocTypeTag(node);
  const tag =
    cast || ((ts.isParenthesizedExpression(node) || ts.isVariableDeclaration(node)) && ts.getJSDocSatisfiesTag(node));
  const name = tag ? numericClaim(tag.typeExpression.type) : undefined;
  return (
    name &&
    `${cast ? 'A cast to' : '@satisfies with'} ${name} is not checked. In a function, give the value to a const with that @type instead`
  );
}

/** Why a type of a parameter or the result of a callback is lost. */
function lostCallbackType(node: ts.Node): string | undefined {
  if (ts.isParameter(node)) {
    const after = [
      ...commentsAfter(node, node.end),
      ...(ts.getLeadingCommentRanges(node.getSourceFile().text, node.end) ?? []),
    ];
    if (typeComment(node, after)) return `Put the @type comment of ${node.name.getText()} directly before its name`;
    return hiddenType(node, 'type');
  }
  if (!ts.isArrowFunction(node)) return;
  const whole = ts.getJSDocTypeTag(node) ?? ts.getJSDocSatisfiesTag(node);
  const name = whole && numericClaim(whole.typeExpression.type);
  if (name)
    return `${name} in the type of a whole callback is not checked. Give each parameter its own @type, and the result a @returns`;
  return hiddenType(node, 'param|arg|argument') ?? hiddenType(node, 'returns?');
}

/** Why a type on a module constant or in its value is lost. */
export function lostConstantType(node: ts.Statement): string | undefined {
  const visit = (child: ts.Node): string | undefined => uncheckedCast(child) ?? ts.forEachChild(child, visit);
  return lostStatementType(node) ?? visit(node);
}

export function lostStatementType(node: ts.Statement): string | undefined {
  const hidden = hiddenType(node, 'type');
  if (hidden) return hidden;
  const found = typeComment(node, commentsAfter(node, node.pos));
  if (!found) return;
  const name = ts.isVariableStatement(node) && node.declarationList.declarations[0]!.name.getText();
  return name && !found.trails ? 'Put the @type comment of ' + name + ' on its own line' : general;
}

export function lostType(fn: ts.FunctionLikeDeclaration): { node: ts.Node; message: string } | undefined {
  function visit(node: ts.Node): { node: ts.Node; message: string } | undefined {
    if (ts.isVariableDeclarationList(node) && !ts.isVariableStatement(node.parent)) {
      const before = ts.getLeadingCommentRanges(node.getSourceFile().text, node.pos) ?? [];
      if (typeComment(node, [...commentsAfter(node, node.pos), ...before]))
        return {
          node,
          message: 'Put the @type comment of ' + node.declarations[0]!.name.getText() + ' directly before its name',
        };
    } else if (ts.isStatement(node)) {
      const message = lostStatementType(node);
      if (message) return { node, message };
      if (ts.isBlock(node) && typeComment(node, commentsAfter(node, node.statements.end)))
        return { node, message: general };
    }
    const lost = uncheckedCast(node) ?? lostCallbackType(node);
    if (lost) return { node, message: lost };
    return ts.forEachChild(node, visit);
  }
  const message = lostSignature(fn);
  return message ? { node: fn, message } : fn.body && visit(fn.body);
}

export function rejectLostType(fn: ts.FunctionLikeDeclaration) {
  const lost = lostType(fn);
  if (lost) throw new Error(lost.message);
}

// Isolated projections work from syntax before the checker is available.
export function jsdocNumericName(type: ts.TypeNode | undefined): string | undefined {
  if (!type) return;
  if (ts.isTypeReferenceNode(type)) {
    const name = packType(type);
    const source = type.getSourceFile();
    if (name && (boundTypes(source).has(name) || boundValues(source).has(name))) throw shadowed(name);
    return name;
  }
  if (
    ts.isImportTypeNode(type) &&
    ts.isLiteralTypeNode(type.argument) &&
    ts.isStringLiteral(type.argument.literal) &&
    type.argument.literal.text === '@verifyscript/core' &&
    type.qualifier &&
    ts.isIdentifier(type.qualifier) &&
    !type.typeArguments &&
    !type.isTypeOf
  )
    return knownNumericType(type.qualifier.text);
}

export function numericAnnotationName(type: ts.TypeNode | undefined, checker: ts.TypeChecker): string | undefined {
  if (!type || ts.isImportTypeNode(type)) return jsdocNumericName(type);
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
  // A constant or function can share the name of the type.
  const binding = checker
    .getSymbolAtLocation(type.typeName)
    ?.declarations?.find((d) => ts.isJSDocTypedefTag(d) || ts.isTypeAliasDeclaration(d) || ts.isImportSpecifier(d));
  if (!binding) return;
  if (ts.isJSDocTypedefTag(binding)) return generatedType(binding) ? packType(type) : undefined;
  // The editor types of this package declare the same names globally.
  if (ts.isTypeAliasDeclaration(binding) && resolve(binding.getSourceFile().fileName) === globalTypes)
    return packType(type);
  if (!ts.isImportSpecifier(binding)) return;
  const module = binding.parent.parent.parent.moduleSpecifier;
  if (ts.isStringLiteral(module) && module.text === '@verifyscript/core')
    return knownNumericType((binding.propertyName ?? binding.name).text);
}
