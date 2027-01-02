import { UnresolvedClass } from './unsupported.js';
import { declares, resultAnnotation, MethodSymbols } from './method-symbols.js';
import { tableOf } from './constant-tables.js';
import { integerInRange } from './verified-es.js';
import { integerDomain, type Shape } from '@verifyscript/ir';
import type { MethodSources, Misfit } from './method-source.js';
import type { ViewName } from './lower-views.js';
import {
  changesInstanceof,
  freshWrapper,
  derivedClasses,
  instanceofChanged,
  returnedBefore,
  returnsGiven,
  strayThis,
  type StaticScope,
} from './patches.js';
import { hasBase, superCall } from './subclasses.js';
import {
  bindingName,
  boundNames,
  constantClaim,
  jsdocNumericName,
  lostSignature,
  rejectLostType,
  typedef,
} from './jsdoc-numeric.js';
import {
  changes,
  classBinding,
  intrinsics,
  foreignWrites,
  globalObject,
  memberKey,
  moduleWrites,
  constantValue,
  accessKey,
  isAccess,
  literalKey,
  dataDescriptor,
  namedWrites,
  unwrap,
  reflected,
  refuseTrustedCode,
  instanceClass,
  returnsOnly,
  shadowed,
  shadows,
  storing,
  type Stored,
  wrapper,
} from './module-writes.js';
import { boundArrow, moduleSpecifier, namedNamespaces } from './module-scope.js';
import { clauseNames, hasContractTag, trustedBody } from './contract-expression.js';
import { constructorFieldType, declaredType, stringFields } from './string-tokens.js';
import {
  anyType,
  type Member,
  castType,
  changed,
  fieldChanges,
  heldField,
  insertionAt,
  foreignName,
  placesOf,
  replaces,
  placeType,
  placeValue,
  reassigned,
  rejectLostValueType,
  unionMembers,
  unwrapped,
  type TypedPlace,
} from './field-types.js';
import { descriptorValue } from './write-index.js';
import { contains, varProblem } from './var-scope.js';
import { mathConstant } from './numeric-limits.js';
import { bindingOf, isGlobal, isVoidZero, namesOf } from './scopes.js';
import {
  extensionOf,
  importedScript,
  javascriptFile,
  javascriptSource,
  ownModule,
  packageProblem,
  packageScript,
  relativePath,
  sourceCandidates,
  typescriptFile,
  urlPaths,
} from './extensions.js';
import { nullableDomain } from './null-guard.js';
import { visitAll } from './untrusted.js';
import { isEnumValue } from './refused-features.js';
import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript';
import { clauseSyntax } from './clause-syntax.js';
import { commentType } from './syntax.js';

// A Map subclass can declare unrelated members, but the built-in state and iterators
// are not class fields. Computed names (including symbols) are excluded separately.
const mapMembers = new Set([
  'constructor',
  'size',
  'clear',
  'delete',
  'entries',
  'forEach',
  'get',
  'has',
  'keys',
  'set',
  'values',
  'getOrInsert',
  'getOrInsertComputed',
]);

// Dispatch in isolated mode is static. A class is identified by its declaration,
// not by its spelling in the importing module. Never execute imported modules.
// `generic` marks a type with arguments, such as `Readonly<Box>`. `field` is
// where the type was declared, if that is a field of a class. `hidden` is the
// name of a type parameter or of a type in an inner scope, which is no class of the file.
// `made` says that no type names the class, only the objects that the code at hand stores.
export type ClassRef = {
  file: ts.SourceFile;
  name: string;
  hidden?: string;
  element?: ClassRef;
  record?: ReadonlyMap<string, ts.TypeNode>;
  tagged?: Shape;
  generic?: boolean;
  field?: { owner: ClassRef; key: string };
  made?: boolean;
  /** Set if TypeScript also lets a scalar have the type, as a string has `{ length: number }`. */
  scalar?: 'number' | 'other';
};

/** Whether an object is found through a field without a declared type. */
const isMade = (type: ClassRef): boolean => !!type.made || (!!type.field && isMade(type.field.owner));

/** Whether a name in a type is that of a type parameter, or of a type in an inner scope, instead of one of the file. */
function hides(type: ts.Node, name: string): boolean {
  let inTypedef = false;
  for (let at = type.parent; at && !ts.isSourceFile(at); at = at.parent) {
    // TypeScript also reads a `@template` in a comment before the last one.
    const docs = ts.isJSDoc(at) ? [at] : at.getChildren().filter(ts.isJSDoc);
    const templates = [...docs.flatMap((doc) => [...(doc.tags ?? [])]), ...ts.getJSDocTags(at)]
      .filter(ts.isJSDocTemplateTag)
      .flatMap((tag) => [...tag.typeParameters]);
    const statements = ts.isBlock(at) || ts.isModuleBlock(at) || ts.isCaseOrDefaultClause(at) ? at.statements : [];
    const typedefs = [...statements].flatMap((s) => s.getChildren().filter(ts.isJSDoc));
    const declared = [
      ...((at as ts.SignatureDeclaration).typeParameters ?? []),
      ...templates,
      ...statements,
      ...typedefs.flatMap((doc) =>
        [...(doc.tags ?? [])].filter((tag) => ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)),
      ),
      ...(ts.isClassExpression(at) ? [at] : []),
    ];
    if (declared.some((d) => (d as ts.NamedDeclaration).name?.getText() === name)) return true;
    // Like TypeScript, leave out the declaration after the comment. Its type parameters are not those of a typedef.
    if (ts.isJSDoc(at) && inTypedef) at = at.parent;
    inTypedef = ts.isJSDocTypedefTag(at) || ts.isJSDocCallbackTag(at);
  }
  return false;
}

/** Whether two types have the same text and mean the same in one file. */
function sameSpelling(a: ts.TypeNode, b: ts.TypeNode) {
  const spelling = (type: ts.TypeNode) => type.getText().replaceAll(/\s/g, '').replaceAll('"', "'");
  const hidden = (type: ts.TypeNode) => {
    const found: boolean[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node)) found.push(hides(node, node.typeName.getText()));
      ts.forEachChild(node, visit);
    };
    visit(type);
    return found;
  };
  return spelling(a) === spelling(b) && String(hidden(a)) === String(hidden(b));
}

/** Whether an import gives something the name in the file. */
function importsName(clause: ts.ImportClause | undefined, name: string) {
  const bindings = clause?.namedBindings;
  if (clause?.name?.text === name) return true;
  if (!bindings) return false;
  return ts.isNamespaceImport(bindings)
    ? bindings.name.text === name
    : bindings.elements.some((e) => e.name.text === name);
}

/** The module of a class that the JavaScript form of a TypeScript file cannot show. */
export const otherClass = 'class without a JavaScript form';
export const supportedClass =
  'In TypeScript, a method can only use a class without decorators, computed names, ' +
  'static blocks, parameter properties and optional fields';

/** The name of a type if it is a global one, such as that of a built-in object, and none that its file declares. */
export const globalName = ({ file, name, hidden }: ClassRef) =>
  hidden ||
  typedef({ file, name }) ||
  file.statements.some((s) => declares(s, name) || (ts.isImportDeclaration(s) && importsName(s.importClause, name))) ||
  importTags(file).some((tag) => importsName(tag.importClause, name))
    ? undefined
    : name;

/** Whether the name of a type is that of a built-in object or of a numeric type. */
export function isBuiltin(type: ts.TypeReferenceNode) {
  if (jsdocNumericName(type)) return true;
  const ref = namedType(type);
  const name = ref && globalName(ref);
  return !!name && (name === 'Readonly' || intrinsics.has(name));
}

/** The type of the elements, if the type is an array. */
export function elementType(type: ts.TypeNode) {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (!ts.isTypeReferenceNode(type) || type.typeName.getText() !== 'Array' || type.typeArguments?.length !== 1) return;
  const ref = { file: type.getSourceFile(), name: 'Array' };
  return hides(type, 'Array') || !globalName(ref) ? undefined : type.typeArguments[0];
}

export function namedType(type: ts.TypeNode | undefined): ClassRef | undefined {
  const element = type && ts.isTypeReferenceNode(type) && namedType(elementType(type));
  if (element) return { file: type.getSourceFile(), name: 'Array', element };
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
  const file = type.getSourceFile();
  const { text } = type.typeName;
  // No declaration can have this name.
  if (hides(type, text)) return { file, name: 'the inner type ' + text, hidden: text };
  return { file, name: text, generic: !!type.typeArguments };
}

// Diagnostics and type comparisons need a node with source text.
const inferredBoolean = (
  ts.createSourceFile('field.ts', 'type Field = boolean', ts.ScriptTarget.ES2022, true)
    .statements[0] as ts.TypeAliasDeclaration
).type;

function booleanStore(value: Stored) {
  return value !== 'unseen' && (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword);
}

// Inline scalar record types describe stable storage, not class instances.
export function fieldType(type: ts.TypeNode | undefined, nested = false): ClassRef | string | undefined {
  // A declared boolean is a scalar field with its own sort, never a number.
  if (type?.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean';
  if (!type || !ts.isTypeLiteralNode(type)) return jsdocNumericName(type) ?? namedType(type);
  const record = new Map<string, ts.TypeNode>();
  for (const field of type.members) {
    if (
      !ts.isPropertySignature(field) ||
      !ts.isIdentifier(field.name) ||
      field.questionToken ||
      field.modifiers?.length ||
      !field.type ||
      (field.type.kind !== ts.SyntaxKind.NumberKeyword &&
        !(nested && field.type.kind === ts.SyntaxKind.BooleanKeyword) &&
        !(nested && nullableDomain(field.type)?.numeric === 'number') &&
        (nested ? !jsdocNumericName(field.type) : jsdocNumericName(field.type) !== 'float64')) ||
      record.has(field.name.text) ||
      field.name.text === '__proto__'
    )
      return;
    record.set(field.name.text, field.type);
  }
  return { file: type.getSourceFile(), name: '<record>', record };
}

// A top-level plain class whose JSDoc carries contract tags. Ordinary checks
// hand such a class to the isolated method checker.
export function contractClass(node: ts.Node): node is ts.ClassDeclaration {
  return plainClass(node) && hasContractTag(node);
}

/** The invariants that every method of a class assumes. */
export const classInvariants = (cls: ts.ClassDeclaration) =>
  ts.getJSDocTags(cls).filter(({ tagName }) => tagName.text === 'invariant');

const isStaticValue = (m: ts.ClassElement) => ts.isPropertyDeclaration(m) && !!m.initializer && isStaticMember(m);

// Declarations that run no code when the module loads, so no proof can
// depend on them. They are reported but do not stop other functions.
export const inert = (node: ts.Node) =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (plainClass(node) && !node.members.some(isStaticValue));

/** A class whose methods can be checked. The value of a static field is code of the module, like that of a constant. */
export const plainClass = (node: ts.Node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && !uncheckedPart(node);

/** A computed field can use the plain name of an earlier literal const in the same module. */
export function constantFieldName(member: ts.ClassElement) {
  if (
    !ts.isPropertyDeclaration(member) ||
    !ts.isComputedPropertyName(member.name) ||
    !ts.isIdentifier(member.name.expression) ||
    isStaticMember(member)
  )
    return;
  const name = member.name.expression;
  const source = bindingOf(name)?.parent;
  const value = constantValue(name);
  if (
    !source ||
    !ts.isVariableDeclaration(source) ||
    source.parent.parent.parent !== member.getSourceFile() ||
    source.end >= member.pos ||
    !ts.isStringLiteralLike(value) ||
    !/^[a-zA-Z_]\w*$/.test(value.text) ||
    ['constructor', '__proto__', 'prototype'].includes(value.text)
  )
    return;
  return value.text;
}
// A local mixin with only literal fields has no constructor effects besides defining those
// fields, immediately before the subclass fields. Preserve that order in the projection.
export function fieldMixin(base: ts.Expression, child: ts.ClassDeclaration) {
  if (
    !ts.isCallExpression(base) ||
    base.questionDotToken ||
    !ts.isIdentifier(base.expression) ||
    base.arguments.length !== 1 ||
    !ts.isIdentifier(base.arguments[0]!) ||
    child.members.some(ts.isConstructorDeclaration)
  )
    return;
  const arg = base.arguments[0]!;
  const parent = bindingOf(arg)?.parent;
  const arrow = constantValue(base.expression);
  if (
    !parent ||
    !plainClass(parent) ||
    parent.parent !== child.parent ||
    parent.heritageClauses ||
    parent.end > child.pos ||
    moduleWrites(child.getSourceFile()).bindings.has(arg.text) ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers ||
    arrow.parameters.length !== 1 ||
    !ts.isClassExpression(arrow.body) ||
    arrow.body.name ||
    arrow.body.modifiers ||
    arrow.end > child.pos
  )
    return;
  const param = arrow.parameters[0]!;
  const clause = arrow.body.heritageClauses?.[0];
  const extended = clause?.types[0]?.expression;
  if (
    !ts.isIdentifier(param.name) ||
    param.dotDotDotToken ||
    param.initializer ||
    clause?.token !== ts.SyntaxKind.ExtendsKeyword ||
    !extended ||
    !ts.isIdentifier(extended) ||
    extended.text !== param.name.text
  )
    return;
  const seen = new Set([...parent.members, ...child.members].map((m) => m.name && memberKey(m.name)));
  let fields = '';
  for (const m of arrow.body.members) {
    if (
      !ts.isPropertyDeclaration(m) ||
      !ts.isIdentifier(m.name) ||
      m.modifiers ||
      !m.initializer ||
      seen.has(m.name.text) ||
      ['__proto__', 'constructor'].includes(m.name.text) ||
      !(
        ts.isStringLiteralLike(m.initializer) ||
        ts.isNumericLiteral(m.initializer) ||
        m.initializer.kind === ts.SyntaxKind.TrueKeyword ||
        m.initializer.kind === ts.SyntaxKind.FalseKeyword
      )
    )
      return;
    seen.add(m.name.text);
    fields += m.name.getText() + ' = ' + m.initializer.getText() + ';\n';
  }
  return { name: arg.getText(), fields, parent, arrow };
}

/** What the default check does not support in a class, in words that follow "because it". */
export function uncheckedPart(cls: ts.ClassDeclaration) {
  if (ts.getDecorators(cls)) return 'has a decorator';
  for (const m of cls.members) {
    // A string index of unknown adds no runtime state or typed fields.
    // Keep references to indexed receivers out of method bodies and contracts.
    if (
      ts.isIndexSignatureDeclaration(m) &&
      m.type.kind === ts.SyntaxKind.UnknownKeyword &&
      m.parameters[0]?.type?.kind === ts.SyntaxKind.StringKeyword &&
      !m.modifiers?.length &&
      !hasContractTag(m) &&
      !contains(cls, (node) => node.kind === ts.SyntaxKind.ThisKeyword) &&
      ![cls, ...cls.members].some((member) => ts.getJSDocTags(member).some((tag) => /\bthis\b/.test(tag.getText())))
    )
      continue;
    if (ts.isClassStaticBlockDeclaration(m)) return 'has a static block';
    if (ts.isIndexSignatureDeclaration(m)) return 'has an index signature';
    if (m.name && ts.isComputedPropertyName(m.name) && !symbolKey(m.name) && !constantFieldName(m))
      return 'has the computed member name ' + m.name.getText();
    if (ts.canHaveDecorators(m) && ts.getDecorators(m)) return 'has a decorator on ' + m.name?.getText();
    if (!ts.isPropertyDeclaration(m) && !ts.isFunctionLike(m)) return 'has a semicolon after a member';
  }
}

/** The type of the elements of `Array<number>` or of an array of a numeric type. */
export function numberElement(type: ts.TypeNode | undefined): string | undefined {
  const element = type && ts.isTypeReferenceNode(type) && elementType(type);
  if (!element) return;
  return element.kind === ts.SyntaxKind.NumberKeyword ? 'number' : jsdocNumericName(element);
}

export function hasMethodCall(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) return true;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text !== 'old') return true;
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    if (!['Math', 'Object', 'Number'].includes(node.expression.expression.getText())) return true;
  return !!ts.forEachChild(node, hasMethodCall);
}

export function iteratorKey(name: ts.ComputedPropertyName) {
  // The well-known iterator symbol cannot equal the string name of a method or accessor.
  const key = name.expression;
  return (
    ts.isPropertyAccessExpression(key) &&
    !key.questionDotToken &&
    ts.isIdentifier(key.expression) &&
    key.expression.text === 'Symbol' &&
    key.name.text === 'iterator' &&
    isGlobal(key.expression)
  );
}

// Only literal arguments exclude user-defined conversions during class definition.
export function freshSymbol(call: ts.Expression) {
  return (
    ts.isCallExpression(call) &&
    !call.questionDotToken &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === 'Symbol' &&
    isGlobal(call.expression) &&
    (call.arguments.length === 0 || (call.arguments.length === 1 && ts.isStringLiteralLike(call.arguments[0]!))) &&
    !foreignWrites(call.getSourceFile()).bindings.has('Symbol')
  );
}

function symbolKey(name: ts.ComputedPropertyName) {
  if (ts.isIdentifier(name.expression) && freshSymbol(constantValue(name.expression))) return true;
  const call = name.expression;
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    call.arguments.length !== 1 ||
    !ts.isStringLiteralLike(call.arguments[0]!)
  )
    return false;
  const key = call.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    key.questionDotToken ||
    key.name.text !== 'for' ||
    !ts.isIdentifier(key.expression) ||
    key.expression.text !== 'Symbol' ||
    !isGlobal(key.expression)
  )
    return false;
  const writes = foreignWrites(name.getSourceFile());
  return !writes.properties.has('for') && !writes.bindings.has('Symbol');
}

function forwardsListener(member: ts.ClassElement) {
  if (
    !ts.isMethodDeclaration(member) ||
    !ts.isIdentifier(member.name) ||
    !['addEventListener', 'removeEventListener'].includes(member.name.text) ||
    member.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) ||
    member.body?.statements.length !== 1 ||
    hasContractTag(member)
  )
    return false;
  let line = member.body.statements[0]!;
  if (ts.isIfStatement(line)) {
    const test = line.expression;
    if (
      line.elseStatement ||
      !ts.isBinaryExpression(test) ||
      test.operatorToken.kind !== syntax.ExclamationEqualsEqualsToken ||
      !ts.isIdentifier(test.left) ||
      test.left.text !== member.parameters[1]?.name.getText() ||
      test.right.kind !== syntax.NullKeyword
    )
      return false;
    line = line.thenStatement;
  }
  if (ts.isBlock(line) && line.statements.length === 1) line = line.statements[0]!;
  const call = ts.isExpressionStatement(line) && line.expression;
  return (
    !!call &&
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.expression.kind === syntax.SuperKeyword &&
    call.expression.name.text === member.name.text &&
    call.arguments.length === member.parameters.length &&
    call.arguments.every((arg, i) => ts.isIdentifier(arg) && arg.text === member.parameters[i]!.name.getText())
  );
}

function freshObject(target: ts.Expression) {
  if (!ts.isIdentifier(target) || target.text === 'prototype') return false;
  const decl = bindingOf(target)?.parent;
  return (
    decl &&
    ts.isVariableDeclaration(decl) &&
    ts.isIdentifier(decl.name) &&
    ts.isVariableDeclarationList(decl.parent) &&
    !!(decl.parent.flags & ts.NodeFlags.Const) &&
    !!decl.initializer &&
    ts.isObjectLiteralExpression(unwrapped(decl.initializer))
  );
}

function fromAny(value: ts.Expression): boolean {
  const node = unwrapped(value);
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const object = unwrapped(node.expression);
  if (!ts.isIdentifier(object)) return fromAny(object);
  const declaration = bindingOf(object)?.parent;
  if (!declaration || !(ts.isParameter(declaration) || ts.isVariableDeclaration(declaration))) return false;
  const type = commentType(declaration) ?? declaration.type;
  return !!type && unionMembers(type).some((t) => typeof t !== 'string' && anyType(t));
}

/** A getter or a setter that code gives an object without a class, with its name and that object. */
type ObjectAccessor = { name: ts.PropertyName; object: ts.Expression };
const objectAccessors = new WeakMap<ts.SourceFile, ObjectAccessor[]>();
/** The getters and setters in the object literals of a file, and those that `Object.create(null, { a: { get } })` defines. */
export function accessorsOfObjects(file: ts.SourceFile) {
  const cached = objectAccessors.get(file);
  if (cached) return cached;
  const found: ObjectAccessor[] = [];
  visitAll(file, (node) => {
    if (ts.isAccessor(node) && ts.isObjectLiteralExpression(node.parent))
      found.push({ name: node.name, object: node.parent });
    const given = reflected(node) === 'create' && (node as ts.CallExpression).arguments[1];
    const members = given && constantValue(given);
    if (members && ts.isObjectLiteralExpression(members))
      for (const p of members.properties)
        if (p.name && !(ts.isPropertyAssignment(p) && dataDescriptor(p.initializer)))
          found.push({ name: p.name, object: node as ts.CallExpression });
  });
  objectAccessors.set(file, found);
  return found;
}

/** What to do about an accessor of an object that may be another one than the code reads. */
export const accessorAdvice =
  'Use a field with the value there. If that object never gets here, rename the member in one of the two places';

function couldBe(name: ts.PropertyName, key: string) {
  const own = memberKey(name);
  return own === undefined
    ? !iteratorKey(name as ts.ComputedPropertyName) && !symbolKey(name as ts.ComputedPropertyName)
    : own === key;
}

// Another member that could take the place of `member` when the class is
// created. A getter and a setter of one name belong together.
function duplicate(cls: ts.ClassDeclaration, member: ts.MethodDeclaration | ts.AccessorDeclaration) {
  return cls.members.some(
    (m) =>
      m !== member &&
      m.name &&
      isStaticMember(m) === isStaticMember(member) &&
      (couldBe(m.name, memberKey(member.name)!) ||
        (ts.isComputedPropertyName(m.name) &&
          ts.isComputedPropertyName(member.name) &&
          ts.isIdentifier(m.name.expression) &&
          ts.isIdentifier(member.name.expression) &&
          m.name.expression.text === member.name.expression.text)) &&
      !(ts.isAccessor(member) && ts.isAccessor(m) && m.kind !== member.kind),
  );
}

const shortName = ({ fileName }: ts.SourceFile) =>
  fileName
    .split('/')
    .at(-1)!
    .replace(/(\.(?:[cm]?ts|tsx))\.js$/, '$1');

// Whether an expression is the member `key` of the receiver, however it is spelled.
function isOwnField(givenNode: ts.Expression, key: string) {
  let node = givenNode;
  node = unwrapped(node);
  return isMember(node, key) && unwrapped(node.expression).kind === ts.SyntaxKind.ThisKeyword;
}

function isMember(node: ts.Node, key: string): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return (
    (ts.isPropertyAccessExpression(node) && node.name.text === key) ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === key)
  );
}

const isAbsent = (node: ts.Expression) =>
  node.kind === ts.SyntaxKind.NullKeyword ||
  isVoidZero(node) ||
  (ts.isIdentifier(node) && node.text === 'undefined' && isGlobal(node));

/** Whether a name is that of a built-in, but denotes something else. */
const renames = (name: ts.Identifier) => intrinsics.has(name.text) && !isGlobal(name);

/** Whether a pattern or the head of a loop gives a field its value, as in `[this.x] = xs`. */
function fromPattern(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return fromPattern(parent);
  // The default in a pattern, as in `[this.x = 1] = xs`.
  if (ts.isBinaryExpression(parent)) return parent.left === node && isPatternPart(parent);
  return (
    isPatternPart(node) || ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node)
  );
}

const isPatternPart = ({ parent }: ts.Node) =>
  ts.isArrayLiteralExpression(parent) ||
  ts.isPropertyAssignment(parent) ||
  ts.isSpreadElement(parent) ||
  ts.isSpreadAssignment(parent);

const omittedByClass = new WeakMap<ts.ClassDeclaration, Set<string>>();
/** A separate proof of a method must not assume that a missing constructor argument is a number. */
function omittedFields(cls: ts.ClassDeclaration) {
  const cached = omittedByClass.get(cls);
  if (cached) return cached;
  const fields = new Set<string>();
  omittedByClass.set(cls, fields);
  const ctor = cls.members.find(ts.isConstructorDeclaration);
  if (!ctor?.body || !ctor.parameters.length) return fields;
  const parameters = new Set<string>();
  for (const [i, param] of ctor.parameters.entries())
    if (
      !param.initializer &&
      ts.isIdentifier(param.name) &&
      jsdocNumericName(commentType(param)) === 'float64' &&
      contains(
        cls,
        (n) =>
          ts.isNewExpression(n) && n.expression.getText() === 'this.constructor' && (n.arguments?.length ?? 0) <= i,
      )
    )
      parameters.add(param.name.text);
  if (parameters.size)
    visitAll(ctor.body, (n) => {
      if (
        assigns(n) &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.expression.kind === syntax.ThisKeyword &&
        ts.isIdentifier(n.right) &&
        parameters.has(n.right.text)
      )
        fields.add(n.left.name.text);
    });
  return fields;
}

// Every value that a class gives its own field `key`.
function storedValues(cls: ts.ClassDeclaration, key: string) {
  const values: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && node.initializer && !isStaticMember(node) && memberKey(node.name) === key)
      values.push(node.initializer);
    if (assigns(node) && isOwnField(node.left, key)) values.push(node.right);
    ts.forEachChild(node, visit);
  };
  visit(cls);
  return values;
}

