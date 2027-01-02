import { isEntryDeclaration } from './entry-value.js';
import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript';
import { mapEntries } from './module-maps.js';
import { proofImport } from './proof-imports.js';
import {
  iterationTable,
  recordSearch,
  copiedRows,
  projectedPairs,
  arrowIn,
  filledTable,
  frozenValue,
  moduleView,
  onlyTested,
  tableOf,
  tableProblem,
  unwrap,
  type Table,
} from './constant-tables.js';
import {
  assetDeclaration,
  assetExtension,
  assetFile,
  builtIn,
  compilesTo,
  extensionOf,
  implementationFile,
  javascriptFile,
  mapped,
  pathCandidates,
  relativePath,
  urlScripts,
} from './extensions.js';
import { knownNumericType, lostConstantType } from './jsdoc-numeric.js';
import type { LoweredMethod } from './method-lowering.js';
import type { LibraryImports } from './library-imports.js';
import { viewOf } from './library.js';
import { namedWrites, usesEval, wrapper } from './module-writes.js';
import { bindingOf, bindingsOf, namesOf } from './scopes.js';
import { assigned } from './untrusted.js';
import { isNative, proofOnly, commentType } from './syntax.js';
import { contractTag, marker } from './contract-expression.js';
import { enumUnsupported, fail, namespaceUnsupported, Unsupported } from './unsupported.js';
import { shownName } from './object-methods.js';
import { contains, isModule, letProblem, numberVariable, varProblem } from './var-scope.js';

// Top-level constants and parameter defaults. Every operand is a literal,
// an earlier constant or a global Math or Number member, so evaluation is
// closed, has no effects and cannot throw. Uses inline the initializer, so
// each function interprets it in its own numeric mode with the usual checks.
export type Constants = Set<ts.Declaration>;

// Only plain properties of the global object. A default, rest or computed
// name could run code when the module initializes.
export function mathPattern(d: ts.VariableDeclaration) {
  const receiver = d.initializer;
  if (
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !ts.isObjectBindingPattern(d.name) ||
    !receiver ||
    !ts.isIdentifier(receiver) ||
    receiver.text !== 'Math' ||
    bindingsOf(receiver).length ||
    !d.name.elements.every(
      (e) =>
        !e.dotDotDotToken &&
        !e.initializer &&
        ts.isIdentifier(e.name) &&
        (!e.propertyName || ts.isIdentifier(e.propertyName)),
    )
  )
    return;
  return { receiver, elements: d.name.elements };
}

export function mathBinding(node: ts.Expression, checker: ts.TypeChecker, constants: Constants) {
  if (!ts.isIdentifier(node)) return;
  const entry = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!entry || !ts.isBindingElement(entry) || !constants.has(entry)) return;
  const d = entry.parent.parent;
  if (!ts.isVariableDeclaration(d)) return;
  const pattern = mathPattern(d);
  if (pattern) return { receiver: pattern.receiver, method: (entry.propertyName ?? entry.name).getText() };
}

/** The constant that a name or a member of a module such as `m.LIMIT` means, also through imports and re-exports. */
export function namedConstant(node: ts.Node, checker: ts.TypeChecker, constants: Constants) {
  if (ts.isPropertyAccessExpression(node)) {
    // A value with the type of a module is not the module.
    const owner = node.questionDotToken ? undefined : resolveSymbol(node.expression, checker);
    if (!owner || !(owner.flags & ts.SymbolFlags.Module)) return;
  } else if (!ts.isIdentifier(node)) return;
  const declaration = resolveSymbol(node, checker)?.valueDeclaration;
  return declaration && ts.isVariableDeclaration(declaration) && constants.has(declaration) ? declaration : undefined;
}

// Resolve only numeric literals. A literal *type* can lie (a cast or a declaration
// file), and running arbitrary expressions here would bypass the numeric policy.
function moduleTable(
  d: ts.VariableDeclaration,
  checker: ts.TypeChecker,
  constants: Constants,
  files?: ReadonlySet<ts.SourceFile>,
): Table | string | undefined {
  if (
    d.initializer &&
    ((ts.isArrayLiteralExpression(d.initializer) && !d.initializer.elements.length) ||
      (ts.isObjectLiteralExpression(d.initializer) && !d.initializer.properties.length))
  ) {
    const table = filledTable(d);
    if (table) return table;
  }
  const specialized = moduleView(d) ?? recordSearch(d);
  if (specialized) return specialized;
  if (d.initializer && ts.isIdentifier(d.initializer)) {
    const source = namedConstant(d.initializer, checker, constants);
    if (!source || source.getSourceFile() !== d.getSourceFile() || source.end > d.pos) return;
    const table = moduleTable(source, checker, constants, files);
    return typeof table === 'object' &&
      table.kind === 'object' &&
      table.entries.every(({ value }) => closed(value, checker, constants))
      ? table
      : undefined;
  }
  const numericKey = (key: ts.Expression) => {
    let value = unwrap(key);
    if (ts.isIdentifier(value)) {
      const declaration = resolveSymbol(value, checker)?.valueDeclaration;
      if (
        !declaration ||
        !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name) ||
        !declaration.initializer ||
        !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
      )
        return;
      // Imports can precede their source file in the project file list.
      const source = declaration.getSourceFile();
      if (
        !constants.has(declaration) &&
        !(
          files?.has(source) &&
          source !== d.getSourceFile() &&
          !source.isDeclarationFile &&
          ts.isSourceFile(declaration.parent.parent.parent) &&
          !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient)
        )
      )
        return;
      value = unwrap(declaration.initializer);
    }
    const negative =
      ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken ? value.operand : undefined;
    const digits = negative ?? value;
    if (!ts.isNumericLiteral(digits)) return;
    const n = Number(digits.text);
    return Number.isSafeInteger(n) ? String(negative ? -n : n) : undefined;
  };
  const table = tableOf(d, numericKey, (value) => {
    const file = namedConstant(value, checker, constants)?.getSourceFile();
    return file === d.getSourceFile() ? constantTable(value, checker, constants) : undefined;
  });
  if (typeof table === 'object' && !isNative(d.getSourceFile())) return copiedRows(d, table) ?? table;
  const init = d.initializer;
  if (
    typeof table === 'string' &&
    init &&
    ts.isNewExpression(init) &&
    init.expression.getText() === 'Map' &&
    init.arguments?.length === 1
  ) {
    const entries = mapEntries(unwrap(init.arguments[0]!), (id) => {
      const source = namedConstant(id, checker, constants);
      if (!source || source.end > d.pos || source.getSourceFile() !== d.getSourceFile()) return;
      // Only expand direct literal tables. Chaining repeated spreads can grow exponentially.
      const input = tableOf(source);
      return typeof input === 'object' ? input : undefined;
    });
    if (entries) return { kind: 'Map', entries, frozen: false };
  }
  return table;
}

function helperFields(node: ts.ObjectLiteralExpression, checker: ts.TypeChecker) {
  const file = node.getSourceFile();
  const helpers = new Map<string, ts.Declaration>();
  for (const field of node.properties) {
    const value =
      ts.isShorthandPropertyAssignment(field) && !field.objectAssignmentInitializer
        ? field.name
        : ts.isPropertyAssignment(field) && ts.isIdentifier(field.initializer)
          ? field.initializer
          : undefined;
    if (
      !value ||
      !field.name ||
      !ts.isIdentifier(field.name) ||
      field.name.text === '__proto__' ||
      helpers.has(field.name.text)
    )
      return;
    const target = resolveSymbol(value, checker)?.valueDeclaration;
    if (!target || target.getSourceFile() !== file) return;
    if (ts.isFunctionDeclaration(target) && ts.isSourceFile(target.parent) && target.name && target.body) {
      if (
        contains(target, (n) => n.kind === ts.SyntaxKind.ThisKeyword) ||
        namesOf(file)
          .get(target.name.text)
          ?.some((id) => assigned(id) && valueSymbol(id, checker)?.valueDeclaration === target)
      )
        return;
    } else if (
      !inertArrowBinding(target) ||
      !(target.parent.flags & ts.NodeFlags.Const) ||
      !ts.isSourceFile(target.parent.parent.parent) ||
      target.end > node.pos
    )
      return;
    helpers.set(field.name.text, target);
  }
  if (usesEval(file)) return;
  return helpers;
}

/** Explain why the check cannot rely on the properties of a mutable default export. */
export function mutableHelpers(d: ts.ExportAssignment, checker: ts.TypeChecker) {
  const node = unwrap(d.expression);
  if (!d.isExportEquals && ts.isObjectLiteralExpression(node) && node.properties.length && helperFields(node, checker))
    return 'An importer can replace a function on the default export. Use export default Object.freeze({ ... }) or export the functions by name';
}

/** A private table of named functions, a frozen export or a default with all consumers checked. */
export function helperObject(
  d: ts.Declaration | undefined,
  checker: ts.TypeChecker,
  consumers?: readonly ts.SourceFile[],
) {
  if (!d || !(ts.isVariableDeclaration(d) || ts.isExportAssignment(d))) return;
  if (
    ts.isVariableDeclaration(d) &&
    (!ts.isIdentifier(d.name) ||
      !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) ||
      !ts.isSourceFile(d.parent.parent.parent))
  )
    return;
  const initializer = ts.isVariableDeclaration(d) ? d.initializer : d.expression;
  const literal = initializer && frozenValue(initializer);
  if (!literal || !ts.isObjectLiteralExpression(literal.node) || !literal.node.properties.length) return;
  const file = d.getSourceFile();
  const helpers = helperFields(literal.node, checker);
  if (!helpers) return;
  if (literal.frozen) return helpers;
  if (ts.isExportAssignment(d) && !d.isExportEquals && consumers?.includes(file)) {
    const directCall = (use: ts.Node) => {
      const access = use.parent;
      return (
        ts.isPropertyAccessExpression(access) &&
        access.expression === use &&
        helpers.has(access.name.text) &&
        ts.isCallExpression(access.parent) &&
        access.parent.expression === access
      );
    };
    if (!otherUse(d, checker, consumers, directCall, true)) return helpers;
  }
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !isModule(file, checker) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export
  )
    return;
  // Every use must be a direct call. Even returning the object could expose
  // a write in another module or through another alias.
  for (const use of namesOf(file).get(d.name.text) ?? []) {
    if (use === d.name || !bindingsOf(use).includes(d.name)) continue;
    const access = use.parent;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== use ||
      !helpers.has(access.name.text) ||
      !ts.isCallExpression(access.parent) ||
      access.parent.expression !== access
    )
      return;
  }
  return helpers;
}

