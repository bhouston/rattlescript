import { TextBuilder } from './text-edits.js';
import { dirname, relative, resolve } from 'node:path';
import { methodFile } from './extensions.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { lowerMethod, permittedPaths, refusedOverride, type LoweredMethod } from './method-lowering.js';
import type { MethodSources } from './method-source.js';
import {
  checkNumericBindings,
  constantClaim,
  jsdocNumericName,
  lostSignature,
  lostStatementType,
  lostType,
  typedef,
} from './jsdoc-numeric.js';
import { sequenceClause } from './lower-sequences.js';
import { arrayChange } from './object-array-writes.js';
import { listTextCalls } from './lower-arrays.js';
import type { Permissions, MethodFields } from './field-access.js';
import ts from 'typescript';
import { privateRows, tableOf, tableProblem, type Table } from './constant-tables.js';
import { viewClause } from './lower-views.js';
import {
  classInvariants,
  elementType,
  Methods,
  reserved,
  reservedNames,
  stable,
  isStaticMember,
  namedType,
  isBuiltin,
  type Overridable,
  isBoolean,
} from './methods.js';
import {
  contractCalls,
  isAccess,
  mentionsPrototype,
  moduleWrites,
  refuseTrustedCode,
  wrapper,
} from './module-writes.js';
import { fieldChanges } from './field-types.js';
import { written } from './object-writes.js';
import { refuseChanges } from './local-functions.js';
import { bodyClause, bodyComments, bodyTags, strayTag, trustedBody, hasContractTag } from './contract-expression.js';
import type { Diagnostic, ProofDiagnostic } from '@verifyscript/ir';
import { boundArrow, importsOne, mathPattern, onlyReads, unstableArrow, type CheckedFunction } from './module-scope.js';
import type { Parsed } from './syntax.js';
import { mathConstant } from './numeric-limits.js';
import { bindingOf, bindingsFrom, bindingsOf, isGlobal, namesOf, scopeOf } from './scopes.js';
import { pageObjects, timerFunctions } from './library.js';
import { numberVariable, varProblem } from './var-scope.js';
import { topLevel } from './untrusted.js';
import { fail, findJsx, jsxUnsupported, location, Unsupported, UnresolvedClass } from './unsupported.js';
import { flowSyntax, commentReturnType, commentType } from './syntax.js';

/** Text of the projection, and where it comes from. */
type Piece = {
  origin: number;
  text: string;
  /** An invariant checked against the field initializers of a new instance. */
  construction?: boolean;
  /** A constant of the module, which every function sees. */
  shared?: boolean;
  /** The helper that this import takes from another file. */
  helper?: ts.Identifier;
};
type ErrorAt = (offset: number, message: string, recovery?: 'trailing') => Diagnostic;

function closedNumericExpression(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node) || mathConstant(node) !== undefined) return true;
  if (ts.isParenthesizedExpression(node)) return closedNumericExpression(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
    return closedNumericExpression(node.operand);
  return (
    ts.isBinaryExpression(node) &&
    ['+', '-', '*', '/'].includes(node.operatorToken.getText()) &&
    closedNumericExpression(node.left) &&
    closedNumericExpression(node.right)
  );
}

// A class without a constructor or base class creates its fields from their
// initializers alone. Check that these values establish each invariant.
function construction(cls: ts.ClassDeclaration, tags: ts.JSDocTag[]): Piece[] {
  const name = cls.name!.text + '$constructor';
  const fields = new Map<string, ts.PropertyDeclaration>();
  for (const member of cls.members)
    if (
      ts.isPropertyDeclaration(member) &&
      (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) &&
      !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static)
    )
      fields.set(member.name.text, member);
  const used = new Set<string>();
  const parts: Piece[] = [];
  for (const tag of tags) {
    const text = String(tag.comment);
    const expr = ts.createSourceFile('invariant.js', text, ts.ScriptTarget.ES2022, true);
    const chars = text.split('');
    let problem: string | undefined;
    function visit(node: ts.Node) {
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const access = node.parent;
        const field = ts.isPropertyAccessExpression(access) && fields.get(access.name.text);
        if (!field || !field.initializer || !closedNumericExpression(field.initializer)) {
          problem = 'Expected numeric field initializers that establish the class invariant';
          return;
        }
        used.add(access.name.text);
        // A private name gets a local of its own: `this.#n` becomes `this$$n`.
        const dot = access.name.text.startsWith('#') ? 6 : 5;
        // oxlint-disable-next-line typescript/no-misused-spread -- code points, as before this rule; changing it changes offsets for astral names
        chars.splice(access.getStart(), dot, ...'this$'.padEnd(dot, '$'));
        return;
      }
      ts.forEachChild(node, visit);
    }
    visit(expr);
    if (problem || /[$\\]/.test(text)) throw new Error(problem ?? 'Reserved $ or escape in class invariant');
    parts.push({ origin: tag.getStart(), construction: true, text: 'post$$assert(' + chars.join('') + ');\n' });
  }
  const locals = [...used].map((field) => {
    const declaration = fields.get(field)!;
    const type = jsdocNumericName(commentType(declaration));
    return {
      origin: declaration.getStart(),
      text:
        (type ? '/** @type {' + type + '} */ ' : '') +
        'const this$' +
        field.replace('#', '$') +
        ' = ' +
        declaration.initializer!.getText() +
        ';\n',
    };
  });
  return [
    { origin: tags[0]!.getStart(), text: '/**\n * @requires true\n */\nfunction ' + name + '() {\n' },
    ...locals,
    ...parts,
    { origin: tags[0]!.getStart(), text: 'return true;\n}\n' },
  ];
}

const plainTypes = new Set([ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword]);
/** Whether code has a name with a $ or an escape, which a projection reserves. A text can have both. */
const hasReservedName = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && /[$\\]/.test(node.getText())) || !!ts.forEachChild(node, hasReservedName);

const copied = (d: ts.Node) => 'const ' + d.getText() + ';\n';

/**
 * The contents of a lookup table, or why they are unknown here. This reads the original file, since a projection leaves
 * out code. A spread copies the fields of an earlier table of the file, whose contents have to be known too.
 */
function isolatedTable(d: ts.VariableDeclaration): Table | string | undefined {
  const table = tableOf(d, undefined, (value) => {
    const source = ts.isIdentifier(value) ? bindingOf(value)?.parent : undefined;
    const top = source && ts.isVariableDeclaration(source) && source.end <= d.pos;
    return top && ts.isSourceFile(source.parent.parent.parent) ? isolatedTable(source) : undefined;
  });
  if (typeof table !== 'object') return table;
  const literal = (node: ts.Expression) =>
    closedNumericExpression(node) || ts.isStringLiteralLike(node) || ts.isBigIntLiteral(node) || isBoolean(node);
  // Native files keep their own declaration rules. Only a JavaScript
  // projection needs to establish row privacy before dropping other functions.
  const problem = tableProblem(
    d,
    table,
    (value) =>
      literal(value) ||
      ts.isRegularExpressionLiteral(value) ||
      (table.kind === 'object' &&
        ts.isArrayLiteralExpression(value) &&
        privateRows(d) &&
        value.elements.every(literal)),
  );
  // The names that a projection adds contain $.
  const text = table.entries.reduce(
    (rest, { value }) => (ts.isRegularExpressionLiteral(value) ? rest.replace(value.text, '') : rest),
    d.getText(),
  );
  return problem ?? (/[$\\]/.test(text) ? 'It has a $ or an escape, which isolated mode reserves' : table);
}

/** A bigint literal with its sign. No numeric type describes one, so a constant with a declared type is not copied. */
function bigintConstant(d: ts.VariableDeclaration): boolean {
  const value = d.initializer;
  const digits = value && ts.isPrefixUnaryExpression(value) && value.operator === minus ? value.operand : value;
  return !!digits && ts.isBigIntLiteral(digits) && !commentType(d) && !ts.getJSDocSatisfiesTag(d);
}
const minus = ts.SyntaxKind.MinusToken;