/** Every path to a file of the program that a file writes, since `import`, `require` and functions made from it can load each of them. */
function relativeNames(file: ts.SourceFile, options?: ts.CompilerOptions) {
  const names = new Set<string>();
  // JSDoc can import a class too.
  visitAll(file, (node) => {
    const [given, base] = ts.isNewExpression(node) && node.expression.getText() === 'URL' ? (node.arguments ?? []) : [];
    // `new URL('c.js', import.meta.url)` is a path from this file, also without `./`.
    if (given && base && ts.isStringLiteralLike(given)) add('./' + given.text);
    const imported = moduleName(node);
    const own = imported && ownModule(imported, node.getSourceFile().fileName, options);
    if (own) names.add(own);
    // In `./c.js?v=${v}`, the path is complete before the first value.
    const complete = ts.isStringLiteralLike(node) || (ts.isTemplateHead(node) && /[?#]/.test(node.text));
    if (complete && relativePath(node.text)) add(node.text);
  });
  function add(name: string) {
    for (const path of urlPaths(name)) names.add(path);
  }
  return names;
}

/** The name of the module that an import loads, if this node is that name. */
function moduleName(node: ts.Node) {
  const { parent } = node;
  const names =
    ts.isStringLiteralLike(node) &&
    (moduleSpecifier(parent) === node ||
      (ts.isCallExpression(parent) &&
        parent.arguments[0] === node &&
        /^(import|require)$|\.resolve$/.test(parent.expression.getText())));
  return names ? node.text : undefined;
}

function assigns(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText());
}

// The values an expression may produce: both arms of a conditional or a
// logical operator, and the value that an assignment stores.
function results(givenNode: ts.Expression): ts.Expression[] {
  let node = givenNode;
  node = unwrapped(node);
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(results);
  if (ts.isBinaryExpression(node)) {
    if (['=', ','].includes(node.operatorToken.getText())) return results(node.right);
    if (['??', '||', '&&'].includes(node.operatorToken.getText())) return [node.left, node.right].flatMap(results);
  }
  return [node];
}

// The built-in container that a value certainly is, or undefined if its
// spelling does not tell.
function containerOf(node: ts.Expression): string | undefined {
  if (ts.isArrayLiteralExpression(node)) return 'Array';
  const made = ts.isNewExpression(node)
    ? node.expression
    : ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ['from', 'of'].includes(node.expression.name.text) &&
      container.test(node.expression.expression.getText()) &&
      node.expression.expression;
  if (made && ts.isIdentifier(made)) return renames(made) ? undefined : made.text;
  const param = ts.isIdentifier(node) && enclosingParameter(node);
  return param ? containerType(commentType(param)) : undefined;
}

/** Whether a type is `X[]` or `readonly X[]`. */
const arrayNode = (type: ts.TypeNode) =>
  ts.isArrayTypeNode(ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword ? type.type : type);

function containerType(type: ts.TypeNode | undefined) {
  if (type && arrayNode(type)) return 'Array';
  const ref = namedType(type);
  return ref && container.test(ref.name) ? globalName(ref)?.replace('Readonly', '') : undefined;
}

function enclosingParameter(name: ts.Identifier) {
  let node: ts.Node = name;
  while (!ts.isFunctionLike(node) && !ts.isSourceFile(node)) node = node.parent;
  const param = ts.isFunctionLike(node) ? node.parameters.find((p) => p.name.getText() === name.text) : undefined;
  const lost = param && lostSignature(param.parent);
  if (lost) throw new Error(lost);
  return param;
}

// Where a value comes from. `type` is what a comment declares, `cls` the class
// of an instance and `literal` an expression that shows its own kind. A source without any of these is unknown.
type Origin = { types?: Member[]; cls?: ts.ClassLikeDeclaration; literal?: ts.Expression };

const typed = (type: ts.TypeNode): Origin => (anyType(type) ? {} : { types: unionMembers(type) });

const logical = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof']);

// The arms of a conditional or a logical operator, or the value of an assignment.
function arms(node: ts.Expression): ts.Expression[] | undefined {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!ts.isBinaryExpression(node)) return;
  const operator = node.operatorToken.getText();
  if (['=', ','].includes(operator)) return [node.right];
  if (['??', '||', '&&'].includes(operator)) return [node.left, node.right];
}

/** Whether a node runs no code but what it contains: no call, conversion or iteration, and no read of another field. */
const runsNothing = (node: ts.Node, field: string) =>
  ts.isToken(node) ||
  node.getText() === field ||
  ts.isParenthesizedExpression(node) ||
  ts.isTypeOfExpression(node) ||
  ts.isConditionalExpression(node) ||
  (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) ||
  (ts.isBinaryExpression(node) && /^(?:[!=]==|&&|\|\||=)$/.test(node.operatorToken.getText())) ||
  ts.isExpressionStatement(node) ||
  ts.isReturnStatement(node) ||
  ts.isIfStatement(node) ||
  ts.isBlock(node);

/**
 * Whether no code can undo a test of a value before its use. Whether there is a test is left to the type that TypeScript
 * gives the value. A variable that nothing assigns keeps its value, unless it got that value under an older test. Only
 * nodes for which `runsNothing` holds can stand between the test of a field and its use, and no loop can contain both.
 */
function keepsTest(given: ts.Expression): boolean {
  const value = unwrapped(given);
  if (ts.isIdentifier(value)) {
    const name = bindingOf(value);
    if (!name || !(ts.isVariableDeclaration(name.parent) || ts.isParameter(name.parent))) return false;
    const assigned = namesOf(name.getSourceFile())
      .get(name.text)!
      .some((n) => n !== name && changed(n) && bindingOf(n) === name);
    const { initializer } = name.parent;
    const isKept = (v: ts.Expression) => (isAccess(v) ? !firstUse(v) : !ts.isIdentifier(v)) || keepsTest(v);
    return !assigned && (!initializer || results(initializer).every(isKept));
  }
  const first = ts.isPropertyAccessExpression(value) && firstUse(value);
  if (!first) return false;
  const visit = (node: ts.Node): boolean => {
    if (node.end <= first.pos || node.pos >= value.end) return true;
    if (node.pos <= first.pos && node.end >= value.end && ts.isIterationStatement(node, false)) return false;
    const { parent } = node;
    // The store evaluates the object of its target before the value.
    const isTarget =
      ts.isPropertyAccessExpression(node) &&
      assigns(parent) &&
      parent.left === node &&
      parent.end >= value.end &&
      ts.isToken(node.expression);
    return isTarget || (runsNothing(node, value.getText()) && !ts.forEachChild(node, (n) => !visit(n)));
  };
  return !ts.forEachChild(ts.findAncestor(value, ts.isFunctionLike)!, (n) => !visit(n));
}

/** The first use of the same field before a read of it in the same function. A calculated key can name it, too. */
function firstUse(read: ts.PropertyAccessExpression | ts.ElementAccessExpression) {
  const key = accessKey(read)?.text;
  const visit = (node: ts.Node): ts.Node | undefined => {
    if (node.pos >= read.pos) return;
    const other = isAccess(node) && node.end <= read.pos ? (accessKey(node)?.text ?? key) : undefined;
    return ts.forEachChild(node, visit) ?? (isAccess(node) && (!key || other === key) ? node : undefined);
  };
  const body = ts.findAncestor(read, ts.isFunctionLike);
  return body && visit(body);
}

const syntax = ts.SyntaxKind;
const literalKinds = new Map<ts.SyntaxKind, string>([
  [syntax.NumberKeyword, 'number'],
  [syntax.NumericLiteral, 'number'],
  [syntax.PrefixUnaryExpression, 'number'],
  [syntax.StringKeyword, 'string'],
  [syntax.StringLiteral, 'string'],
  [syntax.NoSubstitutionTemplateLiteral, 'string'],
  [syntax.TemplateExpression, 'string'],
  [syntax.TypeOfExpression, 'string'],
  [syntax.BooleanKeyword, 'boolean'],
  [syntax.TrueKeyword, 'boolean'],
  [syntax.FalseKeyword, 'boolean'],
  [syntax.BigIntKeyword, 'bigint'],
  [syntax.BigIntLiteral, 'bigint'],
  [syntax.NullKeyword, 'null'],
  [syntax.VoidExpression, 'undefined'],
  [syntax.ArrayLiteralExpression, 'Array'],
]);

// The name of a built-in type, or undefined for one that any object may have.
function builtin(name: string) {
  if (['Object', 'Proxy', 'Function', 'globalThis'].includes(name) || !intrinsics.has(name)) return;
  if (['Number', 'String', 'Boolean'].includes(name)) return name.toLowerCase();
  return name.replace(/^Readonly/, '').replace(/^\w+Error$/, 'Error');
}

// The kind of value that a literal is, in the words of `kindOf`.
function literalKind(node: ts.Expression) {
  if (ts.isIdentifier(node)) return node.text === 'undefined' ? 'undefined' : undefined;
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) return builtin(node.expression.text);
  if (ts.isBinaryExpression(node)) return 'boolean';
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return 'boolean';
  return literalKinds.get(node.kind);
}

// The kind of a constant that is written out, as `kindOf` names it.
function constantKind(node: ts.Expression) {
  const shown = ts.isIdentifier(node)
    ? isGlobal(node)
    : ts.isLiteralExpression(node) ||
      [syntax.NullKeyword, syntax.TrueKeyword, syntax.FalseKeyword].includes(node.kind) ||
      (ts.isPrefixUnaryExpression(node) && node.operator === syntax.MinusToken && ts.isNumericLiteral(node.operand));
  return shown ? literalKind(node) : undefined;
}

// The kind of value of a type that has only primitive values of one kind.
function primitiveKind(type: Member) {
  if (typeof type === 'string') return ['null', 'undefined'].includes(type) ? type : undefined;
  if (jsdocNumericName(type)) return 'number';
  return literalKinds.get(ts.isLiteralTypeNode(type) ? type.literal.kind : type.kind);
}

// Whether a type holds a constant of a kind.
function admitsConstant(type: Member, value: ts.Expression, kind: string) {
  if (typeof type === 'string') return type === kind;
  if (anyType(type)) return true;
  const name = jsdocNumericName(type);
  if (name) return kind === 'number' && (name === 'float64' || (!!integerDomain(name) && !excludes(type, value)));
  if (!ts.isLiteralTypeNode(type)) return literalKinds.get(type.kind) === kind;
  const text = (node: ts.Node) => (ts.isStringLiteralLike(node) ? node.text : node.getText());
  return primitiveKind(type) === kind && text(type.literal) === text(value);
}

const isNumeric = (literal: ts.Expression) => literalKind(literal) === 'number';
const primitive = new Set(['number', 'string', 'boolean', 'bigint', 'null', 'undefined']);

// Expressions whose spelling alone shows that they are not numbers.
function notNumber(value: ts.Expression): boolean {
  const [node, ...more] = results(value) as [ts.Expression, ...ts.Expression[]];
  if (more.length) return notNumber(node) || more.some(notNumber);
  return (
    (ts.isBinaryExpression(node) && logical.has(node.operatorToken.getText())) ||
    (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isTypeOfExpression(node) ||
    ts.isVoidExpression(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isClassExpression(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
}

// A constructor may end with `return this` or with a call to a method of its
// class that only returns `this`. Any other result replaces the instance.
function returnsInstance(cls: ts.ClassDeclaration, constructor: ts.ConstructorDeclaration) {
  const isThis = (value: ts.Expression) => value.kind === ts.SyntaxKind.ThisKeyword;
  return returnsOnly(constructor.body!, (value) => {
    if (isThis(value)) return true;
    if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression)) return false;
    const { expression, name } = value.expression;
    const targets = cls.members.filter((m) => m.name && !isStaticMember(m) && couldBe(m.name, name.text));
    const target = targets[0];
    return (
      isThis(expression) &&
      targets.length === 1 &&
      !!target &&
      ts.isMethodDeclaration(target) &&
      !target.modifiers?.length &&
      !target.asteriskToken &&
      !!target.body &&
      !moduleWrites(cls.getSourceFile()).properties.has(name.text) &&
      returnsOnly(target.body, isThis)
    );
  });
}

export function isStaticMember(member: ts.ClassElement) {
  return ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
}

// A property `key` that a file only ever sets to something else than a number,
// on any receiver, as in `Point.prototype.isPoint = true`.
function contradiction(file: ts.SourceFile, key: string) {
  const values: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (assigns(node) && isMember(unwrapped(node.left), key)) values.push(node.right);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return values.every(notNumber) ? values[0] : undefined;
}

// Only constant reads can also use explicit package files.
function importedName(file: ts.SourceFile, name: string, constants = false, stripped?: ReadonlyMap<string, string>) {
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    const binding =
      bindings && ts.isNamedImports(bindings) ? bindings.elements.find((item) => item.name.text === name) : undefined;
    const isDefault = node.importClause?.name?.text === name;
    const path =
      (binding ?? isDefault) &&
      (importedScript(file.fileName, node.moduleSpecifier.text, stripped) ??
        (constants && packageScript(file.fileName, node.moduleSpecifier.text)));
    if (path) return { path, name: binding ? (binding.propertyName ?? binding.name).text : 'default' };
  }
}

// The declaration a name denotes only if the module never binds it again.
export function stable<T extends ts.ClassDeclaration | ts.FunctionDeclaration | ts.VariableStatement>(node: T): T {
  const name = ts.isVariableStatement(node) ? boundArrow(node)?.name : node.name;
  if (name && foreignWrites(node.getSourceFile()).moduleBindings.has(name.text))
    throw new Error(name.text + ' is assigned or declared again in this file, so its declaration may not run');
  return node;
}

// Names every object inherits. Reading one yields a function or runs an
// accessor, unless the object has a field of the same name.
const inherited = new Set(Object.getOwnPropertyNames(Object.prototype));

// The file of the class that a JSDoc alias imports under its own name.
function typedefFile(ref: ClassRef, stripped?: ReadonlyMap<string, string>) {
  const tag = typedef(ref);
  const type = tag && ts.isJSDocTypedefTag(tag) && tag.typeExpression;
  if (!type || !ts.isJSDocTypeExpression(type) || !ts.isImportTypeNode(type.type)) return;
  const { argument, qualifier } = type.type;
  if (qualifier?.getText() !== ref.name || !ts.isLiteralTypeNode(argument)) return;
  return importedScript(ref.file.fileName, (argument.literal as ts.StringLiteral).text, stripped);
}

// The `@import` tags at the top level of a file.
const importTags = (file: ts.SourceFile) =>
  [...file.statements, file.endOfFileToken].flatMap((node) =>
    node
      .getChildren(file)
      .filter(ts.isJSDoc)
      .flatMap((doc) => [...(doc.tags ?? [])].filter((tag) => ts.isJSDocImportTag(tag))),
  );

// The types without a name whose values are objects, functions or symbols.
const objectTypes = new Set([
  ts.SyntaxKind.TypeLiteral,
  ts.SyntaxKind.JSDocTypeLiteral,
  ts.SyntaxKind.FunctionType,
  ts.SyntaxKind.ConstructorType,
  ts.SyntaxKind.JSDocFunctionType,
  ts.SyntaxKind.TupleType,
  ts.SyntaxKind.ObjectKeyword,
  ts.SyntaxKind.SymbolKeyword,
]);

// `new source.constructor()` creates an object of the class of `source`.
const cloned = (node: ts.Expression) => ts.isPropertyAccessExpression(node) && node.name.text === 'constructor';

const declareClass = 'Declare the field with a class that can be found';

// Built-in containers whose length is data.
const container = /^(?:(?:Readonly)?Array|(?:Uint8Clamped|(?:Big)?(?:Ui|I)nt(?:8|16|32|64)|Float(?:32|64))Array)$/;

/** Whether a type is a built-in array. A write to its length converts the value, and can fail. */
export const isContainer = (type: ClassRef) => container.test(globalName(type) ?? '');

// The size of a built-in collection changes only when the collection does.
const holdsSize = (name: string, key: string) =>
  key === 'length' ? container.test(name) : key === 'size' && /^(?:Readonly)?(?:Map|Set)$/.test(name);

// The interfaces of the browser. A file can name them without an import.
let browser: Map<string, ts.InterfaceDeclaration[]> | undefined;
function browserInterfaces(name: string) {
  if (!browser) {
    browser = new Map();
    const path = resolve(dirname(ts.getDefaultLibFilePath({})), 'lib.dom.d.ts');
    for (const node of ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.ES2022).statements)
      if (ts.isInterfaceDeclaration(node)) browser.set(node.name.text, [...(browser.get(node.name.text) ?? []), node]);
  }
  return browser.get(name) ?? [];
}

// Whether a browser interface or one that it extends declares a property.
const browserProperty = (name: string, key: string): boolean =>
  browserInterfaces(name).some(
    (node) =>
      node.members.some((m) => (ts.isPropertySignature(m) || ts.isAccessor(m)) && memberKey(m.name) === key) ||
      node.heritageClauses?.some(({ types }) =>
        types.some(({ expression }) => ts.isIdentifier(expression) && browserProperty(expression.text, key)),
      ),
  );

// Whether a type that is not imported and no class still says that `key` is data:
// a list of properties in its file, or a built-in or browser type. JavaScript has
// no global `TypedArray`, but its specification gives all typed arrays that name.
const declaresData = (type: ClassRef, key: string) => {
  const name = globalName(type);
  if (!name) return !!typedef(type);
  return ['Object', key === 'length' && 'TypedArray'].includes(name) || !!builtin(name) || browserProperty(name, key);
};

/** Whether a field belongs to an object of the browser, which can ignore or change what code writes to it. */
export const browserField = (type: ClassRef, key: string) => {
  const name = globalName(type);
  return !!name && browserProperty(name, key);
};

let attributes: Set<string> | undefined;
/** Whether some interface of the browser has a property of this name that code can write. */
export function browserAttribute(key: string) {
  browserInterfaces('');
  attributes ??= new Set(
    [...browser!.values()]
      .flatMap((nodes) => nodes.flatMap(({ members }) => [...members]))
      .flatMap((m) =>
        (ts.isPropertySignature(m) && !m.modifiers) || ts.isAccessor(m) ? (memberKey(m.name) ?? []) : [],
      ),
  );
  return attributes.has(key);
}

/** Whether an object without a declared class is in a field of a browser object, so it is one too. */
export const heldByBrowser = (field?: { owner?: ClassRef; key: string; browser?: true }) =>
  !!field && (!!field.browser || (!!field.owner && browserField(field.owner, field.key)));

/**
 * Where a class is written. A module can be read twice, and a TypeScript file also has a generated JavaScript form, so
 * neither a node nor its position identifies a class.
 */
/** A name for a class that is the same in each program of a run. */
export const classPlace = (cls: ts.ClassLikeDeclaration) =>
  resolve(cls.getSourceFile().fileName).replace(/(\.[cm]?tsx?)\.js$/, '$1') +
  ':' +
  (ts.isClassDeclaration(cls) && cls.name && ts.isSourceFile(cls.parent) ? cls.name.text : cls.pos);
const includesClass = (classes: ts.ClassLikeDeclaration[], cls: ts.ClassLikeDeclaration) =>
  classes.some((c) => c === cls || classPlace(c) === classPlace(cls));

/** The key of an element whose index the code calculates. It is no name of a field. */
export const anyIndex = '[]';

/** What a subclass can declare again so that the contracts of the two can be compared. */
export type Overridable = ts.MethodDeclaration | ts.GetAccessorDeclaration;

export class Methods {
  private files = new Map<string, ts.SourceFile>();
  private readonly symbols: MethodSymbols;
  private readonly parsed: Map<string, ts.SourceFile>;

  constructor(
    private roots: ts.SourceFile[] = [],
    private checked?: MethodSources,
  ) {
    this.symbols = checked?.symbols ?? new MethodSymbols();
    this.parsed = checked?.parsed ?? new Map();
  }

  private load(path: string) {
    if (!this.consulting) this.checked?.used.add(resolve(path));
    const known = this.files.get(path);
    if (known) return known;
    const source = this.read(path);
    // Looking for a possible receiver needs only declarations. A change to a built-in in a module on
    // the import path must not hide a store. A proof that uses the module still checks its code.
    if (this.consulting === 'receiver') return source;
    // A name that a module declares changes nothing in another file, so it only matters where the file is checked.
    if (this.consulting) for (const problem of foreignWrites(source).refused.values()) throw problem;
    else {
      refuseTrustedCode(source);
      this.files.set(path, source);
    }
    return source;
  }

  /** The syntax of a file, whatever its code does. */
  private read(path: string, invalid?: Map<string, Error>) {
    const cached = this.files.get(path) ?? this.parsed.get(path);
    if (cached) return cached;
    const erased = this.checked?.stripped.get(resolve(path));
    const text = erased ?? this.checked?.generated?.get(path)?.text ?? ts.sys.readFile(path);
    if (text === undefined) {
      const source = path.replace(/\.js$/, '');
      if (typescriptFile.test(source) && ts.sys.fileExists(source))
        throw new Error(
          this.checked?.generated
            ? `Cannot use the import of ${source} here, because its classes have no contracts or cannot be checked`
            : `This import leads to ${source}. Select its erasable source explicitly or check without --isolated`,
        );
      throw new Error('Cannot resolve method dependency ' + path);
    }
    const kind =
      erased !== undefined || javascriptFile.test(path)
        ? ts.ScriptKind.JS
        : path.endsWith('.tsx')
          ? ts.ScriptKind.TSX
          : ts.ScriptKind.TS;
    const parse = (code: string) => ts.createSourceFile(path, code, ts.ScriptTarget.ES2022, true, kind);
    let source = parse(text);
    // `annotate` does this for the checked file itself.
    const named = clauseNames(source);
    if (named?.problem) throw new Error(`${named.problem.message} in ${path}`);
    if (named) source = parse(named.text);
    const namespaces = this.checked && !this.checked.generated ? namedNamespaces(source) : undefined;
    if (namespaces) source = parse(namespaces.text);
    if ((source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) {
      const error = new Error('Invalid JavaScript in ' + path);
      if (!invalid) throw error;
      invalid.set(path, error);
      // Keep the recovered syntax for the audit alone. A later direct read must still fail.
      return source;
    }
    this.parsed.set(path, source);
    return source;
  }

  // Finding where a stored value comes from may read modules that the checked
  // method does not depend on. They must not affect any other check.
  private consulting: false | 'receiver' | 'dependency' = false;
  private consult<T>(find: () => T, mode = this.consulting || 'dependency'): T {
    const outer = this.consulting;
    this.consulting = mode;
    try {
      return find();
    } finally {
      this.consulting = outer;
    }
  }

  // Every dependency file whose declarations may reach a projection.
  sources(): IterableIterator<ts.SourceFile> {
    return this.files.values();
  }

  private declaration<T extends ts.ClassDeclaration | ts.FunctionDeclaration | ts.VariableStatement>(
    { file, name }: ClassRef,
    match: (s: ts.Statement) => s is T,
    imports: readonly (ts.Statement | ts.JSDocImportTag)[] = file.statements,
    seen: readonly string[] = [],
  ): T | undefined {
    const local = this.symbols.local(file, name, match);
    if (local) return this.consulting === 'receiver' ? local : stable(local);
    for (const node of imports) {
      if (!(ts.isImportDeclaration(node) || ts.isJSDocImportTag(node)) || !ts.isStringLiteral(node.moduleSpecifier))
        continue;
      const bindings = node.importClause?.namedBindings;
      const binding =
        bindings && ts.isNamedImports(bindings) ? bindings.elements.find((item) => item.name.text === name) : undefined;
      const exported = binding
        ? (binding.propertyName ?? binding.name).text
        : node.importClause?.name?.text === name
          ? 'default'
          : undefined;
      const path = exported && importedScript(file.fileName, node.moduleSpecifier.text, this.checked?.stripped);
      if (!path) continue;
      this.load(path);
      const found = this.consult(() => this.exported(path, exported, match, seen));
      if (!found) continue;
      this.load(found.getSourceFile().fileName);
      return this.consulting === 'receiver' ? found : stable(found);
    }
  }

  // The modules through which a class was found. They run with it and can change it.
  private between = new Set<ts.SourceFile>();

  /**
   * The declaration that a module exports under a name, also through other modules. It is null if the name can mean
   * something else, and undefined if the module does not export it. `seen` stops at modules that lead back to each other.
   */
  private exported<T extends ts.ClassDeclaration | ts.FunctionDeclaration | ts.VariableStatement>(
    path: string,
    name: string,
    match: (s: ts.Statement) => s is T,
    seen: readonly string[] = [],
  ): T | null | undefined {
    const place = name + ':' + path;
    if (seen.includes(place)) return;
    const inner = [...seen, place];
    const file = this.load(path);
    // A type of that name takes its place in comments.
    if (typedef({ file, name })) return null;
    const through = (found: T | null | undefined) => {
      if (this.consulting !== 'receiver' && found && found.getSourceFile() !== file) this.between.add(file);
      return found;
    };
    const own = (name: string) => through(this.declaration({ file, name }, match, file.statements, inner) ?? null);
    const from = (module: ts.Expression, name: string) => {
      const target = ts.isStringLiteral(module) && importedScript(path, module.text, this.checked?.stripped);
      return target ? through(this.exported(target, name, match, inner)) : null;
    };
    for (const s of file.statements) {
      if (ts.isExportAssignment(s) && name === 'default')
        return ts.isIdentifier(s.expression) && !s.isExportEquals ? own(s.expression.text) : null;
      if (ts.isExportDeclaration(s)) {
        if (s.exportClause && ts.isNamespaceExport(s.exportClause) && s.exportClause.name.text === name) return null;
        const item =
          s.exportClause &&
          ts.isNamedExports(s.exportClause) &&
          s.exportClause.elements.find((e) => e.name.text === name);
        if (!item) continue;
        const { text } = item.propertyName ?? item.name;
        return s.moduleSpecifier ? from(s.moduleSpecifier, text) : own(text);
      }
      const flags = ts.canHaveModifiers(s) ? ts.getCombinedModifierFlags(s as ts.Declaration & ts.Statement) : 0;
      if (!(flags & ts.ModifierFlags.Export)) continue;
      if (flags & ts.ModifierFlags.Default) {
        if (name === 'default') return match(s) ? s : null;
      } else if (declares(s, name)) return own(name);
    }
    // A name that the module exports itself hides those of `export *`, and never the default export.
    if (name === 'default') return;
    let found: T | null | undefined;
    for (const s of file.statements) {
      if (!ts.isExportDeclaration(s) || s.exportClause) continue;
      const other = from(s.moduleSpecifier!, name);
      if (other === null || (found && other && other !== found)) return null;
      found ??= other;
    }
    return found;
  }

  /** An isolated function can copy the initializer of a frozen record with literal fields. */
  importedObject(name: string, file: ts.SourceFile) {
    const binding = importedName(file, name, false, this.checked?.stripped);
    if (!binding) return;
    const source = this.load(binding.path);
    for (const statement of source.statements) {
      if (
        !ts.isVariableStatement(statement) ||
        !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
        !(statement.declarationList.flags & ts.NodeFlags.Const)
      )
        continue;
      for (const d of statement.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.name.text !== binding.name || !d.initializer) continue;
        if (ts.isRegularExpressionLiteral(d.initializer))
          throw new Error(
            'Other code can change the imported regular expression ' +
              name +
              '. Check all modules together with --closed-regex-imports when every consumer is known',
          );
        const table = tableOf(d);
        if (
          typeof table !== 'object' ||
          table.kind !== 'object' ||
          !table.frozen ||
          !table.entries.every(
            ({ value }) => ts.isNumericLiteral(value) || ts.isStringLiteralLike(value) || isBoolean(value),
          )
        )
          return;
        if (
          [file, source].some((f) => moduleWrites(f).properties.has('freeze') || moduleWrites(f).globals.has('Object'))
        )
          return;
        const text = d.initializer.getText();
        const claim = constantClaim(d, text);
        if (claim) throw new Error(claim);
        return text;
      }
    }
  }