/** Whether an expression reads a field of a constant object by its name, and the value of the field is known. */
function constantField(node: ts.Expression, checker: ts.TypeChecker, constants: Constants): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  const table = constantTable(unwrap(node.expression), checker, constants);
  const field = table?.kind === 'object' && table.entries.findLast(({ name }) => name === node.name.text);
  return !!field && closed(field.value, checker, constants);
}

/** The contents of a constant that is a lookup table. */
export function constantTable(node: ts.Node, checker: ts.TypeChecker, constants: Constants): Table | undefined {
  const d = namedConstant(node, checker, constants);
  const table = d && moduleTable(d, checker, constants);
  return typeof table === 'object' ? table : undefined;
}

/**
 * An imported constant array can occupy a field without making its contents known.
 * Require the actual initializer, since a type alone cannot rule out a callable
 * property that could receive the object as `this` and mutate its other fields.
 */
export function importedArray(value: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isIdentifier(value)) return false;
  const symbol = checker.getSymbolAtLocation(value);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return false;
  const d = checker.getAliasedSymbol(symbol).valueDeclaration;
  return (
    !!d &&
    ts.isVariableDeclaration(d) &&
    ts.isIdentifier(d.name) &&
    !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) &&
    !!d.initializer &&
    ts.isArrayLiteralExpression(unwrap(d.initializer))
  );
}

/**
 * The names that a calculated key can have, if they are certain. A cast, a type predicate or a value of type `any` can
 * give a variable another one, so its values count too. Only the callers of a function with a contract have to
 * respect the types of its parameters.
 */
function keyNames(key: ts.Expression, checker: ts.TypeChecker, seen: readonly ts.Node[] = []): string[] | undefined {
  if (ts.isStringLiteralLike(key)) return [key.text];
  if (ts.isParenthesizedExpression(key)) return keyNames(key.expression, checker, seen);
  if (ts.isConditionalExpression(key)) {
    const [yes, no] = [keyNames(key.whenTrue, checker, seen), keyNames(key.whenFalse, checker, seen)];
    return yes && no && [...yes, ...no];
  }
  const symbol = ts.isIdentifier(key) ? checker.getSymbolAtLocation(key) : undefined;
  // A `var` can have several declarations, each with a value.
  const [d, ...others] = symbol?.declarations ?? [];
  if (!symbol || !d || others.length || seen.includes(d)) return;
  if (!(ts.isVariableDeclaration(d) || ts.isParameter(d)) || !ts.isIdentifier(d.name)) return;
  const { name, initializer } = d;
  const type = checker.getTypeOfSymbol(symbol);
  const members = type.isUnion() ? type.types : [type];
  if (!members.every((member) => member.isStringLiteral())) return;
  const known = (value: ts.Expression) => !!keyNames(value, checker, [...seen, d]);
  const given = ts.isParameter(d) ? !!(d.type ?? ts.getJSDocType(d)) && hasContract(d.parent, checker) : !!initializer;
  const writes = namesOf(d.getSourceFile())
    .get(name.text)!
    .filter((use) => use !== name && assigned(use) && bindingsOf(use).includes(name));
  if (
    given &&
    (!initializer || known(initializer)) &&
    writes.every(
      ({ parent }) =>
        ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && known(parent.right),
    )
  )
    return members.map((member) => (member as ts.StringLiteralType).value);
}

/** Why the contents of a lookup table are unknown, or undefined if they are known. */
function unknownTable(
  d: ts.VariableDeclaration,
  table: Table | string,
  checker: ts.TypeChecker,
  constants: Constants,
  checkedConsumers = false,
) {
  if (typeof table === 'object' && (iterationTable(d, table) || projectedPairs(d))) return;
  return typeof table === 'string'
    ? table
    : tableProblem(
        d,
        table,
        (value) =>
          closed(value, checker, constants) ||
          (table.kind === 'object' &&
            (value.kind === ts.SyntaxKind.NullKeyword ||
              ts.isRegularExpressionLiteral(value) ||
              importedArray(value, checker) ||
              !!arrowIn(value) ||
              (!isNative(d.getSourceFile()) &&
                ts.isArrayLiteralExpression(value) &&
                value.elements.every((e) => closed(e, checker, constants))))),
        (value) => inexactPower(value, checker, constants),
        (key) => keyNames(key, checker),
        table.kind === 'object' && table.entries.every(({ value }) => closed(value, checker, constants)),
        checkedConsumers,
      );
}

const scalarKeywords = new Set([
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.StringKeyword,
]);
const initialize =
  'Initialize it with literals, operators, earlier constants of its file and Math or Number members, or pass its value as a parameter';

/** A tagged template whose runtime tag is the standard String.raw. */
export function isRawTemplate(node: ts.Node, checker: ts.TypeChecker): node is ts.TaggedTemplateExpression {
  return (
    ts.isTaggedTemplateExpression(node) &&
    ts.isPropertyAccessExpression(node.tag) &&
    node.tag.name.text === 'raw' &&
    ts.isIdentifier(node.tag.expression) &&
    node.tag.expression.text === 'String' &&
    builtIn(checker.getSymbolAtLocation(node.tag.expression)?.valueDeclaration) &&
    !!checker.getSymbolAtLocation(node.tag.name)?.declarations?.every(builtIn)
  );
}

/** The longest text that `constantText` calculates. */
const longest = 10_000;

/**
 * The text of an expression of string literals, templates, sums, `join`, the source of regular expressions and
 * constants. The initializer of a constant gives the position `before` which the constants of its file have to be
 * initialized. A module can run before one that it imports, so it cannot use imported ones.
 */
export function constantText(
  given: ts.Expression,
  checker: ts.TypeChecker,
  constants: Constants,
  before?: number,
): string | undefined {
  const node = unwrap(given);
  const recurse = (e: ts.Expression) => constantText(e, checker, constants, before);
  const joined = (parts: (string | undefined)[], separator = '') => {
    const text = parts.includes(undefined) ? undefined : parts.join(separator);
    return text !== undefined && text.length <= longest ? text : undefined;
  };
  const constantOf = (e: ts.Expression) => {
    const d = namedConstant(unwrap(e), checker, constants);
    return d && (before === undefined || (d.getSourceFile() === e.getSourceFile() && d.end <= before)) ? d : undefined;
  };
  // A number has its text only next to a text.
  const part = (e: ts.Expression) =>
    recurse(e) ??
    (ts.isNumericLiteral(unwrap(e)) || constantOf(e) ? integer(unwrap(e), checker, constants)?.toString() : undefined);
  // A raw segment preserves escapes, but JavaScript normalizes physical CR and CRLF to LF.
  if (isRawTemplate(node, checker)) {
    const raw = (segment: ts.TemplateLiteralLikeNode) => segment.rawText?.replace(/\r\n?/g, '\n');
    const { template } = node;
    return ts.isNoSubstitutionTemplateLiteral(template)
      ? joined([raw(template)])
      : joined([
          raw(template.head),
          ...template.templateSpans.flatMap((span) => [part(span.expression), raw(span.literal)]),
        ]);
  }
  if (ts.isStringLiteralLike(node)) return node.text;
  const named = constantOf(node);
  if (named) return named.initializer && constantText(named.initializer, checker, constants);
  if (ts.isTemplateExpression(node))
    return joined([
      node.head.text,
      ...node.templateSpans.flatMap((span) => [part(span.expression), span.literal.text]),
    ]);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return recurse(node.left) === undefined && recurse(node.right) === undefined
      ? undefined
      : joined([part(node.left), part(node.right)]);
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'source' && !node.questionDotToken) {
    const pattern = unwrap(node.expression);
    const literal =
      ts.isRegularExpressionLiteral(pattern) || constantOf(pattern) ? regexOf(pattern, checker, constants) : undefined;
    return literal?.text.slice(1, literal.text.lastIndexOf('/'));
  }
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node) || node.arguments.length > 1) return;
  const { expression: callee } = node;
  if (!ts.isPropertyAccessExpression(callee)) return;
  if (
    callee.getText() === 'String.fromCharCode' &&
    globalObject(callee.expression, checker) &&
    node.arguments[0] &&
    ts.isNumericLiteral(node.arguments[0])
  )
    return String.fromCharCode(Number(node.arguments[0].text));
  if (callee.name.text !== 'join') return;
  const list = unwrap(callee.expression);
  const table = constantOf(list) ? constantTable(list, checker, constants) : tableOf({ initializer: list });
  if (typeof table !== 'object' || table.kind !== 'array') return;
  const separator = node.arguments[0] ? recurse(node.arguments[0]) : ',';
  if (separator === undefined) return;
  const parts = table.entries.map((entry) => entry.part ?? part(entry.value));
  return joined(parts, separator);
}

/** The literal of a RegExp constructor in a module-level constant, whose arguments have a known text. */
function constructedRegex(node: ts.Expression, checker: ts.TypeChecker, constants: Constants, before?: number) {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== 'RegExp' ||
    !builtIn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration) ||
    node.typeArguments ||
    !node.arguments ||
    node.arguments.length > 2
  )
    return;
  const [pattern, flags] = node.arguments;
  if (!pattern) return;
  const source = constantText(pattern, checker, constants, before);
  const options = flags ? constantText(flags, checker, constants, before) : '';
  if (source === undefined || options === undefined) return;
  try {
    return ts.factory.createRegularExpressionLiteral(new RegExp(source, options).toString());
  } catch {
    return;
  }
}

/** The regular expression that a value writes out, also in `Object.freeze(/a/)`. */
function writtenRegex(given: ts.Expression, checker: ts.TypeChecker, constants: Constants, before?: number) {
  const node = frozenValue(given)?.node;
  if (!node) return;
  return ts.isRegularExpressionLiteral(node) ? node : constructedRegex(node, checker, constants, before);
}

/** The regular expression literal that a top-level constant holds. */
export function regexOf(given: ts.Expression, checker: ts.TypeChecker, constants: Constants) {
  const node = unwrap(given);
  if (ts.isRegularExpressionLiteral(node)) return node;
  const initializer = namedConstant(node, checker, constants)?.initializer;
  return initializer && writtenRegex(initializer, checker, constants);
}