// Keep the expression for the ordinary checker to evaluate. Only earlier
// constants and unshadowed built-ins may contribute to its value.
function constantExpression(node: ts.Expression, earlier: Set<ts.VariableDeclaration>): boolean {
  const accepts = (value: ts.Expression): boolean => constantExpression(value, earlier);
  if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isStringLiteralLike(node) || isBoolean(node))
    return true;
  if (ts.isPropertyAccessExpression(node) && node.getText() === 'Array.isArray' && ts.isIdentifier(node.expression))
    return !bindingsOf(node.expression).length && !moduleWrites(node.getSourceFile()).properties.has('isArray');
  if (ts.isIdentifier(node)) {
    const ids = bindingsOf(node);
    const id = ids[0];
    return id
      ? ids.length === 1 && ts.isVariableDeclaration(id.parent) && earlier.has(id.parent)
      : node.text === 'parseFloat';
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.every((span) => accepts(span.expression));
  if (ts.isParenthesizedExpression(node)) return accepts(node.expression);
  if (ts.isPrefixUnaryExpression(node)) return node.operator === minus && accepts(node.operand);
  if (ts.isBinaryExpression(node))
    return (
      ['+', '-', '*', '/', '**'].includes(node.operatorToken.getText()) && accepts(node.left) && accepts(node.right)
    );
  const fn = ts.isCallExpression(node) ? node.expression : node;
  if (
    !ts.isPropertyAccessExpression(fn) ||
    !ts.isIdentifier(fn.expression) ||
    !['Math', 'Number'].includes(fn.expression.text) ||
    bindingsOf(fn.expression).length
  )
    return false;
  // The ordinary checker knows for which functions JavaScript fixes the result, and reports a use of the others.
  return ts.isCallExpression(node)
    ? fn.expression.text === 'Math' && !node.questionDotToken && node.arguments.every(accepts)
    : /^([A-Z][A-Z\d_]*|NaN)$/.test(fn.name.text);
}

// The projection drops unannotated code. Inspect every reference here,
// including those outside checked functions, before sharing a pattern.
const privatePattern = (d: ts.VariableDeclaration, stmt: ts.VariableStatement) =>
  ts.isIdentifier(d.name) &&
  !!d.initializer &&
  ts.isRegularExpressionLiteral(d.initializer) &&
  !stmt.modifiers?.length &&
  !/[$\\]/.test(d.name.getText()) &&
  onlyReads(d.name);

// Copy the initializers of scalar constants, and the numbers of imported consts. The copies stand
// outside the functions, as the constants do in the file, so a parameter or a local with the same name hides one in the
// same places. `host` has the comment of the function.
function constants(host: ts.Statement, fn: CheckedFunction, methods: Methods): Piece[] {
  const body = fn.body;
  if (!body) return [];
  // Each name that a use means outside the function, with the node of this file that uses it.
  const names = new Map<string, [id: ts.Identifier, at: ts.Node]>();
  const outside = (found: ts.Identifier[]) => found.every((name) => name.end <= fn.pos || fn.end <= name.pos);
  // A clause is no code of the file. It is read in `from`, in or before `inside`, where its call goes.
  function visit(node: ts.Node, at?: ts.Node, from = at, inside = at) {
    if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      const found = at ? bindingsFrom(node.text, from!, inside!) : bindingsOf(node);
      if (outside(found)) names.set(node.text, [node, at ?? node]);
    }
    ts.forEachChild(node, (child) => visit(child, at, from, inside));
  }
  const clause = (text: string) => ts.createSourceFile('clause.js', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  // The clauses of the contract go to the start of the body, before its locals.
  // A word in the text of @param or @returns is no use of a constant.
  const clauses = /^(requires|ensures|decreases|invariant|assert|lemma|snapshot|reads|writes|preserves)$/;
  for (const tag of ts.getJSDocTags(host))
    if (clauses.test(tag.tagName.text) && typeof tag.comment === 'string') visit(clause(tag.comment), fn, fn, body);
  // An invariant goes to the start of the body of its loop or callback, before the locals of that body. An assertion
  // goes before its statement, or to the end of its block.
  for (const { node, tags, loop, callback, end } of bodyComments(ts.isArrowFunction(fn) ? fn.parent.parent.parent : fn))
    for (const tag of tags)
      visit(
        clause(bodyClause(tag)),
        node,
        loop ?? callback ?? (end ? node : node.parent),
        loop?.statement ?? callback?.body ?? node,
      );
  for (const parameter of fn.parameters) if (parameter.initializer) visit(parameter.initializer);
  visit(body);
  const parts: Piece[] = [];
  const earlier = new Set<ts.VariableDeclaration>();
  const fields = new Map<ts.VariableDeclaration, ts.Expression>();
  for (const stmt of fn.getSourceFile().statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const { flags, declarations } = stmt.declarationList;
    if (flags & ts.NodeFlags.BlockScoped && !(flags & ts.NodeFlags.Const)) {
      for (const d of declarations) {
        const problem = names.has(d.name.getText()) && numberVariable(d);
        if (problem) throw new Error(problem);
        // Nothing depends on the value, because a read gives an unknown number.
        if (problem === undefined) parts.push({ origin: d.getStart(), text: `let ${d.name.getText()} = 0;\n` });
      }
      continue;
    }
    for (const d of declarations) {
      const changed = !(flags & ts.NodeFlags.BlockScoped) && varProblem(d);
      if (changed) {
        if (names.has(d.name.getText()) && d.initializer && constantExpression(d.initializer, earlier))
          throw new Error(changed);
        continue;
      }
      const math = mathPattern(d);
      if (math && !commentType(d) && !/[$\\]/.test(d.getText())) {
        for (const entry of math.elements) {
          const key = (entry.propertyName ?? entry.name).getText();
          if (names.has(entry.name.getText()) && !moduleWrites(stmt.getSourceFile()).properties.has(key))
            parts.push({ origin: entry.getStart(), text: 'const {' + entry.getText() + '} = Math;\n' });
        }
      }
      if (names.has(d.name.getText()) && privatePattern(d, stmt)) {
        parts.push({ origin: d.getStart(), text: copied(d) + 'export {};\n' });
        continue;
      }
      const problem = names.has(d.name.getText()) && isolatedTable(d);
      if (typeof problem === 'string')
        throw new Error(`${d.name.getText()} is a module constant whose contents are unknown here. ${problem}`);
      if (!ts.isIdentifier(d.name) || !d.initializer || hasReservedName(d)) continue;
      const init = d.initializer;
      if (ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression) && !init.questionDotToken) {
        const source = bindingOf(init.expression)?.parent;
        if (
          source &&
          ts.isVariableDeclaration(source) &&
          !moduleWrites(source.getSourceFile()).properties.has('freeze') &&
          source.end <= d.pos &&
          ts.isSourceFile(source.parent.parent.parent)
        ) {
          const table = isolatedTable(source);
          if (typeof table === 'object' && table.kind === 'object' && table.frozen) {
            const field = table.entries.findLast(({ name }) => name === init.name.text);
            if (field && constantExpression(field.value, earlier)) fields.set(d, field.value);
          }
        }
      }
      if (fields.has(d) || constantExpression(init, earlier)) earlier.add(d);
    }
  }
  // Discover dependencies backwards, then emit them in declaration order.
  const needed = new Set(names.keys());
  for (const d of [...earlier].toReversed()) {
    if (!needed.has(d.name.getText())) continue;
    const stmt = d.parent.parent as ts.VariableStatement;
    // A projection emits lookup tables after scalar constants. Copy the scalar
    // from the frozen literal so the projected initializer cannot read ahead.
    const field = fields.get(d);
    const value = field ?? d.initializer!;
    const closed = closedNumericExpression(value);
    // Copying drops a type. Only a type such as number or string says nothing that has to be checked.
    const type = commentType(d);
    const typed = (type && !plainTypes.has(type.kind)) || ts.getJSDocSatisfiesTag(d);
    if (!closed && !bigintConstant(d) && typed) continue;
    const claim = closed ? constantClaim(d, value.getText()) : lostStatementType(stmt);
    if (claim) throw new Error(claim);
    function collect(node: ts.Node) {
      if (ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node.parent)) needed.add(node.text);
      ts.forEachChild(node, collect);
    }
    collect(value);
    parts.push({ origin: d.getStart(), text: field ? `const ${d.name.getText()} = ${field.getText()};\n` : copied(d) });
  }
  parts.reverse();
  for (const [name, [id, at]] of names) {
    if (
      id === at &&
      ts.isNewExpression(id.parent) &&
      ts.isThrowStatement(id.parent.parent) &&
      methods.importedError(id)
    ) {
      parts.push({ origin: at.getStart(), text: 'class ' + name + ' extends Error {}\n' });
      continue;
    }
    const value = methods.importedObject(name, at.getSourceFile()) ?? methods.numericImport(id, at);
    if (value !== undefined) parts.push({ origin: at.getStart(), text: 'const ' + name + ' = ' + value + ';\n' });
  }
  return parts.map((part) => ({ ...part, shared: true }));
}