  /** A direct import of an empty, stable subclass with the standard Error constructor. */
  importedError(id: ts.Identifier) {
    const file = id.getSourceFile();
    const binding = importedName(file, id.text, false, this.checked?.stripped);
    if (!binding || foreignWrites(file).changesPrototype) return;
    const source = this.load(binding.path);
    if (foreignWrites(source).changesPrototype) return;
    for (const cls of source.statements) {
      if (
        !ts.isClassDeclaration(cls) ||
        cls.name?.text !== binding.name ||
        cls.members.length ||
        ts.getDecorators(cls)?.length ||
        !cls.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
        cls.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      )
        continue;
      const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (base && ts.isIdentifier(base) && base.text === 'Error' && isGlobal(base)) {
        stable(cls);
        return true;
      }
    }
  }

  // Expand a closed, exported const without running the imported module.
  /** The value of an imported constant. Set `at` for a name in a comment, to the node with the comment. */
  numericImport(id: ts.Identifier, at: ts.Node = id) {
    const file = at.getSourceFile();
    const binding = importedName(file, id.text, !this.checked?.generated, this.checked?.stripped);
    if (!binding) return;
    const method = ts.findAncestor(
      at,
      (n) => ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isAccessor(n),
    );
    if (!method) return;
    const shadows = (n: ts.Node): boolean =>
      (ts.isVariableDeclaration(n) && boundNames(n.name).some((name) => name.text === id.text)) ||
      !!ts.forEachChild(n, shadows);
    if (shadows(method)) throw new Error('Shadowed numeric import ' + id.text);
    // importedScript resolves native paths. TypeScript uses forward slashes on Windows.
    return this.exportedNumber(binding.path, binding.name, new Set([resolve(file.fileName)]));
  }