const regexConstant = (d: ts.VariableDeclaration, checker: ts.TypeChecker, constants: Constants) =>
  ts.isIdentifier(d.name) && d.initializer ? writtenRegex(d.initializer, checker, constants, d.pos) : undefined;

/** Methods of a string whose result is a string. */
const textMethods = new Set(
  'charAt concat normalize padEnd padStart repeat replace replaceAll slice substr substring toLocaleLowerCase toLocaleUpperCase toLowerCase toUpperCase trim trimEnd trimStart'.split(
    ' ',
  ),
);

/** Whether a function has a contract of its own, so that every caller has to pass values of the declared types. */
const hasContract = (fn: ts.Node, checker?: ts.TypeChecker) =>
  ts.isFunctionLike(fn) &&
  (ts.getJSDocTags(fn).some(({ tagName }) => contractTag.test('@' + tagName.text)) ||
    (!!checker &&
      'body' in fn &&
      !!fn.body &&
      ts.isBlock(fn.body) &&
      fn.body.statements.some(
        (line) =>
          ts.isExpressionStatement(line) && ts.isCallExpression(line.expression) && !!marker(checker, line.expression),
      )));

/** Whether the code shows that a value is a string. Its type is no proof, since a value of type `any` has every type. */
function isText(given: ts.Expression, checker?: ts.TypeChecker, seen = new Set<ts.Node>()): boolean {
  const recurse = (node: ts.Expression) => isText(node, checker, seen);
  const node = unwrap(given);
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
  if (ts.isConditionalExpression(node)) return recurse(node.whenTrue) && recurse(node.whenFalse);
  // A sum is never an object. A number has none of the methods.
  if (ts.isBinaryExpression(node)) return node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  if (ts.isCallExpression(node))
    return (
      ts.isPropertyAccessExpression(node.expression) &&
      textMethods.has(node.expression.name.text) &&
      recurse(node.expression.expression)
    );
  const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
  const d = name?.parent;
  if (!name || !d || !(ts.isParameter(d) || ts.isVariableDeclaration(d)) || d.name !== name) return false;
  // Its other values are strings, if this one is.
  if (seen.has(d)) return true;
  seen.add(d);
  const type = ts.isParameter(d) ? (d.type ?? commentType(d)) : undefined;
  if (
    ts.isParameter(d) ? type?.kind !== ts.SyntaxKind.StringKeyword || !hasContract(d.parent, checker) : !d.initializer
  )
    return false;
  return (
    (!d.initializer || recurse(d.initializer)) &&
    namesOf(name.getSourceFile())
      .get(name.text)!
      .filter((use) => use !== name && assigned(use) && bindingsOf(use).includes(name))
      .every(
        ({ parent }) =>
          ts.isBinaryExpression(parent) &&
          (parent.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken ||
            (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && recurse(parent.right))),
      )
  );
}

// Each of them leaves lastIndex alone, or sets it to 0 for the g flag, which `test` does not take.
const readers = new Set(['replace', 'replaceAll', 'split', 'search', 'match']);

/** `re.lastIndex = 0` with a number. A `test` converts another value, which can run code. */
const setsIndex = (node: ts.PropertyAccessExpression, checker: ts.TypeChecker) =>
  node.name.text === 'lastIndex' &&
  ts.isBinaryExpression(node.parent) &&
  node.parent.left === node &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  !!(checker.getTypeAtLocation(node.parent.right).flags & ts.TypeFlags.NumberLike);

const patternChanges = new WeakMap<ts.SourceFile, boolean>();
/**
 * Whether a file has a name that lets an object change what a regular expression matches. The type of `s` in
 * `s.search(re)` can hide such an object. A new `test` or `exec` is found by its name, whatever object gets it.
 */
function changesPatterns(file: ts.SourceFile) {
  const known = patternChanges.get(file);
  if (known !== undefined) return known;
  const found = contains(file, (node) => {
    if (ts.isPropertyAccessExpression(node))
      return ts.isIdentifier(node.expression) && node.expression.text === 'Symbol' && readers.has(node.name.text);
    // As in `Object.defineProperty(re, 'flags', ...)`.
    if (ts.isStringLiteralLike(node) && node.text === 'flags') return true;
    return (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      ['compile', 'setPrototypeOf', '__proto__', 'defineProperties'].includes(node.text)
    );
  });
  patternChanges.set(file, found);
  return found;
}

/** The text `s` of `s.replace(re, t)` and the like, for the argument `re`. */
function searchedText(use: ts.Node) {
  const { parent } = use;
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== use) return;
  const { expression: callee } = parent;
  return ts.isPropertyAccessExpression(callee) && readers.has(callee.name.text) ? callee.expression : undefined;
}

/**
 * Whether each use of a regular expression in its file only reads it, as far as the code shows without types. The check
 * of an isolated function trusts that `s.replace(re, t)` calls the method of a string.
 */
export function onlyReads(name: ts.Identifier) {
  const file = name.getSourceFile();
  const names = namesOf(file);
  return (
    !names.has('eval') &&
    names.get(name.text)!.every((id) => {
      if (id === name || onlyTested(id)) return true;
      const text = searchedText(id);
      return text
        ? isText(text) || !changesPatterns(file)
        : ts.isTypeOfExpression(id.parent) ||
            (ts.isPropertyAccessExpression(id.parent) &&
              id.parent.expression === id &&
              id.parent.name.text === 'source' &&
              !assigned(id.parent) &&
              !ts.isDeleteExpression(id.parent.parent));
    })
  );
}

/**
 * Why a regular expression can be another one, or match in another way, than its literal says. `running` has the files
 * of the project that run. `Object.freeze` protects an exported one from all changes but `compile`, so none of these
 * files may give it to other code.
 */
function regexProblem(
  d: ts.VariableDeclaration,
  { text: literal }: ts.RegularExpressionLiteral,
  checker: ts.TypeChecker,
  running: readonly ts.SourceFile[] = [],
  closedImports = false,
) {
  const file = d.getSourceFile();
  const name = d.name as ts.Identifier;
  const isConst = !!(d.parent.flags & ts.NodeFlags.Const);
  const frozen = !!frozenValue(d.initializer!)?.frozen;
  if (frozen && /[gy][a-z]*$/.test(literal))
    return `${name.text} is a frozen regular expression with the g or y flag, which has to change its lastIndex, so a use of it throws a TypeError. Remove the flag or Object.freeze`;
  // In JavaScript, `re.x = 1` counts as a declaration of `re` too.
  const means = (node: ts.Identifier) => {
    if (node === name || node.text !== name.text) return false;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return ts.isExportSpecifier(node.parent) || !!symbol?.declarations?.includes(d);
  };
  // A call of any other function could change the object.
  const closedExport = closedImports && !frozen && !!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export);
  const reads = (node: ts.Node) => {
    let use = node;
    while (wrapper(use.parent)) use = use.parent;
    const { parent } = use;
    if (ts.isTypeOfExpression(parent)) return isConst;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === use)
      return (
        (parent.name.text === 'source' && !assigned(parent) && !ts.isDeleteExpression(parent.parent)) ||
        (!closedExport && setsIndex(parent, checker)) ||
        onlyTested(node)
      );
    if (onlyTested(node)) return true;
    // An unchecked receiver could implement its own search or replace and retain the mutable pattern.
    if (closedExport) return false;
    const text = searchedText(use);
    return (
      !!text &&
      !!(checker.getTypeAtLocation(text).flags & ts.TypeFlags.StringLike) &&
      (isText(text, checker) || !running.some(changesPatterns))
    );
  };
  const direct = `${name.text}.source, typeof ${name.text}, ${name.text}.test(s), ${name.text}.exec(s), ${name.text}.lastIndex = 0 and (test ? ${name.text} : other).test(s)`;
  const inStrings = `s.replace(${name.text}, t), s.split(${name.text}), s.search(${name.text}) and s.match(${name.text})`;
  const needsText =
    'If a file of the project can change a pattern, as with the name compile, setPrototypeOf or Symbol.replace, the code has to show that s is a string, as for a string parameter of a function with a contract';
  // Another script can use the names of a script.
  const open = !isModule(file, checker) || contains(file, (node) => ts.isIdentifier(node) && node.text === 'eval');
  if ((frozen || closedExport) && isConst && !open && running.includes(file)) {
    if (closedExport && /[gy][a-z]*$/.test(literal))
      return `${name.text} is an exported regular expression with mutable lastIndex. Remove the g or y flag`;
    const use = otherUse(d, checker, running, reads, closedExport);
    if (!use) return;
    const { line } = use.getSourceFile().getLineAndCharacterOfPosition(use.getStart());
    if (closedExport)
      return `${name.text} is a regular expression that other code could change. Check line ${line + 1} of ${basename(use.getSourceFile().fileName)}. Use static named imports and read the pattern directly`;
    return `${name.text} is a regular expression that other code could change. See ${use.parent.getText().split('\n')[0]} in line ${line + 1} of ${basename(use.getSourceFile().fileName)}. Object.freeze does not protect it from compile, so the files of the project can only use it in ${direct} and in ${inStrings}. ${needsText}`;
  }
  return (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) !== 0 ||
    open ||
    contains(file, (node) => ts.isIdentifier(node) && means(node) && !reads(node))
    ? `${name.text} is a regular expression that other code could change. A module constant needs a file with an import or export, can only be used in ${direct}, ${inStrings}, and cannot be exported, unless it is a const with Object.freeze(...) around the value. ${needsText}`
    : undefined;
}

/** Only direct reads may expose a private collection's contents through a named export. */
function collectionReaders(
  d: ts.VariableDeclaration,
  table: Table,
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
) {
  if (
    (table.kind !== 'Set' && table.kind !== 'Map') ||
    !d.type ||
    !ts.isTypeReferenceNode(d.type) ||
    d.type.typeName.getText() !== 'Readonly' + table.kind ||
    !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) ||
    !files.includes(d.getSourceFile()) ||
    !isModule(d.getSourceFile(), checker)
  )
    return false;
  return !otherUse(
    d,
    checker,
    files,
    (node) => {
      const field = node.parent;
      if (!ts.isPropertyAccessExpression(field) || field.expression !== node) return false;
      const call = field.parent;
      return (
        ts.isCallExpression(call) &&
        call.expression === field &&
        (field.name.text === 'has' || (table.kind === 'Map' && field.name.text === 'get'))
      );
    },
    true,
  );
}