// What a regular expression matches is decided by its `exec`.
const callsExec = new Set(['test', 'match', 'matchAll', 'replace', 'replaceAll', 'search', 'split']);

/** The name that a projection exports for a function which another projection calls. */
const exportedAs = (name: string) => 'verifyscript$' + name;

/** Whether a projection has this import for a call of a function that the other file may fail to give. */
export const importsHelper = (node: ts.Node): node is ts.ImportDeclaration =>
  ts.isImportDeclaration(node) && node.getText().includes(exportedAs(''));

const localImport = (node: ts.ImportDeclaration | ts.JSDocImportTag) =>
  ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.');

/**
 * Functions that need the same object state and imported bodies as methods, including their callers. A function with
 * `@trusted` is one of them only for a real class, which its projection would not have.
 */
function objectFunctions(source: ts.SourceFile, known: Methods) {
  const selected = new Set<ts.FunctionDeclaration>();
  /** Those with an object of a class, for which there is no other path. */
  const stateful = new Set<ts.FunctionDeclaration>();
  const callers = new Map<ts.FunctionDeclaration, ts.FunctionDeclaration[]>();
  const classes = new Set<string>();
  function remember(node: ts.ImportDeclaration | ts.JSDocImportTag) {
    if (!localImport(node)) return;
    const names = node.importClause?.namedBindings;
    if (node.importClause?.name) classes.add(node.importClause.name.text);
    if (names && ts.isNamedImports(names)) for (const item of names.elements) classes.add(item.name.text);
  }
  for (const stmt of [...source.statements, source.endOfFileToken]) {
    if (ts.isClassDeclaration(stmt) && stmt.name) classes.add(stmt.name.text);
    if (ts.isImportDeclaration(stmt)) remember(stmt);
    for (const doc of stmt.getChildren(source).filter(ts.isJSDoc))
      for (const tag of doc.tags ?? []) if (ts.isJSDocImportTag(tag)) remember(tag);
  }
  if (!classes.size) return { selected, stateful };
  function isClass(node: ts.TypeReferenceNode) {
    const type = namedType(node);
    try {
      return !!type && !!known.classDeclaration(type);
    } catch {
      return false;
    }
  }
  for (const fn of source.statements.filter(ts.isFunctionDeclaration)) {
    if (!fn.body || !fn.name) continue;
    const trusted = trustedBody(fn);
    function signature(node: ts.Node) {
      if (ts.isTypeReferenceNode(node) && classes.has(node.typeName.getText()) && (!trusted || isClass(node)))
        stateful.add(fn);
      ts.forEachChild(node, signature);
    }
    for (const type of [...fn.parameters.map((p) => commentType(p)), commentReturnType(fn)]) if (type) signature(type);
    if (trusted) continue;
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const owner = node.expression.expression;
        const binding = ts.isIdentifier(owner) && bindingOf(owner)?.parent;
        if (binding && importsOne(binding) && classes.has(owner.getText())) {
          try {
            known.resolve({ file: source, name: owner.getText() }, true);
            stateful.add(fn);
          } catch {
            // An imported constant can also have methods.
          }
        }
      }
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression)) {
        const target = bindingOf(node.expression)?.parent;
        // A throw needs only the inherited constructor, checked by inheritedError.
        const thrown = ts.isNewExpression(node) && ts.isThrowStatement(node.parent);
        if (target && ts.isFunctionDeclaration(target) && target.parent === source)
          callers.set(target, [...(callers.get(target) ?? []), fn]);
        if (target && ts.isClassDeclaration(target)) stateful.add(fn);
        const item = target && importsOne(target) && localImport(ts.findAncestor(target, ts.isImportDeclaration)!);
        if (item && !thrown) (ts.isNewExpression(node) ? stateful : selected).add(fn);
      }
      ts.forEachChild(node, visit);
    }
    visit(fn);
  }
  for (const fn of stateful) selected.add(fn);
  for (const fn of selected) for (const caller of callers.get(fn) ?? []) selected.add(caller);
  return { selected, stateful };
}

// The isolated projection has no checker. Require both the field and the assigned value
// to be explicitly declared as text, and neither parameter to have been rebound.
function textExec(object: ts.Expression): boolean {
  const access = object.parent;
  if (!ts.isIdentifier(object) || !ts.isPropertyAccessExpression(access) || access.name.text !== 'exec') return false;
  const store = access.parent;
  if (!ts.isBinaryExpression(store) || store.left !== access || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return false;
  const source = object.getSourceFile();
  const fn = ts.findAncestor(store, ts.isFunctionLike);
  // A local caller could pass an actual RegExp and a function despite the annotations.
  if (
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    fn.parent !== source ||
    !fn.name ||
    namesOf(source).get(fn.name.text)?.length !== 1
  )
    return false;
  const { bindings } = moduleWrites(source);
  const parameter = (id: ts.Expression) => {
    if (!ts.isIdentifier(id) || bindings.has(id.text)) return;
    const p = bindingOf(id)?.parent;
    if (p && ts.isParameter(p) && p.parent === fn && !p.initializer && !p.dotDotDotToken) return commentType(p);
  };
  const type = parameter(object);
  return (
    !!type &&
    ts.isTypeLiteralNode(type) &&
    type.members.some(
      (m) => ts.isPropertySignature(m) && m.name.getText() === 'exec' && m.type?.kind === ts.SyntaxKind.StringKeyword,
    ) &&
    (ts.isStringLiteralLike(store.right) || parameter(store.right)?.kind === ts.SyntaxKind.StringKeyword)
  );
}

// The checker gives `xs.every(...)` its standard meaning. A file that writes a
// property of that name may have replaced it on a built-in prototype.
// `own` has the members of imported namespaces, which no code can replace.
export function standardCalls(
  node: ts.Node,
  written: { has(name: string): boolean },
  own?: { has(node: ts.PropertyAccessExpression): boolean },
  where = 'in this file',
): void {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    !['Math', 'Number', 'Object'].includes(node.expression.expression.getText()) &&
    (written.has(node.expression.name.text) || (written.has('exec') && callsExec.has(node.expression.name.text))) &&
    !own?.has(node.expression)
  )
    throw new Error('The method ' + node.expression.name.text + ' may be replaced ' + where);
  // Code can also reach the class under another name, so the name of the symbol is enough.
  if (node.kind === ts.SyntaxKind.InstanceOfKeyword && node.getSourceFile().text.includes('hasInstance'))
    throw new Error('Symbol.hasInstance may replace instanceof in this file');
  ts.forEachChild(node, (child) => standardCalls(child, written, own, where));
}

// A shadowed numeric type is reported where a projection reads it, which
// includes paths without a handler of their own.
export function isolate(
  source: ts.SourceFile,
  unbound: Set<number>,
  error: ErrorAt,
  annotate: (input: string, typed: boolean) => Parsed | Diagnostic | undefined,
  float64: boolean,
  usage: MethodFields | undefined,
  classesOnly: boolean,
  packTypes: ReadonlySet<string>,
  untrusted: ReadonlySet<string>,
  methodSources: MethodSources,
): Parsed | Diagnostic {
  try {
    return project(source, unbound, error, annotate, float64, usage, classesOnly, packTypes, untrusted, methodSources);
  } catch (e) {
    return error(0, (e as Error).message);
  }
}

export const commonJsUnsupported = 'CommonJS require and module.exports are unsupported. Use import and export';

// A .cjs file states its exports and imports in code that the projection leaves out.
export function commonJs(node: ts.Node): ts.Node | undefined {
  if (
    ts.isIdentifier(node) &&
    ['require', 'module', 'exports'].includes(node.text) &&
    !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
  )
    return node;
  return ts.forEachChild(node, commonJs);
}

/**
 * Code in a file with `import` or `export` that names the exports of CommonJS. Compiled to CommonJS, it can replace an
 * export. TypeScript does not report it there, and it can be in a function that no check reads.
 */
export function replacedExports(node: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (ts.isIdentifier(node) && (node.text === 'exports' || node.text === 'module')) {
    const { parent } = node;
    const property =
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isBindingElement(parent) && parent.propertyName === node);
    let use = parent;
    while (wrapper(use)) use = use.parent;
    // Such as module.hot of a bundler.
    const other = node.text === 'module' && ts.isPropertyAccessExpression(use) && use.name.text !== 'exports';
    const local = checker
      .getSymbolAtLocation(node)
      ?.declarations?.some(
        (d) => !d.getSourceFile().isDeclarationFile && !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient),
      );
    if (!property && !other && !local && !tested(node)) return node;
  }
  return ts.forEachChild(node, (child) => replacedExports(child, checker));
}