  // Follow an export through aliases and named re-exports. `modules` holds the
  // files on the current import path, so a module reached twice is a cycle.
  private exportedNumber(path: string, name: string, modules: Set<string>): string | undefined {
    if (modules.has(path)) throw new Error('Circular numeric import ' + name);
    const source = this.load(path);
    const inner = new Set(modules).add(path);
    for (const s of source.statements) {
      if (ts.isVariableStatement(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name))
          return this.moduleNumber(source, name, inner, new Set());
      }
      if (ts.isExportAssignment(s) && !s.isExportEquals && name === 'default')
        return ts.isIdentifier(s.expression)
          ? this.moduleNumber(source, s.expression.text, inner, new Set())
          : this.closedImport(s.expression);
      if (!ts.isExportDeclaration(s) || !s.exportClause || !ts.isNamedExports(s.exportClause)) continue;
      const item = s.exportClause.elements.find((e) => e.name.text === name);
      if (!item) continue;
      const local = (item.propertyName ?? item.name).text;
      if (!s.moduleSpecifier) return this.moduleNumber(source, local, inner, new Set());
      const module =
        ts.isStringLiteral(s.moduleSpecifier) && importedScript(path, s.moduleSpecifier.text, this.checked?.stripped);
      return module ? this.exportedNumber(module, local, inner) : undefined;
    }
  }

  // A name in a type can only stand for a number, so a text or a boolean does not count while `consulting`.
  private closedImport(node: ts.Expression | undefined): string {
    if (node && !this.consulting && (ts.isStringLiteralLike(node) || isBoolean(node))) return node.getText();
    return numericExpression(node);
  }

  // The value of a module-level name. Only a const, or a var that nothing changes, can be trusted to keep its
  // initial value, and only a closed initializer is known without running code.
  private moduleNumber(
    source: ts.SourceFile,
    name: string,
    modules: Set<string>,
    aliases: Set<string>,
  ): string | undefined {
    if (aliases.has(name)) throw new Error('Circular numeric import ' + name);
    aliases.add(name);
    for (const stmt of source.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      const decl = stmt.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
      if (!decl) continue;
      const { flags } = stmt.declarationList;
      if (!(flags & ts.NodeFlags.Const) && (flags & ts.NodeFlags.BlockScoped || varProblem(decl)))
        throw new Error('Mutable numeric import ' + name);
      // A call imports its arrow from the other projection.
      if (!this.consulting && boundArrow(stmt)) return;
      const value =
        decl.initializer && ts.isIdentifier(decl.initializer)
          ? this.moduleNumber(source, decl.initializer.text, modules, aliases)
          : this.closedImport(decl.initializer);
      if (value === undefined) throw new Error(openImport);
      // Without a use of the value, only its being a number matters.
      const claim = this.consulting ? undefined : constantClaim(decl, value);
      if (claim) throw new Error(claim);
      return value;
    }
    const binding = importedName(source, name, false, this.checked?.stripped);
    if (binding) return this.exportedNumber(binding.path, binding.name, modules);
  }

  /** The inline type of a uniquely named JSDoc record imported from a relative script. */
  importedRecord(ref: ClassRef) {
    if (ref.hidden || ref.generic || ref.element || typedef(ref) || this.checked?.generated) return;
    const tags = importTags(ref.file).filter((tag) => importsName(tag.importClause, ref.name));
    if (
      tags.length !== 1 ||
      ref.file.statements.some(
        (s) => declares(s, ref.name) || (ts.isImportDeclaration(s) && importsName(s.importClause, ref.name)),
      )
    )
      return;
    const { importClause, moduleSpecifier } = tags[0]!;
    const named = importClause?.namedBindings;
    const binding = named && ts.isNamedImports(named) && named.elements.find((e) => e.name.text === ref.name);
    if (!binding || !ts.isStringLiteral(moduleSpecifier)) return;
    const path = importedScript(ref.file.fileName, moduleSpecifier.text, this.checked?.stripped);
    if (!path) return;
    const file = this.load(path);
    const name = (binding.propertyName ?? binding.name).text;
    if (
      file.statements.some(
        (s) =>
          declares(s, name) ||
          (ts.isExportDeclaration(s) &&
            (!s.exportClause ||
              !ts.isNamedExports(s.exportClause) ||
              s.exportClause.elements.some((e) => e.name.text === name))),
      )
    )
      return;
    const matches = [...file.statements, file.endOfFileToken].flatMap((s) =>
      s
        .getChildren(file)
        .filter(ts.isJSDoc)
        .flatMap((doc) =>
          [...(doc.tags ?? [])].filter(
            (tag) => (ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) && tag.name?.getText() === name,
          ),
        ),
    );
    if (matches.length !== 1) return;
    const tag = matches[0];
    const type = tag && ts.isJSDocTypedefTag(tag) && tag.typeExpression;
    if (type && ts.isJSDocTypeExpression(type) && ts.isTypeLiteralNode(type.type)) return type.type;
  }

  classDeclaration(type: ClassRef) {
    if (type.record) return;
    // `@import` names a type only, so `new` and `extends` do not use it.
    let cls =
      this.declaration(type, ts.isClassDeclaration) ??
      this.declaration(type, ts.isClassDeclaration, importTags(type.file));
    if (!cls && !this.checked?.generated && /^\w+$/.test(type.name) && !this.bound(type)) {
      // A type that only JSDoc names can be a class in a sibling module.
      const { fileName } = type.file;
      const path = [extensionOf(fileName), '.js', '.mjs', '.cjs', '.jsx']
        .map((extension) => resolve(dirname(fileName), type.name + extension))
        // Some file systems also find `zone.js` for `Zone.js`. The result must be the same on all of them.
        .find((file) => ts.sys.fileExists(file) && basename(ts.sys.realpath?.(file) ?? file) === basename(file));
      if (path && (!this.imported(type) || typedefFile(type, this.checked?.stripped) === path))
        cls = this.declaration({ file: this.load(path), name: type.name }, ts.isClassDeclaration);
    }
    return cls;
  }

  /**
   * The invariants of a class and of its base classes, those of the base classes first. The methods of a base class
   * assume its invariants for an object of a subclass too, so the subclass has to keep them.
   */
  invariants(type: ClassRef): ts.JSDocTag[] {
    const cls = this.classDeclaration(type);
    if (!cls) return [];
    const above = this.above(cls);
    return [...(above ? this.invariants(above) : []), ...classInvariants(cls)];
  }

  /** The base class, if it can be found. Each member of a class with another base class is rejected. */
  above(cls: ts.ClassDeclaration): ClassRef | undefined {
    try {
      const [, base] = this.chain(cls);
      return base && { file: base.getSourceFile(), name: base.name!.text };
    } catch {
      return undefined;
    }
  }

  /**
   * Why a class expression or a class in a function can break the invariants of a class: it may extend the class, and
   * only a class that is declared at the top level of a file is checked member by member.
   */
  uncheckedSubclass(cls: ts.ClassDeclaration) {
    const found = this.derived(cls, (other) => {
      const checked = ts.isClassDeclaration(other) && ts.isSourceFile(other.parent);
      if (checked || other.members.every(isStaticMember)) return false;
      const base = other.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      const file = other.getSourceFile();
      // A base class that is found says whether the class derives from this one. Any other may be an alias of it.
      const above = base && ts.isIdentifier(base) && this.known(() => this.classDeclaration({ file, name: base.text }));
      return !above || this.known(() => [...this.chain(above)].includes(cls)) !== false;
    });
    if (!found) return;
    const name = cls.name?.text;
    // `Anonymous$` stands for a class expression in the JavaScript form of a TypeScript file.
    const label = found.name?.text.replace(/\$$/, '') ?? 'Anonymous';
    const other = label === 'Anonymous' ? 'a class expression' : 'the class ' + label;
    return (
      `Cannot use the invariant of ${name}, because ${other} may extend ${name} and is not declared at the top level ` +
      `of its file, so its members are not checked. Declare it there, as in \`class D extends ${name} { … }\``
    );
  }

  /** Why code that is not checked can break the invariants of a class. */
  brokenInvariant(cls: ts.ClassDeclaration) {
    return this.checked?.wrongStore?.(cls);
  }

  private tokens = new Map<ts.ClassDeclaration, Set<string>>();
  stringFields(type: ClassRef): Set<string> | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const cached = this.tokens.get(cls);
    if (cached) return cached;
    const fields = stringFields(cls);
    this.tokens.set(cls, fields);
    const base = this.base(cls);
    for (const field of (base && this.stringFields(base)) ?? []) fields.add(field);
    // Reading a field whose types disagree is an error, so it is no string either.
    for (const field of fields) {
      const declared = this.lineage(cls).map((c) => this.ownTypeNode(c, field));
      if (this.disagreement(cls, field, declared.find(Boolean))) fields.delete(field);
    }
    return fields;
  }

  // The named base class of a declaration, whether or not it can be resolved.
  private base(cls: ts.ClassLikeDeclaration): ClassRef | undefined {
    const base = cls.heritageClauses?.[0]?.types[0]?.expression;
    return base && ts.isIdentifier(base) ? { file: cls.getSourceFile(), name: base.text } : undefined;
  }

  resolve(type: ClassRef, requireBinding = false) {
    const cls = requireBinding ? this.declaration(type, ts.isClassDeclaration) : this.classDeclaration(type);
    if (!cls) throw new Error('Cannot resolve isolated method receiver type ' + type.name);
    return cls;
  }

  /** An arrow that the function checker can import from another projection. */
  arrowHelper(type: ClassRef) {
    const statement = this.declaration(type, ts.isVariableStatement);
    if (statement && statement.declarationList.flags & ts.NodeFlags.Const) return boundArrow(statement);
  }

  /** A top-level function that a method calls. Its body is checked in each call, like that of a method. */
  helper(type: ClassRef) {
    const fn = this.declaration(type, ts.isFunctionDeclaration);
    if (!fn?.body || fn.asteriskToken || ts.getJSDocTags(fn).some((t) => t.tagName.text === 'numeric'))
      throw new Error('Expected a top-level function: ' + type.name);
    // The method links to the checked contract. Do not inspect a trusted implementation.
    if (trustedBody(fn)) return fn;
    if (reserved(fn)) throw new Error(`${reservedNames} in the function ${type.name}`);
    const shadowing = (node: ts.Node): void => {
      if (shadows(node)) throw new Error(shadowed(node.text));
      ts.forEachChild(node, shadowing);
    };
    shadowing(fn);
    rejectLostType(fn);
    return fn;
  }

  /** Set `inherited` to look in the base classes too, or `user` to the class with the code `super.name()`. */
  method(type: ClassRef, name: string, inherited = false, user?: ts.ClassDeclaration) {
    const own = this.resolve(type);
    const find = (cls: ts.ClassDeclaration) =>
      this.symbols
        .members(cls, name)
        .find((m) => m.name && (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name))) ??
      // A fresh symbol has no string key in the checker.
      (!inherited && name.startsWith('[')
        ? cls.members.find(
            (member) =>
              member.name &&
              ts.isComputedPropertyName(member.name) &&
              ts.isIdentifier(member.name.expression) &&
              symbolKey(member.name) &&
              member.name.getText() === name &&
              !isStaticMember(member),
          )
        : undefined);
    const [above, ...others] = user ? [...this.chain(user)].slice(1) : [];
    if (user && !above) throw new Error('Expected a base class of ' + user.name?.text);
    const from = above ? [above, ...others] : inherited ? [...this.chain(own)] : [];
    const cls = from.find(find) ?? above ?? own;
    const m = find(cls);
    if (
      !m ||
      !ts.isMethodDeclaration(m) ||
      duplicate(cls, m) ||
      !m.body ||
      m.modifiers?.some(({ kind }) => kind !== ts.SyntaxKind.AsyncKeyword) ||
      m.asteriskToken ||
      ts.getJSDocTags(m).some((t) => t.tagName.text === 'numeric')
    )
      throw new Error('Expected a unique instance method ' + (above?.name?.text ?? type.name) + '.' + name);
    if (reserved(m)) throw new Error(`${reservedNames} in the method ${type.name}.${name}`);
    this.checkMember(cls, m, above ?? own, !!above || !inherited);
    return m;
  }

  /** Unary plus first consults Symbol.toPrimitive, even when valueOf is declared. */
  numericConversion(type: ClassRef) {
    const cls = this.resolve(type);
    const target = this.method(type, 'valueOf', true);
    if (
      this.overriding(cls, target).length ||
      cls.heritageClauses?.length ||
      [...this.subclasses(cls, () => true)].length ||
      this.program().some(
        (file) =>
          foreignWrites(file).computed.length ||
          contains(file, (n) => ts.isComputedPropertyName(n) || (ts.isIdentifier(n) && n.text === 'Symbol')),
      )
    )
      throw new Error('Cannot rule out a different primitive conversion');
    return target;
  }

  /** The constructor whose body runs for a direct `new C(...)` or `super(...)`.
   * An implicit derived constructor forwards all the arguments. It can also
   * install fields, so skip it only when it has no instance fields of its own.
   */
  forwardedConstructor(type: ClassRef): ClassRef {
    const declared = this.resolve(type, true);
    if (declared.members.some(ts.isConstructorDeclaration)) return type;
    for (const cls of this.chain(declared)) {
      if (cls.members.some(ts.isConstructorDeclaration)) {
        if (!cls.name) break;
        const base = { file: cls.getSourceFile(), name: cls.name.text };
        // Apply the same override visibility and invariant checks as when passing a subclass to a base method.
        if (this.derives(type, base)) return base;
        break;
      }
      if (cls.members.some((m) => (ts.isPropertyDeclaration(m) || ts.isAccessor(m)) && !isStaticMember(m))) break;
    }
    // Leave other forms to creator(), which gives a diagnostic for each.
    return type;
  }

  // An isolated subclass can run the same base constructor and then initialize fields that
  // no proof observes. Check the complete subclass body and every use of those field names.
  private onlyAddsFields(base: ts.ClassDeclaration, child: ts.ClassLikeDeclaration) {
    if (
      this.checked?.generated ||
      !ts.isClassDeclaration(child) ||
      !ts.isSourceFile(child.parent) ||
      child.parent !== base.parent ||
      hasBase(base) ||
      hasContractTag(child) ||
      ts.getDecorators(child)?.length ||
      child.heritageClauses?.[0]?.types[0]?.expression.getText() !== base.name?.text
    )
      return false;
    const [ctor, ...others] = child.members;
    if (
      !ctor ||
      others.length ||
      !ts.isConstructorDeclaration(ctor) ||
      !ctor.body ||
      hasContractTag(ctor) ||
      ctor.parameters.some(
        (p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || ts.getDecorators(p)?.length,
      )
    )
      return false;
    const call = superCall(ctor);
    if (call.parent !== ctor.body.statements[0] || call.arguments.length) return false;
    const additions = new Set<string>();
    for (const stmt of ctor.body.statements.slice(1)) {
      if (!ts.isExpressionStatement(stmt)) return false;
      const assign = stmt.expression;
      if (
        !ts.isBinaryExpression(assign) ||
        assign.operatorToken.kind !== syntax.EqualsToken ||
        !ts.isPropertyAccessExpression(assign.left) ||
        assign.left.expression.kind !== syntax.ThisKeyword ||
        !ts.isIdentifier(assign.left.name) ||
        !ts.isIdentifier(assign.right) ||
        !ctor.parameters.some((p) => p.name.getText() === assign.right.getText())
      )
        return false;
      const key = assign.left.name.text;
      if (key === '__proto__' || key === 'constructor' || base.members.some((m) => m.name && couldBe(m.name, key)))
        return false;
      additions.add(key);
    }
    // A write to a field of the base could replace data or invoke a setter. A proof in
    // another method could otherwise assume the omitted argument supplied a number.
    return this.program().every(
      (file) =>
        !contains(
          file,
          (n) =>
            (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) &&
            additions.has(n.text) &&
            !ts.findAncestor(n, (a) => a === ctor),
        ),
    );
  }

  // The constructor that `new C(...)` runs. `new this.constructor(...)` can also run that of a derived class.
  // ponytail: a class without a constructor has no node to lower. Add an empty one to its copy if methods need it.
  creator(type: ClassRef, inherited: boolean, emptyDynamicCall = false) {
    const cls = this.resolve(type, !inherited);
    const [found, ...more] = cls.members.filter(ts.isConstructorDeclaration);
    if (!found?.body || more.length)
      throw new Error(
        hasBase(cls) && !found
          ? `Expected a constructor in ${type.name}, which has a base class. Write it out, as in \`constructor() { super(); }\``
          : 'Expected a class with one constructor and no base class: ' + type.name,
      );
    if (returnsGiven(cls))
      throw new Error(
        `The constructor of ${type.name} can return an object that exists already, so new ${type.name}(...) is unsupported in checked code`,
      );
    if (hasBase(cls)) superCall(found);
    const key = 'constructor';
    if (
      inherited &&
      (this.derived(cls, (other) => !emptyDynamicCall || !this.onlyAddsFields(cls, other)) ||
        cls.members.some((m) => m.name && couldBe(m.name, key)) ||
        this.projectSubclass(cls) ||
        [...this.writers(this.chain(cls))].some(({ properties }) => properties.has(key)))
    )
      throw new Error('Cannot tell which class ' + type.name + '.' + key + ' is');
    return found;
  }

  /**
   * The class of a default such as `v = new Vector3()` or `v ||= new Vector3()`. To the method, the new object is like
   * any other of its class if making it has no effect, cannot throw and gives every field a value of the kind that its
   * constructor declares.
   */
  freshDefault(value: ts.Expression | undefined, method: ts.SignatureDeclaration): ClassRef | undefined {
    if (!value || !ts.isNewExpression(value) || !ts.isIdentifier(value.expression)) return;
    const { text } = value.expression;
    const type = { file: value.getSourceFile(), name: text };
    // A parameter can hide the class.
    if (method.parameters.some(({ name }) => name.getText() === text)) return;
    return this.known(() => {
      if (this.invariants(type).length || !this.storesOnly(type)) return;
      if (value.arguments?.length) {
        const ctor = this.creator(type, false);
        // The standalone method has no caller to check the arguments for effects or narrower types.
        for (const [i, arg] of value.arguments.entries()) {
          const param = ctor.parameters[i];
          if (!param || commentType(param)?.kind !== syntax.NumberKeyword) return;
          if (
            !ts.isNumericLiteral(arg) &&
            !(
              ts.isBinaryExpression(arg) &&
              arg.operatorToken.kind === syntax.SlashToken &&
              ts.isNumericLiteral(arg.left) &&
              ts.isNumericLiteral(arg.right)
            )
          )
            return;
        }
      }
      return type;
    });
  }

  /** Whether `new C()` does nothing but give its fields literals and the defaults of its parameters. */
  private storesOnly(type: ClassRef) {
    const cls = this.resolve(type, true);
    if (hasBase(cls)) return false;
    const creator = cls.members.some(ts.isConstructorDeclaration) ? this.creator(type, false) : undefined;
    const plain = (p: ts.ParameterDeclaration) =>
      scalarDefault(p) || (!!p.initializer && ts.isNumericLiteral(p.initializer));
    if (creator && (hasContractTag(creator) || !creator.parameters.every(plain))) return false;
    const params = new Set(creator?.parameters.map(({ name }) => name.getText()));
    // A parameter, or its value as a number in `Number(x)`.
    const given = (node: ts.Expression): boolean =>
      ts.isIdentifier(node)
        ? params.has(node.text)
        : ts.isCallExpression(node) &&
          node.expression.getText() === 'Number' &&
          isGlobal(node.expression as ts.Identifier) &&
          node.arguments.length === 1 &&
          ts.isIdentifier(node.arguments[0]!) &&
          given(node.arguments[0]!);
    const simple = (node: ts.Expression): boolean =>
      ts.isLiteralExpression(node) ||
      [syntax.TrueKeyword, syntax.FalseKeyword, syntax.NullKeyword].includes(node.kind) ||
      given(node) ||
      (ts.isPrefixUnaryExpression(node) && node.operator === syntax.MinusToken && ts.isNumericLiteral(node.operand));
    // Nothing compares a parameter with a narrower type of the field, such as uint8.
    const wide = (field?: ts.TypeNode) =>
      !field || field.kind === syntax.NumberKeyword || jsdocNumericName(field) === 'float64';
    const stores = (statement: ts.Statement) => {
      const node = ts.isExpressionStatement(statement) ? statement.expression : undefined;
      return (
        !!node &&
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === syntax.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.expression.kind === syntax.ThisKeyword &&
        !this.accessor(type, node.left.name.text) &&
        simple(node.right) &&
        (!given(node.right) || wide(this.fieldTypeNode(type, node.left.name.text)))
      );
    };
    const idle = (member: ts.ClassElement) =>
      !ts.isPropertyDeclaration(member) || isStaticMember(member) || !member.initializer || simple(member.initializer);
    return (!creator || creator.body!.statements.every(stores)) && cls.members.every(idle);
  }

  /** Whether `new C()` of a `freshDefault` gives the field a value. */
  givesField(type: ClassRef, key: string) {
    const cls = this.resolve(type, true);
    const creator = cls.members.find(ts.isConstructorDeclaration);
    const given = (member: ts.ClassElement) =>
      ts.isPropertyDeclaration(member) &&
      !isStaticMember(member) &&
      !!member.initializer &&
      member.name.getText() === key;
    const stored = (statement: ts.Statement) =>
      ((statement as ts.ExpressionStatement).expression as ts.BinaryExpression).left.getText() === 'this.' + key;
    return cls.members.some(given) || !!creator?.body?.statements.some(stored);
  }

  // The classes an instance is built from, most derived first. The whole chain
  // must be known: a base class can add accessors and replace methods.
  private *chain(givenCls: ts.ClassDeclaration) {
    let cls = givenCls;
    const seen = new Set<ts.ClassDeclaration>();
    for (;;) {
      const name = cls.name?.text ?? 'class';
      if (ts.getDecorators(cls)) throw new Error('Decorated class ' + name + ' is unsupported in isolated mode');
      const constructor = cls.members.find(ts.isConstructorDeclaration);
      if (constructor?.body && !returnsInstance(cls, constructor) && !(cls === givenCls && freshWrapper(cls))) {
        if (!returnsGiven(cls))
          throw new Error('The constructor of ' + name + ' returns a value, so its instances are unknown');
        if (changesInstanceof(this.program())) throw new Error(instanceofChanged(name));
        // `new Child(x)` gives `x`, which is no `Child`.
        if (cls !== givenCls)
          throw new Error(
            `The constructor of ${name} can return another object, so an instance of ${givenCls.name?.text ?? 'a class'} may not be one`,
          );
      }
      yield cls;
      seen.add(cls);
      const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (!base) return;
      const parent = ts.isIdentifier(base)
        ? this.declaration({ file: cls.getSourceFile(), name: base.text }, ts.isClassDeclaration)
        : undefined;
      const emitter =
        ts.isSourceFile(cls.parent) &&
        ts.isIdentifier(base) &&
        this.checked?.generated?.get(resolve(cls.getSourceFile().fileName))?.emitterBases.get(base.text);
      // These constructors always return the receiver. Keep inherited state out of the
      // model and exclude collisions anywhere in the chain, including parameter fields.
      if (
        !parent &&
        ts.isIdentifier(base) &&
        (emitter ||
          ((base.text === 'Error' || base.text === 'EventTarget' || base.text === 'Map') &&
            globalName({ file: cls.getSourceFile(), name: base.text }) &&
            !hides(base, base.text)))
      ) {
        const reserved =
          emitter ||
          (base.text === 'Map' && mapMembers) ||
          new Set(
            base.text === 'Error'
              ? ['name', 'message', 'stack', 'cause', 'fileName', 'lineNumber', 'columnNumber', 'toString']
              : ['addEventListener', 'removeEventListener', 'dispatchEvent'],
          );
        for (const child of seen)
          for (const member of child.members) {
            if (isStaticMember(member)) continue;
            // A listener override can forward to the same host operation without touching instance state.
            if (base.text === 'EventTarget' && forwardsListener(member)) continue;
            const fields = ts.isConstructorDeclaration(member)
              ? member.parameters.filter((p) => ts.isParameterPropertyDeclaration(p, member))
              : [member];
            for (const field of fields) {
              const key = field.name;
              if (
                key &&
                (!(ts.isIdentifier(key) || ts.isPrivateIdentifier(key) || ts.isStringLiteral(key)) ||
                  reserved.has(key.text))
              )
                throw new Error('Cannot override a member of ' + base.text + ': ' + key.getText());
            }
          }
        return;
      }
      if (!parent || seen.has(parent))
        throw new UnresolvedClass(
          base.getText(),
          'Cannot resolve ' + base.getText() + ', the base class of ' + name + ', which may redefine its members',
        );
      cls = parent;
    }
  }

  /**
   * Whether an object of the class `type` can stand where its base class `base` is declared. The code there knows only
   * `base`. So it must find each override, which it looks for in the checked files and the files of `base` and
   * its base classes. It would not check an invariant of a derived class, and a derived class does not keep that of `base`.
   */
  derives(type: ClassRef, base: ClassRef) {
    const [cls, above] = [type, base].map((ref) => this.classDeclaration(ref));
    if (!cls || !above || cls === above) return false;
    const chain = [...this.chain(cls)];
    const index = chain.indexOf(above);
    if (index < 0 || chain.slice(0, index + 1).some((c) => classInvariants(c).length)) return false;
    const files = new Set(chain.slice(index).map((c) => c.getSourceFile()));
    return chain
      .slice(0, index)
      .map((c) => c.getSourceFile())
      .every((file) => this.roots.includes(file) || files.has(file));
  }

  /**
   * A private name such as `#n` belongs to the class that declares it, so an object of a subclass can have two fields
   * with this name. The heap has one field of each name, so only one class of an object may declare it, and the code
   * that uses it must be in that class.
   */
  checkPrivate(type: ClassRef, key: string, node: ts.Node) {
    if (!key.startsWith('#')) return;
    const declares = (c: ts.ClassLikeDeclaration) =>
      c.members.some((m) => m.name && ts.isPrivateIdentifier(m.name) && m.name.text === key);
    const user = ts.findAncestor(node, ts.isClassLike);
    const [owner, ...more] = [...this.chain(this.resolve(type))].filter(declares);
    if (!owner || !user?.name || owner.name?.text !== user.name.text)
      throw new Error(`Expected an object of the class that declares ${key}`);
    const other = more[0] ?? this.derived(owner, declares);
    if (other)
      throw new Error(
        `${key} is a private field of ${owner.name.text} and of ${other.name?.text ?? 'a class expression'}, and an object can have both. Give one of them another name`,
      );
  }

  /** The classes in the files of the run. */
  private classes() {
    return (
      this.program()
        // A TypeScript file has a JavaScript form only if the run checks it or needs its classes.
        .filter((file) => !this.checked?.generated?.has(resolve(file.fileName) + '.js'))
        .flatMap((file) => file.statements.filter(ts.isClassDeclaration))
        .filter((cls) => cls.name)
    );
  }

  /** The classes with an invariant in the files of the run. */
  withInvariants() {
    return this.classes().filter((cls) => classInvariants(cls).length);
  }

  /** The type that a type without a class gives a field, also through a `@typedef`. */
  memberType(type: ts.TypeNode | ClassRef, key: string): { type: ts.TypeNode; optional: boolean } | undefined {
    if (!('kind' in type)) {
      const known = type.record?.get(key);
      if (known) return { type: known, optional: false };
      const shape = typedef(type)?.typeExpression;
      if (shape && ts.isJSDocTypeExpression(shape)) return this.memberType(shape.type, key);
      const tag =
        shape && ts.isJSDocTypeLiteral(shape) && !shape.isArrayType
          ? shape.jsDocPropertyTags?.find(({ name }) => name.getText() === key)
          : undefined;
      return tag?.typeExpression && { type: tag.typeExpression.type, optional: tag.isBracketed };
    }
    const [only, ...more] = unionMembers(type).filter((member) => typeof member !== 'string');
    if (!only || more.length) return;
    if (ts.isTypeLiteralNode(only)) {
      const member = only.members.find((m) => m.name && memberKey(m.name) === key);
      return member && ts.isPropertySignature(member) && member.type
        ? { type: member.type, optional: !!member.questionToken }
        : undefined;
    }
    if (ts.isImportTypeNode(only)) {
      const { argument, qualifier } = only;
      const path =
        ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal)
          ? importedScript(only.getSourceFile().fileName, argument.literal.text, this.checked?.stripped)
          : undefined;
      return path && qualifier ? this.memberType({ file: this.load(path), name: qualifier.getText() }, key) : undefined;
    }
    const ref = namedType(only);
    return ref && this.memberType(ref, key);
  }

  private readonly declared = new Map<ts.ClassDeclaration, Map<string, ts.TypeNode[]>>();

  // The types that a class, and the records in its fields, declare for each key.
  private declaredTypes(cls: ts.ClassDeclaration) {
    const known = this.declared.get(cls);
    if (known) return known;
    const found = new Map<string, ts.TypeNode[]>();
    this.declared.set(cls, found);
    const add = (key: string | undefined, type: ts.TypeNode | undefined) => {
      if (key !== undefined && type) found.set(key, [...(found.get(key) ?? []), type]);
    };
    const seen = new Set<ts.Node>();
    const visit = (node: ts.Node | undefined): void => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (ts.isPropertySignature(node)) add(memberKey(node.name), node.type);
      if (ts.isJSDocPropertyTag(node)) add(node.name.getText(), node.typeExpression?.type);
      const ref = ts.isTypeReferenceNode(node) && namedType(node);
      if (ref) visit(typedef(ref)?.typeExpression);
      ts.forEachChild(node, visit);
    };
    const keys = new Set<string | undefined>();
    visitAll(cls, (node) => {
      if (ts.isPropertyDeclaration(node)) keys.add(memberKey(node.name));
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword)
        keys.add(node.name.text);
    });
    for (const key of keys) {
      const type = key === undefined ? undefined : this.known(() => this.ownTypeNode(cls, key));
      add(key, type);
      visit(type);
    }
    return found;
  }

  /**
   * How a write to `key` of an object can break the type of a field, or undefined if it cannot. `type` is the type of
   * the object. An object of any class with such a field can have it, unless it names a class itself.
   */
  narrowerField(node: ts.AccessExpression, key: string, type: ts.TypeNode | ClassRef | undefined) {
    if (type && ('kind' in type ? this.namesClass(unionMembers(type)) : typeof this.kindOfName(type) === 'object'))
      return;
    let member = type && this.memberType(type, key);
    // The generated structural class records optional fields as unions with undefined.
    if (!member && type && !('kind' in type) && this.checked?.generated) {
      const cls = this.known(() => this.classDeclaration(type));
      if (cls && ts.getJSDocTags(cls).some((tag) => tag.tagName.text === 'structural')) {
        const declared = this.ownTypeNode(cls, key);
        if (declared) member = { type: declared, optional: false };
      }
    }
    const given = member && [...unionMembers(member.type), ...(member.optional ? (['undefined'] as const) : [])];
    const { parent } = node;
    const value =
      ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? unwrapped(parent.right)
        : undefined;
    const kind = value && constantKind(value);
    const kinds = given?.map(primitiveKind);
    // An object of the class cannot have the type of the parameter.
    const some = kinds?.filter((k) => k !== 'null' && k !== 'undefined');
    const apart = (types: (string | undefined)[]) =>
      !!some?.length && some.every((k) => k && types.every((t) => t && t !== k));
    const fits = (declared: ts.TypeNode) => {
      const members = unionMembers(declared);
      return (
        apart(members.map(primitiveKind)) ||
        (!!kind && members.some((m) => admitsConstant(m, value, kind))) ||
        !!given?.every((g) => members.some((m) => this.admits(m, g)))
      );
    };
    // A record that always starts as a new literal cannot be an instance of a
    // different class. Its members can still occur in other structural records.
    const field = type && !('kind' in type) && type.field;
    const owner = field && field.owner && isOwnField(node.expression, field.key) && this.classDeclaration(field.owner);
    let fresh: boolean | undefined;
    for (const cls of this.classes()) {
      const types = this.declaredTypes(cls).get(key) ?? [];
      const narrow = types.find((declared) => {
        if (fits(declared)) return false;
        if (!field || !owner || this.related(owner, cls) || this.known(() => this.ownTypeNode(cls, key)) !== declared)
          return true;
        fresh ??= !this.consult(() => this.oldCollection(owner, field.key, 'record'));
        return !fresh;
      });
      const broken = narrow
        ? `the type ${narrow.getText()} that ${cls.name!.text} gives ${key}`
        : !types.length && !this.keepsKind(cls, key, kind, kinds)
          ? `the type of the field ${key} of ${cls.name!.text}`
          : undefined;
      if (broken)
        return `${node.getText()} is changed here, which can break ${broken}. Declare the same type for ${key} in the parameter, move the change to a method of the class, or declare the parameter with the class`;
    }
  }

  // Whether a write keeps the kind of value in a field that a class sets without a type.
  private keepsKind(
    cls: ts.ClassDeclaration,
    key: string,
    kind: string | undefined,
    kinds: (string | undefined)[] | undefined,
  ) {
    const stored = new Set(storedValues(cls, key).map((value) => constantKind(unwrapped(value))));
    const [only] = kinds ?? [];
    return (
      !stored.size ||
      (!!kind && stored.has(kind)) ||
      (!!only && only !== 'null' && only !== 'undefined' && kinds!.every((k) => k === only)) ||
      !!kinds?.every((k) => k && stored.has(k))
    );
  }

  // Whether a field with one type can hold every value of the other.
  private admits(declared: Member, type: Member) {
    if (declared === type || (typeof declared !== 'string' && anyType(declared))) return true;
    if (typeof declared === 'string' || typeof type === 'string') return false;
    const [to, from] = [jsdocNumericName(declared), jsdocNumericName(type)];
    if (to && to === from) return true;
    const [outer, inner] = [integerDomain(to), integerDomain(from)];
    if (outer) return !!inner && outer.min <= inner.min && inner.max <= outer.max;
    if ((to === 'float64' || literalKinds.has(declared.kind)) && primitiveKind(declared) === primitiveKind(type))
      return true;
    return this.covers(declared, type);
  }

  /** Whether an object of one type may be one of the other. An interface or an unknown class may stand for any. */
  mayBeSame(a: ClassRef | undefined, b: ClassRef | undefined) {
    const [x, y] = [a, b].map((ref) => ref && this.kindOfName(ref));
    return !x || !y || typeof x === 'string' || typeof y === 'string' || this.related(x, y) || this.related(y, x);
  }

  /**
   * How the array in a field can be one that another field holds too, or undefined if every store in the field makes a
   * new array.
   */
  sharedArray(field: { owner?: ClassRef; key: string } | undefined) {
    const cls = field?.owner && this.kindOfName(field.owner);
    if (!cls || typeof cls === 'string')
      return 'an array that the method changes can be the one in it. Limit the new value in @requires, or use a constant limit in the invariant';
    const id = classPlace(cls) + ' ' + field.key;
    if (!this.sharedArrays.has(id)) {
      const store = this.consult(() => this.oldCollection(cls, field.key, 'array'));
      const place = store && (ts.isClassLike(store) ? 'no code' : this.place(store));
      this.sharedArrays.set(
        id,
        place &&
          `${place} can store an array in ${field.key} that another object holds. Store a new array there, as in [...array], or limit the new value in @requires`,
      );
    }
    return this.sharedArrays.get(id);
  }

  private sharedArrays = new Map<string, string | undefined>();
  /** The first place that may store an existing array or record in the field. */
  private oldCollection(cls: ts.ClassDeclaration, field: string, kind: 'array' | 'record'): ts.Node | undefined {
    const files = this.program();
    // The generated form of a TypeScript file has its checked classes, and restates the writes of the rest. So only the
    // classes count there. The original counts as a whole, as only it has the constants and types of the module.
    const generated = files.filter((file) => this.checked?.generated?.has(resolve(file.fileName)));
    const kept = new Set(
      generated.flatMap((file) => file.statements.filter(ts.isClassDeclaration).map((c) => classPlace(c))),
    );
    const counts = (node: ts.Node) => {
      const file = node.getSourceFile();
      const top = ts.findAncestor(node, ({ parent }) => parent === file)!;
      const checked = ts.isClassDeclaration(top) && kept.has(classPlace(top));
      return !generated.includes(file) || checked;
    };
    // `this.a = this.b = []` stores one array twice. A method such as `slice` can be one of the program.
    const isNew = (value: ts.Expression) =>
      !contains(value, assigns) &&
      results(value).every((v) =>
        kind === 'array'
          ? v.kind === ts.SyntaxKind.NullKeyword || (!ts.isIdentifier(v) && containerOf(v) === 'Array')
          : ts.isObjectLiteralExpression(v) &&
            v.properties.every(
              (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__',
            ),
      );
    // `Object.assign(q, { xs })` and `Object.defineProperty(q, 'xs', { value })`.
    const stores = (call: string, args: readonly ts.Expression[]) => {
      if (!['assign', 'defineProperties', 'defineProperty', 'set'].includes(call)) return false;
      const [target, ...rest] = args;
      // `Object.assign(...[q, { xs }])` and `Reflect.set({}, 'xs', ...[xs, q])`
      if ((call === 'set' ? args : [target]).some((a) => a && ts.isSpreadElement(a))) return true;
      if (call === 'set' && rest[1] && isNew(rest[1])) return false;
      const objects = call === 'defineProperty' || call === 'set' ? undefined : rest;
      const other = objects
        ? objects.every(
            (object) =>
              ts.isObjectLiteralExpression(object) &&
              object.properties.every(
                (p) =>
                  (p.name && ![undefined, field].includes(memberKey(p.name))) ||
                  (ts.isPropertyAssignment(p) && isNew(p.initializer)),
              ),
          )
        : !!rest[0] && ts.isStringLiteralLike(rest[0]) && rest[0].text !== field;
      const receiver = (call === 'set' && rest[2]) || target;
      return !other && (!receiver || this.mayBe(receiver, cls));
    };
    const reflects = (node: ts.Node): ts.Node | undefined => {
      if (ts.isCallExpression(node) && stores(reflected(node) ?? '', node.arguments)) return node;
      return ts.forEachChild(node, reflects);
    };
    const changes = files
      .flatMap(fieldChanges)
      .filter(({ node }) => counts(node))
      // A store in an element, or a call such as `push`, keeps the array. A calculated key can be of any field.
      .filter(({ key, node }) => {
        if (!replaces(node)) return false;
        if (ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression))
          return node.argumentExpression.text === field;
        return key === undefined || key === field;
      })
      .filter(({ node }) => !ts.isPropertyDeclaration(node) || node.initializer)
      .filter(({ object, node }) => this.mayBe(object, cls, node));
    if (!changes.length) return cls;
    const old = changes.find((change) => {
      const value = change.key === undefined ? undefined : placeValue(change);
      return !value || !isNew(value);
    });
    if (old) return old.node;
    for (const file of files)
      for (const { node, name, args } of this.checked?.indirectStores?.(file.fileName) ?? [])
        if (!args || stores(name, args)) return node;
    for (const statement of files.flatMap((file) => [...file.statements])) {
      const found = counts(statement) && reflects(statement);
      if (found) return found;
    }
  }

  /**
   * The fields that a read of `key` may read: the field itself, or those that a getter of that name reads, with
   * `anyIndex` for an element.
   */
  dataKeys(key: string, seen = new Set<string>()): Set<string> {
    if (seen.has(key)) return seen;
    seen.add(key);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) this.dataKeys(node.name.text, seen);
      if (ts.isElementAccessExpression(node)) seen.add(anyIndex);
      ts.forEachChild(node, visit);
    };
    for (const file of this.program())
      for (const cls of file.statements.filter(ts.isClassDeclaration))
        for (const member of cls.members)
          if (ts.isGetAccessor(member) && memberKey(member.name) === key && member.body) visit(member.body);
    return seen;
  }

  /** The files of the run, with those that they import. What a method relies on is not known if one cannot be read. */
  private program() {
    if (this.all) return this.all;
    const files = new Map(this.roots.map((file) => [resolve(file.fileName), file]));
    const invalid = new Map<string, Error>();
    const add = (path: string) => {
      if (files.has(path) || !(this.checked?.generated?.has(path) || ts.sys.fileExists(path))) return;
      files.set(path, this.read(path, this.checked?.generated ? undefined : invalid));
    };
    for (const path of this.checked?.auditInputs ?? []) add(resolve(path));
    // Track imports in both directions. Another root that imports the class can also change it.
    const edges = new Map<string, Set<string>>();
    const link = (from: string, to: string) => {
      if (!edges.has(from)) edges.set(from, new Set());
      edges.get(from)!.add(to);
    };
    // The loop also reaches the files that it adds.
    for (const [from, file] of files) {
      if (this.checked?.generated?.has(resolve(file.fileName + '.js'))) add(resolve(file.fileName + '.js'));
      for (const name of relativeNames(file, this.checked?.options))
        for (const path of sourceCandidates(resolve(dirname(file.fileName), name))) {
          add(path);
          if (!this.checked?.generated && files.has(path)) {
            link(from, path);
            link(path, from);
          }
        }
    }
    if (invalid.size) {
      const connected = new Set(this.roots.map((file) => resolve(file.fileName)));
      for (const path of connected) {
        const error = invalid.get(path);
        if (error) throw error;
        for (const other of edges.get(path) ?? []) connected.add(other);
      }
    }
    return (this.all = [...files.values()]);
  }
  private all?: ts.SourceFile[];

  // The files beside its own that may change or derive from a class: the checked files and the modules between.
  private others() {
    return [...this.roots, ...this.between];
  }

  private *writers(chain: Iterable<ts.ClassDeclaration>) {
    const own = new Set([...chain].map((c) => c.getSourceFile()));
    for (const file of own) yield { file, ...moduleWrites(file) };
    for (const file of this.others())
      if (!own.has(file)) yield { file, ...moduleWrites(file), properties: new Set(moduleWrites(file).foreign.keys()) };
  }

  // What replaces the member `key` of a class, which is given with its base classes.
  private replacement(chain: ts.ClassDeclaration[], key: string, kind: 'properties' | 'accessors' | 'redefined') {
    for (const { file, ...writes } of this.writers(chain)) {
      if (
        writes[kind].has(key) &&
        (chain.some((c) => c.getSourceFile() === file) ||
          (this.checked?.mayWrite?.(file, chain[0]!, key, kind === 'properties' ? 'foreign' : kind) ?? true))
      )
        return `${shortName(file)} writes a property ${key}`;
      const changed = writes.classes.find((c) => changes(c, key, kind) && this.mayName(c.name, chain));
      if (changed?.key) return `${shortName(file)} writes a property ${key}`;
      if (changed) return `${shortName(file)} changes members of ${changed.name.text} without naming them`;
    }
  }

  // Whether a name in a file may be that of one of these classes, or of a class derived from the first one.
  private mayName(name: ts.MemberName | ts.LiteralExpression, chain: ts.ClassDeclaration[]) {
    const file = name.getSourceFile();
    const places = chain.map(classPlace);
    const binding = classBinding(name);
    let cls: ts.ClassLikeDeclaration | undefined;
    if (binding && ts.isClassLike(binding)) cls = binding;
    else {
      const { parent } = name;
      const object = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) ? parent : undefined;
      const module =
        object?.expression !== name &&
        object &&
        ts.isIdentifier(object.expression) &&
        bindingOf(object.expression)?.parent;
      const from = binding ?? (module && ts.isNamespaceImport(module) ? module : undefined);
      if (!from) return chain.some((c) => c.name?.text === name.text);
      const { moduleSpecifier } = ts.findAncestor(from, ts.isImportDeclaration)!;
      const { text } = moduleSpecifier as ts.StringLiteral;
      // The classes of a package do not derive from those of the program.
      if (!relativePath(text)) return false;
      const exported = ts.isImportSpecifier(from)
        ? (from.propertyName ?? from.name).text
        : ts.isImportClause(from)
          ? 'default'
          : name.text;
      try {
        const path = importedScript(file.fileName, text, this.checked?.stripped);
        cls = (path && this.consult(() => this.exported(path, exported, ts.isClassDeclaration))) || undefined;
      } catch {}
    }
    // An export that is not found may be any class.
    if (!cls || places.includes(classPlace(cls))) return true;
    try {
      return this.consult(() => [...this.chain(cls as ts.ClassDeclaration)].some((c) => classPlace(c) === places[0]));
    } catch {
      return true;
    }
  }

  // Whether a class in the file of `below` or of a base class, a checked file or a module between them derives from
  // `cls` and declares `key`. `below` is `cls` or a class that derives from it.
  private override(cls: ts.ClassDeclaration, key: string, match: (m: ts.ClassElement) => boolean, below = cls) {
    const matches = ({ members }: ts.ClassLikeDeclaration) =>
      members.some((m) => !isStaticMember(m) && match(m) && m.name && couldBe(m.name, key));
    return this.derived(cls, matches, below);
  }

  private derived(cls: ts.ClassDeclaration, match: (other: ts.ClassLikeDeclaration) => boolean, below = cls) {
    for (const other of this.subclasses(cls, match, below)) return other;
  }

  private *subclasses(cls: ts.ClassDeclaration, match: (other: ts.ClassLikeDeclaration) => boolean, below = cls) {
    for (const file of this.filesOf(below))
      for (const other of derivedClasses(file))
        if (
          other !== cls &&
          match(other) &&
          // The base of a nested class or a class expression can be a parameter
          // or a local alias, so it is assumed to be this class.
          (!ts.isClassDeclaration(other) || !ts.isSourceFile(other.parent) || [...this.chain(other)].includes(cls))
        )
          yield other;
    // The other files of an isolated check. An ordinary check finds the subclasses in them, and `overridden` has those.
    const known = new Set([...this.filesOf(below)].map((file) => resolve(file.fileName)));
    if (!this.checked || this.checked.generated) return;
    // All field and override queries in this projection inspect the same audit roots.
    // Cache syntax only. Resolve the lineage and apply the caller's predicate each time.
    this.auditRoots ??= this.checked.auditInputs.map((file) => ({ path: resolve(file) }));
    for (const source of this.auditRoots) {
      if (known.has(source.path)) continue;
      source.classes ??= ts.sys.fileExists(source.path) ? derivedClasses(this.read(source.path)) : [];
      for (const other of source.classes)
        if (match(other) && !includesClass([cls], other) && this.mayDerive(other, cls)) yield other;
    }
  }

  private auditRoots?: { path: string; classes?: readonly ts.ClassLikeDeclaration[] }[];

  private sibling(
    owner: ts.ClassDeclaration,
    receiver: ts.ClassDeclaration,
    other: ts.ClassLikeDeclaration,
    direct = false,
  ) {
    if (!other.name || !receiver.name || !owner.name || includesClass([owner, receiver], other)) return '';
    const base = this.lineage(receiver)[1];
    if (!base || !includesClass([owner], base)) return '';
    const parent = !direct && this.lineage(other)[1];
    if (!direct && (!parent || !includesClass([owner], parent))) return '';
    return `. ${other.name.text} is a sibling of ${receiver.name.text} below ${owner.name.text}`;
  }

  /**
   * The subclasses of `owner` in the other files of the check that declare one of its members again. Throws if the
   * contracts of one cannot be compared.
   */
  private overriders(owner: ts.ClassDeclaration, key: string, receiver = owner) {
    return (this.checked?.overridden?.(owner, key) ?? []).flatMap(({ file, name, problem, direct }) => {
      const form = this.checked!.generated!.has(file + '.js') ? file + '.js' : file;
      const other = this.read(form).statements.find(
        (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name,
      );
      const bases = other ? this.lineage(other) : [];
      if (!other || problem || !includesClass(bases, owner))
        throw new Error(
          (problem ?? `${owner.name?.text}.${key} is overridden in ${name}`) +
            (other ? this.sibling(owner, receiver, other, direct) : ''),
        );
      return other;
    });
  }

  /**
   * The methods, or getters, that a use of `member` on an object declared as `receiver` can run instead, which subclasses
   * declare. Each is checked against the contract of `member`. Throws if one cannot be. Those of the class that declares
   * `member` count, also if `receiver` only inherits it: TypeScript accepts an object of another subclass there, because
   * the shape is the same.
   */
  // For a read of a constant getter, the receiver identity determines the value.
  // The caller validates every implementation before using this exception.
  overriding<T extends Overridable>(receiver: ts.ClassDeclaration, member: T, literals = false): T[] {
    if (ts.isPrivateIdentifier(member.name)) return [];
    const cls = member.parent as ts.ClassDeclaration;
    const key = memberKey(member.name) ?? member.name.getText();
    const label = `${cls.name?.text ?? 'class'}.${key}`;
    const declares = (m: ts.ClassElement) => !!m.name && !isStaticMember(m) && couldBe(m.name, key);
    const all = [...this.subclasses(cls, ({ members }) => members.some(declares), receiver)];
    for (const other of this.overriders(cls, key, receiver)) if (!includesClass(all, other)) all.push(other);
    return all.map((other) => {
      const reject = (reason = ''): never => {
        const name = other.name?.text.replace(/\$$/, '') ?? 'a class expression';
        throw new Error(
          `${label} is overridden in ${name}${reason && ', ' + reason}${this.sibling(cls, receiver, other)}`,
        );
      };
      if ((!literals && !hasContractTag(member)) || !ts.isClassDeclaration(other) || !ts.isSourceFile(other.parent))
        return reject();
      const own = other.members.filter(declares);
      const getter = ts.isGetAccessorDeclaration(member);
      if (getter && own.every(ts.isSetAccessorDeclaration))
        return reject('which has only a setter, so a read gives undefined');
      const [found, ...more] = own.filter((m) => m.kind === member.kind);
      const others = own.filter((m) => m !== found && !(getter && ts.isSetAccessorDeclaration(m)));
      if (more.length || others.length || !found || own.some((m) => memberKey(m.name!) !== key)) return reject();
      if (!literals && !hasContractTag(found))
        return reject(`where it has no contract. Give it one to check it against ${label}`);
      const chain = [...this.chain(other)];
      const at = chain.findIndex((c) => includesClass([cls], c));
      if (at < 0) return reject();
      // A caller knows only the invariants of `cls`.
      if (chain.slice(0, at).some((c) => classInvariants(c).length)) return reject('which has a class invariant');
      const replaced = this.replacement(chain, key, getter ? 'redefined' : 'properties');
      if (replaced) throw new Error(`${label} may be replaced: ${replaced}`);
      return found as ts.ClassElement as T;
    });
  }

  /** The methods, or getters, with a contract in the base classes that a member overrides, nearest first. */
  overridden<T extends Overridable>(cls: ts.ClassDeclaration, { name, kind }: T) {
    if (ts.isPrivateIdentifier(name)) return [];
    const key = memberKey(name);
    return [...this.chain(cls)]
      .slice(1)
      .flatMap(({ members }) => members.filter((m): m is T => m.kind === kind))
      .filter((m) => !isStaticMember(m) && memberKey(m.name) === key && hasContractTag(m));
  }

  // A method or accessor runs as declared only if nothing in the file, the
  // class or its base classes can replace it.
  // `receiver` is the class whose instance runs it, if that is a derived class. Set `above` if no derived class matters:
  // it runs through `super`, which looks in `receiver` first, or it is the method that is checked. Without it, a method
  // can be one that `overriding` lists.
  checkMember(
    cls: ts.ClassDeclaration,
    member: ts.MethodDeclaration | ts.AccessorDeclaration,
    receiver = cls,
    above = false,
  ) {
    rejectLostType(member);
    const key = memberKey(member.name) ?? member.name.getText();
    const label = (cls.name?.text ?? 'class') + '.' + key;
    const accessor = !ts.isMethodDeclaration(member);
    if (duplicate(cls, member)) throw new Error('Duplicate or potentially shadowed method in isolated class');
    // Assigning to an accessor calls its setter and does not replace it.
    const replaced = this.replacement([...this.chain(receiver)], key, accessor ? 'redefined' : 'properties');
    if (replaced) throw new Error(label + ' may be replaced: ' + replaced);
    for (const c of this.chain(receiver)) {
      const elsewhere = this.checked?.replaced?.(c, key);
      if (elsewhere) throw new Error(`${label} ${elsewhere}`);
    }
    let inherited = receiver !== cls;
    for (const c of this.chain(receiver)) {
      if (c === cls) inherited = false;
      if (inherited && c.members.some((m) => m.name && !isStaticMember(m) && couldBe(m.name, key)))
        throw new Error(label + ' is overridden in ' + c.name?.text);
      if (c.members.some((m) => ts.isPropertyDeclaration(m) && !isStaticMember(m) && couldBe(m.name, key)))
        throw new Error(label + ' is replaced by a field of ' + c.name?.text);
    }
    if (above) return;
    if (!ts.isSetAccessorDeclaration(member)) this.overriding(receiver, member);
    else {
      const derived = this.override(cls, key, () => true, receiver);
      if (derived)
        throw new Error(label + ' is overridden in ' + (derived.name?.text.replace(/\$$/, '') ?? 'a class expression'));
    }
  }

  /** A direct call through the module's class binding has no virtual dispatch. */
  staticMethod(type: ClassRef, key: string) {
    const cls = stable(this.resolve(type));
    const [member] = this.symbols.members(cls, key, true);
    if (!member) return;
    const label = type.name + '.' + key;
    if (
      !ts.isMethodDeclaration(member) ||
      !(ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name)) ||
      !member.body ||
      member.asteriskToken ||
      member.modifiers?.some(({ kind }) => kind !== ts.SyntaxKind.StaticKeyword) ||
      cls.members.some(
        (m) => m !== member && (isStaticMember(m) || !ts.isMethodDeclaration(m)) && m.name && couldBe(m.name, key),
      ) ||
      cls.members.some(ts.isClassStaticBlockDeclaration) ||
      ts.getDecorators(cls)?.length ||
      reserved(member) ||
      ts.getJSDocTags(member).some((t) => t.tagName.text === 'numeric')
    )
      throw new Error('Expected a unique synchronous static method ' + label);
    const wrong = strayThis(member);
    if (wrong) throw new Error(wrong);
    this.checkMember(cls, member, cls, true);
    for (const { computed } of this.writers([cls]))
      if (computed.some((target) => !freshObject(target) && this.registryWrite(member)?.left.expression !== target))
        throw new Error(label + ' may be replaced by a computed write');
    return member;
  }

  /** In project mode the JavaScript projection can omit subclasses from other files. */
  private projectSubclass(cls: ts.ClassDeclaration) {
    const scope = this.checked?.statics?.(cls);
    return scope?.files.some((file) =>
      derivedClasses(file).some((other) => other !== scope.cls && (scope.derives?.(other) ?? true)),
    );
  }

  /** What can change the static members of a class. */
  statics(type: ClassRef): StaticScope {
    const cls = stable(this.resolve(type));
    return this.checked?.statics ? this.checked.statics(cls) : { cls, files: this.program() };
  }

  /** A static method stores one instance in an initially empty registry.
   * Its key and value are plain parameters. No code can replace the registry
   * or supply a different one through an override. */
  registryWrite(method: ts.MethodDeclaration) {
    const cls = method.parent;
    if (
      !ts.isClassDeclaration(cls) ||
      !cls.name ||
      !isStaticMember(method) ||
      !method.body ||
      cls.members.some(ts.isAccessor)
    )
      return;
    const [first, last, moreStatements] = method.body.statements;
    if (
      !first ||
      !last ||
      moreStatements ||
      !ts.isExpressionStatement(first) ||
      !ts.isReturnStatement(last) ||
      !last.expression ||
      !ts.isIdentifier(last.expression)
    )
      return;
    const write = first.expression;
    if (
      !ts.isBinaryExpression(write) ||
      write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isElementAccessExpression(write.left) ||
      !ts.isIdentifier(write.right)
    )
      return;
    const entry = write.left;
    const target = entry.expression;
    if (
      !ts.isPropertyAccessExpression(target) ||
      target.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !ts.isIdentifier(entry.argumentExpression) ||
      last.expression.text !== entry.argumentExpression.text
    )
      return;
    const key = target.name.text;
    const [field, ...more] = cls.members.filter((m) => isStaticMember(m) && m.name && couldBe(m.name, key));
    if (
      !field ||
      more.length ||
      cls.members.find(isStaticMember) !== field ||
      !ts.isPropertyDeclaration(field) ||
      !field.initializer ||
      !ts.isObjectLiteralExpression(field.initializer) ||
      field.initializer.properties.length ||
      ts.getDecorators(field)?.length ||
      cls.heritageClauses ||
      [...this.subclasses(cls, () => true)].length
    )
      return;
    const type = commentType(field);
    const index = enclosingParameter(entry.argumentExpression);
    const value = enclosingParameter(write.right);
    if (
      !type ||
      !ts.isTypeReferenceNode(type) ||
      type.typeName.getText() !== 'Record' ||
      type.typeArguments?.length !== 2 ||
      type.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword ||
      type.typeArguments[1]!.getText() !== cls.name.text ||
      !index ||
      commentType(index)?.kind !== ts.SyntaxKind.StringKeyword ||
      !value ||
      commentType(value)?.getText() !== cls.name.text
    )
      return;
    for (const writes of this.writers([cls]))
      if (writes.properties.has(key) || writes.changesPrototype || writes.unnamed.some((t) => t !== target)) return;
    return { left: entry, write };
  }

  /** Only a direct assignment on a known class can call a setter. */
  setter(type: ClassRef, key: string) {
    const cls = this.classDeclaration(type);
    const setter =
      cls &&
      this.symbols
        .members(cls, key)
        .find((m): m is ts.SetAccessorDeclaration => ts.isSetAccessorDeclaration(m) && ts.isIdentifier(m.name));
    if (!cls || !setter?.body?.statements.length || setter.modifiers?.length) return;
    this.checkMember(cls, setter);
    if (reserved(setter)) throw new Error(`${reservedNames} in a setter`);
    return setter;
  }

  /** Super starts at the parent of the declaring class, even on a more derived receiver. */
  baseGetter(user: ts.ClassDeclaration, key: string) {
    const [, base] = this.chain(user);
    if (!base?.name) return;
    const getter = this.accessor({ file: base.getSourceFile(), name: base.name.text }, key, true);
    if (getter) this.checkMember(getter.parent as ts.ClassDeclaration, getter, base, true);
    return getter;
  }

  // What reading or writing `key` on an instance of `type` does. Plain data
  // yields undefined. A getter is returned so that a caller can expand its
  // body. Anything else that could run code or hold a function is refused. With `any`, subclasses can override the
  // getter, and the caller uses `overriding`.
  accessor(type: ClassRef | undefined, key: string, any = false): ts.GetAccessorDeclaration | undefined {
    if (type?.element) return;
    // A declaration without a class says nothing about accessors, but the
    // objects that the enclosing class stores may.
    if (type?.field && (type.record || !this.classDeclaration(type)))
      for (const value of this.stored(type.field.owner, type.field.key))
        if (value !== 'unseen') this.plainValue(value, key, false, type.record?.get(key), type.field.key);
    if (type?.record) {
      this.accessorOfObject(type, key);
      const field = type.field;
      const range = jsdocNumericName(type.record.get(key));
      if (field && range && range !== 'float64')
        this.consult(() => this.checkRecordRange(field.owner, field.key, key, range));
      const owner = field && this.classDeclaration(field.owner);
      const problem = owner && this.consult(() => this.misfit(owner, field.key, key));
      if (problem) throw new Error(problem);
      return;
    }
    if (inherited.has(key)) throw new Error('Expected a data field, but every object inherits ' + key);
    if (type && holdsSize(globalName(type) ?? '', key)) return;
    const cls = type && this.classDeclaration(type);
    if (!cls) {
      const problem = type && `Cannot resolve ${type.name}, so ${key} may be an accessor`;
      if (type?.hidden)
        throw new Error(
          `${type.hidden} is a type parameter or a type of an inner scope here, so ${key} may be an accessor. Use the type of a class instead`,
        );
      if (type && (type.generic || this.imported(type) || this.bound(type)))
        throw new UnresolvedClass(
          type.name,
          key === 'length' && !type.generic
            ? `${problem}. If ${type.name} is an array type, write it out, such as ${type.field ? '' : 'readonly '}number[]`
            : problem + (this.hasNoForm(type) ? '. ' + supportedClass : ''),
        );
      this.undeclared(type, key);
      if (type && !declaresData(type, key))
        throw new UnresolvedClass(
          type.name,
          problem + '. Import the class with `import` or `@import`, or list the fields in a `@typedef`',
        );
      const wrong = type && this.checked?.wrongStore?.(type, key);
      if (wrong) throw new Error(wrong);
      if (type) this.accessorOfObject(type, key);
      return;
    }
    if (isMade(type) || ts.getJSDocTags(cls).some((t) => t.tagName.text === 'structural')) this.undeclared(type, key);
    const label = type.name + '.' + key;
    let field = false;
    const accessors: ts.AccessorDeclaration[] = [];
    const redefined = this.replacement([...this.chain(cls)], key, 'accessors');
    if (redefined) throw new Error(label + ' may be redefined as an accessor: ' + redefined);
    for (const c of this.chain(cls)) {
      for (const m of c.members) {
        if (!m.name || isStaticMember(m) || !couldBe(m.name, key)) continue;
        if (ts.isPropertyDeclaration(m) && memberKey(m.name) === key) field = true;
        else if (ts.isAccessor(m) && memberKey(m.name) === key) accessors.push(m);
        else throw new Error(label + ' may be a method or a computed member of ' + c.name?.text + ', not a data field');
      }
    }
    // An object of a class beside this one can stand here if both inherit the member, as in `overriding`.
    const chain = [...this.chain(cls)];
    const declaring = chain.find((c) => c.members.some((m) => m.name && !isStaticMember(m) && couldBe(m.name, key)));
    const owner = declaring ?? chain.at(-1)!;
    const derived =
      any && accessors.length ? undefined : this.override(owner, key, (m) => !ts.isPropertyDeclaration(m), cls);
    if (derived)
      throw new Error(label + ' is overridden in ' + (derived.name?.text.replace(/\$$/, '') ?? 'a class expression'));
    for (const c of any && accessors.length ? [] : chain.slice(0, chain.indexOf(owner) + 1))
      for (const other of this.overriders(c, key)) throw new Error(`${label} is overridden in ${other.name!.text}`);
    if (!accessors.length) return;
    const first = accessors.filter((m) => m.parent === accessors[0]!.parent);
    const getters = first.filter(ts.isGetAccessorDeclaration);
    if (field || getters.length !== 1 || first.length > 2)
      throw new Error('Expected a data field, but ' + label + ' is an accessor without a single getter');
    return getters[0]!;
  }

  // Whether reading `key` from a stored value yields plain data. Null and
  // undefined have no fields, so no read of one completes. Unless `strict`, a
  // value of unknown origin is taken to match the declared type of its field.
  private plainValue(value: ts.Expression, key: string, strict: boolean, expected?: ts.TypeNode, field?: string): void {
    for (const node of results(value)) {
      const text = node.getText();
      if (isAbsent(node) || holdsSize(containerOf(node) ?? '', key)) continue;
      const param = ts.isIdentifier(node) ? enclosingParameter(node) : undefined;
      const declared = param && commentType(param);
      if (declared && expected) {
        const variants = unionMembers(declared).filter((v): v is ts.TypeNode => typeof v !== 'string');
        const record = variants.length === 1 && fieldType(variants[0], true);
        const member = record && typeof record === 'object' && record.record?.get(key);
        if (member && sameSpelling(member, expected)) {
          this.checkRecordField(key, undefined, field);
          continue;
        }
      }
      const type =
        ts.isNewExpression(node) && ts.isIdentifier(node.expression)
          ? { file: node.getSourceFile(), name: node.expression.text }
          : namedType(declared);
      const problem = type && this.unset(type, key);
      if (problem) throw new Error(problem);
      if (type) this.checkStores(type, key);
      const plain = ts.isObjectLiteralExpression(node)
        ? // A spread copies values. A computed key or a prototype may add an accessor.
          node.properties.every(
            (p) =>
              ts.isSpreadAssignment(p) ||
              ts.isShorthandPropertyAssignment(p) ||
              (ts.isPropertyAssignment(p)
                ? memberKey(p.name) !== '__proto__' &&
                  !(
                    memberKey(p.name) === key &&
                    (expected?.kind === ts.SyntaxKind.BooleanKeyword
                      ? !booleanStore(p.initializer)
                      : notNumber(p.initializer))
                  )
                : (memberKey(p.name) ?? key) !== key),
          )
        : type
          ? !this.accessor(type, key) && (!ts.isNewExpression(node) || !!this.declaration(type, ts.isClassDeclaration))
          : !strict && !declared && (!ts.isNewExpression(node) || cloned(node.expression));
      if (!plain) throw new Error('Cannot tell whether ' + key + ' is a data field of ' + text + '. ' + declareClass);
    }
  }

  // The object in a field that has no modeled type must be known to hold `key`
  // as data. A field that the module never stores is an input that the caller
  // supplies, as is an object whose class cannot be found.
  through(type: ClassRef | undefined, field: string, key: string) {
    if (type && (type.record || type.element || typeof this.field(type, field) === 'object')) return;
    const declared = type && this.fieldTypeNode(type, field);
    if (declared) {
      if (key === 'length' && containerType(declared)) return;
      throw new Error(
        'Cannot tell whether ' + key + ' is a data field of ' + field + ': ' + declared.getText() + '. ' + declareClass,
      );
    }
    const values = this.stored(type, field);
    if (values.includes('unseen'))
      throw new Error(
        `Cannot tell whether ${key} is a data field of ${field}, which this file also stores. ${declareClass}`,
      );
    const seen = values.filter((value) => value !== 'unseen');
    for (const value of seen) this.plainValue(value, key, true);
    // A field declared without a value holds undefined.
    const cls = type && this.classDeclaration(type);
    const mentioned = seen.length > 0 || (!!cls && [...this.chain(cls)].some((c) => this.fieldDeclaration(c, field)));
    if (mentioned && seen.flatMap(results).every(isAbsent))
      throw new Error(
        `Cannot tell whether ${key} is a data field of ${field}, which only holds null or undefined. ${declareClass}`,
      );
  }

  /** Whether an object can be one of the browser with this property, although its type is no class or is not known. */
  hidesBrowser(type: ClassRef | undefined, key: string) {
    const find = this.checked?.browserObject;
    if (!find || !browserAttribute(key)) return false;
    const cls = type && this.classDeclaration(type);
    return (
      (!cls || ts.getJSDocTags(cls).some((t) => t.tagName.text === 'structural')) && find(type?.file, type?.name, key)
    );
  }

  /** Whether some code stores a browser object with the property `name` in a field, whose own type can hide that. */
  storesBrowser({ owner, key }: { owner?: ClassRef; key: string }, name: string) {
    const values = this.stored(owner, key).filter((value) => value !== 'unseen');
    return values
      .flatMap((value) => this.origins(value).flatMap(({ types }) => types ?? []))
      .some((type) => {
        const ref = typeof type !== 'string' && namedType(type);
        return !!ref && browserField(ref, name);
      });
  }

  /** Only plain data can be copied without executing an accessor. The initializer and this copy are the only stores. */
  copiedRecord(record: ClassRef, method: ts.MethodDeclaration, copy: ts.CallExpression) {
    const field = record.field;
    if (!field || this.classDeclaration(record)) return;
    const { owner, key } = field;
    const stores = new Set(this.stored(owner, key));
    if (stores.size !== 2) return;
    const values = [...stores].filter((value) => value !== 'unseen');
    const literal = values.find(ts.isObjectLiteralExpression);
    const call = values.find(ts.isCallExpression);
    if (
      !literal ||
      !ts.isPropertyDeclaration(literal.parent) ||
      literal.parent.parent !== method.parent ||
      !call ||
      call.getText() !== copy.getText() ||
      !ts.findAncestor(call, (n) => n === method)
    )
      return;
    const fields = new Map<string, 'number' | 'boolean' | 'string'>();
    for (const p of literal.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text in Object.prototype) return;
      const part = this.memberType(record, p.name.text);
      if (!part || part.optional) return;
      const kind =
        part.type.kind === ts.SyntaxKind.NumberKeyword
          ? 'number'
          : part.type.kind === ts.SyntaxKind.StringKeyword
            ? 'string'
            : part.type.kind === ts.SyntaxKind.BooleanKeyword
              ? 'boolean'
              : undefined;
      if (!kind || kind !== constantKind(p.initializer)) return;
      fields.set(p.name.text, kind);
    }
    for (const file of this.program()) {
      const writes = moduleWrites(file);
      if (
        writes.changesPrototype ||
        writes.computed.length ||
        writes.accessors.size ||
        writes.redefined.size ||
        writes.properties.has('__proto__') ||
        writes.properties.has('assign') ||
        writes.unnamed.some((target) => target !== call.arguments[0]) ||
        [...fields.keys()].some((name) => writes.properties.has(name))
      )
        return;
    }
    for (const name of fields.keys()) this.checkRecordField(name);
    return fields;
  }

  // Every value that a class and its base classes give the field `key`, and
  // every value that their files or a checked file store under that name.
  private stored(type: ClassRef | undefined, key: string): Stored[] {
    const cls = type && this.classDeclaration(type);
    const chain = cls ? [...this.chain(cls)] : [];
    const files = new Set([...chain.map((c) => c.getSourceFile()), ...this.others()]);
    return [
      ...chain.flatMap((c) => storedValues(c, key)),
      ...[...files]
        .flatMap((file) => moduleWrites(file).stores.get(key) ?? [])
        .filter((value) => value === 'unseen' || !type || this.mayStore(value, type)),
    ];
  }

  // Whether a module-wide store may reach an instance of `type`. In a class,
  // `this.key = value` only reaches instances of that class and of `type` if
  // the class derives from it.
  private mayStore(value: ts.Expression, type: ClassRef) {
    const { left } = value.parent as Partial<ts.BinaryExpression>;
    let cls: ts.ClassLikeDeclaration | undefined =
      left && (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left))
        ? instanceClass(left.expression)
        : undefined;
    const target = this.classDeclaration(type);
    const seen = new Set<ts.ClassLikeDeclaration>();
    while (cls && !seen.has(cls)) {
      seen.add(cls);
      if (cls === target || !cls.heritageClauses) return cls === target;
      const base = this.base(cls);
      if (!base || (!target && base.name === type.name)) return true;
      cls = this.classDeclaration(base);
    }
    return true;
  }

  // The name denotes a class expression, a function, or another type, in its own file.
  private bound({ file, name }: ClassRef) {
    const aliases = (tag: ts.JSDocTag) => {
      if (!ts.isJSDocTypedefTag(tag) || tag.name?.getText() !== name) return false;
      const type = tag.typeExpression;
      // Only a list of properties, or an object type, declares data. `imported`
      // answers for an import.
      return (
        !!type &&
        !ts.isJSDocTypeLiteral(type) &&
        !ts.isTypeLiteralNode(type.type) &&
        !/^Object$|^import\s*\(/.test(type.type.getText())
      );
    };
    return [...file.statements, file.endOfFileToken].some(
      (node) =>
        (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText() === name)) ||
        (ts.isFunctionDeclaration(node) && node.name?.text === name) ||
        node
          .getChildren(file)
          .filter(ts.isJSDoc)
          .some((doc) => doc.tags?.some(aliases)),
    );
  }

  /** Whether the name is that of a class that the JavaScript form of a TypeScript file cannot show. */
  hasNoForm({ file, name }: ClassRef) {
    return file.statements.some(
      (node) =>
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === otherClass &&
        importsName(node.importClause, name),
    );
  }

  // The name comes from another module, through an import or a JSDoc typedef.
  private imported({ file, name }: ClassRef) {
    return [...file.statements, file.endOfFileToken].some(
      (node) =>
        (ts.isImportDeclaration(node) && importsName(node.importClause, name)) ||
        node
          .getChildren(file)
          .filter(ts.isJSDoc)
          .flatMap((doc) => [...(doc.tags ?? [])])
          .some(
            (tag) =>
              (ts.isJSDocImportTag(tag) && importsName(tag.importClause, name)) ||
              (ts.isJSDocTypedefTag(tag) && tag.name?.getText() === name && /\bimport\s*\(/.test(tag.getText())),
          ),
    );
  }

  // TypeScript erases every numeric refinement to number. A plain record can
  // escape through any alias, so check stores by property name, across all files.
  private checkRecordRange(owner: ClassRef, field: string, key: string, range: string) {
    const refuse = (): never => {
      throw new Error(
        `Cannot prove that every store to ${field}.${key} fits ${range}. Use numeric literals or declare a class for ${field}`,
      );
    };
    const literal = (value: ts.Expression) => {
      const minus = ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken;
      const node = minus ? value.operand : value;
      if (!ts.isNumericLiteral(node)) return refuse();
      const n = Number(node.text) * (minus ? -1 : 1);
      const domain = integerDomain(range);
      if (domain && integerInRange(n, domain.min, domain.max)) return;
      if (range === 'float32' && Math.fround(n) === n) return;
      if (range === 'FiniteNumber' && Number.isFinite(n)) return;
      if (range === 'NormalizedFloat' && n >= 0 && n <= 1) return;
      refuse();
    };
    const record = (value: ts.Expression) => {
      if (!ts.isObjectLiteralExpression(value)) return refuse();
      let present = false;
      for (const part of value.properties) {
        if (!ts.isPropertyAssignment(part) || !ts.isIdentifier(part.name)) return refuse();
        if (part.name.text !== key) continue;
        literal(part.initializer);
        present = true;
      }
      if (!present) refuse();
    };
    if (field === key) refuse();
    const stores = this.stored(owner, field);
    if (!stores.length) refuse();
    for (const value of stores)
      if (value === 'unseen') refuse();
      else record(value);
    const cls = this.classDeclaration(owner);
    if (!cls) return refuse();
    for (const file of this.filesOf(cls)) {
      const writes = moduleWrites(file);
      if (
        writes.stores.get(key)?.includes('unseen') ||
        writes.computed.length ||
        writes.redefined.has(field) ||
        writes.redefined.has(key) ||
        writes.changesPrototype
      )
        refuse();
      for (const { key: name, node } of fieldChanges(file)) {
        if (name === undefined) refuse();
        if (name !== key && name !== field) continue;
        const update = node.parent;
        const value = ts.isPropertyDeclaration(node)
          ? node.initializer
          : ts.isBinaryExpression(update) &&
              update.left === node &&
              update.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ? update.right
            : undefined;
        if (!value) return refuse();
        if (name === field) record(value);
        else literal(value);
      }
      visitAll(file, (node) => {
        if (reflected(node)) refuse();
      });
    }
  }

  /** A getter that only forwards this.target.x to its own x cannot change the value
   * between reads. Other accessors with the same name still need checking. */
  private forwardingGetter(key: string, field: string | undefined) {
    const getter = this.checking;
    if (
      !field ||
      field === key ||
      inherited.has(key) ||
      !getter ||
      !ts.isGetAccessorDeclaration(getter) ||
      memberKey(getter.name) !== key ||
      getter.body?.statements.length !== 1 ||
      ts.getJSDocTags(getter).some((t) => t.tagName.text === 'requires')
    )
      return;
    const line = getter.body.statements[0]!;
    const value = ts.isReturnStatement(line) && line.expression;
    if (
      value &&
      ts.isPropertyAccessExpression(value) &&
      value.name.text === key &&
      !value.questionDotToken &&
      ts.isPropertyAccessExpression(value.expression) &&
      !value.expression.questionDotToken &&
      value.expression.name.text === field &&
      value.expression.expression.kind === ts.SyntaxKind.ThisKeyword
    )
      return getter;
  }

  /** A structural argument can be any object, including an object literal. */
  checkRecordField(key: string, parameter?: ts.ParameterDeclaration, field?: string) {
    const problem = parameter && this.checked?.wrongStore?.(parameter, key);
    if (problem) throw new Error(problem);
    const forwarding = this.forwardingGetter(key, field);
    if (!forwarding) this.accessor(undefined, key);
    function visit(node: ts.Node) {
      if (node !== forwarding && ts.isAccessor(node) && couldBe(node.name, key))
        throw new Error(key + ' may be an accessor');
      ts.forEachChild(node, visit);
    }
    for (const file of new Set([...this.roots, ...this.files.values()])) {
      const writes = moduleWrites(file);
      if (
        writes.accessors.has(key) ||
        writes.changesPrototype ||
        writes.classes.some((change) => changes(change, key, 'accessors'))
      )
        throw new Error(key + ' may be redefined as an accessor');
      visit(file);
    }
  }

  /** Without the types of the program, each object that gets an accessor of that name can be of a type without a class. */
  private accessorOfObject(type: ClassRef, key: string) {
    if (this.checked?.wrongStore) return;
    for (const file of new Set([type.file, ...this.program()])) {
      const found =
        accessorsOfObjects(file).find(({ name }) => couldBe(name, key))?.name ??
        namedWrites(file).accessors.get(key)?.[0];
      if (!found) continue;
      const line = file.getLineAndCharacterOfPosition(found.getStart()).line + 1;
      throw new Error(
        `${key} may be an accessor, because an object gets one in line ${line} of ${shortName(file)}. ${accessorAdvice}`,
      );
    }
  }

  // Without a class, or for an interface, a field is data by assumption. Do
  // not assume it when a class at hand says otherwise.
  private undeclared(type: ClassRef | undefined, key: string) {
    for (const file of new Set([...(type ? [type.file] : []), ...this.roots, ...this.files.values()]))
      for (const cls of file.statements)
        if (ts.isClassDeclaration(cls) && cls.members.some((m) => ts.isAccessor(m) && memberKey(m.name) === key))
          throw new Error(
            key +
              ' is an accessor of ' +
              (cls.name?.text ?? 'a class') +
              '. Declare the class of the object it is read from',
          );
  }

  // Only explicitly typed object fields can be receivers. Bare numeric
  // coordinates continue to use the ordinary stable-field model. A string
  // result names a scalar: a numeric type or `boolean`.
  field(type: ClassRef, key: string) {
    const declared = fieldType(this.fieldTypeNode(type, key), true);
    return typeof declared === 'object' ? { ...declared, field: { owner: type, key } } : declared;
  }

  /** The class of the objects in a field without a declared type, if the code makes all of them with `new`. */
  made(type: ClassRef, key: string): ClassRef | undefined {
    if (this.fieldTypeNode(type, key)) return;
    const classes = this.stored(type, key)
      .flatMap((value) => (value === 'unseen' ? [undefined] : results(value).filter((node) => !isAbsent(node))))
      .map((node) => (node && ts.isNewExpression(node) ? this.newClass(node) : undefined));
    const [first] = classes;
    return first && classes.every((other) => other && this.sameType(first, other))
      ? { ...first, made: true, field: { owner: type, key } }
      : undefined;
  }

  private newClass({ expression }: ts.NewExpression) {
    const type = ts.isIdentifier(expression) && { file: expression.getSourceFile(), name: expression.text };
    const cls = type && this.classDeclaration(type);
    // Another object can hold the one that the constructor returns.
    return cls && !returnsGiven(cls) ? type : undefined;
  }

  /** Refuse a field of a generic class if some code gives it a value of another type. */
  checkStores(type: ClassRef, key: string) {
    const cls = this.classDeclaration(type);
    if (!cls || this.fieldTypeNode(type, key)) return;
    const problem = this.consult(() => this.misfit(cls, key));
    if (problem) throw new Error(problem);
  }

  // A field read as a number must not be declared as something else. A union
  // of names may list numeric constants, as in `@type {(Once|Repeat)}`.
  checkNumber(type: ClassRef | undefined, key: string) {
    const node = type && this.fieldTypeNode(type, key);
    const cls = type && this.classDeclaration(type);
    if (node && !unionMembers(node).every((t) => this.numeric(t)))
      throw new Error(
        `Field ${key} has the type ${node.getText()}, which is not modeled as a number. ` +
          'If it lists numeric constants, import their names with `import` or `@import`',
      );
    if (!cls) return;
    this.consult(() => this.checkStored(cls, key, node));
    if (node) return;
    const problem = this.consult(() => this.misfit(cls, key));
    if (problem) throw new Error(problem);
    for (const file of this.filesOf(cls))
      for (const { key: name, node, object } of fieldChanges(file))
        if (name === key && fromPattern(node) && this.consult(() => this.mayHold(object, cls)) === true)
          throw new Error(
            `Field ${key} gets a value from a pattern or a loop in ${this.place(node)}. Declare its type`,
          );
    // Without a declared type, the field must hold some value.
    const chain = [...this.chain(cls)];
    const values = chain.flatMap((c) => storedValues(c, key));
    const bare = (m: ts.ClassElement) => ts.isPropertyDeclaration(m) && !isStaticMember(m) && memberKey(m.name) === key;
    if (values.length) return;
    if (chain.some((c) => c.members.some(bare)))
      throw new Error('Field ' + key + ' is undefined until something assigns it. Declare its type');
    for (const c of chain) {
      const value = contradiction(c.getSourceFile(), key);
      if (value)
        throw new Error('Field ' + key + ' holds ' + value.getText() + ', which is not a number. Declare its type');
    }
  }

  // The values that a class stores must not contradict that a field is a number.
  // Without a declared type, a value that looks like something else counts too.
  private checkStored(cls: ts.ClassDeclaration, key: string, node: ts.TypeNode | undefined) {
    const own = node ? [] : [...this.chain(cls)].flatMap((c) => storedValues(c, key));
    const held = this.program()
      // A typed class root also needs the stability check. TypeScript can retain
      // a narrowing across an intervening write, getter or call.
      .filter((file) => javascriptSource(file) || this.checked?.generated?.get(resolve(file.fileName))?.typed)
      .flatMap((file) => placesOf(file).get(key) ?? [])
      .filter((place) => this.mayHold(place.object, cls) === true)
      .flatMap((place) => placeValue(place) ?? []);
    const wrong = ({ types, cls: instance, literal }: Origin) =>
      types
        ? !types.every((t) => typeParameter(t) || this.numeric(t))
        : !!instance || (!!literal && !isNumeric(literal));
    if (!node) {
      const unsafe = [...own, ...held].find(fromAny);
      if (unsafe) throw new Error(`Cannot infer a number for field ${key} from ${unsafe.getText()}. Declare its type`);
    }
    const absent = (t: Member) => ['null', 'undefined'].includes(this.kindOf(t) as string);
    /** Whether a value can only be wrong by being null. */
    const canMiss = (v: ts.Expression) =>
      this.origins(v)
        .filter(wrong)
        .every(({ types }) => types?.every((t) => absent(t) || typeParameter(t) || this.numeric(t)));
    /** Whether a test also excludes null. `misfit` compares the type that TypeScript gives the value after the test. */
    const isTested = (v: ts.Expression) => {
      if (!this.origins(v).some(wrong)) return true;
      // A getter can give another value after the test.
      if (isAccess(v)) this.checkRecordField(accessKey(v)?.text ?? key);
      return canMiss(v) && keepsTest(v);
    };
    // A field with no written type cannot rely on a type error to rule out undefined.
    // Check the guard on the store itself and require a stable parameter.
    const guarded = (v: ts.Expression) => {
      if (!ts.isIdentifier(v) || !ts.isBinaryExpression(v.parent) || v.parent.right !== v) return false;
      const statement = v.parent.parent;
      if (!ts.isExpressionStatement(statement)) return false;
      const branch = ts.isBlock(statement.parent) ? statement.parent : statement;
      if (!ts.isIfStatement(branch.parent) || branch.parent.thenStatement !== branch) return false;
      const test = branch.parent.expression;
      if (
        !ts.isBinaryExpression(test) ||
        test.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        !ts.isIdentifier(test.left) ||
        !ts.isIdentifier(test.right) ||
        test.right.text !== 'undefined' ||
        !isGlobal(test.right)
      )
        return false;
      const binding = bindingOf(v);
      if (!binding || !ts.isParameter(binding.parent) || bindingOf(test.left) !== binding || !keepsTest(v))
        return false;
      const type = commentType(binding.parent);
      return (
        !!type &&
        unionMembers(type).every((t) => t === 'undefined' || this.numeric(t)) &&
        this.origins(v).every(({ types }) => types?.every((t) => t === 'undefined' || this.numeric(t)))
      );
    };
    const value = [...own, ...held].find((v) =>
      node
        ? this.origins(v).some(wrong) && !results(v).every(isTested)
        : notNumber(v) || (this.origins(v).some(wrong) && !guarded(v)),
    );
    if (value && node && canMiss(value))
      throw new Error(
        `Field ${key} is declared as ${node.getText()} but holds ${value.getText()}, which can be null or undefined there. ` +
          'Copy it to a constant, test the constant and store that',
      );
    if (value)
      throw new Error(
        node
          ? `Field ${key} is declared as ${node.getText()} but holds ${value.getText()}, which has another type. Declare one type`
          : `Field ${key} holds ${value.getText()}, which is not a number. Declare its type`,
      );
  }

  // A layout contract states the container of a field. The class must not say
  // that the field holds another one: a store into it could round the value.
  checkContainer(type: ClassRef | undefined, key: string, expected: 'Array' | ViewName, guarded = false) {
    if (!type || type.record || type.element) return;
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const declared = containerType(this.fieldTypeNode(type, key));
    const values = [...this.chain(cls)].flatMap((c) => storedValues(c, key)).flatMap(results);
    const containers = values.map(containerOf);
    // Only narrow a field with actual stores of both containers. A conflicting declaration or
    // a sole Array store remains a mistake, even with a float64View precondition.
    const mixed =
      guarded &&
      !declared &&
      expected === 'Float64Array' &&
      containers.includes('Float64Array') &&
      containers.includes('Array');
    for (const found of [declared, ...containers])
      if (found && found !== expected && !(mixed && found === 'Array'))
        throw new Error('Field ' + key + ' holds ' + found + ', but the contract needs ' + expected);
    // The declared type of a field is compared with every store where the field is found.
    const problem =
      !declared &&
      this.consult(
        () =>
          this.findDisagreement(cls, key, undefined, mixed ? [expected, 'Array'] : [expected]) ?? this.misfit(cls, key),
      );
    if (problem) throw new Error(problem);
    return mixed;
  }

  /** Refuse a field for a built-in type if it can hold an object of a class that extends it, or another object. */
  checkBuiltinField(type: ClassRef, key: string, name: string) {
    const cls = this.classDeclaration(type)!;
    const values = [...this.chain(cls)].flatMap((c) => storedValues(c, key)).flatMap(results);
    const other = values.map(containerOf).find((found) => found && found !== name);
    if (other) throw new Error(`Field ${key} holds ${other}, but its type is ${name}`);
    if (this.checked?.otherMap) {
      const found = this.checked.otherMap(name);
      if (found) throw new Error(`${found}, so its methods can run instead of those of ${name} in the field ${key}`);
      return;
    }
    const named = new RegExp(`\\b${name}\\b`);
    // `const Base = Map; class Layers extends Base {}`, also with `const { Map: Base } = globalThis`
    const extendsIt = (node: ts.Node): ts.Node | undefined => {
      if (ts.isClassLike(node))
        for (const { token, types } of node.heritageClauses ?? []) {
          const base = token === ts.SyntaxKind.ExtendsKeyword ? types[0]!.expression : undefined;
          const gives = (n: ts.Node) =>
            ts.isVariableDeclaration(n) &&
            !!n.name
              .getText()
              .match(/[\w$]+/g)
              ?.includes(base!.getText()) &&
            named.test(n.getText());
          if (base && (named.test(base.getText()) || contains(node.getSourceFile(), gives))) {
            // A direct leaf with the default constructor keeps all the Map operations.
            // Check the chain too, to rule out a hidden base and computed member names.
            if (
              name === 'Map' &&
              ts.isIdentifier(base) &&
              base.text === name &&
              ts.isClassDeclaration(node) &&
              ts.isSourceFile(node.parent) &&
              node.name &&
              !node.members.some(ts.isConstructorDeclaration) &&
              this.known(() => [...this.chain(node)].length === 1 && !this.derived(node, () => true))
            )
              continue;
            return node;
          }
        }
      return ts.forEachChild(node, extendsIt);
    };
    const extended = this.consult(() => {
      for (const file of this.program()) {
        const found = extendsIt(file);
        if (found) return found;
      }
    });
    if (extended)
      throw new Error(
        `A class in ${this.place(extended)} extends ${name}, so its methods can run instead of those of ${name} in the field ${key}`,
      );
  }

  // Both names denote the same declaration, or the same undeclared host type.
  // The checked file is read again if another module leads back to it.
  sameType(a: ClassRef, b: ClassRef) {
    if (a.record || b.record) return false;
    const [x, y] = [this.classDeclaration(a), this.classDeclaration(b)];
    if (!x || !y) return x === y && a.name === b.name;
    return (
      x === y ||
      (x.name?.text === y.name?.text && resolve(x.getSourceFile().fileName) === resolve(y.getSourceFile().fileName))
    );
  }

  /** Why a field can have no value in a new object, although its type does not say so. */
  unset(type: ClassRef, key: string) {
    const cls = this.classDeclaration(type);
    if (cls && omittedFields(cls).has(key))
      return `The field ${key} can be undefined because its constructor argument was omitted`;
    const problem = cls && this.checked?.unsetField?.(cls.getSourceFile().fileName, cls.name!.text, key);
    // A base class that cannot be told is the cause of the problem, and its message is more exact.
    if (problem) Array.from(this.chain(cls));
    return problem;
  }

  // A field holds null or undefined only if its declaration says so.
  nullable(type: ClassRef, key: string) {
    return nullableDomain(this.fieldTypeNode(type, key));
  }

  // Where a class creates one of its own fields: a property declaration or a
  // top-level constructor assignment. `value` is the initial value, if any.
  private fieldDeclaration(cls: ts.ClassDeclaration, key: string): { value?: ts.Expression } | undefined {
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && ts.isIdentifier(m.name) && m.name.text === key)
        return { value: m.initializer };
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const s of m.body?.statements ?? [])
        if (
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          isOwnField(s.expression.left, key)
        )
          return { value: s.expression.right };
    }
  }

  // Whether reading `key` from an instance of a known class yields plain data.
  // A base class could supply an accessor, and so could any other member of
  // that name, so both are refused. Instances are assumed not to be redefined.
  dataField(type: ClassRef, key: string) {
    const cls = this.classDeclaration(type);
    return (
      !!cls &&
      !cls.heritageClauses &&
      key !== '__proto__' &&
      cls.members.every(
        (m) =>
          !m.name ||
          (!ts.isComputedPropertyName(m.name) &&
            (m.name.text !== key || (ts.isPropertyDeclaration(m) && !isStaticMember(m)))),
      ) &&
      !!this.fieldDeclaration(cls, key) &&
      !this.accessor(type, key)
    );
  }

  // A field holds an ordinary array if its declared type says so. Without a
  // declared type, a declaration that creates an array literal says the same.
  arrayField(type: ClassRef, key: string) {
    const declared = this.fieldTypeNode(type, key);
    const ref = namedType(declared);
    if (declared) return arrayNode(declared) || (!!ref && globalName(ref) === 'Array');
    const cls = this.classDeclaration(type);
    const value = cls && this.fieldDeclaration(cls, key)?.value;
    return !!value && ts.isArrayLiteralExpression(value);
  }

  // The declared type of a field. It must cover every other type that the
  // checked code gives the field, since the field may hold any of them.
  fieldTypeNode(type: ClassRef, key: string): ts.TypeNode | undefined {
    if (type.record) return type.record.get(key);
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const declared = this.initialTypeNode(type, key);
    const problem = this.disagreement(cls, key, declared);
    if (problem) throw new Error(problem);
    return declared;
  }

  /** The member with a contract that is lowered now. */
  checking: ts.ClassElement | undefined;

  private disagreement(cls: ts.ClassDeclaration, key: string, declared: ts.TypeNode | undefined) {
    const id = [cls.getSourceFile().fileName, cls.pos, key, this.checking?.pos].join(' ');
    if (this.problems.has(id)) return this.problems.get(id);
    const problem = this.consult(
      () => this.findDisagreement(cls, key, declared) ?? (declared && this.misfit(cls, key, undefined, declared)),
    );
    if (!this.resolving.size) this.problems.set(id, problem);
    return problem;
  }

  /** A direct store in the else arm of an unshadowed Array.isArray test.
   * Only the first statement is eligible, before any user code could change the value. */
  private nonArrayStore(value: ts.Expression, cls: ts.ClassDeclaration) {
    const store = value.parent;
    if (
      !ts.isIdentifier(value) ||
      !ts.isBinaryExpression(store) ||
      store.right !== value ||
      store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(store.left) ||
      store.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !ts.isExpressionStatement(store.parent)
    )
      return false;
    const line = store.parent;
    const arm = ts.isBlock(line.parent) && line.parent.statements[0] === line ? line.parent : line;
    const test = arm.parent;
    if (!ts.isIfStatement(test) || test.elseStatement !== arm || !ts.isCallExpression(test.expression)) return false;
    const { expression: call, arguments: args } = test.expression;
    if (
      !ts.isPropertyAccessExpression(call) ||
      call.name.text !== 'isArray' ||
      !ts.isIdentifier(call.expression) ||
      call.expression.text !== 'Array' ||
      !isGlobal(call.expression) ||
      args.length !== 1 ||
      !ts.isIdentifier(args[0]!)
    )
      return false;
    const name = bindingOf(value);
    if (
      !name ||
      !ts.isParameter(name.parent) ||
      bindingOf(args[0]!) !== name ||
      !ts.isMethodDeclaration(name.parent.parent) ||
      name.parent.parent.body !== test.parent ||
      reassigned(name)
    )
      return false;
    // A plain write of a numeric literal into a dictionary field cannot
    // install a replacement predicate. Even if another receiver supplies
    // Array itself, calling the number would throw before reaching the store.
    const numericEntry = (target: ts.Expression) => {
      if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
      const entry = target.parent;
      const write = entry.parent;
      return (
        ts.isElementAccessExpression(entry) &&
        entry.expression === target &&
        ts.isBinaryExpression(write) &&
        write.left === entry &&
        write.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isNumericLiteral(write.right)
      );
    };
    for (const file of this.filesOf(cls)) {
      const writes = moduleWrites(file);
      if (
        writes.properties.has('isArray') ||
        writes.computed.some((target) => !numericEntry(target)) ||
        writes.bindings.has('Array') ||
        writes.globals.has('Array')
      )
        return false;
    }
    return true;
  }

  /** A fresh empty object fits an explicitly declared dictionary. The model tracks only its identity. */
  dictionary(type: ClassRef) {
    const field = type.field;
    if (!type.generic || globalName(type) !== 'Object' || !field?.owner) return false;
    const node = this.fieldTypeNode(field.owner, field.key);
    return (
      !!node &&
      ts.isTypeReferenceNode(node) &&
      node.typeArguments?.length === 2 &&
      node.typeArguments[0]!.kind === ts.SyntaxKind.StringKeyword
    );
  }

  // `members` are the types that the field may hold, if a contract or an array literal says it instead of a comment.
  private findDisagreement(
    cls: ts.ClassDeclaration,
    key: string,
    declared: ts.TypeNode | undefined,
    members = declared && unionMembers(declared),
  ) {
    for (const place of this.places(cls, key)) {
      const { node, object } = place;
      const held = this.mayHold(object, cls);
      // A contract can state the container of a field whose type the analysis does not know, such as TypedArray.
      const type = held === false || (members && !declared) ? undefined : placeType(node);
      const at = held === 'unknown' ? this.resolveReceiver(node, object as ts.Expression) : '';
      if (type) {
        if (declared && !this.covers(declared, type))
          return (
            `Field ${key} is declared as ${declared.getText()} and also as ${type.getText()}. ` +
            (at || 'Declare one type')
          );
        // A plain number is what a field without a type holds.
        if (!declared && type.kind !== ts.SyntaxKind.NumberKeyword)
          return (
            `Field ${key} is declared as ${type.getText()} outside the top level of the constructor of its class. ` +
            (at || 'Declare the type there or on a class field')
          );
      }
      // A value stored through an unknown receiver is assumed to fit, since `data.color = this.color.getHex()` commonly
      // fills a plain object.
      if (!members || held !== true) continue;
      const value = placeValue(place);
      const clash =
        value &&
        this.origins(value).find((origin) => {
          if (!this.clashes(members, origin)) return false;
          if (!origin.types || !this.nonArrayStore(value, cls)) return true;
          const remaining = origin.types.filter((member) => this.kindOf(member) !== 'Array');
          return !remaining.length || this.clashes(members, { types: remaining });
        });
      if (clash || (value && !hasContract(node) && members.every((type) => excludes(type, value))))
        return (
          `Field ${key} is ${declared ? 'declared as ' + declared.getText() : 'an array'} but holds ${value.getText()}, which ` +
          (!clash || clash.types || !this.namesClass(members)
            ? 'has another type. Declare one type'
            : 'is not an instance of that class. Store one made with new. If plain objects are meant, declare an interface')
        );
    }
  }

  // A type error of TypeScript in code that stores a value in the field, or in a variable that such code uses.
  private misfit(cls: ts.ClassDeclaration, key: string, member?: string, declared?: ts.TypeNode) {
    const scalar = !!declared && isScalarType(declared);
    const { checking } = this;
    const mayCall = (object: ts.Expression, owner: ts.ClassDeclaration) => this.mayHold(object, owner) !== false;
    for (const file of this.filesOf(cls)) {
      const misfits = this.checked?.read(file).misfits() ?? [];
      if (!misfits.length) continue;
      for (const { key: name, node, object } of fieldChanges(file)) {
        if (name !== (member ?? key)) continue;
        // A store to this.p.x or to q.x after const q = this.p affects the member x of p.
        const field = member && !ts.isClassLike(object) ? heldField(object) : undefined;
        if (member && field?.key !== key) continue;
        const insertion = directCollectionCall(node);
        if (
          insertion &&
          userCollectionMethod(
            this.origins(insertion.receiver).map((o) => o.cls),
            insertion.name,
          )
        )
          continue;
        const first = misfitOf(node, misfits, { key: member ? undefined : key, scalar, checking, mayCall });
        if (!first || this.mayHold(field?.object ?? object, cls) !== true) continue;
        if (
          !member &&
          !first.invalidated &&
          insertion?.name === 'add' &&
          setObservation(cls, checking, key, () => {
            const base = this.base(cls);
            return base && this.classDeclaration(base);
          })
        )
          continue;
        if (
          !member &&
          first.missing &&
          clearedEntry(cls, checking, key, node) &&
          ![...this.chain(cls)].some((base) => classInvariants(base).length)
        )
          continue;
        if (!member && first.passed) {
          const read = fieldRead(cls, checking, key);
          if (read === 'cleared') continue;
          if (read === 'null' && normalizesNull(node, declared)) continue;
        }
        const path = member ? key + '.' + member : key;
        const call = first.passed ? ` from a call in line ${this.lineOf(file, first.start)}` : '';
        return `Field ${path} is given a value of another type in ${this.place(node)}${call}: ${first.message}`;
      }
    }
    return this.checked?.wrongStore?.(cls, key, false, checking);
  }

  private filesOf(cls: ts.ClassDeclaration) {
    return new Set([...this.lineage(cls).map((c) => c.getSourceFile()), ...this.others()]);
  }

  private places(cls: ts.ClassDeclaration, key: string) {
    return [...this.filesOf(cls)].flatMap((file) => placesOf(file).get(key) ?? []);
  }

  // The line of a node, for a message about the checked file.
  private lineOf(file: ts.SourceFile, offset: number) {
    return this.checked?.line(file, offset) ?? file.getLineAndCharacterOfPosition(offset).line + 1;
  }

  private place(node: ts.Node) {
    const file = node.getSourceFile();
    return `line ${this.lineOf(file, node.getStart())}` + (this.roots.includes(file) ? '' : ` of ${shortName(file)}`);
  }

  // How to settle that the class of a receiver is unknown.
  private resolveReceiver(node: ts.Node, object: ts.Expression) {
    const name = object.getText();
    return (
      `The assignment to ${node.getText()} in ${this.place(node)} may reach this field, because the class of ${name} is unknown. ` +
      (name === 'this' ? 'Use an arrow function here' : `Declare the type of ${name} with a class that can be found`)
    );
  }

  // Whether an object may be an instance of `cls` or share its fields. A class
  // stands for its instances.
  private mayHold(object: TypedPlace['object'], cls: ts.ClassDeclaration): boolean | 'unknown' {
    if (ts.isClassLike(object)) return this.related(object, cls);
    const classes = this.consult(() => this.classesOf(object), 'receiver');
    return classes ? classes.some((c) => this.related(c, cls)) : 'unknown';
  }

  /** The same, also if the code gives the object the type of another class with the same shape. */
  private mayBe(object: TypedPlace['object'], cls: ts.ClassDeclaration, node?: ts.Node) {
    if (this.mayHold(object, cls) !== false) return true;
    const classes = ts.isClassLike(object) ? [object] : (this.classesOf(object) ?? []);
    // These run only for a new object of the other class.
    const creates = node && ts.findAncestor(node, (n) => ts.isConstructorDeclaration(n) || ts.isPropertyDeclaration(n));
    if (creates && classes.includes(creates.parent as ts.ClassLikeDeclaration)) return false;
    const seen = this.checked?.seenAs?.(classPlace(cls));
    return classes.some((c) => seen?.has(classPlace(c)));
  }

  private related(other: ts.ClassLikeDeclaration, cls: ts.ClassDeclaration) {
    return includesClass(this.lineage(cls), other) || this.mayDerive(other, cls);
  }

  // The classes of which an object may be an instance, without their derived
  // classes, or undefined if they are unknown.
  private classesOf(object: ts.Expression): ts.ClassLikeDeclaration[] | undefined {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const { types, cls, literal } of this.origins(object)) {
      const found = cls ? [cls] : types ? this.typeClasses(types) : literal && [];
      if (!found) return;
      all.push(...found);
    }
    return all;
  }

  private typeClasses(types: Member[]): ts.ClassLikeDeclaration[] | undefined {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const member of types) {
      const kind = this.kindOf(member);
      if (!kind) return;
      if (typeof kind !== 'string') all.push(kind);
    }
    return all;
  }

  // The class that a type names, or the kind of value it holds, if it is known.
  private kindOf(type: Member): ts.ClassDeclaration | string | undefined {
    if (typeof type === 'string') return type;
    // A type of TypeScript under a numeric name says nothing about the value, and is no error in a file that is not checked.
    const own = (s: ts.Statement) =>
      (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) && s.name.text === type.getText();
    if (!type.getSourceFile().statements.some(own) && jsdocNumericName(type)) return 'number';
    const kind = literalKinds.get(ts.isLiteralTypeNode(type) ? type.literal.kind : type.kind);
    if (kind) return kind;
    if (elementType(type)) return 'Array';
    const ref = namedType(type);
    return ref && this.kindOfName(ref);
  }

  /** The class that a name of a type denotes, or the name of a built-in object without `Readonly`. */
  kindOfName(ref: ClassRef): ts.ClassDeclaration | string | undefined {
    if (this.bound(ref) || typedef(ref)) return;
    let cls: ts.ClassDeclaration | undefined;
    try {
      cls = this.classDeclaration(ref);
    } catch {
      // It is a class that cannot be read, also under the name of a built-in object.
      return;
    }
    // Any object of its shape may stand for an interface.
    if (cls) return ts.getJSDocTags(cls).some((t) => t.tagName.text === 'structural') ? undefined : cls;
    const name = globalName(ref);
    return name && builtin(name);
  }

  // The class or function that a name denotes, or undefined if its module
  // cannot be read or may replace it.
  private known<T>(find: () => T): T | undefined {
    try {
      return find();
    } catch {
      return;
    }
  }

  private namesClass(types: Member[]) {
    return types.some((type) => typeof this.kindOf(type) === 'object');
  }

  /** Whether a type names a class or a built-in object, such as an array. */
  private namesObject(types: Member[]) {
    return types.some((type) => {
      const kind = this.kindOf(type);
      return !!kind && !(typeof kind === 'string' && primitive.has(kind));
    });
  }

  // Whether the declared type or the class of a value is certainly outside the
  // declared type of its field. A literal is no instance of a class, even if it
  // has the same members. Projections judge null and undefined in a field for an
  // object where they read the field.
  private clashes(declared: Member[], { types, cls, literal }: Origin): boolean {
    const kinds = declared.map((m) => this.kindOf(m));
    if (!kinds.every(Boolean)) return false;
    const outside = (kind: ts.ClassLikeDeclaration | string | undefined) =>
      !!kind &&
      !kinds.some((k) =>
        typeof k === 'string' || typeof kind === 'string' ? k === kind : this.related(kind, k as ts.ClassDeclaration),
      );
    if (cls) return outside(cls);
    if (literal) return !(isAbsent(literal) && this.namesObject(declared)) && outside(literalKind(literal) ?? 'object');
    const element = (type: Member) => (typeof type === 'string' ? undefined : elementType(type));
    const elements = declared.map(element).filter((type) => !!type);
    return !!types?.some((type) => {
      const own = element(type);
      const items = own && { types: unionMembers(own) };
      return (
        (typeof type !== 'string' && outside(this.kindOf(type))) ||
        (!!items && elements.length > 0 && elements.every((e) => this.clashes(unionMembers(e), items)))
      );
    });
  }

  // Whether a type names a number. With `some`, whether a value of the type may be a number, null or undefined.
  private numeric(type: Member, members?: 'every' | 'some', seen?: readonly ts.Node[]): boolean {
    const some = members === 'some';
    const kind = this.kindOf(type);
    if (kind) return kind === 'number' || (some && (kind === 'null' || kind === 'undefined'));
    if (typeof type === 'string') return false;
    if (some && ts.isIntersectionTypeNode(type)) return type.types.some((t) => this.numeric(t, members, seen));
    if (!ts.isTypeReferenceNode(type)) return some && !objectTypes.has(type.kind);
    if (type.typeArguments && !some) return false;
    const ref = namedType(type);
    if (typeParameter(type)) return some;
    return ref ? this.numericName(ref, members, seen) : some;
  }

  // Whether a value of a named type may be a number, null or undefined.
  mayBeNumber(ref: ClassRef) {
    if (ref.record || ref.element) return false;
    const kind = this.kindOfName(ref);
    return kind ? kind === 'number' : !ref.generic && this.numericName(ref, 'some');
  }

  private numericName(ref: ClassRef, members: 'every' | 'some' = 'every', seen: readonly ts.Node[] = []): boolean {
    if (['Object', 'Function'].includes(globalName(ref) ?? '') || this.classDeclaration(ref)) return false;
    const alias = typedef(ref);
    if (
      !alias ||
      (ts.isJSDocTypedefTag(alias) && alias.typeExpression && !ts.isJSDocTypeLiteral(alias.typeExpression))
    ) {
      const target = alias && (alias as ts.JSDocTypedefTag).typeExpression;
      const inner = target && !ts.isJSDocTypeLiteral(target) ? target.type : undefined;
      if (!inner || /\bimport\s*\(/.test(inner.getText()))
        return members === 'some' || this.shownNumber(ref, inner, seen);
      if (seen.includes(inner)) return members === 'some';
      return unionMembers(inner)[members]((m) => this.numeric(m, members, [...seen, inner]));
    }
    // A `@typedef` without a type can be anything.
    return members === 'some' && ts.isJSDocTypedefTag(alias) && !alias.typeExpression;
  }

  // Whether a name that is no class and no type of its file is a numeric constant or a numeric type. A module that the
  // file imports can show that, also if it is another name that the file imports from there.
  private shownNumber({ file, name }: ClassRef, type: ts.TypeNode | undefined, seen: readonly ts.Node[]): boolean {
    const shows = (from: ts.SourceFile, module: ts.Expression | undefined, name: string, paths: string[]): boolean => {
      const path =
        module && ts.isStringLiteral(module) && importedScript(from.fileName, module.text, this.checked?.stripped);
      if (!path) return false;
      const target = paths.includes(path) ? undefined : this.known(() => this.load(path));
      if (!target) return false;
      const ref = { file: target, name };
      if (typedef(ref)) return this.numericName(ref, 'every', seen);
      if (this.known(() => this.exportedNumber(path, name, new Set([resolve(from.fileName)])))) return true;
      return target.statements.some(
        (s) => ts.isExportDeclaration(s) && !s.exportClause && shows(target, s.moduleSpecifier, name, [...paths, path]),
      );
    };
    return this.consult(() => {
      if (type) {
        const { argument, qualifier } = ts.isImportTypeNode(type) ? type : {};
        const module = argument && ts.isLiteralTypeNode(argument) ? (argument.literal as ts.Expression) : undefined;
        return !!qualifier && shows(file, module, qualifier.getText(), []);
      }
      if (file.statements.some((s) => ts.isModuleDeclaration(s) && s.name.text === name && isEnumValue(s))) return true;
      const imports = [...file.statements.filter(ts.isImportDeclaration), ...importTags(file)].map((node) => {
        const bindings = node.importClause?.namedBindings;
        const names = bindings && ts.isNamedImports(bindings) ? [...bindings.elements] : [];
        return { module: node.moduleSpecifier, item: names.find((item) => item.name.text === name) };
      });
      const own = imports.find(({ item }) => item);
      if (own) return shows(file, own.module, (own.item!.propertyName ?? own.item!.name).text, []);
      if (this.known(() => this.moduleNumber(file, name, new Set([resolve(file.fileName)]), new Set()))) return true;
      return (
        !this.imported({ file, name }) &&
        !this.bound({ file, name }) &&
        imports.some(({ module }) => shows(file, module, name, []))
      );
    });
  }

  // Where the values that an expression may produce come from. `seen` stops at
  // a value that depends on itself.
  private origins(node: ts.Expression, givenSeen: ReadonlySet<ts.Node> = new Set()): Origin[] {
    let seen = givenSeen;
    const cast = castType(node);
    if (cast && !anyType(cast)) return [typed(cast)];
    if (seen.has(node)) return [{}];
    seen = new Set([...seen, node]);
    if (ts.isParenthesizedExpression(node)) return this.origins(node.expression, seen);
    const [first, ...more] = arms(node) ?? [];
    if (first) {
      const sources = this.origins(first, seen);
      const operator = ts.isBinaryExpression(node) && more.length ? node.operatorToken.getText() : '';
      return [...(operator ? this.passed(sources, operator) : sources), ...more.flatMap((n) => this.origins(n, seen))];
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = instanceClass(node);
      const member = cls && ts.findAncestor(node, ts.isClassElement);
      if (!member) return [{}];
      // In a static member, `this` is the class itself.
      return isStaticMember(member) || ts.isClassStaticBlockDeclaration(member) ? [{ literal: node }] : [{ cls }];
    }
    if (ts.isIdentifier(node)) return this.nameOrigins(node, seen);
    if (ts.isNewExpression(node)) return [this.created(node)];
    if (ts.isCallExpression(node)) return this.callOrigins(node, seen);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return this.fieldOrigins(node, seen);
    return [notNumber(node) || ts.isNumericLiteral(node) ? { literal: node } : {}];
  }

  // The values of the left side that a logical operator lets through.
  private passed(sources: Origin[], operator: string): Origin[] {
    const passes = (kind: ts.ClassLikeDeclaration | string | undefined) =>
      operator === '&&'
        ? !kind || (typeof kind === 'string' && primitive.has(kind))
        : kind !== 'null' && kind !== 'undefined';
    return sources.flatMap((source) => {
      if (source.cls) return operator === '&&' ? [] : source;
      if (source.literal) return passes(literalKind(source.literal)) ? source : [];
      const types = source.types?.filter((type) => passes(this.kindOf(type)));
      return types && !types.length ? [] : { ...source, types };
    });
  }

  // Values that a name or a field held at some time, in no known order. Only a
  // declared type or a class tells what it may still hold.
  private earlier(values: ts.Expression[], seen: ReadonlySet<ts.Node>) {
    return this.unordered(values.flatMap((value) => this.origins(value, seen)));
  }

  private unordered(sources: Origin[]) {
    return sources
      .filter(({ literal }) => !literal || !isAbsent(literal))
      .map((source) => (source.literal && !ts.isNewExpression(source.literal) ? {} : source));
  }

  private nameOrigins(node: ts.Identifier, seen: ReadonlySet<ts.Node>): Origin[] {
    const names = this.symbols.bindings(node);
    if (!names.length) return [isAbsent(node) ? { literal: node } : {}];
    const sources = names.flatMap((name) => this.declarationOrigins(name, node, seen));
    // A `var` that is declared again holds the value of either declaration.
    return names.length > 1 ? [{}, ...this.unordered(sources)] : sources;
  }

  private declarationOrigins(name: ts.Identifier, node: ts.Identifier, seen: ReadonlySet<ts.Node>): Origin[] {
    const { parent } = name;
    if (ts.isClassLike(parent) && !foreignWrites(name.getSourceFile()).bindings.has(name.text))
      return [{ literal: node }];
    if (!(ts.isParameter(parent) || ts.isVariableDeclaration(parent)) || parent.name !== name) return [{}];
    const type = commentType(parent) ?? parent.type;
    if (type) {
      // A default takes the place of undefined.
      const past = returnedBefore(node)?.name?.text;
      const types = unionMembers(type).filter(
        (member) =>
          (member !== 'undefined' || !parent.initializer) &&
          !(past && typeof member !== 'string' && ts.isTypeReferenceNode(member) && member.getText() === past),
      );
      return [ts.isVariableDeclaration(parent) ? typed(type) : { types }];
    }
    rejectLostValueType(name);
    const initial = parent.initializer ? [parent.initializer] : [];
    const later = reassigned(name);
    if (later) return [{}, ...this.earlier([...initial, ...later], seen)];
    const sources = initial.flatMap((value) => this.origins(value, seen));
    // An argument may take the place of a default.
    return ts.isParameter(parent) || !initial.length ? [{}, ...sources] : sources;
  }

  private created(node: ts.NewExpression): Origin {
    const expression = unwrapped(node.expression);
    let cls: ts.ClassLikeDeclaration | undefined;
    if (ts.isClassExpression(expression)) cls = expression;
    else if (ts.isIdentifier(expression)) {
      const { text } = expression;
      if (renames(expression)) return {};
      const binding = this.symbols.binding(expression);
      if (!binding) return builtin(text) ? { literal: node } : {};
      const file = node.getSourceFile();
      const { parent } = binding;
      const value = ts.isVariableDeclaration(parent) && parent.initializer ? unwrapped(parent.initializer) : parent;
      if (ts.isClassLike(value) && !foreignWrites(file).bindings.has(text)) cls = value;
      else if (ts.findAncestor(binding, (n) => ts.isFunctionLike(n) || ts.isBlock(n))) return {};
      else cls = this.known(() => this.declaration({ file, name: text }, ts.isClassDeclaration));
    }
    const itself = (c: ts.ClassLikeDeclaration) => {
      const constructor = c.members.find(ts.isConstructorDeclaration);
      return !constructor?.body || returnsInstance(c as ts.ClassDeclaration, constructor);
    };
    return cls && this.lineage(cls).every(itself) ? { cls } : {};
  }

  // The declared result of a function of the module or of a method.
  private callOrigins(node: ts.CallExpression, seen: ReadonlySet<ts.Node>): Origin[] {
    const callee = unwrapped(node.expression);
    let found: (ts.SignatureDeclaration | undefined)[] | undefined;
    if (ts.isIdentifier(callee)) {
      const name = this.symbols.binding(callee);
      const parent = name?.parent;
      if (parent && ts.isFunctionDeclaration(parent)) found = [parent];
      else if (
        parent &&
        ts.isVariableDeclaration(parent) &&
        parent.initializer &&
        ts.isFunctionLike(parent.initializer)
      )
        found = [parent.initializer];
      else if (parent && (ts.isImportSpecifier(parent) || ts.isImportClause(parent))) {
        const fn = this.known(() =>
          this.declaration({ file: node.getSourceFile(), name: callee.text }, ts.isFunctionDeclaration),
        );
        found = fn && [fn];
      }
    } else if (ts.isPropertyAccessExpression(callee)) found = this.members(callee.expression, callee.name.text, seen);
    if (!found?.length) return [{}];
    return found.map((fn) => (fn ? this.resultOrigin(fn) : {}));
  }

  private resultOrigin(fn: ts.SignatureDeclaration): Origin {
    const type = resultAnnotation(fn);
    return type ? typed(type) : {};
  }

  // The methods or getters of a name that an object may have.
  private members(object: ts.Expression, key: string, seen: ReadonlySet<ts.Node>) {
    const owners = this.owners(object, seen);
    return owners?.flatMap((owner) => {
      for (const cls of this.lineage(owner)) {
        const signatures = this.symbols.signatures(cls, key);
        if (signatures) return signatures;
      }
      return [];
    });
  }

  private owners(object: ts.Expression, seen: ReadonlySet<ts.Node>) {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const { types, cls } of this.origins(object, seen)) {
      const found = cls ? [cls] : types && this.typeClasses(types);
      if (!found) return;
      all.push(...found);
    }
    return all;
  }

  // The fields whose types are being found, and what is known without them.
  private resolving = new Set<string>();
  private fields = new Map<string, Origin[]>();
  private problems = new Map<string, string | undefined>();
  private fieldOrigins(
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    seen: ReadonlySet<ts.Node>,
  ): Origin[] {
    const key = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
    if (key === undefined)
      return this.origins(node.expression, seen).flatMap(({ types }) =>
        (types ?? ['null' as const]).map((type) => {
          const element = typeof type === 'string' ? undefined : elementType(type);
          return element ? typed(element) : {};
        }),
      );
    const owners = this.owners(node.expression, seen);
    if (!owners?.length) return [{}];
    const getters = this.members(node.expression, key, seen)!.filter((m) => !!m && ts.isGetAccessorDeclaration(m));
    if (getters.length) return getters.map((getter) => this.resultOrigin(getter));
    return owners.flatMap((owner) => this.declaredOrigins(owner, key));
  }

  private declaredOrigins(owner: ts.ClassLikeDeclaration, key: string): Origin[] {
    if (!ts.isClassDeclaration(owner) || !owner.name || owner.parent !== owner.getSourceFile()) return [{}];
    const ref = { file: owner.getSourceFile(), name: owner.name.text };
    const id = ref.file.fileName + ' ' + ref.name + ' ' + key;
    const cached = this.fields.get(id);
    if (cached) return cached;
    // A field that is needed to find itself is unknown.
    // ponytail: so is one behind more than two others, which bounds the search. Declare its type to go further.
    if (this.resolving.has(id) || this.resolving.size > 2) return [{}];
    this.resolving.add(id);
    try {
      const found = this.findOrigins(owner, ref, key);
      if (this.resolving.size === 1) this.fields.set(id, found);
      return found;
    } finally {
      this.resolving.delete(id);
    }
  }

  private findOrigins(owner: ts.ClassDeclaration, ref: ClassRef, key: string): Origin[] {
    const type = this.initialTypeNode(ref, key);
    if (type) return [this.disagreement(owner, key, type) ? {} : typed(type)];
    const places = this.places(owner, key).filter(({ object }) => this.mayHold(object, owner) !== false);
    const values = places.filter(({ node }) => !ts.isPropertyDeclaration(node) || node.initializer).map(placeValue);
    const known = values.filter((value) => !!value);
    const unseen = !known.length || known.length < values.length || this.stored(ref, key).includes('unseen');
    return [...(unseen ? [{}] : []), ...this.earlier(known, new Set())];
  }

  private mayDerive(from: ts.ClassLikeDeclaration, cls: ts.ClassDeclaration) {
    const classes = this.lineage(from);
    if (includesClass(classes, cls)) return true;
    const last = classes.at(-1)!;
    const base = last.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    // A parameter or a local alias may denote this class. A global or a class of a package does not.
    let root = base;
    const keys: string[] = [];
    for (; root && ts.isPropertyAccessExpression(root); root = root.expression) keys.push(root.name.text);
    // The generated form of a TypeScript file does not say what the names of the omitted code mean.
    const file = this.checked?.generated?.get(resolve(last.getSourceFile().fileName))?.source ?? last.getSourceFile();
    if (!root) return false;
    if (ts.isIdentifier(root) && foreignName(file, root.text)) {
      const bindings = namesOf(file).get(root.text)!.filter(bindingName);
      const imported = bindings.length > 0;
      // A project check follows such an import.
      for (const name of this.checked?.mayDerive ? [] : bindings) {
        const from = ts.findAncestor(name, ts.isImportDeclaration)!.moduleSpecifier as ts.StringLiteral;
        const problem = packageProblem(from.text, file.fileName);
        if (problem)
          throw new Error(
            `${last.name?.text ?? 'A class'} in ${basename(file.fileName)} may be a subclass of ${cls.name?.text}. ${problem}`,
          );
      }
      let global = base!;
      while (ts.isPropertyAccessExpression(global) && !globalObject(global.expression)) global = global.expression;
      const name = ts.isPropertyAccessExpression(global) ? global.name.text : root.text;
      const known = imported || intrinsics.has(name) || browserInterfaces(name).length;
      // Code can add a class to the global object, and to an object of a package, or replace one there.
      const names = imported ? keys : [name, ...keys];
      if (
        known &&
        !this.program()
          .map(namedWrites)
          .some((w) => w.bindings.has(name) || names.some((key) => w.properties.has(key)))
      )
        return false;
    }
    return this.checked?.mayDerive?.(last, cls) ?? true;
  }

  // A class and those of its base classes that can be found, most derived first.
  private lineage(cls: ts.ClassLikeDeclaration) {
    const classes: ts.ClassLikeDeclaration[] = [cls];
    for (;;) {
      const base = this.base(classes.at(-1)!);
      const next = base && this.known(() => this.classDeclaration(base));
      if (!next || includesClass(classes, next)) return classes;
      classes.push(next);
    }
  }

  // Whether every value of `type` is also a value of `declared`.
  private covers(declared: ts.TypeNode, type: ts.TypeNode): boolean {
    const same = (a: Member, b: Member): boolean => {
      if (typeof a === 'string' || typeof b === 'string') return a === b;
      // One spelling means one thing in a file, also if its module cannot be loaded.
      if (a.getSourceFile() === b.getSourceFile() && sameSpelling(a, b)) return true;
      const [x, y] = [elementType(a), elementType(b)];
      return x && y ? this.covers(x, y) && this.covers(y, x) : this.sameDeclaredType(a, b);
    };
    const members = unionMembers(declared);
    return unionMembers(type).every((t) => members.some((d) => same(d, t)));
  }

  // The type that a class field or the top level of a constructor declares. It
  // holds for every class derived from the one that declares it, also where a
  // derived class assigns the field without a type.
  private initialTypeNode(type: ClassRef, key: string): ts.TypeNode | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const own = this.ownTypeNode(cls, key);
    const base = this.base(cls);
    const inherited = base && (this.initialTypeNode(base, key) ?? this.baseArrayType(base, key));
    if (own && inherited && !(this.covers(own, inherited) && this.covers(inherited, own)))
      throw new Error(
        `Field ${key} is declared as ${own.getText()} in ${type.name} and as ${inherited.getText()} in a base class. ` +
          'Declare one type',
      );
    if (own || inherited) return own ?? inherited;
    const field = this.symbols.members(cls, key).find(ts.isPropertyDeclaration);
    if (
      field &&
      ts.isPropertyDeclaration(field) &&
      field.initializer &&
      booleanStore(field.initializer) &&
      this.stored(type, key).every(booleanStore)
    )
      return inferredBoolean;
  }

  /** A bare JSDoc declaration in the base gives a type but does not initialize the field. */
  private baseArrayType(base: ClassRef, key: string) {
    const cls = this.classDeclaration(base);
    if (!cls) return;
    const body = cls.members.find(ts.isConstructorDeclaration)?.body;
    for (const s of body?.statements ?? []) {
      if (
        !ts.isExpressionStatement(s) ||
        !ts.isPropertyAccessExpression(s.expression) ||
        s.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        s.expression.name.text !== key
      )
        continue;
      const type = placeType(s);
      if (type && containerType(type) === 'Array') return type;
    }
  }

  private sameDeclaredType(a: ts.TypeNode, b: ts.TypeNode) {
    const [x, y] = [namedType(a), namedType(b)];
    if (x && y && !x.element && !x.generic && !y.element && !y.generic) return this.sameType(x, y);
    return sameSpelling(a, b);
  }

  private ownTypeNode(cls: ts.ClassLikeDeclaration, key: string): ts.TypeNode | undefined {
    // Keep source order when a constructor assignment also carries an annotation.
    const fields = this.symbols.members(cls, key).filter(ts.isPropertyDeclaration);
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && fields.includes(m)) {
        const type = declaredType(m);
        if (type) return type;
      }
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const s of m.body?.statements ?? []) {
        if (
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          s.expression.expression.getText() === 'Object.defineProperties' &&
          !s.expression.questionDotToken &&
          s.expression.arguments.length === 2 &&
          s.expression.arguments[0]?.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const fields = s.expression.arguments[1]!;
          if (!ts.isObjectLiteralExpression(fields)) continue;
          const descriptors = fields.properties.filter((p) => p.name && ts.isIdentifier(p.name) && p.name.text === key);
          if (!descriptors.length) continue;
          const entry = descriptors[0]!;
          if (
            !ts.isPropertyAssignment(entry) ||
            !ts.isObjectLiteralExpression(entry.initializer) ||
            descriptors.length !== 1 ||
            fields.properties.some((p) => !p.name || !ts.isIdentifier(p.name)) ||
            !entry.initializer.properties.every(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ts.isIdentifier(p.name) &&
                ['value', 'configurable', 'enumerable', 'writable'].includes(p.name.text),
            ) ||
            entry.initializer.properties.filter((p) => p.name?.getText() === 'value').length !== 1
          )
            throw new Error('Expected an unambiguous data descriptor for ' + key);
          return declaredType(entry);
        }
        if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression) || !isOwnField(s.expression.left, key))
          continue;
        const type = constructorFieldType(m, s);
        if (type) return type;
      }
    }
  }
}