/** A use of a constant in any of the files that may be more than a read, also under a name that a module gives it. */
export function otherUse(
  d: ts.VariableDeclaration | ts.FunctionDeclaration | ts.ExportAssignment,
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  reads: (node: ts.Node) => boolean,
  closedExport: boolean,
): ts.Node | undefined {
  const isIt = (symbol: ts.Symbol | undefined) =>
    !!symbol &&
    !!(symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).declarations?.includes(d);
  const exportsOf = (node: ts.Node) => {
    const module = checker.getSymbolAtLocation(node);
    return module && module.flags & ts.SymbolFlags.Module ? checker.getExportsOfModule(module).filter(isIt) : [];
  };
  if (ts.isFunctionDeclaration(d) && !d.name) return d;
  const nameOfDeclaration = ts.isExportAssignment(d) ? undefined : d.name;
  const names = new Set([
    nameOfDeclaration?.getText() ?? 'default',
    ...files.flatMap(exportsOf).map((symbol) => symbol.name),
  ]);
  const typeOnly = (node: ts.Node) =>
    !!ts.findAncestor(node, (n) => ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n));
  for (const file of files) {
    const { imports = [] } = file as { imports?: readonly ts.StringLiteralLike[] };
    // Its text can use the names of the file.
    const text = namesOf(file).get('eval')?.[0];
    if (text) return text;
    // Unresolved dynamic loading can expose the entire module under a name the checker never sees.
    if (
      closedExport &&
      (namesOf(file).has('require') ||
        contains(file, (node) => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword))
    )
      return file;
    const local = new Set(names);
    for (const specifier of imports) {
      const { parent } = specifier;
      if (!exportsOf(specifier).length || typeOnly(specifier) || ts.isJSDocImportTag(parent)) continue;
      if (
        closedExport &&
        (ts.isExportDeclaration(parent) ||
          (ts.isImportDeclaration(parent) &&
            parent.importClause?.namedBindings &&
            ts.isNamespaceImport(parent.importClause.namedBindings)))
      )
        return specifier;
      // The object of a whole module can lead to the constant under any name.
      if (ts.isExportDeclaration(parent) && !(parent.exportClause && ts.isNamespaceExport(parent.exportClause)))
        continue;
      if (!ts.isImportDeclaration(parent)) return specifier;
      const { name, namedBindings } = parent.importClause ?? {};
      if (name) local.add(name.text);
      if (namedBindings && ts.isNamedImports(namedBindings))
        for (const element of namedBindings.elements) local.add(element.name.text);
      else if (namedBindings)
        for (const id of namesOf(file).get(namedBindings.name.text) ?? [])
          if (
            id !== namedBindings.name &&
            !typeOnly(id) &&
            bindingsOf(id).includes(namedBindings.name) &&
            !(
              (ts.isPropertyAccessExpression(id.parent) || ts.isPropertyAssignment(id.parent)) &&
              id.parent.name === id
            ) &&
            !(ts.isPropertyAccessExpression(id.parent) && id.parent.expression === id)
          )
            return id;
    }
    for (const id of [...local].flatMap((name) => namesOf(file).get(name) ?? [])) {
      const { parent } = id;
      const isMember = ts.isPropertyAccessExpression(parent) && parent.name === id;
      if (
        id === nameOfDeclaration ||
        typeOnly(id) ||
        ts.isImportSpecifier(parent) ||
        ts.isImportClause(parent) ||
        (!closedExport && (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)))
      )
        continue;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(id);
      // An object of type `any` can be the module.
      const unknown =
        (isMember || ts.isBindingElement(parent)) && !!(checker.getTypeAtLocation(id).flags & ts.TypeFlags.Any);
      if ((isIt(symbol) || unknown) && !reads(isMember ? parent : id)) return id;
    }
  }
}

// An update can discard the old contents only when no other use reads or exposes the Map or WeakSet.
export function writeOnlyMap(use: ts.Identifier, checker: ts.TypeChecker) {
  const d = checker.getSymbolAtLocation(use)?.valueDeclaration;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !isModuleValue(d) ||
    !ts.isIdentifier(d.name) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    !ts.isExternalModule(d.getSourceFile()) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    isNative(d.getSourceFile())
  )
    return false;
  const made = d.initializer;
  if (
    !made ||
    !ts.isNewExpression(made) ||
    made.arguments?.length ||
    !['Map', 'WeakSet'].includes(made.expression.getText()) ||
    !globalObject(made.expression, checker)
  )
    return false;
  const weak = made.expression.getText() === 'WeakSet';
  if (weak && namesOf(d.getSourceFile()).has('eval')) return false;
  const name = d.name;
  const update = (id: ts.Identifier) => {
    const access = id.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== id) return false;
    const call = access.parent;
    if (
      !ts.isCallExpression(call) ||
      call.expression !== access ||
      ts.isOptionalChain(call) ||
      !ts.isExpressionStatement(call.parent)
    )
      return false;
    const method = access.name.text;
    if (weak) return method === 'add' && call.arguments.length === 1 && ts.isIdentifier(call.arguments[0]!);
    return (
      (method === 'set' || method === 'delete' || method === 'clear') &&
      call.arguments.length === { set: 2, delete: 1, clear: 0 }[method] &&
      !call.arguments.some(ts.isSpreadElement)
    );
  };
  return (
    update(use) &&
    namesOf(d.getSourceFile())
      .get(name.text)
      ?.every((id) => id === name || !bindingsOf(id).includes(name) || update(id))
  );
}

/** Why a function cannot use a name from the top level of a file that is no checked function or constant. */
export function moduleValue(
  name: string,
  declaration: ts.Declaration | undefined,
  imported: boolean,
  checker: ts.TypeChecker,
  constants: Constants,
  running?: readonly ts.SourceFile[],
  closedImports = false,
) {
  const [a, value] = imported ? ['an imported', 'Import'] : ['a module', name];
  if (declaration && ts.isExportAssignment(declaration)) {
    const reason = mutableHelpers(declaration, checker);
    if (reason) return reason;
  }
  if (declaration && ts.isEnumDeclaration(declaration)) return enumUnsupported(name);
  if (declaration && ts.isModuleDeclaration(declaration)) return namespaceUnsupported(name);
  if (!declaration || (!ts.isVariableDeclaration(declaration) && !ts.isBindingElement(declaration)))
    return `${value} must ${imported ? 'resolve to' : 'be'} a supplied function declaration or constant`;
  const statement = ts.findAncestor(declaration, ts.isVariableStatement);
  const kind = ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped;
  const problem = !kind && ts.isVariableDeclaration(declaration) && varProblem(declaration, checker);
  if (problem) return problem;
  const lost = statement && javascriptFile.test(declaration.getSourceFile().fileName) && lostConstantType(statement);
  if (lost) return lost;
  const table =
    kind !== ts.NodeFlags.Let && ts.isVariableDeclaration(declaration) && moduleTable(declaration, checker, constants);
  const literal = ts.isVariableDeclaration(declaration) && regexConstant(declaration, checker, constants);
  const regex = literal && regexProblem(declaration, literal, checker, running, closedImports);
  if (regex) return regex;
  const contents = table && unknownTable(declaration as ts.VariableDeclaration, table, checker, constants);
  if (contents) return `${name} is ${a} constant whose contents are unknown here. ${contents}`;
  const type = ts.isVariableDeclaration(declaration) && (declaration.type ?? commentType(declaration));
  const typed = type && !scalarKeywords.has(type.kind as ts.KeywordTypeSyntaxKind);
  return !kind || kind === ts.NodeFlags.Const
    ? `${name} is ${a} constant whose value is unknown here. ${inexactPower(declaration, checker, constants) ?? initialize}` +
        (typed ? '. Its type can only be number, bigint, boolean or string, or left out' : '')
    : (!imported && numberVariable(declaration, checker)) ||
        `${name} is ${a} variable that can change. Declare it with const, or pass its value as a parameter`;
}

/** Whether a declaration is a value of the module itself that is no function with a report of its own. */
export function isModuleValue(d: ts.Declaration) {
  if (ts.isEnumDeclaration(d) || ts.isClassDeclaration(d) || ts.isModuleDeclaration(d))
    return ts.isSourceFile(d.parent);
  if (!ts.isVariableDeclaration(d) && !ts.isBindingElement(d)) return false;
  const statement = ts.findAncestor(d, (node) => ts.isStatement(node) || ts.isFunctionLike(node));
  return (
    !!statement &&
    !ts.isFunctionLike(statement) &&
    ts.isSourceFile(statement.parent) &&
    !inertArrowBinding(d) &&
    !isEntryDeclaration(statement)
  );
}

const globalObject = (id: ts.Expression, checker: ts.TypeChecker) =>
  ts.isIdentifier(id) && builtIn(checker.getSymbolAtLocation(id)?.valueDeclaration);

/** The operands of a power, as `a ** b` or `Math.pow(a, b)`. */
function powerOperands(node: ts.Node, checker: ts.TypeChecker) {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken)
    return [node.left, node.right] as const;
  if (
    !ts.isCallExpression(node) ||
    node.questionDotToken ||
    node.arguments.length !== 2 ||
    node.expression.getText() !== 'Math.pow' ||
    !globalObject((node.expression as ts.PropertyAccessExpression).expression, checker)
  )
    return;
  return [node.arguments[0]!, node.arguments[1]!] as const;
}

/** The value of an expression of integer constants, if each step of it is a safe integer. */
function integer(
  node: ts.Expression,
  checker: ts.TypeChecker,
  constants: Constants,
  input?: { param: ts.ParameterDeclaration; value: number },
): number | undefined {
  const recurse = (child: ts.Expression) => integer(child, checker, constants, input);
  if (input && ts.isIdentifier(node) && valueSymbol(node, checker)?.valueDeclaration === input.param)
    return input.value;
  const exact = (value: number) => (Number.isSafeInteger(value) ? value : undefined);
  if (ts.isParenthesizedExpression(node)) return recurse(node.expression);
  if (ts.isNumericLiteral(node)) return exact(Number(node.text));
  const named = namedConstant(node, checker, constants);
  if (named) return recurse(named.initializer!);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = recurse(node.operand);
    return value === undefined ? undefined : -value;
  }
  const power = input ? undefined : constantPower(node, checker, constants);
  if (power !== undefined || !ts.isBinaryExpression(node)) return power;
  const op = node.operatorToken.kind;
  if (op !== ts.SyntaxKind.PlusToken && op !== ts.SyntaxKind.MinusToken && op !== ts.SyntaxKind.AsteriskToken) return;
  const [a, b] = [recurse(node.left), recurse(node.right)];
  if (a === undefined || b === undefined) return;
  return exact(op === ts.SyntaxKind.PlusToken ? a + b : op === ts.SyntaxKind.MinusToken ? a - b : a * b);
}