/** Whether code only asks for CommonJS, as in `const free = typeof module == 'object' && module && !module.nodeType && module`. */
function tested(name: ts.Identifier) {
  let use: ts.Node = name;
  while (wrapper(use.parent) || (isAccess(use.parent) && use.parent.expression === use)) use = use.parent;
  const { parent } = use;
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) return true;
  const reads = (node: ts.Node) =>
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind < ts.SyntaxKind.FirstAssignment || node.operatorToken.kind > ts.SyntaxKind.LastAssignment);
  if (!reads(parent)) return false;
  while (reads(use.parent) || wrapper(use.parent)) use = use.parent;
  const { parent: holder } = use;
  if (!ts.isVariableDeclaration(holder) || !ts.isIdentifier(holder.name)) return false;
  const held = holder.name.text;
  return !fieldChanges(name.getSourceFile()).some(({ object }) => {
    let root: ts.Node = object;
    while (wrapper(root) || isAccess(root)) root = root.expression;
    return ts.isIdentifier(root) && root.text === held;
  });
}

// A declaration whose body a method can run.
const isCallee = (node: ts.Node) =>
  (ts.isClassElement(node) && ts.isClassLike(node.parent)) ||
  (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent));

function calleeName(node: ts.Node) {
  const { name } = node as ts.NamedDeclaration;
  const cls = ts.isClassLike(node.parent) ? (node.parent.name?.text ?? 'class') + '.' : '';
  return cls + (name?.getText() ?? 'constructor');
}

/** A use of a declaration of the file for which `test` holds. */
function useOf(node: ts.Node, test: (statement: ts.Node) => boolean): ts.Identifier | undefined {
  const property = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
  if (ts.isIdentifier(node) && !property && bindingsOf(node).some((name) => test(topLevel(name)))) return node;
  const body = trustedBody(node);
  return ts.forEachChild(node, (child) => (child === body ? undefined : useOf(child, test)));
}

/** Whether an expression leads to a parameter, or to a field of one, also through locals. */
function fromParameter(node: ts.Node, seen = new Set<ts.Node>()): boolean {
  if (wrapper(node) || isAccess(node)) return fromParameter(node.expression, seen);
  const declaration = ts.isIdentifier(node) && bindingOf(node)?.parent;
  if (!declaration || seen.has(declaration)) return false;
  seen.add(declaration);
  if (ts.isParameter(declaration)) return true;
  return ts.isVariableDeclaration(declaration) && !!declaration.initializer
    ? fromParameter(declaration.initializer, seen)
    : false;
}

/** The type of a parameter or of a field of one, as a comment gives it. */
function objectType(node: ts.Expression, methods: Methods): ts.TypeNode | undefined {
  if (wrapper(node)) return objectType(node.expression, methods);
  if (isAccess(node)) {
    const type = objectType(node.expression, methods);
    const name = ts.isElementAccessExpression(node) ? node.argumentExpression : node.name;
    const known = ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(name);
    return type && known ? methods.memberType(type, (name as ts.Identifier).text)?.type : type && elementType(type);
  }
  const declaration = ts.isIdentifier(node) && bindingOf(node)?.parent;
  if (!declaration) return;
  if (ts.isParameter(declaration)) return commentType(declaration);
  return ts.isVariableDeclaration(declaration) &&
    declaration.parent.flags & ts.NodeFlags.Const &&
    declaration.initializer &&
    declaration.end <= node.pos
    ? objectType(declaration.initializer, methods)
    : undefined;
}

/**
 * Refuse a function that changes a field which the invariant of a class reads, or which can get a value that the class
 * does not allow. The type of its parameter names no class, so nothing else checks an instance of the class.
 */
function keepClasses(fn: CheckedFunction, methods: Methods) {
  const changes: { node: ts.Node; key: string | undefined }[] = [];
  const visit = (node: ts.Node): void => {
    const target = written(node);
    const callee = ts.isCallExpression(node) && isAccess(node.expression) ? node.expression : undefined;
    if (target && isAccess(target) && fromParameter(target.expression)) {
      const name = ts.isElementAccessExpression(target) ? target.argumentExpression : target.name;
      const key =
        ts.isPropertyAccessExpression(target) || ts.isStringLiteralLike(name)
          ? (name as ts.Identifier).text
          : undefined;
      changes.push({ node: target, key });
      const problem = key !== undefined && methods.narrowerField(target, key, objectType(target.expression, methods));
      if (problem) fail(target, problem);
    }
    // Any array can be the one in a field.
    if (callee && ts.isPropertyAccessExpression(callee) && arrayChange(node) && fromParameter(callee.expression))
      changes.push({ node: callee, key: undefined });
    ts.forEachChild(node, visit);
  };
  visit(fn.body!);
  if (!changes.length) return;
  for (const cls of methods.withInvariants()) {
    const reads = new Set<string>();
    const collect = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) for (const key of methods.dataKeys(node.name.text)) reads.add(key);
      ts.forEachChild(node, collect);
    };
    for (const { comment } of classInvariants(cls))
      collect(ts.createSourceFile('invariant.js', String(comment), ts.ScriptTarget.ES2022, true));
    const found = changes.find(({ key }) => key === undefined || reads.has(key));
    if (found)
      fail(
        found.node,
        `${found.node.getText()} is changed here, which can break the @invariant of ${cls.name!.text}. Move the change to a method of the class, or declare the parameter with the class`,
      );
  }
}

/** Leave out the statements that use one that is left out, directly or through others. */
export function leaveCallers(
  statements: readonly ts.Statement[],
  isLeft: (statement: ts.Node) => boolean,
  leaveOut: (statement: ts.Statement, problem: Unsupported) => void,
): void {
  const callers = statements.filter((statement) => {
    const use = isLeft(statement) ? undefined : useOf(statement, isLeft);
    if (use) leaveOut(statement, new Unsupported(use, 'Unverified callee ' + use.text));
    return use;
  });
  if (callers.length) leaveCallers(statements, isLeft, leaveOut);
}

/** The functions outside of a function that its code calls: the names where they are declared, each with one call. */
function calledNames(fn: ts.Node) {
  const names = new Map<ts.Identifier, ts.CallExpression>();
  function visit(node: ts.Node) {
    const name = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && bindingOf(node.expression);
    if (name && !ts.findAncestor(name, (n) => n === fn)) names.set(name, node);
    ts.forEachChild(node, visit);
  }
  visit(fn);
  return names;
}

export const declaresType = (tag: ts.JSDocTag) => ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag);

/**
 * The comments with the types that some code names, if each is in front of a statement that is not in `kept`. A type
 * that needs an import, a class or a name that may not exist is left out, because it is always an error here.
 */
function lostTypes(source: ts.SourceFile, kept: ReadonlySet<ts.Node>, code: string) {
  const docs = [...source.statements, source.endOfFileToken]
    .filter((node) => !kept.has(node))
    .flatMap((node) => node.getChildren(source).filter(ts.isJSDoc))
    .filter(({ tags }) => tags?.some(declaresType) && tags.every((t) => declaresType(t) || ts.isJSDocTemplateTag(t)));
  const docOf = (tag: ts.Node) => ts.findAncestor(tag, ts.isJSDoc)!;
  const known = (node: ts.Node, seen: readonly ts.JSDoc[]): boolean => {
    if (ts.isImportTypeNode(node) || ts.isTypeQueryNode(node)) return false;
    if (ts.isTypeReferenceNode(node)) {
      const ref = namedType(node);
      const tag = ref && !ref.hidden && typedef(ref);
      if (tag ? !seen.includes(docOf(tag)) && !closed(docOf(tag), seen) : !ref?.hidden && !isBuiltin(node))
        return false;
    }
    return !ts.forEachChild(node, (child) => !known(child, seen));
  };
  const closed = (doc: ts.JSDoc, seen: readonly ts.JSDoc[] = []) =>
    (docs.includes(doc) || kept.has(doc.parent)) && known(doc, [...seen, doc]);
  const found = new Set<ts.JSDoc>();
  const add = (words: Set<string>) => {
    for (const doc of docs)
      if (
        !found.has(doc) &&
        doc.tags!.some((t) => declaresType(t) && words.has(t.name?.getText() ?? '')) &&
        closed(doc)
      ) {
        found.add(doc);
        add(wordsOf(doc.getText()));
      }
  };
  add(wordsOf(code));
  return [...found];
}