export const reservedNames = 'A member name with $, a reserved name or an escape outside a string is unsupported';

// Names that an isolated projection adds next to the functions of the file.
const generatedName = /post\$\$assert|\$constructor/;

/** Whether a node names a member, or the function or method itself. */
function outerName(node: ts.LiteralExpression | ts.MemberName, code: ts.Node): boolean {
  let outer: ts.Node = node;
  while (wrapper(outer.parent)) outer = outer.parent;
  const { parent } = outer;
  // In `this[$key]`, the name is a variable.
  if (ts.isComputedPropertyName(parent)) return !ts.isMemberName(node);
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === outer && !ts.isMemberName(node);
  if (ts.isBindingElement(parent))
    return parent.propertyName === node || (!parent.propertyName && ts.isObjectBindingPattern(parent.parent));
  return (
    (parent === code ||
      (ts.isVariableDeclaration(parent) && parent.parent.parent === code) ||
      ts.isPropertyAccessExpression(parent) ||
      ts.isClassElement(parent) ||
      ts.isObjectLiteralElement(parent)) &&
    (parent as ts.NamedDeclaration).name === node
  );
}

/**
 * Whether a name can collide with a generated one. A leading dollar on a method or a direct
 * receiver member is distinct from the separator in a method name and from an accessor prefix. The names of locals and
 * parameters are resolved by symbol. In the text of a string, a template or a regular expression both are harmless,
 * unless a string names a member.
 */