/** Evaluate only a single arithmetic return over a literal argument. Never execute user code. */
export function arithmeticCall(node: ts.Expression, checker: ts.TypeChecker) {
  if (
    !ts.isCallExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.questionDotToken ||
    node.arguments.length !== 1 ||
    !ts.isNumericLiteral(node.arguments[0]!)
  )
    return;
  const value = Number(node.arguments[0].text);
  if (!Number.isSafeInteger(value)) return;
  const fn = valueSymbol(node.expression, checker)?.valueDeclaration;
  const file = node.getSourceFile();
  if (
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    fn.parent !== file ||
    !ts.isExternalModule(file) ||
    !fn.name ||
    !fn.body ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    fn.parameters.length !== 1 ||
    /@(?:requires|trusted)\b/.test(fn.getFullText())
  )
    return;
  const param = fn.parameters[0]!;
  const [statement, ...more] = fn.body.statements.filter(
    (s) =>
      !ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression) || marker(checker, s.expression) !== 'ensures',
  );
  if (
    !statement ||
    more.length ||
    param.dotDotDotToken ||
    param.initializer ||
    !ts.isIdentifier(param.name) ||
    !ts.isReturnStatement(statement) ||
    !statement.expression ||
    usesEval(file) ||
    namesOf(file)
      .get(fn.name.text)
      ?.some((id) => assigned(id) && valueSymbol(id, checker)?.valueDeclaration === fn)
  )
    return;
  const result = integer(statement.expression, checker, new Set(), { param, value });
  return Object.is(result, -0) ? undefined : result;
}

/**
 * The value of a power of integer constants. JavaScript lets an engine approximate a power, so only a result that is a
 * safe integer has one value, which this computes without the engine's own function.
 */
export function constantPower(node: ts.Expression, checker: ts.TypeChecker, constants: Constants): number | undefined {
  const [base, exponent] = powerOperands(node, checker)?.map((operand) => integer(operand, checker, constants)) ?? [];
  // An odd power of -0 is -0, which a bigint cannot hold.
  if (base === undefined || exponent === undefined || Object.is(base, -0) || exponent < 0) return;
  // The result would be too large, also to compute.
  if (Math.abs(base) > 1 && exponent > 53) return;
  const value = Number(BigInt(base) ** BigInt(exponent));
  return Number.isSafeInteger(value) ? value : undefined;
}

/** The exponent of a power of 2, unless it is a constant for which the power is not known exactly. */
export function exponentOfTwo(node: ts.Expression, checker: ts.TypeChecker, constants: Constants) {
  const [base, exponent] = powerOperands(node, checker) ?? [];
  if (!base || !exponent || integer(base, checker, constants) !== 2) return;
  const known = integer(exponent, checker, constants);
  return known === undefined || (known >= -1074 && known <= 1023) ? exponent : undefined;
}

/** Say which power in an initializer has no known value. */
export function inexactPower(node: ts.Node, checker: ts.TypeChecker, constants: Constants): string | undefined {
  if (powerOperands(node, checker) && constantPower(node as ts.Expression, checker, constants) === undefined)
    return `${node.getText()} is unsupported. A power works only on integer constants of type number, with a result that is a safe integer, or in a function with a finite literal base above 1 or the exponent 2 or 3. Write the value or a product instead`;
  return ts.forEachChild(node, (child) => inexactPower(child, checker, constants));
}

// The module containing the literal can come later in the list of input files. Check the declaration
// itself, since the set of constants is still being built and a literal type alone can be wrong.
function importedLiteral(node: ts.Identifier, checker: ts.TypeChecker, files: ReadonlySet<ts.SourceFile>) {
  const d = resolveSymbol(node, checker)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !ts.isNumericLiteral(d.initializer)) return false;
  const source = d.getSourceFile();
  return (
    source !== node.getSourceFile() &&
    files.has(source) &&
    !source.isDeclarationFile &&
    ts.isSourceFile(d.parent.parent.parent) &&
    ts.isIdentifier(d.name) &&
    (ts.getCombinedNodeFlags(d) & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
    !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) &&
    !source.statements.some((s) => moduleSpecifier(s) ?? ts.isImportEqualsDeclaration(s))
  );
}

/**
 * `imports` admits imported constants in a function. In a module initializer a set of files limits it
 * to imported numeric literals from modules with no dependencies. A cycle can otherwise read a name too early.
 * `earlier` admits a read of these parameters, their scalar fields and array reads in the default of a later one.
 */
export function closed(
  node: ts.Expression,
  checker: ts.TypeChecker,
  constants: Constants,
  imports: boolean | ReadonlySet<ts.SourceFile> = false,
  earlier?: readonly ts.Declaration[],
): boolean {
  const global = (id: ts.Expression) => globalObject(id, checker);
  const recurse = (child: ts.Expression) => closed(child, checker, constants, imports, earlier);
  if (ts.isNonNullExpression(node) && ts.isElementAccessExpression(node.expression) && earlier?.length)
    return recurse(node.expression);
  const read = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? node.expression : node;
  const declared = ts.isIdentifier(read) && checker.getSymbolAtLocation(read)?.valueDeclaration;
  if (declared && earlier?.includes(declared)) {
    const scalar = (type: ts.Type): boolean =>
      type.isUnion()
        ? type.types.every(scalar)
        : !!(
            type.flags &
            (ts.TypeFlags.NumberLike |
              ts.TypeFlags.BigIntLike |
              ts.TypeFlags.StringLike |
              ts.TypeFlags.BooleanLike |
              ts.TypeFlags.Null |
              ts.TypeFlags.Undefined)
          );
    const type = checker.getTypeAtLocation(read);
    if (ts.isElementAccessExpression(node)) {
      const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      return (
        !node.questionDotToken &&
        checker.isArrayType(type) &&
        !!item &&
        scalar(item) &&
        recurse(node.argumentExpression)
      );
    }
    if (read === node) return scalar(type);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'byteLength' && viewOf(type))
      return !node.questionDotToken;
    if (ts.isPropertyAccessExpression(node) && !checker.isArrayType(checker.getNonNullableType(type))) {
      const property = type.getProperty(node.name.text);
      return (
        !!(type.flags & ts.TypeFlags.Object) &&
        !node.questionDotToken &&
        !!property &&
        scalar(checker.getTypeOfSymbol(property)) &&
        !!property.declarations?.every(ts.isPropertySignature)
      );
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text !== 'length') return false;
    if (ts.isPropertyAccessExpression(node) && node.questionDotToken)
      return (
        checker.isArrayType(checker.getNonNullableType(type)) &&
        ts.isBinaryExpression(node.parent) &&
        ts.isParameter(node.parent.parent) &&
        node.parent.parent.initializer === node.parent &&
        node.parent.left === node &&
        node.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        ts.isNumericLiteral(node.parent.right)
      );
    return checker.isArrayType(type);
  }
  if (constantTable(node, checker, constants)) return false;
  if (
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return true;
  // A string that gets too long throws, and nothing says that a default runs.
  if (ts.isTemplateExpression(node))
    return node.templateSpans.every((span) => closed(span.expression, checker, constants, imports));
  if (ts.isParenthesizedExpression(node)) return recurse(node.expression);
  // Only the default of a parameter can be null.
  if (imports === true && node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isPrefixUnaryExpression(node))
    return (
      (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.ExclamationToken) &&
      recurse(node.operand)
    );
  if (ts.isConditionalExpression(node))
    return recurse(node.condition) && recurse(node.whenTrue) && recurse(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    // bigint division and remainder by zero throw.
    if (
      (op === ts.SyntaxKind.SlashToken || op === ts.SyntaxKind.PercentToken) &&
      checker.getTypeAtLocation(node.left).flags & ts.TypeFlags.BigIntLike
    )
      return false;
    if (op === ts.SyntaxKind.AsteriskAsteriskToken && constantPower(node, checker, constants) === undefined)
      return false;
    // A string that gets too long throws, and nothing says that a default runs.
    if (
      op === ts.SyntaxKind.PlusToken &&
      earlier?.length &&
      !(checker.getTypeAtLocation(node).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike))
    )
      return closed(node, checker, constants, imports);
    return (
      op !== ts.SyntaxKind.CommaToken &&
      (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) &&
      op !== ts.SyntaxKind.InKeyword &&
      op !== ts.SyntaxKind.InstanceOfKeyword &&
      recurse(node.left) &&
      recurse(node.right)
    );
  }
  if (imports === true && (namedConstant(node, checker, constants) || constantField(node, checker, constants)))
    return true;
  if (typeof imports !== 'boolean' && ts.isIdentifier(node) && importedLiteral(node, checker, imports)) return true;
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return (
      !!declaration &&
      (constants.has(declaration) ||
        (['NaN', 'Infinity', 'parseFloat', 'parseInt'].includes(node.text) && global(node)))
    );
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (node.questionDotToken) return false;
    if (node.name.text === 'length' && ts.isIdentifier(node.expression)) {
      const source = namedConstant(node.expression, checker, constants);
      return (
        source?.getSourceFile() === node.getSourceFile() &&
        source.end <= node.pos &&
        constantTable(node.expression, checker, constants)?.kind === 'array'
      );
    }
    return ['Math', 'Number'].includes(node.expression.getText()) && global(node.expression);
  }
  // The defaults of a function can test numbers without converting them or calling user code.
  if (
    earlier &&
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.expression.getText() === 'Number' &&
    global(node.expression.expression)
  )
    return (
      ['isFinite', 'isNaN', 'isInteger', 'isSafeInteger'].includes(node.expression.name.text) &&
      node.arguments.length === 1 &&
      recurse(node.arguments[0]!)
    );
  if (ts.isCallExpression(node))
    return (
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      node.expression.expression.getText() === 'Math' &&
      global(node.expression.expression) &&
      // Deterministic functions only: inlining repeats the call at every use.
      ([
        'abs',
        'sign',
        'min',
        'max',
        'floor',
        'ceil',
        'round',
        'trunc',
        'fround',
        'imul',
        'clz32',
        'sqrt',
        'log10',
      ].includes(node.expression.name.text) ||
        constantPower(node, checker, constants) !== undefined) &&
      node.arguments.every(recurse)
    );
  return false;
}