export const wordsOf = (text: string) => new Set(text.match(/[\w$]+/g));

/** Projecting a local declaration may neither capture another use nor change how a free name resolves. */
function checkLocalScope(outer: ts.FunctionDeclaration, local: ts.FunctionDeclaration) {
  const source = outer.getSourceFile();
  const key = local.name!.text;
  const outside = source.text.slice(0, outer.pos) + '\n' + source.text.slice(outer.end);
  if (
    outside.includes(key) ||
    namesOf(source)
      .get(key)
      ?.some(
        (id) =>
          id !== local.name &&
          (id.pos < outer.pos || id.end > outer.end || !ts.isCallExpression(id.parent) || id.parent.expression !== id),
      ) ||
    bindingsOf(local.name!).length !== 1
  )
    fail(local, 'Expected a unique local function name used only in direct calls');
  if (trustedBody(local)) fail(local, 'Expected an implementation for a local contract');
  // Include the contract expressions and types, which are not children in the syntax tree.
  const text = local.getFullText();
  if (
    text.includes('\\') ||
    [...new Set(text.match(/[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*/gu))].some((word) =>
      bindingsFrom(word, local.parent, local).some(
        (id) => id !== local.name && id.pos >= outer.pos && id.end <= outer.end,
      ),
    )
  )
    fail(local, 'A local function with an isolated contract cannot capture an enclosing binding');
}

function project(
  source: ts.SourceFile,
  unbound: Set<number>,
  error: ErrorAt,
  annotate: (input: string, typed: boolean) => Parsed | Diagnostic | undefined,
  float64: boolean,
  usage: MethodFields | undefined,
  classesOnly: boolean,
  packTypes: ReadonlySet<string>,
  untrusted: ReadonlySet<string>,
  methodSources: MethodSources,
): Parsed | Diagnostic {
  const methods = new Methods([source], methodSources);
  // It only looks for helpers. What it reads is checked where the projection of that file is.
  const helpers = new Methods([source], methodSources);
  try {
    refuseTrustedCode(source);
  } catch (e) {
    return stopped(source, e);
  }
  // The ordinary checker reports these in a class-only pass.
  const form = !classesOnly && source.fileName.endsWith('.cjs') && commonJs(source);
  if (form) return error(form.getStart(), commonJsUnsupported);
  const pieces: Piece[] = [];
  const lowered: LoweredMethod[] = [];
  const direct = new Methods([source], methodSources);
  const problems: Diagnostic[] = [];
  // A position in the source, not in the projection. A called method of another file can have the problem.
  const inSource = (d: Diagnostic) => ({ ...d, file: methodFile(d.file) });
  /**
   * The declarations that are left out, by their place. This file is read again if another module leads back to it, so
   * a node is no key. `callee` names the code with the problem, which can be another declaration.
   */
  const left = new Map<string, { node: ts.Node; problem: Diagnostic; callee: string }>();
  const place = (node: ts.Node) => resolve(node.getSourceFile().fileName) + ':' + node.pos;
  /** Leave out one declaration, and later whatever calls it. The others are checked. */
  function leaveOut(node: ts.Node, e: unknown, prefix = '') {
    const { message, ...at } = inSource(stopped(node, e));
    const callee = (e instanceof Unsupported && ts.findAncestor(e.node, isCallee)) || node;
    left.set(place(node), { node, problem: { ...at, message: prefix + message }, callee: calleeName(callee) });
  }
  /** Without a method, lower the constructor. */
  function lower(
    cls: ts.Identifier,
    method?: ts.MethodDeclaration | ts.AccessorDeclaration,
    /** The method of a base class whose contract this one has to keep. */
    base?: Overridable,
  ) {
    const kind = !method || ts.isMethodDeclaration(method) ? '' : ts.isGetAccessorDeclaration(method) ? 'get$' : 'set$';
    const shared =
      method &&
      ts.isMethodDeclaration(method) &&
      !isStaticMember(method) &&
      ts.isClassDeclaration(method.parent) &&
      method.parent.members.some(
        (m) => ts.isMethodDeclaration(m) && isStaticMember(m) && m.name.getText() === method.name.getText(),
      );
    const name = cls.text + (shared ? '.prototype.' : '.') + kind + (method?.name.getText() ?? 'constructor');
    const jsx = method && findJsx(method);
    if (jsx) fail(jsx, jsxUnsupported);
    const result = lowerMethod(source, name, methodSources, direct, base ? undefined : method && usage, !float64, base);
    const read = new Set([source, ...direct.sources()]);
    checkNumericBindings(source.fileName, result.texts.join('\n'), read, packTypes);
    lowered.push(result);
    return result;
  }
  /** Check a member against each contract that it overrides, since code that knows only the base class can run it. */
  function compare(cls: ts.ClassDeclaration, name: ts.Identifier, member: Overridable) {
    for (const base of direct.overridden(cls, member))
      try {
        lower(name, member, base);
      } catch (e) {
        const { message: _, ...at } = inSource({
          ...location(e instanceof Unsupported ? e.node : member),
          message: '',
        });
        lowered.push(refusedOverride(member, base, at, (e as Error).message));
      }
  }
  /** The problem that stops a check, at the code that has it. */
  function stopped(node: ts.Node, e: unknown): Diagnostic {
    if (e instanceof Unsupported) methodSources.reject(e.node);
    return e instanceof Unsupported
      ? { ...location(e.node), message: e.message }
      : {
          ...error(node.getStart(), (e as Error).message),
          ...(e instanceof UnresolvedClass && { unresolvedClass: e.reference }),
        };
  }
  /** Refuse a trusted function that changes an object of its caller. Its body gets no other check. */
  function keepsArguments(statement: ts.Statement) {
    const { source: read, checker } = methodSources.read(source);
    const copy = read.statements[source.statements.indexOf(statement)]!;
    const own = ts.isFunctionDeclaration(copy) ? copy : boundArrow(copy)!.fn;
    refuseChanges(own, checker, `Cannot trust ${calleeName(ts.isFunctionDeclaration(own) ? own : own.parent)}: `);
  }
  /** The text of a trusted function without the code in its body, which can use anything. */
  function trustedPieces(statement: ts.Statement, fn: CheckedFunction, body: ts.ConciseBody): Piece[] {
    if (ts.isFunctionDeclaration(statement)) stable(statement);
    const lost = lostSignature(fn);
    if (lost) fail(fn, lost);
    keepsArguments(statement);
    const origin = statement.getFullStart();
    const text = source.text.slice(origin, body.getStart());
    const rest = '{ throw 0; }' + source.text.slice(body.end, statement.end) + '\n';
    const [kept] = ts.createSourceFile(source.fileName, text + rest, ts.ScriptTarget.ES2022, true).statements;
    if (reserved(kept!)) throw new Error(`${reservedNames} in an isolated function`);
    checkNumericBindings(source.fileName, text, [source, ...methods.sources()], packTypes);
    return [
      { origin, text },
      { origin: body.getStart(), text: rest },
    ];
  }
  /**
   * Import a helper so that the function checker calls it. The projection of its file exports it under a name of its
   * own, whatever export leads to it. It is undefined if the form of the helper rules this out.
   */
  function contractImport(name: ts.Identifier): Pick<Piece, 'text' | 'helper'> | undefined {
    if (!/^\w+$/.test(name.text) || !localImport(ts.findAncestor(name, ts.isImportDeclaration)!)) return;
    let helper: ts.Identifier | undefined;
    let fn: CheckedFunction;
    try {
      const type = { file: source, name: name.text };
      const arrow = helpers.arrowHelper(type);
      fn = arrow?.fn ?? helpers.helper(type);
      helper = arrow?.name ?? fn.name;
    } catch {
      return;
    }
    if (!helper) return;
    const { fileName } = helper.getSourceFile();
    if (!/^\w+$/.test(helper.text) || !methodSources.canImport(fileName, source.fileName)) return;
    // The function checker reads the types of a parameter from its declaration only.
    if (!fn.parameters.every((p) => p.initializer ?? p.dotDotDotToken ?? commentType(p))) return;
    if (ts.isFunctionDeclaration(fn) && objectFunctions(helper.getSourceFile(), direct).stateful.has(fn)) return;
    const path = relative(dirname(source.fileName), fileName).replaceAll('\\', '/');
    const specifier = JSON.stringify(path.startsWith('../') ? path : './' + path);
    return { helper, text: `import { ${exportedAs(helper.text)} as ${name.text} } from ${specifier};\n` };
  }
  let replacesText = false;
  let textOnlyExec: boolean | undefined;
  /** The text of a function, with the constants and the imported helpers that it uses. */
  function functionPieces(statement: ts.Statement, arrow?: ts.ArrowFunction): Piece[] {
    const body = trustedBody(statement);
    if (body) return trustedPieces(statement, arrow ?? (statement as ts.FunctionDeclaration), body);
    const fn = arrow ?? (statement as ts.FunctionDeclaration);
    const jsx = findJsx(statement);
    if (jsx) fail(jsx, jsxUnsupported);
    if (ts.isFunctionDeclaration(statement)) stable(statement);
    const { properties, foreign, own, added } = moduleWrites(source);
    const exec = foreign.get('exec');
    textOnlyExec ??=
      !!exec?.length && !own.has('exec') && !added.has('exec') && exec.every(textExec) && !mentionsPrototype(source);
    standardCalls(statement, textOnlyExec ? { has: (key) => key !== 'exec' && properties.has(key) } : properties);
    replacesText = listTextCalls.some((name) => properties.has(name));
    const lost = lostType(fn);
    if (lost) fail(lost.node, lost.message);
    keepClasses(fn, methods);
    if (reserved(statement)) throw new Error(`${reservedNames} in an isolated function`);
    const origin = statement.getFullStart();
    const bindings = constants(statement, fn, methods);
    for (const [name, call] of calledNames(fn)) {
      const helper = importsOne(name.parent) && contractImport(name);
      if (helper) bindings.push({ ...helper, origin: call.getStart(), shared: true });
    }
    checkNumericBindings(source.fileName, statement.getFullText(), [source, ...methods.sources()], packTypes);
    return [...bindings, { origin, text: statement.getFullText() + '\n' }];
  }
  /** Check the initializer itself. A property access is never rewritten into a call of this function. */
  function arrowField(cls: ts.Identifier, field: ts.PropertyDeclaration, arrow: ts.ArrowFunction) {
    if (
      !ts.isIdentifier(field.name) ||
      isStaticMember(field) ||
      field.type ||
      field.questionToken ||
      field.modifiers?.some((m) => ts.isDecorator(m)) ||
      cls.text.includes('$') ||
      field.name.text.includes('$')
    )
      fail(field, 'Expected an instance field with a plain name and an arrow initializer');
    const name = cls.text + '$' + field.name.getText();
    const writes = moduleWrites(source);
    if (writes.properties.has(field.name.getText()) || writes.computed.length || writes.unnamed.length)
      fail(field, 'A write could replace this arrow field');
    if (reserved(field) || source.text.includes(name) || namesOf(source).has(name))
      fail(field, 'The generated name of this arrow field is already in use');
    if (trustedBody(field)) fail(field, 'Expected an implementation for an arrow field contract');
    const check = (node: ts.Node): void => {
      if (
        node.kind === ts.SyntaxKind.ThisKeyword ||
        node.kind === ts.SyntaxKind.SuperKeyword ||
        ts.isPrivateIdentifier(node) ||
        (ts.isIdentifier(node) && node.text === 'arguments')
      )
        fail(node, 'An arrow field contract needs a function independent of its receiver');
      if (
        ts.isIdentifier(node) &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
        bindingsOf(node).some((id) => id.pos < arrow.pos || id.end > arrow.end)
      )
        fail(node, 'An arrow field cannot capture a binding outside its initializer');
      ts.forEachChild(node, check);
    };
    check(arrow);
    standardCalls(arrow, writes.properties);
    const lost = lostType(arrow);
    if (lost) fail(lost.node, lost.message);
    const origin = field.getFullStart();
    pieces.push(
      { origin, text: source.text.slice(origin, field.getStart()) },
      { origin: field.getStart(), text: 'const ' + name + ' = ' },
      { origin: arrow.getStart(), text: arrow.getText() + ';\n' },
    );
  }
  // Reporting counts the clauses of the source.
  const isolatedTags = new Map<string, ts.JSDocTag[]>();
  // Set `checked` for a function that is checked even without tags of its own.
  function contracts(node: ts.Node, checked = false) {
    const tags = ts.getJSDocTags(node).filter((tag) => unbound.has(tag.getStart()));
    if (tags.length || checked) for (const tag of bodyTags(node)) unbound.delete(tag.getStart());
    const name = ts.isVariableStatement(node) ? boundArrow(node)?.name : ts.isFunctionDeclaration(node) && node.name;
    if (name) isolatedTags.set(name.text, tags);
    if (ts.isClassDeclaration(node.parent) && node.parent.name && ts.isClassElement(node)) {
      const prefix = ts.isGetAccessorDeclaration(node) ? 'get$' : ts.isSetAccessorDeclaration(node) ? 'set$' : '';
      isolatedTags.set(node.parent.name.text + '$' + prefix + (node.name?.getText() ?? 'constructor'), tags);
    }
    for (const tag of tags) {
      if (!ts.isMethodDeclaration(node) && ['reads', 'writes', 'preserves'].includes(tag.tagName.text)) continue;
      unbound.delete(tag.getStart());
    }
    return tags;
  }
  /** The text of a function for the function checker, if each imported helper that it calls can be one there too. */
  function asFunction(statement: ts.FunctionDeclaration): Piece[] | undefined {
    if (objects?.stateful.has(statement) || trustedBody(statement)) return;
    try {
      const pieces = functionPieces(statement);
      const imported = [...calledNames(statement).keys()].filter((name) => importsOne(name.parent));
      return imported.every(contractImport) ? pieces : undefined;
    } catch {
      return;
    }
  }
  const functions: { statement: ts.Statement; pieces: Piece[] }[] = [];
  const projectionInfo = methodSources.generated?.get(resolve(source.fileName));
  const projectedCallers = classesOnly && projectionInfo && !projectionInfo.typed;
  const objects = classesOnly && !projectedCallers ? undefined : objectFunctions(source, direct);
  // The functions that the projections of other files call.
  const wanted = classesOnly ? undefined : methodSources.wanted.get(resolve(source.fileName));
  // A file that only such a call leads to is checked for these functions alone.
  const only = wanted && methodSources.onlyWanted(source.fileName) ? new Set<ts.Node>() : undefined;
  const functionName = (statement: ts.Statement) =>
    ts.isFunctionDeclaration(statement) ? statement.name?.text : boundArrow(statement)?.name.text;
  for (const statement of only ? source.statements : [])
    if (wanted!.has(functionName(statement) ?? '')) only!.add(statement);
  for (const statement of only ?? []) for (const name of calledNames(statement).keys()) only!.add(topLevel(name));
  /** Functions that the function checker may read instead of the method checker, and what to do if it cannot. */
  const candidates: { statement: ts.FunctionDeclaration; pieces: Piece[]; otherwise: () => void }[] = [];
  // The members of a class with an invariant about an array, by their place.
  const sequenceMembers = new Set<string>();
  for (const statement of source.statements) {
    const arrow = boundArrow(statement)?.fn;
    const cls = ts.isClassDeclaration(statement) ? statement : undefined;
    const name = boundArrow(statement)?.name ?? (ts.isFunctionDeclaration(statement) ? statement.name : cls?.name);
    if (name && (untrusted.has(name.text) || (only && !only.has(statement)))) {
      for (const node of [statement, ...(cls?.members ?? [])]) contracts(node);
      continue;
    }
    if (arrow || ts.isFunctionDeclaration(statement)) {
      const tags = contracts(statement);
      // A contract on a declaration directly inside an unchecked function can stand on its own.
      if (!classesOnly && !tags.length && !wanted?.has(name!.text) && ts.isFunctionDeclaration(statement)) {
        for (const local of statement.body?.statements ?? []) {
          if (!ts.isFunctionDeclaration(local) || !local.name || !local.body || !hasContractTag(local)) continue;
          if (!contracts(local).length) continue;
          try {
            checkLocalScope(statement, local);
            functions.push({ statement: local, pieces: functionPieces(local) });
          } catch (e) {
            leaveOut(local, e);
          }
        }
      }
      // The ordinary checker owns top-level functions in a class-only pass.
      if ((!tags.length && !wanted?.has(name!.text)) || (classesOnly && (!projectedCallers || trustedBody(statement))))
        continue;
      try {
        // The projection leaves out the other code of the file, so look for its assignments here.
        const unstable = arrow && unstableArrow(arrow.parent);
        if (unstable) fail(name!, unstable);
        if (ts.isFunctionDeclaration(statement) && objects?.selected.has(statement)) {
          const asMethod = () => {
            if (trustedBody(statement)) {
              stable(statement);
              keepsArguments(statement);
            } else {
              const jsx = findJsx(statement);
              if (jsx) fail(jsx, jsxUnsupported);
            }
            checkNumericBindings(source.fileName, statement.getFullText(), [source], packTypes);
            const result = lowerMethod(source, statement.name!.text, methodSources, direct, undefined, !float64);
            checkNumericBindings(source.fileName, result.texts.join('\n'), [source, ...direct.sources()], packTypes);
            lowered.push(result);
          };
          // The method checker runs the bodies of helpers, which can say more than their contracts. So the function
          // checker reads only what the method checker refuses, and what another function checked by it calls. This goes
          // by the form of the code. A proof that fails is not tried again on the other path.
          const first = wanted?.has(statement.name!.text) && asFunction(statement);
          if (first) {
            const otherwise = () => {
              try {
                asMethod();
              } catch (e) {
                leaveOut(statement, e);
              }
            };
            candidates.push({ statement, pieces: first, otherwise });
            continue;
          }
          try {
            asMethod();
          } catch (e) {
            const pieces = asFunction(statement);
            if (pieces) candidates.push({ statement, pieces, otherwise: () => leaveOut(statement, e) });
            else throw e;
          }
        } else functions.push({ statement, pieces: functionPieces(statement, arrow) });
      } catch (e) {
        leaveOut(statement, e);
      }
    }
    if (!ts.isClassDeclaration(statement) || !statement.name) continue;
    const classTags = contracts(statement);
    if (classTags.length || statement.members.some((m) => ts.getJSDocTags(m).some((t) => unbound.has(t.getStart())))) {
      try {
        stable(statement);
        methodSources.read(source);
      } catch (e) {
        return stopped(statement, e);
      }
    }
    const invalid = classTags.find((tag) => tag.tagName.text !== 'invariant' || typeof tag.comment !== 'string');
    if (invalid) return error(invalid.getStart(), 'Expected a class invariant');
    const sequences = (tags: readonly ts.JSDocTag[]) =>
      [...classTags, ...tags].some((tag) => sequenceClause.test(String(tag.comment)));
    // Unlike a range of numbers, the state of an array is easy to break from a member that nobody checks.
    if (sequences([])) {
      const checked = (member: ts.ClassElement) =>
        (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) && hasContractTag(member);
      const unchecked = statement.members.find((member) => !checked(member));
      if (unchecked || !statement.members.some(ts.isConstructorDeclaration))
        return error(
          (unchecked ?? statement).getStart(),
          'An invariant about an array of records needs a constructor and a contract on every member',
        );
      for (const member of statement.members) sequenceMembers.add(place(member));
    }
    // With --isolated, existing instances are assumed to satisfy invariants.
    const invariants = classesOnly ? methods.invariants({ file: source, name: statement.name.text }) : [];
    const constructor = statement.members.find(ts.isConstructorDeclaration);
    const own = constructor ? contracts(constructor, invariants.length > 0) : [];
    if (own.length || (invariants.length && (constructor || statement.heritageClauses))) {
      try {
        lower(statement.name);
      } catch (e) {
        const message = 'Cannot check the constructor. ' + (e as Error).message;
        // An inherited invariant can stand in another file.
        const at = (classTags[0] ?? own[0] ?? constructor ?? statement).getStart();
        const problem = inSource(error(at, message));
        const node = constructor ?? statement;
        left.set(place(node), { node, problem, callee: calleeName(node) });
      }
      isolatedTags.set(statement.name.text + '$constructor', [...own, ...classTags]);
    } else if (invariants.length) {
      try {
        pieces.push(...construction(statement, invariants));
      } catch (e) {
        return error(invariants[0]!.getStart(), (e as Error).message);
      }
      isolatedTags.set(statement.name.text + '$constructor', invariants);
    }
    // Such a member is checked only because of the invariant.
    const unkept = 'Cannot check that this member keeps the class invariant. ';
    for (const method of statement.members) {
      if (ts.isPropertyDeclaration(method) && method.initializer && ts.isArrowFunction(method.initializer)) {
        if (!contracts(method).length) continue;
        try {
          arrowField(statement.name, method, method.initializer);
        } catch (e) {
          leaveOut(method, e);
        }
        continue;
      }
      if (ts.isGetAccessorDeclaration(method) || ts.isSetAccessorDeclaration(method)) {
        const kept = invariants.length > 0 && !isStaticMember(method);
        const tags = contracts(method, kept);
        // The other members rely on the invariant, so every member must keep it.
        if (!tags.length && !kept) continue;
        try {
          if (statement.name.text.includes('$') || ts.getJSDocTags(method).some((t) => t.tagName.text === 'numeric'))
            throw new Error('Expected a plain accessor without a numeric mode override');
          lower(statement.name, method);
          if (tags.length && ts.isGetAccessorDeclaration(method)) compare(statement, statement.name, method);
        } catch (e) {
          leaveOut(method, e, tags.length ? '' : unkept);
        }
        continue;
      }
      if (!ts.isMethodDeclaration(method) || !method.body) continue;
      const kept = invariants.length > 0 && !isStaticMember(method);
      const tags = contracts(method, kept);
      if (!tags.length && !kept) continue;
      try {
        methods.checkMember(statement, method, statement, true);
        const permissions: Permissions = {};
        const clauses = tags.filter((tag) => {
          const kind = tag.tagName.text;
          if (
            kind === 'requires' &&
            typeof tag.comment === 'string' &&
            /^(preservesState|writesOnly)\(/.test(tag.comment)
          )
            permissions.notification = tag.comment;
          if (kind !== 'reads' && kind !== 'writes' && kind !== 'preserves') return true;
          if (permissions[kind] || typeof tag.comment !== 'string') throw new Error('Expected one ' + kind + ' list');
          const paths = permittedPaths(tag.comment);
          if (paths.some((p) => !/^\w+(?:\.\w+)+$/.test(p))) throw new Error('Expected field paths in ' + kind);
          permissions[kind] = paths;
          return false;
        });
        if (!clauses.length && tags.length) throw new Error('Field permissions require a method contract');
        const views =
          clauses.some((tag) => viewClause.test(String(tag.comment))) ||
          method.parameters.some((p) => commentType(p)?.getText() === 'Float64Array');
        if (views && !float64) throw new Error('Float64Array contracts require float64 mode');
        if (views && permissions.preserves) throw new Error('Float64Array contracts do not support @preserves');
        const { functions } = lower(statement.name, method);
        if (clauses.some((tag) => /\bstridedFloat64\s*\(/.test(String(tag.comment))))
          permissions.ranges = clauses.map((t) => '@' + t.tagName.text + ' ' + t.comment);
        if (usage && Object.keys(permissions).length)
          (usage.permissions ??= new Map()).set(functions[0]!.name, permissions);
        if (tags.length && !isStaticMember(method)) compare(statement, statement.name, method);
      } catch (e) {
        leaveOut(method, e, tags.length ? '' : unkept);
      }
    }
  }
  // A function checked on its own needs each function of the file that it calls in the projection.
  let possible = candidates;
  for (let before = NaN; before !== possible.length;) {
    before = possible.length;
    const there = new Set([...functions, ...possible].map(({ statement }) => statement));
    possible = possible.filter(({ statement }) =>
      [...calledNames(statement).keys()].every((name) => {
        const callee = topLevel(name) as ts.Statement;
        return there.has(callee) || !(ts.isFunctionDeclaration(callee) || boundArrow(callee));
      }),
    );
  }
  for (const candidate of candidates) {
    if (possible.includes(candidate)) functions.push(candidate);
    else candidate.otherwise();
  }
  const isLeft = (node: ts.Node) => left.has(place(node));
  leaveCallers(
    functions.map(({ statement }) => statement),
    isLeft,
    leaveOut,
  );
  const kept = functions.flatMap((fn) => (isLeft(fn.statement) ? [] : fn.pieces));
  for (const { helper } of kept)
    if (helper) methodSources.want(helper.getSourceFile().fileName, helper.text, source.fileName);
  for (const { statement } of functions) {
    const name = !isLeft(statement) && functionName(statement);
    if (name && wanted?.has(name))
      kept.push({ origin: statement.getStart(), text: `export { ${name} as ${exportedAs(name)} };\n` });
  }
  // One copy of each constant, before the functions that use it.
  const shared = new Map(kept.flatMap((piece) => (piece.shared ? [[piece.text, piece] as const] : [])));
  pieces.push(...shared.values(), ...kept.filter((piece) => !piece.shared));
  const reported = new Set<string>();
  // Two methods that call each other have no problem of their own.
  const names = new Set([...left.values()].flatMap(({ node, callee }) => (callee === calleeName(node) ? callee : [])));
  for (const { node, problem, callee } of left.values()) {
    const { file, line, column } = problem;
    const at = [file, line, column].join(':');
    // Report a problem once, where it is.
    const elsewhere =
      callee !== calleeName(node) && (reported.has(at) || (names.has(callee) && file === methodFile(source.fileName)));
    problems.push(elsewhere ? inSource(error(node.getStart(), 'Unverified callee ' + callee)) : problem);
    reported.add(at);
  }
  // A method runs the bodies of its callees, also of those that they call.
  let broken = [...left.values()].find(({ node }) => sequenceMembers.has(place(node)))?.problem;
  const checked = lowered.filter(({ declaration, callees, functions }) => {
    const callee = callees.find(isLeft);
    if (callee && !functions[0]!.overrides) {
      const problem = inSource(error(declaration.getStart(), 'Unverified callee ' + calleeName(callee)));
      problems.push(problem);
      if (sequenceMembers.has(place(declaration))) broken ??= problem;
    }
    return !callee;
  });
  // The other members rely on the array, so none is checked if one of them is not.
  if (broken) return broken;
  for (const offset of unbound)
    if (!classesOnly || source.statements.some((s) => ts.isClassDeclaration(s) && s.pos <= offset && offset < s.end)) {
      const problem = strayTag(source, offset);
      return problem
        ? error(offset, problem)
        : error(offset, 'Expected a contract on a function or instance method', 'trailing');
    }
  if (pieces.some((piece) => piece.construction))
    pieces.push({ origin: 0, text: "\nimport { assert as post$$assert } from '@verifyscript/core';\n" });
  // The functions share a lookup table, so it stays outside them.
  const words = new Set(pieces.flatMap(({ text }) => text.match(/\w+/g) ?? []));
  // A type alias or an unrelated Flow function can be left out of the projection.
  // Parsing a JSDoc-only projection as TypeScript would discard its parameter types.
  const typed =
    !classesOnly &&
    flowSyntax(source) &&
    functions.some(({ statement }) => {
      if (isLeft(statement)) return false;
      const fn = ts.isFunctionDeclaration(statement) ? statement : boundArrow(statement)?.fn;
      return fn && (!!fn.type || fn.parameters.some((p) => p.type));
    });
  if (typed) {
    const aliases = source.statements.filter(ts.isTypeAliasDeclaration);
    const used = new Set<ts.TypeAliasDeclaration>();
    const add = (references: Set<string>) => {
      for (const alias of aliases) {
        if (used.has(alias) || !references.has(alias.name.text)) continue;
        used.add(alias);
        add(wordsOf(alias.type.getText()));
      }
    };
    add(words);
    for (const alias of used) pieces.push({ origin: alias.getStart(), text: alias.getText() + '\n' });
  }
  // A table needs the earlier ones that it spreads, so go backwards.
  const tables: Piece[] = [];
  for (const { declarationList } of source.statements.filter(ts.isVariableStatement).toReversed())
    for (const d of declarationList.declarations.toReversed())
      if (words.has(d.name.getText()) && typeof isolatedTable(d) === 'object') {
        const type = commentType(d);
        const text = (type ? `/** @type {${type.getText()}} */ ` : '') + copied(d);
        tables.push({ origin: d.getStart(), text });
        for (const word of text.match(/\w+/g)!) words.add(word);
      }
  pieces.push(...tables.toReversed());
  // A proof-only import connects the two projected modules so that the
  // imported lemma is proved in the same group as each of its uses.
  if (!classesOnly && source.text.includes('@lemma')) {
    const uses = new Set(
      functions.flatMap(({ statement }) =>
        bodyTags(statement).flatMap((tag) => {
          const match = tag.tagName.text === 'lemma' && /^\s*(\w+)\s*\(/.exec(bodyClause(tag));
          return match ? [match[1]!] : [];
        }),
      ),
    );
    if (uses.size)
      for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.attributes) continue;
        const names = stmt.importClause?.namedBindings;
        if (!names || !ts.isNamedImports(names)) continue;
        const candidates = names.elements.filter(
          ({ name }) =>
            uses.has(name.text) &&
            namesOf(source)
              .get(name.text)
              ?.every((id) => id === name),
        );
        if (!candidates.length) continue;
        const lemmas = methodSources.lemmaExports(source, stmt.moduleSpecifier.text);
        for (const { name, propertyName } of candidates) {
          const original = (propertyName ?? name).text;
          if (!/^\w+$/.test(original) || !lemmas.has(original)) continue;
          const imported = propertyName ? original + ' as ' + name.text : original;
          pieces.push({
            origin: stmt.getStart(),
            text: '\nimport { ' + imported + ' } from ' + JSON.stringify(stmt.moduleSpecifier.text) + ';\n',
          });
        }
      }
  }
  if (functions.length) {
    const statements = new Set(functions.flatMap(({ statement }) => (isLeft(statement) ? [] : statement)));
    for (const doc of lostTypes(source, statements, kept.map(({ text }) => text).join('')))
      pieces.push({ origin: doc.pos, text: '\n' + doc.getText() });
  }
  const output = new TextBuilder<Piece>();
  for (const part of pieces) output.copy(part.text, part.origin, part);
  const projection = output.finish();
  const input = projection.text;
  const unchanged = { text: input, bind() {}, original: (d: ProofDiagnostic) => d };
  // A helper that another file wants needs no contract.
  const parsed: ReturnType<typeof annotate> =
    pieces.length || !(checked.length || problems.length)
      ? (annotate(input, typed) ?? (wanted && functions.length ? unchanged : undefined))
      : unchanged;
  if (!parsed) return error(0, 'Expected a JSDoc contract in isolated mode');
  const projected = ts.createSourceFile(source.fileName, input, ts.ScriptTarget.ES2022);
  // Explain missing names whose imports the projection left out.
  const imported = new Set(
    source.statements
      .filter(ts.isImportDeclaration)
      .flatMap(({ importClause }) => importClause?.getText().match(/\w+/g) ?? []),
  );
  function original(d: ProofDiagnostic): ProofDiagnostic {
    const offset = projected.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
    const piece = projection.data(offset);
    if (!piece || offset >= input.length) return d;
    if (piece.construction && d.kind === 'assertion')
      return { ...d, ...error(piece.origin, 'Field initializers do not establish the class invariant') };
    return { ...d, ...error(Math.min(source.end, projection.origin(offset)), d.message) };
  }
  if ('message' in parsed) return original(parsed);
  // The projection leaves out a `const screen = ...` that it cannot copy, which must not become the screen of the page.
  if (!classesOnly) {
    const names = namesOf(ts.createSourceFile(source.fileName, parsed.text, ts.ScriptTarget.ES2022, true));
    for (const name of [...pageObjects, ...timerFunctions, '__DEV__']) {
      const isUse = (id: ts.Identifier) => !(ts.isPropertyAccessExpression(id.parent) && id.parent.name === id);
      if (!names.get(name)?.some((id) => isUse(id) && isGlobal(id))) continue;
      const own = namesOf(source)
        .get(name)
        ?.find((id) => isUse(id) && bindingsOf(id).some((d) => ts.isSourceFile(scopeOf(d))));
      if (own)
        return error(
          own.getStart(),
          name === '__DEV__'
            ? 'Isolated mode leaves out this declaration of __DEV__. Rename it to distinguish it from the build flag'
            : `Isolated mode leaves out the declaration of ${name}. Rename it, because a page has ${timerFunctions.includes(name) ? 'a function' : 'an object'} of this name`,
        );
      methodSources.page.add(name);
    }
  }
  checkNumericBindings(source.fileName, parsed.text, [source, ...methods.sources()], packTypes);
  const read = new Map([...methods.sources(), ...(checked.length ? direct.sources() : [])].map((f) => [f.fileName, f]));
  const dependencyCalls = [...read.values()].flatMap((file) => contractCalls(file, true).map(({ name }) => name));
  return {
    ...parsed,
    ...(typed && { flow: true }),
    methods: checked,
    problems,
    isolatedTags,
    imported,
    dependencyCalls,
    replacesText,
    original: (d) => original(parsed.original(d)),
  };
}