export function reserved(code: ts.Node): boolean {
  const start = code.getStart();
  const chars = code.getText().split('');
  let found = generatedName.test(code.getFullText());
  const visit = (node: ts.Node): void => {
    const key = (ts.isLiteralExpression(node) || ts.isMemberName(node)) && outerName(node, code);
    if (key && node.text.includes('$')) {
      const receiver =
        ts.isPropertyAccessExpression(node.parent) && node.parent.expression.kind === ts.SyntaxKind.ThisKeyword;
      if (
        !ts.isMethodDeclaration(code) ||
        !ts.isIdentifier(node) ||
        !/^\$\w+$/.test(node.text) ||
        !(receiver || code.name === node)
      )
        found = true;
    }
    if ((ts.isLiteralExpression(node) && !key) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isTemplateHead(node))
      chars.fill('', node.getStart() - start, node.end - start);
    ts.forEachChild(node, visit);
  };
  visit(code);
  // Ask the parser about trivia. A slash pair inside a string, regex or
  // block comment must never hide an escaped identifier later on the line.
  if (chars.includes('\\')) {
    const text = code.getSourceFile().text;
    const skip = (pos: number, end: number, kind: ts.CommentKind) => {
      if (kind === ts.SyntaxKind.SingleLineCommentTrivia)
        for (let i = pos - start; i < end - start; i++) if (chars[i] === '\\') chars[i] = '';
    };
    function comments(node: ts.Node) {
      if (ts.isJSDoc(node)) return;
      // Visit punctuation too, for example the opening brace in `{ // path`.
      if (!ts.isToken(node)) {
        for (const child of node.getChildren()) comments(child);
        return;
      }
      ts.forEachLeadingCommentRange(text, node.pos, skip);
      ts.forEachTrailingCommentRange(text, node.end, skip);
    }
    comments(code);
  }
  return found || chars.includes('\\');
}