export type CheckedFunction = ts.FunctionDeclaration | ts.ArrowFunction;

// Creating a named arrow does not execute its body or default parameters.
// Even arrows outside the checked subset can therefore be skipped individually.
// The name can be a `let`. Whoever relies on its value has to ask `letProblem`.
export function inertArrowBinding(
  d: ts.Node,
): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction } {
  if (!ts.isVariableDeclaration(d) || !ts.isVariableDeclarationList(d.parent)) return false;
  const kind = d.parent.flags & ts.NodeFlags.BlockScoped;
  return (
    (kind === ts.NodeFlags.Const || (kind === ts.NodeFlags.Let && !isNative(d.getSourceFile()))) &&
    ts.isIdentifier(d.name) &&
    !!d.initializer &&
    ts.isArrowFunction(d.initializer)
  );
}

/** Why the name of an arrow function could mean another value, if it is a top-level `let`. */
export const unstableArrow = (d: ts.Node, checker?: ts.TypeChecker) =>
  inertArrowBinding(d) && d.parent.flags & ts.NodeFlags.Let ? letProblem(d, checker) : undefined;

/** Whether the arrow itself supplies the signature. Otherwise signature-types.ts reads the type of the constant. */
export function arrowBinding(d: ts.Node): boolean {
  return (
    inertArrowBinding(d) &&
    !d.type &&
    !ts.getJSDocTags(d).some((t) => ts.isJSDocTypeTag(t) || ts.isJSDocSatisfiesTag(t)) &&
    !isNative(d.getSourceFile())
  );
}

/** The arrow of `const f = (...) => ...`, or with `let`, when it is the only declaration, so that a comment has one owner. */
export function boundArrow(node: ts.Statement) {
  if (!ts.isVariableStatement(node) || node.declarationList.declarations.length !== 1) return;
  const d = node.declarationList.declarations[0]!;
  return inertArrowBinding(d) ? { name: d.name, fn: d.initializer } : undefined;
}

/** The implementation of the function that an overload signature belongs to. */
export function implementation(node: ts.Node) {
  if (!ts.isFunctionDeclaration(node) || node.body || !node.name || !ts.isSourceFile(node.parent)) return;
  const { text } = node.name;
  return node.parent.statements.filter(ts.isFunctionDeclaration).find((d) => d.body && d.name?.text === text);
}

/** Whether the implementation has overload signatures, which TypeScript also reads from `@overload` tags. */
export const overloaded = (node: ts.Node) =>
  (ts.isSourceFile(node.parent) && node.parent.statements.some((s) => implementation(s) === node)) ||
  // The comment of an arrow function is on the statement of its constant.
  (ts.isArrowFunction(node) ? (ts.findAncestor(node, ts.isVariableStatement) ?? node) : node)
    .getChildren()
    .some((c) => ts.isJSDoc(c) && c.tags?.some(({ tagName }) => tagName.text === 'overload'));

export function functionBinding(fn: CheckedFunction) {
  return ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) ? fn.parent : fn;
}

/**
 * The name of every top-level function in a report and in the solver, by declaration. It identifies the function:
 * functions that share a name also show the end of their path. Pass all the files of a run.
 */
export function functionNames(
  sources: Iterable<ts.SourceFile>,
  original = (file: string) => file,
  /** The methods of a file that its text leaves out. */
  methods: (source: ts.SourceFile) => readonly LoweredMethod[] = () => [],
  catalog?: Map<string, Set<string>>,
) {
  const found = new Map<string, Map<ts.SourceFile, ts.Declaration[]>>();
  for (const source of sources) {
    const add = (name: string, node: ts.Declaration) => {
      const files = found.get(name) ?? new Map<ts.SourceFile, ts.Declaration[]>();
      found.set(name, files.set(source, [...(files.get(source) ?? []), node]));
    };
    for (const node of declarations(source)) {
      const name = ts.isFunctionDeclaration(node) ? node.name : inertArrowBinding(node) ? node.name : undefined;
      if (name) add(shownName(name.text), node as ts.Declaration);
    }
    for (const { declaration, functions } of methods(source))
      if (!functions[0]!.overrides) add(functions[0]!.name, declaration);
  }
  const names = new Map<ts.Declaration, string>();
  for (const [name, files] of found) {
    const locations = catalog?.get(name) ?? new Set<string>();
    for (const file of files.keys()) locations.add(original(file.fileName));
    catalog?.set(name, locations);
    const paths = new Map([...locations].map((path) => [path, path.split(/[\\/]/)] as const));
    const parts = [...paths.values()];
    for (const [file, nodes] of files) {
      const own = paths.get(original(file.fileName))!;
      const end = (path: string[], length: number) => path.slice(-length).join('/');
      let length = 1;
      while (length < own.length && parts.some((path) => path !== own && end(path, length) === end(own, length)))
        length++;
      const unique = locations.size > 1 ? `${name} (${end(own, length)})` : name;
      for (const node of nodes) names.set(node, unique);
    }
  }
  return names;
}

export function* declarations(file: ts.SourceFile) {
  for (const node of file.statements) {
    if (!ts.isVariableStatement(node)) yield node;
    else for (const d of node.declarationList.declarations) if (inertArrowBinding(d)) yield d;
  }
}

/**
 * An exported function can read its own string data. An importer can replace
 * the values, so the initializers establish their types but never their values.
 * Only direct reads in a synchronous body are stable for the duration of a call.
 */
export function functionStrings(fn: ts.Node, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(fn) ||
    !fn.name ||
    !fn.body ||
    !ts.isSourceFile(fn.parent) ||
    !(fn.flags & ts.NodeFlags.JavaScriptFile) ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return;
  const file = fn.getSourceFile();
  const fields = new Map<string, ts.ExpressionStatement>();
  const reads = new Set<string>();
  for (const id of namesOf(file).get(fn.name.text) ?? []) {
    if (id === fn.name || valueSymbol(id, checker)?.valueDeclaration !== fn) continue;
    const access = id.parent;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== id ||
      !ts.isIdentifier(access.name) ||
      access.name.text in Function.prototype ||
      access.name.text === 'prototype'
    )
      return;
    const key = access.name.text;
    if (access.pos >= fn.body.pos && access.end <= fn.body.end) {
      if (assigned(access) || ts.isDeleteExpression(access.parent)) return;
      reads.add(key);
      continue;
    }
    const store = access.parent;
    if (
      !ts.isBinaryExpression(store) ||
      store.left !== access ||
      store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isStringLiteralLike(store.right) ||
      !ts.isExpressionStatement(store.parent) ||
      store.parent.parent !== file ||
      fields.has(key)
    )
      return;
    fields.set(key, store.parent);
  }
  if (!fields.size || !reads.size || !isModule(file, checker) || [...reads].some((key) => !fields.has(key))) return;
  // A callback, getter on an argument or call into the project could change a
  // property between reads. Only scalar inputs and primitive string tests here.
  if (
    fn.parameters.some((p) => !(checker.getTypeAtLocation(p).flags & ts.TypeFlags.String) || p.initializer) ||
    contains(fn.body, (node) => {
      if (ts.isAwaitExpression(node) || ts.isNewExpression(node)) return true;
      if (!ts.isCallExpression(node) || marker(checker, node)) return false;
      const call = node.expression;
      return (
        !ts.isPropertyAccessExpression(call) ||
        !['startsWith', 'endsWith', 'includes'].includes(call.name.text) ||
        !(checker.getTypeAtLocation(call.expression).flags & ts.TypeFlags.String)
      );
    })
  )
    return;
  return fields;
}

/** A literal initializer of a property that the function reads. */
export function functionStringStore(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return false;
  const access = node.expression.left;
  if (!ts.isPropertyAccessExpression(access) || !ts.isIdentifier(access.expression)) return false;
  const fn = valueSymbol(access.expression, checker)?.valueDeclaration;
  return fn && functionStrings(fn, checker)?.get(access.name.text) === node;
}

export function symbolConstant(d: ts.VariableDeclaration, checker: ts.TypeChecker) {
  const call = d.initializer;
  return (
    ts.isIdentifier(d.name) &&
    call &&
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === 'Symbol' &&
    globalObject(call.expression, checker) &&
    call.arguments.every(ts.isStringLiteral) &&
    !!(checker.getTypeAtLocation(d).flags & ts.TypeFlags.UniqueESSymbol)
  );
}

/** A stable record key, distinct from a string field of the same spelling. */
export function symbolField(key: ts.Expression, checker: ts.TypeChecker, constants: Constants) {
  if (!ts.isIdentifier(key)) return;
  const declaration = namedConstant(key, checker, constants);
  if (
    declaration &&
    declaration.end < key.pos &&
    declaration.getSourceFile() === key.getSourceFile() &&
    symbolConstant(declaration, checker)
  )
    return '#symbol:' + key.text;
}

// Only the canonical UTC format has a portable round trip, independent
// of the host's time zone and its handling of nonstandard date strings.
export function constantEpoch(node: ts.Expression, checker: ts.TypeChecker): number | undefined {
  if (
    !ts.isCallExpression(node) ||
    node.questionDotToken ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.questionDotToken ||
    node.expression.name.text !== 'parse' ||
    node.expression.expression.getText() !== 'Date' ||
    !globalObject(node.expression.expression, checker) ||
    node.arguments.length !== 1 ||
    !ts.isStringLiteralLike(node.arguments[0]!)
  )
    return;
  const text = node.arguments[0].text;
  if (!text.endsWith('Z')) return;
  const time = Date.parse(text);
  if (Number.isFinite(time) && new Date(time).toISOString() === text) return time;
}

/** Two built-in members whose identity can stay unknown in comparisons. */
export function builtinMember(node: ts.Expression, checker: ts.TypeChecker) {
  if (
    ts.isPropertyAccessExpression(node) &&
    node.getText() === 'Object.prototype' &&
    globalObject(node.expression, checker)
  )
    return 'prototype';
  if (!ts.isConditionalExpression(node)) return;
  const { condition, whenTrue, whenFalse } = node;
  if (
    ts.isBinaryExpression(condition) &&
    condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
    ts.isTypeOfExpression(condition.left) &&
    condition.left.expression.getText() === 'Symbol' &&
    globalObject(condition.left.expression, checker) &&
    ts.isStringLiteralLike(condition.right) &&
    condition.right.text === 'function' &&
    ts.isPropertyAccessExpression(whenTrue) &&
    whenTrue.getText() === 'Symbol.toStringTag' &&
    globalObject(whenTrue.expression, checker) &&
    ts.isIdentifier(whenFalse) &&
    whenFalse.text === 'undefined' &&
    !bindingsOf(whenFalse).length
  )
    return 'tag';
}