// Whether a type is a parameter that a `@template` tag around it declares.
function typeParameter(type: Member) {
  const declares = (tag: ts.JSDocTag) =>
    ts.isJSDocTemplateTag(tag) && tag.typeParameters.some(({ name }) => name.text === (type as ts.TypeNode).getText());
  return typeof type !== 'string' && !!ts.findAncestor(type, (node) => ts.getJSDocTags(node).some(declares));
}

// Whether the solver checks the stores in the class member or function around a node.
function hasContract(node: ts.Node) {
  const member = ts.findAncestor(node, (n) => ts.isClassElement(n) || ts.isFunctionDeclaration(n));
  return !!member && hasContractTag(member);
}

// Whether a numeric literal is outside an integer type.
function excludes(type: Member, value: ts.Expression) {
  const domain = typeof type === 'string' ? undefined : integerDomain(jsdocNumericName(type));
  const negative = ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken;
  const literal = negative ? value.operand : value;
  if (!ts.isNumericLiteral(literal)) return false;
  const number = Number(literal.text) * (negative ? -1 : 1);
  return !!domain && !integerInRange(number, domain.min, domain.max);
}

const isScalarType = (type: ts.TypeNode) =>
  [ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword].includes(type.kind) ||
  !!jsdocNumericName(type);

/** A direct constructor assignment of `value || null` cannot store undefined.
 * For a strict null test, every other value belongs to the same alternative.
 * Early reads and missing assignments remain separate checks. */
function normalizesNull(node: ts.Node, declared: ts.TypeNode | undefined): boolean {
  if (
    !declared ||
    !ts.isUnionTypeNode(declared) ||
    declared.types.length !== 2 ||
    !declared.types.some(ts.isTypeReferenceNode) ||
    !nullableDomain(declared)?.null
  )
    return false;
  if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
  const assignment = node.parent;
  if (
    !ts.isBinaryExpression(assignment) ||
    assignment.left !== node ||
    assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isExpressionStatement(assignment.parent) ||
    !ts.isBlock(assignment.parent.parent) ||
    !ts.isConstructorDeclaration(assignment.parent.parent.parent)
  )
    return false;
  const value = assignment.right;
  return (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    value.right.kind === ts.SyntaxKind.NullKeyword
  );
}