/** A standard function is truthy, so a fallback function is never evaluated. */
export function builtinAlias(value: ts.Expression, checker: ts.TypeChecker) {
  if (ts.isIdentifier(value) && ['Object', 'isNaN', 'isFinite'].includes(value.text) && globalObject(value, checker))
    return value;
  const member =
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    (ts.isFunctionExpression(value.right) || ts.isArrowFunction(value.right))
      ? value.left
      : value;
  if (
    ts.isPropertyAccessExpression(member) &&
    ['Date.now', 'Object.keys'].includes(member.getText()) &&
    globalObject(member.expression, checker)
  )
    return member;
}

// A private instance cannot acquire an own segment method or escape to unchecked code.
function privateSegmenter(d: ts.VariableDeclaration, checker: ts.TypeChecker) {
  const made = d.initializer;
  const file = d.getSourceFile();
  if (
    !made ||
    !ts.isNewExpression(made) ||
    !ts.isIdentifier(d.name) ||
    !ts.isExternalModule(file) ||
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export ||
    !ts.isPropertyAccessExpression(made.expression) ||
    made.expression.getText() !== 'Intl.Segmenter' ||
    !globalObject(made.expression.expression, checker) ||
    !builtIn(checker.getSymbolAtLocation(made.expression.name)?.valueDeclaration)
  )
    return false;
  return namesOf(file)
    .get(d.name.text)
    ?.every((use) => {
      if (use === d.name || !bindingsOf(use).includes(d.name as ts.Identifier)) return true;
      const access = use.parent;
      return (
        ts.isPropertyAccessExpression(access) &&
        access.expression === use &&
        access.name.text === 'segment' &&
        ts.isCallExpression(access.parent) &&
        access.parent.expression === access
      );
    });
}

/** Add the constants of a statement whose value is known, and give `unknown` the other declarations. */
export function constant(
  node: ts.VariableStatement,
  checker: ts.TypeChecker,
  constants: Constants,
  unknown: (d: ts.VariableDeclaration, reason: string) => void,
  initialized?: Set<ts.Node>,
  files?: ReadonlySet<ts.SourceFile>,
  /** All files of the project that run with these. */
  running?: readonly ts.SourceFile[],
  closedImports = false,
  closedCollections = false,
) {
  const kind = node.declarationList.flags & ts.NodeFlags.BlockScoped;
  const lost = javascriptFile.test(node.getSourceFile().fileName) && lostConstantType(node);
  for (const d of node.declarationList.declarations) {
    if (inertArrowBinding(d)) continue;
    const math = mathPattern(d);
    if (math && !lost && !d.type && !commentType(d) && globalObject(math.receiver, checker)) {
      for (const entry of math.elements) constants.add(entry);
      continue;
    }
    const known =
      !!d.initializer &&
      (closed(d.initializer, checker, constants, files) ||
        !!builtinMember(d.initializer, checker) ||
        constantText(d.initializer, checker, constants, d.pos) !== undefined ||
        (kind === ts.NodeFlags.Const &&
          (constantEpoch(d.initializer, checker) ?? arithmeticCall(d.initializer, checker)) !== undefined) ||
        (kind === ts.NodeFlags.Const &&
          (!!builtinAlias(d.initializer, checker) ||
            (ts.isPropertyAccessExpression(d.initializer) &&
              d.initializer.getText() === 'Array.isArray' &&
              globalObject(d.initializer.expression, checker)))));
    const type = d.type ?? commentType(d);
    const table = !known && moduleTable(d, checker, constants, files);
    const regex = regexConstant(d, checker, constants);
    if (kind === ts.NodeFlags.Let) {
      if (!ts.isIdentifier(d.name) || (d.initializer && !known))
        unknown(d, 'Top-level let bindings need an initializer without effects or exceptions');
    } else if (kind > ts.NodeFlags.Const || node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword))
      unknown(d, 'Only top-level const declarations are supported');
    else if (!kind && varProblem(d, checker)) unknown(d, varProblem(d, checker)!);
    else if (lost) unknown(d, lost);
    else if (
      kind === ts.NodeFlags.Const &&
      (!type ||
        (ts.isTypeOperatorNode(type) &&
          type.operator === ts.SyntaxKind.UniqueKeyword &&
          type.type.kind === ts.SyntaxKind.SymbolKeyword)) &&
      (symbolConstant(d, checker) || (!type && privateSegmenter(d, checker)))
    )
      constants.add(d);
    else if (regex) {
      const problem = regexProblem(d, regex, checker, running, closedImports);
      if (problem) unknown(d, problem);
      else constants.add(d);
    } else if (table && ts.isIdentifier(d.name)) {
      if (
        typeof table === 'object' &&
        table.kind === 'array' &&
        table.fill &&
        (running ?? [d.getSourceFile()]).some((file) => {
          try {
            const writes = namedWrites(file);
            return writes.properties.has('push') || writes.globals.has('String') || writes.bindings.has('String');
          } catch (error) {
            // A replacement can abort the write scan. Refuse the table here
            // and let the ordinary diagnostic pass report the unsupported code.
            if (error instanceof Unsupported) return true;
            throw error;
          }
        })
      ) {
        unknown(d, 'The initialization loop may call a replacement for push or String');
        continue;
      }
      const checkedConsumers =
        closedCollections && !!running && typeof table === 'object' && collectionReaders(d, table, checker, running);
      const problem = unknownTable(d, table, checker, constants, checkedConsumers);
      if (problem) unknown(d, problem);
      else {
        constants.add(d);
        if (initialized && typeof table === 'object' && table.kind === 'object' && table.fill)
          for (const id of table.fill) initialized.add(id.parent.parent.parent);
      }
    } else if (
      !ts.isIdentifier(d.name) ||
      !known ||
      (type && !scalarKeywords.has(type.kind as ts.KeywordTypeSyntaxKind))
    )
      unknown(
        d,
        inexactPower(d, checker, constants) ??
          'Top-level constants need a closed initializer of literals, operators, earlier constants of the same file and Math or Number members',
      );
    else constants.add(d);
  }
}

// An import and a local declaration can share a name if one is a type and the other a value.
// The use then decides which of them the name means.
const unalias = (symbol: ts.Symbol | undefined, checker: ts.TypeChecker, name: ts.Node) =>
  symbol &&
  symbol.flags & ts.SymbolFlags.Alias &&
  !(symbol.flags & (ts.isPartOfTypeNode(name) ? ts.SymbolFlags.Type : ts.SymbolFlags.Value))
    ? checker.getAliasedSymbol(symbol)
    : symbol;

/** The binding that a name reads, also in the shorthand `{ name }`, where TypeScript gives the property. */
export const valueSymbol = (name: ts.Node, checker: ts.TypeChecker) =>
  ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : checker.getSymbolAtLocation(name);

export function resolveSymbol(name: ts.Node, checker: ts.TypeChecker) {
  return unalias(valueSymbol(name, checker), checker, name);
}

/** The module that a statement imports or re-exports from, or that a JSDoc `@import` tag or a type names. */
export function moduleSpecifier(node: ts.Node) {
  const module =
    ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)
      ? node.moduleSpecifier
      : ts.isLiteralTypeNode(node)
        ? node.literal
        : undefined;
  return module && ts.isStringLiteral(module) ? module : undefined;
}

/** Whether a declaration is a named or default import, whose name means one export of a module. */
export const importsOne = (node: ts.Node): node is ts.ImportSpecifier | ts.ImportClause =>
  ts.isImportSpecifier(node) || ts.isImportClause(node);

/**
 * The text of a file with a named import for each member of a namespace import that the code uses: `m.f` becomes `m_f`,
 * which has the same length, and `import { f as m_f }` goes to the end. `names` leads from these names to the written
 * ones. A name that the file has already is left alone. Undefined without such a use.
 */
export function namedNamespaces(source: ts.SourceFile): { text: string; names: Map<string, string> } | undefined {
  const names = new Map<string, string>();
  let { text } = source;
  let imports = '';
  function visit(node: ts.Node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.getText() === node.expression.text + '.' + node.name.text
    ) {
      const from = bindingOf(node.expression)?.parent;
      const alias = node.getText().replace('.', '_');
      const module = from && ts.isNamespaceImport(from) && moduleSpecifier(from.parent.parent);
      // `a.b_c` and `a_b.c` would have the same name.
      const free = !source.text.includes(alias) && (names.get(alias) ?? node.getText()) === node.getText();
      if (module && relativePath(module.text) && free) {
        if (!names.has(alias))
          imports += `\nimport { ${node.name.text} as ${alias} } from ${JSON.stringify(module.text)};`;
        names.set(alias, node.getText());
        text = text.slice(0, node.getStart()) + alias + text.slice(node.end);
      }
    }
    ts.forEachChild(node, visit);
  }
  if (
    source.statements.some(
      (s) => ts.isImportDeclaration(s) && s.importClause?.namedBindings?.kind === ts.SyntaxKind.NamespaceImport,
    )
  )
    visit(source);
  return names.size ? { text: text + imports + '\n', names } : undefined;
}