/** A missing value inside a dictionary entry cannot affect a method that
 * replaces the whole dictionary and resets counters to numeric literals. */
function clearedEntry(cls: ts.ClassDeclaration, member: ts.ClassElement | undefined, key: string, node: ts.Node) {
  if (
    !member ||
    !ts.isMethodDeclaration(member) ||
    !member.body ||
    isStaticMember(member) ||
    member.parameters.length ||
    !ts.isClassDeclaration(member.parent) ||
    member.parent.name?.text !== cls.name?.text ||
    !ts.isPropertyAccessExpression(node) ||
    node.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isElementAccessExpression(node.parent) ||
    node.parent.expression !== node ||
    !ts.isBinaryExpression(node.parent.parent) ||
    node.parent.parent.left !== node.parent ||
    node.parent.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  )
    return false;
  let cleared = false;
  const counters = new Set<string>();
  for (const line of member.body.statements) {
    if (!ts.isExpressionStatement(line) || !ts.isBinaryExpression(line.expression)) return false;
    const { left, operatorToken, right } = line.expression;
    if (
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(left) ||
      left.expression.kind !== ts.SyntaxKind.ThisKeyword
    )
      return false;
    if (left.name.text === key) {
      if (!ts.isObjectLiteralExpression(right) || right.properties.length) return false;
      cleared = true;
    } else if (ts.isNumericLiteral(right)) counters.add(left.name.text);
    else return false;
  }
  const tags = ts.getJSDocTags(member).filter((t) => !['private', 'protected', 'public'].includes(t.tagName.text));
  const reads = (n: ts.Node): boolean =>
    ts.isCallExpression(n) ||
    ts.isElementAccessExpression(n) ||
    (ts.isPropertyAccessExpression(n)
      ? n.expression.kind !== ts.SyntaxKind.ThisKeyword || !counters.has(n.name.text)
      : n.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(n, reads));
  return (
    cleared &&
    tags.length > 0 &&
    tags.every((tag) => {
      if (tag.tagName.text !== 'ensures' || typeof tag.comment !== 'string') return false;
      const { source, diagnostics } = clauseSyntax(tag.comment, tag);
      return !diagnostics.length && !reads(source);
    })
  );
}

/** A method that only clears fields observes their new values. A length getter
 * observes the array itself, but none of its elements. A comparison with null
 * only needs to distinguish null from all other values. Check the contracts too. */
export function fieldRead(
  cls: ts.ClassDeclaration,
  member: ts.ClassElement | undefined,
  key: string,
): 'cleared' | 'length' | 'null' | 'all' {
  if (
    !member ||
    !(ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) ||
    !member.body ||
    member.parameters.length ||
    cls.heritageClauses?.length ||
    classInvariants(cls).length ||
    isStaticMember(member) ||
    !ts.isClassDeclaration(member.parent) ||
    member.parent.name?.text !== cls.name?.text
  )
    return 'all';
  const cleared = new Set<string>();
  const length = (node: ts.Node): boolean =>
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'length' &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === key &&
    node.expression.expression.kind === ts.SyntaxKind.ThisKeyword;
  const nullTest = (node: ts.Node) =>
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    node.right.kind === ts.SyntaxKind.NullKeyword &&
    ts.isPropertyAccessExpression(node.left) &&
    node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
    node.left.name.text === key;
  let nullOnly = false;
  const getter = ts.isGetAccessorDeclaration(member);
  if (getter) {
    const [line, ...rest] = member.body.statements;
    if (rest.length || !line || !ts.isReturnStatement(line) || !line.expression) return 'all';
    nullOnly = nullTest(line.expression);
    if (!nullOnly && !length(line.expression)) return 'all';
  } else {
    for (const line of member.body.statements) {
      if (!ts.isExpressionStatement(line) || !ts.isBinaryExpression(line.expression)) return 'all';
      const { left, operatorToken, right } = line.expression;
      if (
        operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        right.kind !== ts.SyntaxKind.NullKeyword ||
        !ts.isPropertyAccessExpression(left) ||
        left.expression.kind !== ts.SyntaxKind.ThisKeyword
      )
        return 'all';
      cleared.add(left.name.text);
    }
    if (!cleared.has(key)) return 'all';
  }
  const readsMore = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) || ts.isElementAccessExpression(node) || node.kind === ts.SyntaxKind.ThisKeyword)
      return true;
    if (nullOnly && nullTest(node)) return false;
    if (ts.isPropertyAccessExpression(node))
      return (
        nullOnly ||
        (getter ? !length(node) : node.expression.kind !== ts.SyntaxKind.ThisKeyword || !cleared.has(node.name.text))
      );
    return !!ts.forEachChild(node, readsMore);
  };
  const tags = ts.getJSDocTags(member);
  if (!tags.some((tag) => tag.tagName.text === 'ensures')) return 'all';
  for (const tag of tags) {
    if (['returns', 'return', 'type'].includes(tag.tagName.text)) continue;
    if (tag.tagName.text !== 'ensures' || typeof tag.comment !== 'string') return 'all';
    const { source, diagnostics } = clauseSyntax(tag.comment, tag);
    if (diagnostics.length || readsMore(source)) return 'all';
  }
  return nullOnly ? 'null' : getter ? 'length' : 'cleared';
}

/**
 * Whether the member around a store gives the field a value of its own before it reads it, and runs no other code. Its
 * check then needs only the declared type of the parameters, whatever other code stores there.
 */
export function storesFirst(node: ts.Node, key: string): boolean {
  const member = ts.findAncestor(node, ts.isClassElement);
  const store = node.parent;
  if (!member || !ts.isBinaryExpression(store) || store.left !== node || !ts.isExpressionStatement(store.parent))
    return false;
  if (store.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(node)) return false;
  const line = store.parent;
  if (!ts.isBlock(line.parent) || line.parent.parent !== member) return false;
  const readsThis = (code: ts.Node): boolean =>
    code.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(code, readsThis);
  if ([...line.parent.statements.slice(0, line.parent.statements.indexOf(line)), store.right].some(readsThis))
    return false;
  const own = (code: ts.Node): boolean => {
    if (
      ts.isCallExpression(code) ||
      ts.isNewExpression(code) ||
      ts.isTaggedTemplateExpression(code) ||
      ts.isAwaitExpression(code) ||
      ts.isYieldExpression(code) ||
      ts.isObjectBindingPattern(code) ||
      ts.isObjectLiteralExpression(code) ||
      (ts.isElementAccessExpression(code) && !ts.isNumericLiteral(code.argumentExpression)) ||
      (ts.isPropertyAccessExpression(code) &&
        code.name.text === key &&
        code.expression.kind !== ts.SyntaxKind.ThisKeyword)
    )
      return false;
    return !ts.forEachChild(code, (child) => !own(child));
  };
  const docs = ts.getJSDocCommentsAndTags(member).map((doc) => doc.getText());
  // A contract can read the field of another object, or call `old`.
  return (
    own(line.parent) &&
    docs.every(
      (text) =>
        !/[\w$]\s*\(/.test(text) &&
        [...text.matchAll(/([\w$]+|[^\w$\s])\s*\.\s*(#?[\w$]+)/g)].every(
          ([, object, name]) => name !== key || object === 'this',
        ),
    )
  );
}

/** Only a direct call on this.field. An alias, cast or adapter can supply another receiver. */
export function directCollectionCall(node: ts.Node) {
  if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
  const call = insertionAt(node);
  if (call?.via === 'direct' && (call.name === 'set' || call.name === 'add')) return call;
}

/** The size, presence and clearing of a Set never use a stored entry as a typed value. */
export function setObservation(
  cls: ts.ClassDeclaration,
  member: ts.ClassElement | undefined,
  key: string,
  resolveBase: () => ts.ClassDeclaration | undefined,
) {
  // A base consisting only of ordinary methods contributes no state or invariant.
  if (cls.heritageClauses) {
    const base = resolveBase();
    if (
      !base ||
      base.heritageClauses ||
      classInvariants(base).length ||
      !base.members.every((m) => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text !== key)
    )
      return false;
  }
  if (
    !member ||
    (!ts.isMethodDeclaration(member) && !ts.isGetAccessorDeclaration(member)) ||
    !member.body ||
    !ts.isClassDeclaration(member.parent) ||
    member.parent.name?.text !== cls.name?.text ||
    isStaticMember(member) ||
    namedWrites(cls.getSourceFile()).properties.has('add') ||
    classInvariants(cls).length ||
    !cls.members.some(
      (m) =>
        ts.isPropertyDeclaration(m) &&
        !isStaticMember(m) &&
        memberKey(m.name) === key &&
        m.initializer &&
        ts.isNewExpression(m.initializer) &&
        ts.isIdentifier(m.initializer.expression) &&
        m.initializer.expression.text === 'Set' &&
        isGlobal(m.initializer.expression),
    )
  )
    return false;
  function other(node: ts.Node): boolean {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ThisKeyword &&
      node.name.text === key
    ) {
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== node) return true;
      const call = access.parent;
      return (
        access.name.text !== 'size' &&
        !(ts.isCallExpression(call) && call.expression === access && ['has', 'clear'].includes(access.name.text))
      );
    }
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      if (ts.isIdentifier(fn) && fn.text === 'implies') return node.arguments.some(other);
      if (!ts.isPropertyAccessExpression(fn) || !isOwnField(fn.expression, key)) return true;
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) return !ts.isPropertyAccessExpression(node.parent);
    return !!ts.forEachChild(node, other);
  }
  if (other(member.body) || !contains(member.body, (n) => ts.isPropertyAccessExpression(n) && isOwnField(n, key)))
    return false;
  for (const tag of ts.getJSDocTags(member)) {
    if (['returns', 'return', 'type', 'param', 'ignore', 'private', 'public'].includes(tag.tagName.text)) continue;
    if (tag.tagName.text !== 'ensures' || typeof tag.comment !== 'string') return false;
    const clause = clauseSyntax(tag.comment, tag);
    if (clause.diagnostics.length || other(clause.source)) return false;
  }
  return true;
}

/** A reader and its contracts must use only known members, without passing the record on. */
export function readsOnly(checking: ts.Node, key: string, safe: (member: string) => boolean) {
  if (
    !(ts.isMethodDeclaration(checking) || ts.isGetAccessorDeclaration(checking)) ||
    !checking.body ||
    checking.parameters.length ||
    !ts.isClassDeclaration(checking.parent) ||
    checking.parent.heritageClauses ||
    classInvariants(checking.parent).length ||
    isStaticMember(checking)
  )
    return false;
  const [line, ...rest] = checking.body.statements;
  if (rest.length || !line || !ts.isReturnStatement(line) || !line.expression) return false;
  const read = (node: ts.Node) =>
    ts.isPropertyAccessExpression(node) &&
    safe(node.name.text) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === key &&
    node.expression.expression.kind === ts.SyntaxKind.ThisKeyword;
  if (!read(line.expression)) return false;
  const usesMore = (node: ts.Node): boolean =>
    !read(node) && (node.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(node, usesMore));
  const tags = ts.getJSDocTags(checking);
  if (!tags.some((tag) => tag.tagName.text === 'ensures')) return false;
  return tags.every((tag) => {
    if (['returns', 'return', 'type'].includes(tag.tagName.text)) return true;
    if (tag.tagName.text !== 'ensures' || typeof tag.comment !== 'string') return false;
    const clause = clauseSyntax(tag.comment, tag);
    return !clause.diagnostics.length && !usesMore(clause.source);
  });
}

/**
 * An error in the code around a store, or where a variable that this code uses gets a wrong value. Set `value` to follow
 * only the variables in it. With `passed`, a call gives the value to a parameter of the code.
 */
export function misfitOf(
  node: ts.Node,
  misfits: readonly Misfit[],
  {
    value,
    key,
    scalar,
    checking,
    mayCall,
    direct,
  }: {
    value?: ts.Expression;
    /** The field of the store. */
    key?: string;
    /** Whether the field holds a number, a string or a boolean. */
    scalar?: boolean;
    /** The member whose check asks. It reports the arguments of its own calls. */
    checking?: ts.Node;
    /** Whether an object can be one of a class. */
    mayCall?: (object: ts.Expression, owner: ts.ClassDeclaration) => boolean;
    /** Whether only the statement of the store counts, and not the code that gives its variables their values. */
    direct?: boolean;
  } = {},
) {
  if (!misfits.length) return;
  const trusted =
    checking && key !== undefined && ts.findAncestor(node, ts.isClassElement) === checking && storesFirst(node, key);
  // In Object.defineProperties a field's @type annotates the stored value. TypeScript
  // compares the whole descriptor with that type, so follow the value and its sources.
  const described =
    ts.isPropertyAssignment(node) &&
    reflected(node.parent.parent) === 'defineProperties' &&
    placeType(node) &&
    ts.isObjectLiteralExpression(node.initializer) &&
    dataDescriptor(node.initializer) &&
    node.initializer.properties.filter((p) => p.name && memberKey(p.name) === 'value').length === 1 &&
    descriptorValue(node.initializer);
  const whole = described || around(node);
  // The code that gives a variable its value, without the functions in it, which do not run there.
  const givers = new Set<ts.Node>();
  // What the calls in the file give the parameters in this code, or a call without the argument.
  const args = new Set<ts.Node>();
  let inArgument = false;
  const add = (giver: ts.Node): void => {
    if (giver === whole || givers.has(giver)) return;
    givers.add(giver);
    if (inArgument) args.add(giver);
    const { parent } = ts.isVariableDeclaration(giver) ? giver.parent : giver;
    if (ts.isForOfStatement(parent)) add(parent.expression);
    follow(giver);
  };
  const follow = (inner: ts.Node): void => {
    // In `{ chars: existingChars }`, chars names a property, even if a local shares the name.
    if (ts.isIdentifier(inner) && ts.isBindingElement(inner.parent) && inner.parent.propertyName === inner) return;
    const binding = ts.isIdentifier(inner) && bindingOf(inner);
    if (binding)
      for (const use of namesOf(inner.getSourceFile()).get(inner.text)!)
        if (use === binding || (bindingOf(use) === binding && fills(use))) add(around(use));
    if (binding && ts.isParameter(binding.parent) && !(trusted && binding.parent.parent === checking))
      for (const arg of argumentsFor(binding.parent, inner, mayCall)) {
        const outer = inArgument;
        inArgument = true;
        add(arg);
        inArgument = outer;
      }
    ts.forEachChild(inner, (child) =>
      ts.isFunctionLike(child) && !(whole.pos <= child.pos && child.end <= whole.end) ? undefined : follow(child),
    );
  };
  const within = (range: ts.Node, { start, end }: Misfit) => range.getStart() <= start && end <= range.end;
  // The receiver and key decide where a delete or a literal assignment takes effect. Neither
  // supplies the stored value. Still check the operation itself against the field's declared type.
  const fixed =
    ts.isDeleteExpression(node.parent) ||
    (ts.isBinaryExpression(node.parent) &&
      node.parent.left === node &&
      node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (node.parent.right.kind === ts.SyntaxKind.NullKeyword ||
        isBoolean(node.parent.right) ||
        ts.isNumericLiteral(node.parent.right) ||
        ts.isStringLiteralLike(node.parent.right)));
  if (!direct) {
    if (ts.isForOfStatement(whole.parent)) add(whole.parent.expression);
    follow(value ?? whole);
  }
  const given = (giver: ts.Node, misfit: Misfit): boolean =>
    within(giver, misfit) &&
    !ts.isFunctionLike(giver) &&
    !ts.forEachChild(giver, (child) => within(child, misfit) && !given(child, misfit));
  // The solver knows the contract, as in `@requires value !== null`.
  const proven = hasContract(node);
  // `const te = this.elements; te[0] = n11` is how math code stores its parameters. If a parameter has several types or is
  // optional, it is trusted that the caller gives one that fits. A store in the field itself is not.
  const alias = ts.isIdentifier(node);
  const reported = (giver: ts.Node, misfit: Misfit) =>
    args.has(giver) && !misfit.argument && !!checking && !!ts.findAncestor(giver, (n) => n === checking);
  // To read a member of a missing object throws. Only `o?.x` and `o && o.x` give a missing value then. A field of another
  // object, as in `a.o?.x`, is no value of a call.
  const skips = (code: ts.Node): boolean => {
    const and = ts.isBinaryExpression(code) && code.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    const read = and ? unwrap(code.right) : isAccess(code) && code.questionDotToken ? code : undefined;
    return (!!read && isAccess(read) && !isAccess(unwrap(read.expression))) || !!ts.forEachChild(code, skips);
  };
  const throws = scalar && ![whole, ...givers].some(skips);
  const found = misfits.find(
    (misfit) =>
      !(
        misfit.unaffected &&
        checking &&
        key &&
        !misfit.argument &&
        node.getStart() === misfit.start &&
        node.end === misfit.end &&
        readsOnly(checking, key, (name) => misfit.unaffected!.includes(name))
      ) &&
      !(proven && misfit.provable) &&
      !(throws && misfit.argument && misfit.missing) &&
      !(alias && misfit.parameter) &&
      ((!misfit.argument && within(whole, misfit)) ||
        (!(fixed && misfit.invalidated) &&
          [...(misfit.argument ? args : givers)].some((giver) => given(giver, misfit) && !reported(giver, misfit)))),
  );
  return found && { ...found, passed: !within(whole, found) && [...args].some((giver) => given(giver, found)) };
}

/** A method defined by an ordinary class updates its own fields, not collection entries. */
export function userCollectionMethod(owners: readonly (ts.ClassLikeDeclaration | undefined)[], name: string) {
  return (
    owners.length > 0 &&
    owners.every(
      (owner) =>
        owner &&
        !owner.heritageClauses?.length &&
        !namedWrites(owner.getSourceFile()).properties.has(name) &&
        owner.members.some(
          (m) => ts.isMethodDeclaration(m) && !isStaticMember(m) && !!m.body && memberKey(m.name) === name,
        ),
    )
  );
}

const callsIn = new WeakMap<ts.SourceFile, (ts.CallExpression | ts.NewExpression)[]>();
/**
 * What the calls of functions with the same name in the file give a parameter, or the stores that run a setter. A call
 * without a value for the parameter counts itself.
 */
function argumentsFor(
  param: ts.ParameterDeclaration,
  use: ts.Node,
  mayCall?: (object: ts.Expression, owner: ts.ClassDeclaration) => boolean,
): ts.Node[] {
  const fn = param.parent;
  const source = param.getSourceFile();
  // The callback of a call such as `xs.forEach((x) => { … })` gets what the object and the other arguments hold.
  if (ts.isCallExpression(fn.parent) && fn.parent.arguments.includes(fn as ts.Expression))
    return [fn.parent.expression, ...fn.parent.arguments.filter((arg) => arg !== fn)];
  const owner = ts.isConstructorDeclaration(fn) || ts.isVariableDeclaration(fn.parent) ? fn.parent : fn;
  const { name } = owner as ts.NamedDeclaration;
  if (!name || !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name))) return [];
  // Unary + converts even a mistyped input to a number or throws. The setter's
  // assignment is still checked against the field type.
  if (
    ts.isSetAccessor(fn) &&
    (param.name === use || (ts.isPrefixUnaryExpression(use.parent) && use.parent.operator === ts.SyntaxKind.PlusToken))
  )
    return [];
  if (ts.isSetAccessor(fn))
    return fieldChanges(source).flatMap(({ key, node }) =>
      // Mutating the object obtained by a property read cannot invoke the property's setter.
      (key === undefined || key === name.text) && !insertionAt(node) ? node.parent : [],
    );
  let calls = callsIn.get(source);
  if (!calls) {
    const found: (ts.CallExpression | ts.NewExpression)[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) found.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    callsIn.set(source, (calls = found));
  }
  // `args[1]` with `...args`
  const element = ts.isElementAccessExpression(use.parent) && literalKey(use.parent.argumentExpression);
  const at = fn.parameters.indexOf(param) + (param.dotDotDotToken ? Number(element || 0) : 0);
  // The code can give the parameter a value of its own, as in `if (x === undefined) x = 0`.
  const tested = namesOf(source)
    .get(use.getText())
    ?.some(
      (id) =>
        bindingOf(id) === param.name &&
        (ts.isTypeOfExpression(id.parent) ||
          ts.isPrefixUnaryExpression(id.parent) ||
          ts.isIfStatement(id.parent) ||
          ts.isConditionalExpression(id.parent) ||
          (ts.isBinaryExpression(id.parent) &&
            /^(?:[!=]==?|\|\|=?|&&|\?\?=?)$/.test(id.parent.operatorToken.getText()))),
    );
  return calls.flatMap((call): ts.Node[] => {
    const callee = unwrap(call.expression);
    const called = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isElementAccessExpression(callee)
        ? literalKey(callee.argumentExpression)
        : ts.isIdentifier(callee)
          ? callee.text
          : undefined;
    const fits =
      called === name.text ||
      (ts.isElementAccessExpression(callee) && called === undefined) ||
      (callee.kind === ts.SyntaxKind.SuperKeyword && ts.isConstructorDeclaration(fn));
    if (!fits) return [];
    // Two local callbacks can have the same spelling. A direct call of another constant arrow cannot call this one.
    if (
      ts.isVariableDeclaration(owner) &&
      owner.initializer === fn &&
      ts.isArrowFunction(fn) &&
      ts.isIdentifier(callee)
    ) {
      const other = bindingOf(callee)?.parent;
      if (
        other &&
        other !== owner &&
        ts.isVariableDeclaration(other) &&
        ts.isIdentifier(other.name) &&
        ts.isVariableDeclarationList(other.parent) &&
        other.parent.flags & ts.NodeFlags.Const &&
        other.initializer &&
        ts.isArrowFunction(other.initializer)
      )
        return [];
    }
    // A computed call such as callbacks[key]() cannot invoke a class constructor.
    if (ts.isConstructorDeclaration(fn) && ts.isCallExpression(call) && callee.kind !== ts.SyntaxKind.SuperKeyword)
      return [];
    const method = ts.isClassDeclaration(fn.parent) && !ts.isConstructorDeclaration(fn) ? fn.parent : undefined;
    if (method && mayCall && isAccess(callee) && !mayCall(callee.expression, method)) return [];
    const given = call.arguments ?? [];
    const spread = given.findIndex(ts.isSpreadElement);
    if (spread >= 0 && spread <= at) return given.slice(spread);
    if (param.dotDotDotToken && !element) return given.slice(at);
    return given[at] ? [given[at]] : tested ? [] : [call];
  });
}

/** Whether code gives a variable or a part of the object in it another value, as in `o.a.b = 1`. */
function fills(use: ts.Expression): boolean {
  const { parent } = use;
  const part =
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === use;
  return changed(use) || (part && fills(parent));
}

/** The statement or variable that a node belongs to, without a keyword such as `return`. */
function around(node: ts.Node) {
  let whole = node;
  while (
    !ts.isVariableDeclaration(whole) &&
    !ts.isStatement(whole.parent) &&
    !ts.isFunctionLike(whole.parent) &&
    !ts.isClassLike(whole.parent)
  )
    whole = whole.parent;
  return whole;
}

export const isBoolean = (node: ts.Node) =>
  node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;

const openImport = 'Expected a closed numeric import, or one that is a string or boolean literal';

function numericExpression(node: ts.Expression | undefined): string {
  if (!node) throw new Error(openImport);
  if (ts.isNumericLiteral(node)) return node.getText();
  const constant = mathConstant(node);
  if (constant !== undefined) return String(constant);
  if (ts.isParenthesizedExpression(node)) return numericExpression(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
    return '(-' + numericExpression(node.operand) + ')';
  if (ts.isBinaryExpression(node) && ['+', '-', '*', '/', '<<', '|'].includes(node.operatorToken.getText()))
    return (
      '(' +
      numericExpression(node.left) +
      ' ' +
      node.operatorToken.getText() +
      ' ' +
      numericExpression(node.right) +
      ')'
    );
  throw new Error(openImport);
}

// Entry contracts observe parameters after default evaluation. Restrict
// defaults to effect-free values: literals, or arithmetic over literals and
// numeric parameters to the left. Parameters bind left to right, so a later
// one is still uninitialized when the default runs.
export function scalarDefault(p: ts.ParameterDeclaration) {
  const value = p.initializer;
  if (!value) return false;
  const numeric = (q: ts.ParameterDeclaration) =>
    commentType(q)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(commentType(q));
  if (commentType(p)?.kind === ts.SyntaxKind.StringKeyword && ts.isStringLiteral(value)) return true;
  if (!numeric(p))
    return (
      commentType(p)?.kind === ts.SyntaxKind.BooleanKeyword &&
      (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword)
    );
  if (
    ts.isPropertyAccessExpression(value) &&
    !value.questionDotToken &&
    ts.isIdentifier(value.expression) &&
    value.expression.text === 'Number' &&
    isGlobal(value.expression) &&
    ['POSITIVE_INFINITY', 'NEGATIVE_INFINITY'].includes(value.name.text)
  ) {
    const writes = moduleWrites(p.getSourceFile());
    return !writes.bindings.has('Number') && !writes.globals.has('Number');
  }
  const all = p.parent.parameters;
  const earlier = all.slice(0, all.indexOf(p));
  const arithmetic = (n: ts.Expression): boolean =>
    ts.isNumericLiteral(n) ||
    (ts.isIdentifier(n) && earlier.some((q) => !q.dotDotDotToken && q.name.getText() === n.text && numeric(q))) ||
    (ts.isParenthesizedExpression(n) && arithmetic(n.expression)) ||
    (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && arithmetic(n.operand)) ||
    (ts.isBinaryExpression(n) &&
      ['+', '-', '*', '/'].includes(n.operatorToken.getText()) &&
      arithmetic(n.left) &&
      arithmetic(n.right));
  return arithmetic(value);
}

// Recognize a setter whose trailing argument falls back to a field when
// omitted: `if (z === undefined) z = this.z;`. Only fold the guard for
// missing arguments when the fallback is a stable field.
export function overloadDefault(target: ts.MethodDeclaration, id: string) {
  const first = target.body?.statements[0];
  if (!first || !ts.isIfStatement(first) || first.elseStatement) return;
  const test = first.expression,
    stmt = first.thenStatement;
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    test.left.getText() !== id ||
    !(test.right.getText() === 'undefined' || isVoidZero(test.right)) ||
    !ts.isExpressionStatement(stmt)
  )
    return;
  const assign = stmt.expression;
  if (
    ts.isBinaryExpression(assign) &&
    assign.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    assign.left.getText() === id &&
    ts.isPropertyAccessExpression(assign.right) &&
    assign.right.expression.kind === ts.SyntaxKind.ThisKeyword &&
    !assign.right.questionDotToken &&
    !ts.getJSDocTags(target).some((t) => t.tagName.text === 'requires')
  )
    return assign.right;
}