/** Whether an import or re-export names only types, so that it loads nothing. `verbatim` is `verbatimModuleSyntax`. */
export function loadsNothing(node: ts.Node, verbatim: boolean) {
  const all = (names: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    !verbatim && names.length > 0 && names.every((name) => name.isTypeOnly);
  if (ts.isJSDocImportTag(node) || ts.isLiteralTypeNode(node)) return true;
  // An import between .vts files brings definitions that a proof uses.
  if (isNative(node.getSourceFile())) return false;
  if (ts.isExportDeclaration(node))
    return (
      node.isTypeOnly ||
      (!!node.exportClause && ts.isNamedExports(node.exportClause) && all(node.exportClause.elements))
    );
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  if (!clause) return false;
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  const { namedBindings } = clause;
  return !clause.name && !!namedBindings && ts.isNamedImports(namedBindings) && all(namedBindings.elements);
}

// A worker loader supplies a constructor and runs the script in a separate global environment.
function workerImport(
  path: string,
  clause: ts.ImportClause | undefined,
  declared: ts.Declaration[] | undefined,
  checker: ts.TypeChecker,
) {
  const module = declared?.[0];
  if (
    !/^[^%#!?\\]+\.worker(?:\.[cm]?[jt]s)?\?worker$/.test(path) ||
    !clause?.name ||
    clause.namedBindings ||
    declared?.length !== 1 ||
    !module ||
    !ts.isModuleDeclaration(module) ||
    module.name.text !== '*?worker'
  )
    return false;
  const signatures = checker.getTypeAtLocation(clause.name).getConstructSignatures();
  if (signatures.length !== 1) return false;
  const worker = signatures[0]!.getReturnType().getSymbol();
  if (worker?.name !== 'Worker' || !worker.declarations?.some(builtIn)) return false;
  const from = clause.getSourceFile().fileName;
  const [file, ...others] = new Set(urlScripts(path, from, {}));
  if (!file || others.length || mapped(file, checker)) return false;
  const base = resolve(dirname(from), path.slice(0, -'?worker'.length));
  return file === base || !pathCandidates(base).rival(file, (name) => ts.sys.fileExists(name));
}

/** Whether declarations give the type of a file that is not code: `declare module '*.frag'`, or `a.d.frag.ts` for `a.frag`. */
export function describesAsset(source: ts.SourceFile, path: string, declared: ts.Declaration[] = []) {
  if (path.endsWith('.json') && declared.length === 1) {
    const target = declared[0]!;
    return (
      ts.isSourceFile(target) &&
      !!(target.flags & ts.NodeFlags.JsonFile) &&
      assetFile(source.fileName, path, /\.json$/) === resolve(target.fileName)
    );
  }
  const asset = declared.length && assetFile(source.fileName, path);
  const own = asset && asset.replace(/(\.[^.]+)$/, '.d$1.ts');
  return !!asset && declared.every((d) => !ts.isSourceFile(d) || (d.isDeclarationFile && resolve(d.fileName) === own));
}

// Some bundlers turn SVG files into components. Only accept the URL form declared specifically for SVG.
function svgUrl(
  path: string,
  clause: ts.ImportClause | undefined,
  declared: ts.Declaration[] | undefined,
  checker: ts.TypeChecker,
) {
  const module = declared?.[0];
  return (
    path.endsWith('.svg') &&
    !path.includes('?') &&
    clause?.name &&
    !clause.namedBindings &&
    declared?.length === 1 &&
    module &&
    ts.isModuleDeclaration(module) &&
    module.name.text === '*.svg' &&
    checker.getTypeAtLocation(clause.name).flags === ts.TypeFlags.String &&
    assetFile(clause.getSourceFile().fileName, path, /\.svg$/)
  );
}

/** Check that an import or re-export can only mean the module that TypeScript reads. */
export function checkModule(
  node: ts.ImportDeclaration | ts.ExportDeclaration,
  sources: ts.SourceFile[],
  checker: ts.TypeChecker,
  library?: LibraryImports,
) {
  const module = moduleSpecifier(node);
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  if (!module) fail(node, 'Expected the name of a module');
  const path = module.text;
  const contracts = path === '@verifyscript/core';
  const source = node.getSourceFile();
  const bindings = clause?.namedBindings;
  const named = !clause?.name && bindings && ts.isNamedImports(bindings) ? bindings.elements : undefined;
  if ((contracts || isNative(source)) && !named)
    fail(node, 'Only named value imports are supported from @verifyscript/core and in .vts files');
  const declared = checker.getSymbolAtLocation(module)?.declarations;
  const target = declared?.find(ts.isSourceFile);
  const relative = relativePath(path);
  // Its target is one of the sources only after `aliasProblem` accepted it.
  const alias =
    !contracts && !relative && !isNative(source) && !!target && !isNative(target) && sources.includes(target);
  if (!contracts && !relative && !alias && (!library || path.startsWith('/')))
    fail(node, 'Only @verifyscript/core, packages and relative imports are supported');
  if (relative) {
    if (!isNative(source) && !proofImport(node) && workerImport(path, clause, declared, checker)) return;
    const requested = resolve(dirname(source.fileName), path);
    // TypeScript can prefer foo.ts even when an explicit ./foo.js exists.
    // Only accept extension substitution when the JS is still to be built.
    const resolved = target && resolve(target.fileName);
    const tsBuild = !!resolved && !ts.sys.fileExists(requested) && compilesTo(resolved, requested);
    if (isNative(source) || proofImport(node)) {
      if (!target || !isNative(target) || resolved !== requested + '.ts' || !named!.length)
        fail(node, 'Expected a named native proof import');
    } else if (!describesAsset(source, path, declared) && !svgUrl(path, clause, declared, checker)) {
      const extension = extensionOf(path.replace(/\?.*$/s, ''));
      if (declared && !target && extension && !implementationFile(extension) && !assetExtension.test(extension))
        fail(
          node,
          `A bundler can load a ${extension} file as code. Of the files that are not code, only shaders, styles, images, fonts, audio, video and text can be imported`,
        );
      if (target && (isNative(target) || assetDeclaration(target.fileName)))
        fail(node, 'Ambiguous relative import. Use the exact implementation path');
      const candidates = implementationFile(path) ? undefined : pathCandidates(requested);
      const exact = candidates ? !!resolved && candidates.means(resolved) : tsBuild || resolved === requested;
      const rival = exact
        ? candidates?.rival(resolved!, (candidate) => ts.sys.fileExists(candidate))
        : resolved && requested;
      const files = rival && ts.sys.fileExists(rival) ? `'${path}' can mean ${resolved} or ${rival}. ` : '';
      if (!exact || rival) fail(node, `Ambiguous relative import. ${files}Use the exact implementation path`);
    }
  }
  if ((relative || alias) && target && !isNative(source) && implementationFile(target.fileName)) {
    const mapping = mapped(resolve(target.fileName), checker);
    if (mapping) fail(node, `Ambiguous import. A bundler can replace '${path}' because ${mapping}`);
  }
  for (const specifier of (contracts || (relative && (isNative(source) || proofImport(node))) ? named : undefined) ??
    []) {
    if (clause!.phaseModifier === ts.SyntaxKind.TypeKeyword || specifier.isTypeOnly) {
      const imported = (specifier.propertyName ?? specifier.name).text;
      if (contracts && !knownNumericType(imported) && imported !== 'IncreasingBigInt' && imported !== 'GrowingStep')
        fail(specifier, typeImport);
    } else if (!contracts) {
      const declaration = resolveSymbol(specifier.name, checker)?.valueDeclaration;
      if (!declaration || !proofOnly(declaration)) fail(specifier, 'Native imports require a specification or lemma');
    }
  }
}

export const typeImport =
  'Type imports are unsupported, except object types and aliases of bigint, number, boolean and string types';

/** A use of an imported name in the code of a function. */
export interface ImportUse {
  /** The name, or the whole `m.f` for a member of a namespace. */
  node: ts.Node;
  /** What TypeScript resolves it to. */
  symbol: ts.Symbol | undefined;
  /** The import or re-export that leaves the checked files. A checked declaration has none. */
  module?: ts.StringLiteral;
  /** The exported name in that module, or `*` for the module itself. */
  name: string;
}

type Origin = Pick<ImportUse, 'module' | 'name'>;

/**
 * Follow an imported name to the import that brings it into `sources`, or to its declaration there.
 * The names of this package are read where they are imported, so they are no use of another function.
 */
export function importUse(id: ts.Identifier, sources: ts.SourceFile[], checker: ts.TypeChecker): ImportUse | undefined {
  // `seen` stops at modules that re-export each other.
  function exported(module: ts.StringLiteral, name: string, seen: Set<ts.Symbol>): Origin | undefined {
    // A module that is not installed has no symbol.
    const symbol = checker.getSymbolAtLocation(module);
    const file = symbol?.declarations?.find(ts.isSourceFile);
    if (name === '*' || !symbol || !file || !sources.includes(file)) return { module, name };
    if (seen.has(symbol)) return;
    // An export of the module itself hides the same name in `export *`.
    const own = symbol.exports?.get(ts.escapeLeadingUnderscores(name));
    if (own) return follow(own, name, seen);
    seen.add(symbol);
    for (const node of file.statements) {
      const star = ts.isExportDeclaration(node) && !node.exportClause && moduleSpecifier(node);
      const from = star && checker.getSymbolAtLocation(star);
      if (!from || !checker.getExportsOfModule(from).some((e) => e.name === name)) continue;
      const found = exported(star, name, seen);
      if (found) return found;
    }
  }
  function follow(symbol: ts.Symbol | undefined, name: string, seen: Set<ts.Symbol>): Origin | undefined {
    for (const d of symbol?.declarations ?? []) {
      const from = (node: ts.Node, imported: string) => exported(moduleSpecifier(node)!, imported, seen);
      if (ts.isImportSpecifier(d)) return from(d.parent.parent.parent, (d.propertyName ?? d.name).text);
      if (ts.isImportClause(d)) return from(d.parent, 'default');
      if (ts.isNamespaceImport(d)) return from(d.parent.parent, '*');
      if (ts.isNamespaceExport(d)) return from(d.parent, '*');
      if (ts.isExportSpecifier(d))
        return d.parent.parent.moduleSpecifier
          ? from(d.parent.parent, (d.propertyName ?? d.name).text)
          : follow(checker.getExportSpecifierLocalTargetSymbol(d), name, seen);
      if (ts.isExportAssignment(d)) return follow(checker.getSymbolAtLocation(d.expression), name, seen);
    }
    return { name };
  }
  const binding = ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
  const statement = binding?.declarations?.map((d) => ts.findAncestor(d, ts.isImportDeclaration)).find(Boolean);
  if (statement?.getSourceFile() !== id.getSourceFile() || moduleSpecifier(statement)?.text === '@verifyscript/core')
    return;
  let node: ts.Node = id;
  let symbol = unalias(binding, checker, id);
  let origin = follow(binding, id.text, new Set());
  while (
    origin?.module &&
    symbol &&
    symbol.flags & ts.SymbolFlags.Module &&
    ((ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) ||
      (ts.isQualifiedName(node.parent) && node.parent.left === node))
  ) {
    node = node.parent;
    const { text } = ts.isQualifiedName(node) ? node.right : (node as ts.PropertyAccessExpression).name;
    symbol = resolveSymbol(node, checker);
    origin = exported(origin.module, text, new Set());
  }
  return { node, symbol, name: id.text, ...origin };
}
