import { isEntryDeclaration } from './entry-value.js';
import ts from 'typescript';
import { bodyTags, clauseCalls, confusedLimit, limitName, operations, trustedBody } from './contract-expression.js';
import { errorChecks } from '@verifyscript/ir';
import { javascriptFile } from './extensions.js';
import { bindingName, unnamedType } from './jsdoc-numeric.js';
import { bindingOf, bindingsOf, isAmbient, isFileVar, isGlobal, isVoidZero, namesOf } from './scopes.js';
import { fail, replacesNames, Unsupported } from './unsupported.js';

// A proof relies on the built-ins and on the methods of a class as they are declared. This finds the statements that
// name what they change, such as `Math.max = f` and `Counter.prototype.next = f`. A property counts by its name, on any
// object. Every other way to change a built-in or a method at run time is assumed not to happen: one that calculates the
// name, or that reaches the object through arbitrary aliases, a call or another package.

/** A stored value, or `unseen` for one that a pattern, a loop or a call supplies. */
export type Stored = ts.Expression | 'unseen';

/** A change of a class that the code names. Without a key it is under names that the code does not write. */
type ClassChange = {
  name: ts.MemberName | ts.LiteralExpression;
  key?: string;
  accessors: boolean;
  /** The object that `Object.assign` copies the members of. */
  source?: ts.Expression;
};

export type ModuleWrites = {
  /** A possible change of a constructor’s base class, including through an alias. */
  changesPrototype?: boolean;
  /** Functions, classes and other bindings assigned or declared again. */
  bindings: Set<string>;
  /** Assignments or redeclarations that can change a top-level declaration.
   * Field analysis still needs every write, including those to locals. */
  moduleBindings: Set<string>;
  /** Property names assigned, deleted or redefined. */
  properties: Set<string>;
  /** The part of `properties` that may reach an instance of a class from another file, with the objects that get it. */
  foreign: Map<string, ts.Expression[]>;
  /** The rest of `properties`, which a class gives its own objects, with whether only constructors and initializers do. */
  own: Map<string, boolean>;
  /** The objects that get a value under a key which only the run knows, and each text that can be the key `prototype`. */
  computed: ts.Expression[];
  /** The objects that get members whose names the code does not write, as in `Object.assign(object, source)`. */
  unnamed: ts.Expression[];
  /** What the module stores under a name, on any object. */
  stores: Map<string, Stored[]>;
  /** The names that `Object.assign` or a value that is no function gives a constant with an object literal, with it. */
  added: Map<string, ts.Expression[]>;
  /** Property names that may be defined as accessors, with the objects that get them. */
  accessors: Map<string, ts.Expression[]>;
  /** Property names defined in any way, or deleted from a prototype. Unlike an assignment, both replace an accessor. */
  redefined: Map<string, ts.Expression[]>;
  /** What changes in a class that is known, as in `Object.assign(Counter.prototype, methods)`. */
  classes: ClassChange[];
  /** Properties of the global object, such as `one` in `window.one = f`. A function of a script is one of them. */
  globals: Map<string, ts.Node>;
  /** The bodies of functions with `@trusted` that have code for which the whole file would be refused. */
  refused: Map<ts.Node, Unsupported>;
  /** The names that the file declares or imports in place of a built-in or a contract function. */
  shadowing: Unsupported[];
  /** Code that runs a text, which can change anything. */
  text?: Unsupported;
};

/** A fresh, private index signature used only through entries of one method.
 * In particular the field itself cannot escape to a narrower alias. */
export function privateEntries(cls: ts.ClassDeclaration, method: string, key: string) {
  if (cls.heritageClauses || ts.getDecorators(cls)?.length) return;
  const field = cls.members.find((m) => m.name && ts.isIdentifier(m.name) && m.name.text === key);
  if (
    !field ||
    !ts.isPropertyDeclaration(field) ||
    !field.initializer ||
    !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Private) ||
    ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Static ||
    ts.getDecorators(field)?.length ||
    !ts.isObjectLiteralExpression(field.initializer) ||
    !field.initializer.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) &&
        p.name.text !== '__proto__' &&
        ts.isNumericLiteral(p.initializer),
    )
  )
    return;
  if (
    !field.type ||
    !ts.isTypeReferenceNode(field.type) ||
    field.type.typeName.getText() !== 'Record' ||
    field.type.typeArguments?.length !== 2 ||
    field.type.typeArguments[0]!.kind !== ts.SyntaxKind.StringKeyword
  )
    return;
  const kind = field.type.typeArguments[1]!.kind;
  if (kind !== ts.SyntaxKind.NumberKeyword && kind !== ts.SyntaxKind.AnyKeyword) return;
  const source = cls.getSourceFile();
  const writes = moduleWrites(source);
  if (
    writes.changesPrototype ||
    writes.properties.has(key) ||
    writes.unnamed.some(
      (n) =>
        !ts.isPropertyAccessExpression(n) ||
        n.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isElementAccessExpression(n.parent),
    )
  )
    return;
  for (const id of namesOf(source).get(key) ?? []) {
    if (id === field.name) continue;
    const access = id.parent;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !ts.isElementAccessExpression(access.parent) ||
      access.parent.expression !== access
    )
      return;
    const use = access.parent.parent;
    // No method calls through an entry or nested stores. In particular a
    // copied function must not get the dictionary as its receiver.
    if (!(
      ts.isReturnStatement(use) ||
      ts.isVariableDeclaration(use) ||
      (ts.isBinaryExpression(use) && use.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    ))
      return;
    const owner = ts.findAncestor(access, ts.isFunctionLike);
    if (!owner || !ts.isMethodDeclaration(owner) || owner.parent !== cls || owner.name.getText() !== method) return;
  }
  return kind;
}

/** Whether a change of a class can replace a member: a method, an accessor or a field. */
export const changes = ({ key, accessors }: ClassChange, member: string, kind: keyof ModuleWrites) =>
  key === undefined
    ? accessors || !['accessors', 'redefined'].includes(kind)
    : key === member && (accessors || kind === 'redefined');

// Global values of ES2022. Projections and the solver give several of them a
// fixed meaning, and a file copied without its imports would find them all. `escape` and
// `unescape` are not here: nothing gives them a meaning, so a call of the built-in is refused.
export const intrinsics = new Set(
  (
    'globalThis console Infinity NaN undefined eval isFinite isNaN parseFloat parseInt decodeURI decodeURIComponent encodeURI ' +
    'encodeURIComponent Object Function Boolean Symbol Error AggregateError EvalError RangeError ' +
    'ReferenceError SyntaxError TypeError URIError Number BigInt Math Date String RegExp Array Int8Array Uint8Array ' +
    'Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array BigInt64Array BigUint64Array Float32Array ' +
    'Float64Array Map Set WeakMap WeakSet WeakRef FinalizationRegistry ArrayBuffer SharedArrayBuffer DataView Atomics ' +
    'JSON Promise Reflect Proxy Intl Iterator ReadonlyArray ReadonlyMap ReadonlySet'
  ).split(' '),
);

const comparisons = new Set([
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

export const wrapper = (
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AssertionExpression | ts.SatisfiesExpression | ts.NonNullExpression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node);

export function unwrap(givenNode: ts.Expression): ts.Expression {
  let node = givenNode;
  while (wrapper(node)) node = node.expression;
  return node;
}

export function literalKey(node: ts.Expression) {
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : undefined;
}

/** The name of a member, or undefined for a key known only at run time. */
export function memberKey(name: ts.PropertyName) {
  return ts.isComputedPropertyName(name) ? literalKey(name.expression) : name.text;
}

// The class whose instance `this` denotes, or undefined for any other object.
export function instanceClass(node: ts.Expression) {
  if (unwrap(node).kind !== ts.SyntaxKind.ThisKeyword) return;
  let member: ts.Node = node;
  while (ts.isArrowFunction(member) || !(ts.isFunctionLike(member) || ts.isClassElement(member))) {
    // In the calculated name of a member and in a decorator, `this` is that of the code around the class.
    const outside = ts.isDecorator(member) || (ts.isComputedPropertyName(member) && ts.isClassElement(member.parent));
    if (outside || ts.isSourceFile(member)) return;
    member = member.parent;
  }
  return ts.isClassElement(member) && ts.isClassLike(member.parent) ? member.parent : undefined;
}

// Whether an object is the instance of a class without a base class, which
// cannot be an instance of a class from another file. In a static member `this`
// is the class itself.
function ownInstance(node: ts.Expression) {
  const cls = instanceClass(node);
  if (!cls || cls.heritageClauses) return false;
  const member = ts.findAncestor(node, ts.isClassElement)!;
  return !ts.isClassStaticBlockDeclaration(member) && !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static);
}

// `this.a = this.a.bind(this)` keeps the method that the class declares.
function bindsItself(node: ts.BinaryExpression) {
  const call = node.right;
  return (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isCallExpression(call) &&
    call.arguments.length === 1 &&
    call.arguments[0]!.kind === ts.SyntaxKind.ThisKeyword &&
    call.expression.getText() === 'this.' + node.left.name.text + '.bind'
  );
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
export const isAccess = (node: ts.Node): node is Access =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

// A prototype can reach a parameter through a cast, a call or a chain of aliases.
// Count literal keys too, including those kept in local constants.
const prototypeAccess = new WeakMap<ts.SourceFile, boolean>();
export function mentionsPrototype(file: ts.SourceFile): boolean {
  const cached = prototypeAccess.get(file);
  if (cached !== undefined) return cached;
  const visit = (node: ts.Node): boolean =>
    ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      ['prototype', '__proto__', 'getPrototypeOf'].includes(node.text)) ||
    !!ts.forEachChild(node, visit);
  const found = visit(file);
  prototypeAccess.set(file, found);
  return found;
}

/** The name of the member that an access reads, or undefined for a key known only at run time. */
export function accessKey(node: Access) {
  if (ts.isPropertyAccessExpression(node)) return node.name;
  const key = node.argumentExpression;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key : undefined;
}

export const globalObject = (given: ts.Expression): boolean => {
  const node = unwrap(given);
  if (isAccess(node)) {
    const key = accessKey(node)?.text ?? '';
    // Another module can export the object under its own name.
    return key === 'globalThis' || (globalObjects.has(key) && globalObject(node.expression));
  }
  if (!ts.isIdentifier(node)) return false;
  // An import with the name `globalThis` gives that object in every environment. In a script a `var` is a member of the
  // global object, as in `var window = window || {}`.
  return node.text === 'globalThis' || (globalObjects.has(node.text) && (isGlobal(node) || isFileVar(node)));
};

/** The value that a constant such as `assign` in `const assign = Object.assign` names, or the node itself. */
export function constantValue(given: ts.Expression): ts.Expression {
  const node = unwrap(given);
  const name = ts.isIdentifier(node) ? bindingOf(node) : undefined;
  const constant = name && ts.isVariableDeclaration(name.parent) && isConstant(name.parent) && name.parent.initializer;
  return constant ? unwrap(constant) : node;
}

/**
 * Whether an expression names the global object of a script: `window`, a `this` outside the members of a class, a
 * variable that starts with one of them, or a parameter that gets one, as in `(function (root) { ... })(this)`.
 */
export function mayBeGlobal(given: ts.Expression, seen = new Set<ts.Node>()): boolean {
  const node = unwrap(given);
  if (globalObject(node)) return true;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return !instanceClass(node);
  const either = (...parts: (ts.Expression | undefined)[]) => parts.some((part) => part && mayBeGlobal(part, seen));
  if (ts.isConditionalExpression(node)) return either(node.whenTrue, node.whenFalse);
  if (ts.isBinaryExpression(node)) return either(node.left, node.right);
  const declared = ts.isIdentifier(node) ? bindingOf(node)?.parent : undefined;
  if (!declared || seen.has(declared)) return false;
  seen.add(declared);
  if (ts.isVariableDeclaration(declared)) return either(declared.initializer);
  if (!ts.isParameter(declared)) return false;
  let fn: ts.Node = declared.parent;
  while (wrapper(fn.parent)) fn = fn.parent;
  const call = fn.parent;
  const values = ts.isCallExpression(call) && call.expression === fn ? call.arguments : [];
  return either(declared.initializer, values[declared.parent.parameters.indexOf(declared)]);
}

export const isConstant = (node: ts.Declaration) => !!(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const);

/** The member of `Object` or `Reflect` that a node calls, also by the name of a constant that holds it. */
export function reflected(node: ts.Node) {
  if (!ts.isCallExpression(node)) return;
  return reflectedName(node.expression);
}

export function reflectedName(expression: ts.Expression) {
  const callee = constantValue(expression);
  const name = ts.isIdentifier(callee) ? bindingOf(callee) : undefined;
  if (name && ts.isBindingElement(name.parent) && isConstant(name.parent)) {
    // `const { assign } = Object`
    const { propertyName, dotDotDotToken, parent } = name.parent;
    const from = !dotDotDotToken && ts.isVariableDeclaration(parent.parent) && parent.parent.initializer;
    const key = propertyName ?? name;
    if (!from || !reflects(from)) return;
    return ts.isComputedPropertyName(key) ? constantKey(key.expression) : key.text;
  }
  if (!isAccess(callee) || !reflects(callee.expression)) return;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : constantKey(callee.argumentExpression);
}

/** The text of a key, also of one in a constant, as in `Object[key]` with `const key = 'assign'`. */
export function constantKey(key: ts.Expression): string | undefined {
  let node = constantValue(key);
  const seen = new Set<ts.Expression>();
  while (ts.isIdentifier(node) && !seen.has(node)) {
    seen.add(node);
    node = constantValue(node);
  }
  return literalKey(node);
}

/** Whether an expression is `Object` or `Reflect`, or one that another module may export. */
function reflects(expression: ts.Expression) {
  // A name counts by itself, as one of a local constant can be the built-in.
  const own = unwrap(expression);
  const given = ts.isIdentifier(own) && ['Object', 'Reflect'].includes(own.text) ? own : constantValue(own);
  const object = isAccess(given) ? accessKey(given) : given;
  return !!object && 'text' in object && ['Object', 'Reflect'].includes(object.text as string);
}

// A built-in or its prototype, including a constant initialized with one. Neither the result of a call
// nor an arbitrary member such as Array.from has the same identity as its owner.
function builtinReceiver(given: ts.Expression) {
  let node = constantValue(given);
  if (isAccess(node) && accessKey(node)?.text === 'prototype') node = unwrap(node.expression);
  const name =
    isAccess(node) && globalObject(node.expression) ? accessKey(node) : ts.isIdentifier(node) ? node : undefined;
  if (name && intrinsics.has(name.text) && !['undefined', 'NaN', 'Infinity'].includes(name.text)) return name;
}

// A write through a constant alias of globalThis changes the named global, just like a direct write.
const globalReceiver = (object: ts.Expression) => globalObject(object) || globalObject(constantValue(object));

/**
 * The name of the built-in in `Math`, `Array.prototype` or `window.Math.max`. In `g.Math.max` it counts too, because
 * `g` can be a module that exports the built-in. A new value for `g.Math` itself only changes `g`.
 */
function builtin(given: ts.Expression, member = false): ts.MemberName | ts.LiteralExpression | undefined {
  const node = unwrap(given);
  if (ts.isIdentifier(node)) return intrinsics.has(node.text) ? node : member ? builtinReceiver(node) : undefined;
  if (!isAccess(node)) return;
  const key = accessKey(node);
  const global = key ? globalReceiver(node.expression) : globalObject(node.expression);
  if (key && intrinsics.has(key.text) && (member || global)) return key;
  // A computed write directly through (globalThis as T) can replace the same names as one through a constant alias.
  if (!key && global && ts.isElementAccessExpression(node)) {
    const name = constantKey(node.argumentExpression);
    if (name === undefined || intrinsics.has(name)) return builtinReceiver(node.expression);
  }
  return global ? undefined : builtin(node.expression, true);
}

/**
 * Whether an assignment to a name changes a variable or a parameter of the file. An import does not count: the emitted
 * JavaScript has no import of a type.
 */
function isOwnVariable(name: ts.Identifier) {
  const isVariable = (found: ts.Identifier) => {
    let node: ts.Node = found.parent;
    while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
    return ts.isVariableDeclaration(node) || ts.isParameter(node);
  };
  return !isGlobal(name) && bindingsOf(name).every(isVariable);
}

/** The last name of `Counter`, `m.Counter` or `Counter.prototype`, which may be that of a class. */
function className(given: ts.Expression) {
  let node = unwrap(given);
  const prototype = isAccess(node) && accessKey(node)?.text === 'prototype';
  if (prototype) node = unwrap((node as Access).expression);
  if (node.kind === ts.SyntaxKind.ThisKeyword && prototype) return instanceClass(node)?.name;
  return isAccess(node) ? accessKey(node) : ts.isIdentifier(node) ? node : undefined;
}

/** The class or the import that declares a name of a class. It is undefined for a member and for any other variable. */
export function classBinding(name: ts.Node) {
  if (!ts.isIdentifier(name) || (isAccess(name.parent) && name.parent.expression !== name)) return;
  const declared = bindingOf(name)?.parent;
  return declared && (ts.isClassLike(declared) || ts.isImportSpecifier(declared) || ts.isImportClause(declared))
    ? declared
    : undefined;
}

// A derived class normally initializes its fields on a fresh instance. Follow local base
// constructors until one can return a different object, or its implementation is unknown.
function baseReturnsValue(cls: ts.ClassLikeDeclaration, seen = new Set<ts.Node>()): boolean {
  const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  if (!base) return false;
  const parent = classBinding(unwrap(base));
  if (!parent || !ts.isClassLike(parent) || seen.has(parent) || isAmbient(parent)) return true;
  seen.add(parent);
  const body = parent.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
  if (body && ts.isConstructorDeclaration(body) && !returnsOnly(body.body!, () => false)) return true;
  return baseReturnsValue(parent, seen);
}

/** Whether an expression is an object literal, or a constant that holds one. */
export function isNewObject(given: ts.Expression) {
  const node = unwrap(given);
  const declared = ts.isIdentifier(node) ? bindingOf(node)?.parent : undefined;
  const constant =
    declared && ts.isVariableDeclaration(declared) && ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const;
  return ts.isObjectLiteralExpression(unwrap((constant && declared.initializer) || node));
}

/** Whether a value is written as an array, an object or a literal, so that no call can run it. */
function isPlainValue(value: Stored | undefined) {
  if (!value || value === 'unseen') return false;
  const node = unwrap(value);
  return ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isLiteralExpression(node);
}

/** Whether a value is written out with literals only, so that no code and no built-in is in it. */
function isData(given: ts.Expression): boolean {
  const node = unwrap(given);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isData);
  if (ts.isPrefixUnaryExpression(node)) return ts.isNumericLiteral(node.operand) || ts.isBigIntLiteral(node.operand);
  if (!ts.isObjectLiteralExpression(node))
    return (
      (ts.isLiteralExpression(node) && !ts.isRegularExpressionLiteral(node)) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)
    );
  return node.properties.every(
    (p) =>
      ts.isPropertyAssignment(p) &&
      !ts.isComputedPropertyName(p.name) &&
      memberKey(p.name) !== '__proto__' &&
      isData(p.initializer),
  );
}

/** Any assignment, including one that computes the stored value, such as `+=`. */
export function modifies(node: ts.Node): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** The expression a write targets, before expanding a pattern. Also works on synthesized statements. */
export function directWrite(node: ts.Node) {
  if (modifies(node))
    return {
      kind: 'assignment' as const,
      target: node.left,
      value: storing.has(ts.tokenToString(node.operatorToken.kind)!) ? node.right : undefined,
    };
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return { kind: 'update' as const, target: node.operand };
  if (ts.isDeleteExpression(node)) return { kind: 'delete' as const, target: node.expression };
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
    return { kind: 'loop' as const, target: node.initializer };
}

/** Identify a target within a pattern. Neither a computed key nor a default expression is a target. */
export function writeAt(node: ts.Node): ReturnType<typeof directWrite> {
  const { parent } = node;
  if (!parent) return;
  const write = directWrite(parent);
  if (write?.target === node) return write;
  if (
    wrapper(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    ts.isSpreadElement(parent) ||
    ts.isSpreadAssignment(parent)
  )
    return writeAt(parent);
}

const isStored = (node: ts.Node) => !!writeAt(node);

/**
 * Whether `settings.Date` is data that the file writes out, as in `const settings = { Date: { format: 'iso' } }`. Every
 * use of the name reads one of these members, so no other code gets the object, not even as `this`.
 */
function isOwnMember({ expression }: Access) {
  const name = ts.isIdentifier(expression) ? bindingOf(expression) : undefined;
  const declared = name?.parent;
  if (!declared || !ts.isVariableDeclaration(declared) || !declared.initializer) return false;
  if (!(ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) || ts.getCombinedModifierFlags(declared)) return false;
  const value = unwrap(declared.initializer);
  if (!ts.isObjectLiteralExpression(value) || !isData(value)) return false;
  const keys = new Set(value.properties.map((p) => memberKey(p.name!)));
  return namesOf(name.getSourceFile())
    .get(name.text)!
    .every(
      (use) =>
        use === name ||
        (ts.isPropertyAccessExpression(use.parent) &&
          (use.parent.name === use || (keys.has(use.parent.name.text) && !isStored(use.parent)))),
    );
}

/** The function, or the member of a class, whose code a node is in. */
const codeAround = (node: ts.Node) => ts.findAncestor(node, (at) => ts.isFunctionLike(at) || ts.isClassElement(at));

/** The declaration of a name, if every store in it is one that names it: its declaration, or one that `isStored` finds. */
function plainName(use: ts.Node): ts.Identifier | undefined {
  const name = ts.isIdentifier(use) ? bindingOf(use) : undefined;
  // Other code can give a value to a declared name, and to `N.name` of a namespace.
  if (!name || isAmbient(name.parent) || ts.findAncestor(name, ts.isModuleDeclaration)) return;
  // Without strict mode, a function in a block also makes or changes a variable of the function around the block.
  const inBlock = ({ parent }: ts.Identifier) =>
    ts.isFunctionDeclaration(parent) &&
    !ts.isSourceFile(parent.parent) &&
    !(ts.isBlock(parent.parent) && ts.isFunctionLike(parent.parent.parent));
  // In `catch (s) { var s = 5; }` the `var` stores in the parameter, and in `var f = g; function f() {}` in the function.
  const again = (at: ts.Identifier) => at !== name && bindingName(at) && bindingOf(at) === name;
  return namesOf(name.getSourceFile())
    .get(name.text)!
    .some((at) => inBlock(at) || again(at))
    ? undefined
    : name;
}

/** Where a variable or a function gets a value: its declaration, and each store in it. */
const storesOf = (name: ts.Identifier) =>
  namesOf(name.getSourceFile())
    .get(name.text)!
    .filter(
      (at) => at === name || (bindingOf(at) === name && (isStored(at) || ts.isShorthandPropertyAssignment(at.parent))),
    );

const isStackOption = (given: ts.Expression, key: string) => {
  const node = unwrap(given);
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== key) return false;
  const object = unwrap(node.expression);
  return ts.isIdentifier(object) && object.text === 'Error' && isGlobal(object);
};

/**
 * Whether a local variable holds the old value of a member of `Error`: the last store before the use is
 * `saved = Error.stackTraceLimit`, in a block that contains the use, so it runs before each use. A minified file can use
 * the variable for something else before and after that.
 */
function holdsStackOption(use: ts.Identifier, key: string): boolean {
  const name = plainName(use);
  if (!name || !ts.isVariableDeclaration(name.parent)) return false;
  const stores = storesOf(name);
  const code = codeAround(use);
  if (!code || stores.some((at) => codeAround(at) !== code)) return false;
  const before = stores.filter((at) => at.pos < use.pos);
  if (!before.length) return false;
  const last = before.reduce((a, b) => (a.pos > b.pos ? a : b));
  let at: ts.Node = last.parent;
  const value = ts.isVariableDeclaration(at)
    ? at.initializer
    : ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? at.right
      : undefined;
  if (!value || !isStackOption(value, key)) return false;
  const isComma = (node: ts.Node) =>
    ts.isParenthesizedExpression(node) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken);
  if (ts.isVariableDeclaration(at)) at = at.parent.parent;
  else {
    while (isComma(at.parent)) at = at.parent;
    at = at.parent;
  }
  if (!ts.isVariableStatement(at) && !ts.isExpressionStatement(at)) return false;
  // A later store can run before the use in the same statement, as the right side of a pattern does before the left one,
  // and in a loop or a `switch`. After a comma it runs later.
  const storesIn = (node: ts.Node) => stores.filter((each) => each.pos > use.pos && each.end <= node.end).length;
  let list: ts.Node = use;
  while (wrapper(list.parent)) list = list.parent;
  for (list = list.parent; isComma(list.parent);) list = list.parent;
  if (storesIn(ts.findAncestor(use, ts.isStatement)!) > storesIn(list)) return false;
  let around: ts.Node = use;
  while (around !== at.parent) {
    if (ts.isSourceFile(around)) return false;
    if ((ts.isIterationStatement(around, false) || ts.isSwitchStatement(around)) && storesIn(around)) return false;
    around = around.parent;
  }
  return ts.isBlock(around);
}

/**
 * Whether a write to `Error.prepareStackTrace` or `Error.stackTraceLimit` keeps `stack` a text that the engine makes. With
 * another value, such as a function or no number, `stack` can be anything.
 */
function keepsStack(node: ts.Expression, value: Stored | undefined): boolean {
  if (!value || value === 'unseen') return false;
  const given = unwrap(value);
  const holds = (key: string) => ts.isIdentifier(given) && holdsStackOption(given, key);
  if (isStackOption(node, 'stackTraceLimit'))
    return (
      (ts.isNumericLiteral(constantValue(given)) && (!ts.isIdentifier(given) || !!plainName(given))) ||
      holds('stackTraceLimit')
    );
  if (!isStackOption(node, 'prepareStackTrace')) return false;
  const isUndefined = ts.isIdentifier(given) && given.text === 'undefined' && isGlobal(given);
  return isUndefined || isVoidZero(given) || holds('prepareStackTrace');
}

/** The methods of `console` that give nothing. */
const outputs = new Set(['log', 'info', 'warn', 'error', 'debug', 'group', 'groupCollapsed', 'groupEnd']);
const isGlobalName = (node: ts.Node, name: string) => ts.isIdentifier(node) && node.text === name && isGlobal(node);
const isOutput = (given: ts.Expression) => {
  const node = unwrap(given);
  return ts.isPropertyAccessExpression(node) && outputs.has(node.name.text) && isGlobalName(node.expression, 'console');
};

/**
 * Whether the JavaScript of a file certainly has an import or an export. TypeScript takes each file for a module here, but
 * a file without one can run as a script. A type and an import that only a type uses are not in the JavaScript.
 */
const staysModule = (file: ts.SourceFile) => {
  const typed = !javascriptFile.test(file.fileName);
  return file.statements.some((node) => {
    if (ts.isImportDeclaration(node))
      return typed ? !node.importClause : node.moduleSpecifier.getText().slice(1, -1) !== '@verifyscript/core';
    if (ts.isExportDeclaration(node)) return !typed;
    if (!ts.isVariableStatement(node) && !ts.isClassDeclaration(node) && !(ts.isFunctionDeclaration(node) && node.body))
      return false;
    const has = (kind: ts.SyntaxKind) => !!node.modifiers?.some((each) => each.kind === kind);
    return has(ts.SyntaxKind.ExportKeyword) && !has(ts.SyntaxKind.DeclareKeyword);
  });
};

/** The same as `plainName`, if no other file can store in the name either. A script shares its own names with others. */
function closedName(node: ts.Node): ts.Identifier | undefined {
  const name = plainName(node);
  // The name of a function is outside its own code.
  const outer = name && codeAround(ts.isFunctionDeclaration(name.parent) ? name.parent.parent : name);
  return name && (outer || staysModule(name.getSourceFile())) ? name : undefined;
}

/** The only value of a name, as a function or an expression, or the node itself. */
function onlyValue(given: ts.Expression): ts.Node {
  const node = unwrap(given);
  const name = closedName(node);
  if (!name || storesOf(name).length > 1) return node;
  if (ts.isFunctionDeclaration(name.parent)) return name.parent;
  return ts.isVariableDeclaration(name.parent) && name.parent.initializer ? unwrap(name.parent.initializer) : node;
}

/** A call of a global method, without an alias, optional chain or locally supplied global. */
function globalCall(node: ts.Expression, owner: string, method: string): boolean {
  return (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === method &&
    isGlobalName(node.expression.expression, owner)
  );
}

/** A registered symbol, including a local factory whose only statement returns Symbol.for(...). */
function registeredKey(key: ts.Expression): boolean {
  if (globalCall(key, 'Symbol', 'for')) return true;
  if (!ts.isCallExpression(key) || key.questionDotToken) return false;
  const name = closedName(key.expression);
  if (!name || storesOf(name).length !== 1 || !ts.isFunctionDeclaration(name.parent)) return false;
  const fn = name.parent;
  const statement = fn.body?.statements.at(0);
  return (
    !fn.asteriskToken &&
    !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
    !!statement &&
    fn.body?.statements.length === 1 &&
    ts.isReturnStatement(statement) &&
    !!statement.expression &&
    globalCall(statement.expression, 'Symbol', 'for')
  );
}

/** A symbol cannot name a text global. Keep checking the write itself and writes through the stored value. */
function symbolSlot(node: ts.Expression): boolean {
  if (!ts.isElementAccessExpression(node)) return false;
  const realm = constantValue(node.expression);
  if (!isGlobalName(realm, 'globalThis')) return false;
  const key = node.argumentExpression;
  if (ts.isCallExpression(key)) return registeredKey(key);
  const name = plainName(key);
  if (!name || storesOf(name).length !== 1) return false;
  const d = name.parent;
  if (ts.isVariableDeclaration(d)) return isConstant(d) && !!d.initializer && registeredKey(d.initializer);
  if (
    !ts.isParameter(d) ||
    d.initializer ||
    d.dotDotDotToken ||
    d.questionToken ||
    d.type?.kind !== ts.SyntaxKind.SymbolKeyword
  )
    return false;
  const fn = d.parent;
  if (!ts.isFunctionDeclaration(fn) || !fn.name || !ts.isSourceFile(fn.parent) || !staysModule(fn.parent)) return false;
  // External callers must satisfy the declared parameter type. Check calls we can see, including casts and spreads.
  if (fn.parameters[0]!.name.getText() === 'this') return false;
  const index = fn.parameters.indexOf(d);
  return namesOf(fn.parent)
    .get(fn.name.text)!
    .every((use) => {
      if (use === fn.name) return true;
      const call = use.parent;
      if (!ts.isCallExpression(call) || call.expression !== use || call.arguments.some(ts.isSpreadElement))
        return false;
      const arg = call.arguments.at(index);
      return !!arg && registeredKey(arg);
    });
}

/** A cleanup loop may delete a symbol with an application prefix. Well-known symbols have descriptions like Symbol.iterator. */
function symbolCleanup(call: ts.CallExpression, object: ts.Expression, key: ts.Expression): boolean {
  if (!globalCall(call, 'Reflect', 'deleteProperty') || !isGlobalName(constantValue(object), 'globalThis'))
    return false;
  const name = plainName(key);
  if (!name || !ts.isVariableDeclaration(name.parent) || !isConstant(name.parent)) return false;
  const loop = name.parent.parent.parent;
  if (
    !ts.isForOfStatement(loop) ||
    loop.awaitModifier ||
    !globalCall(loop.expression, 'Object', 'getOwnPropertySymbols')
  )
    return false;
  const statement = call.parent;
  if (!ts.isExpressionStatement(statement)) return false;
  const body = ts.isBlock(statement.parent) ? statement.parent : statement;
  const guard = body.parent;
  if (!ts.isIfStatement(guard) || guard.thenStatement !== body) return false;
  const test = guard.expression;
  if (
    !ts.isCallExpression(test) ||
    !ts.isPropertyAccessExpression(test.expression) ||
    test.expression.name.text !== 'startsWith'
  )
    return false;
  const description = test.expression.expression;
  if (
    !ts.isPropertyAccessExpression(description) ||
    description.name.text !== 'description' ||
    !ts.isIdentifier(description.expression) ||
    bindingOf(description.expression) !== name
  )
    return false;
  const prefix = test.arguments.at(0);
  if (!prefix || test.arguments.length !== 1) return false;
  const value = onlyValue(prefix);
  const text = ts.isStringLiteralLike(value) ? value.text : ts.isTemplateExpression(value) ? value.head.text : '';
  return !'Symbol.'.startsWith(text) && !text.startsWith('Symbol.');
}

/** Whether a value is an empty function, a method of `console`, or a variable that only ever holds such a method. */
function isQuiet(given: ts.Expression): boolean {
  if (isOutput(given)) return true;
  const name = closedName(unwrap(given));
  if (
    name &&
    storesOf(name).every(({ parent }) =>
      ts.isVariableDeclaration(parent)
        ? ts.isVariableStatement(parent.parent.parent) && (!parent.initializer || isOutput(parent.initializer))
        : ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          // Not a default in a pattern.
          !isStored(parent) &&
          isOutput(parent.right),
    )
  )
    return true;
  const fn = onlyValue(given);
  return (
    (ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) &&
    !fn.modifiers?.length &&
    !fn.asteriskToken &&
    fn.parameters.every((p) => ts.isIdentifier(p.name) && !p.initializer) &&
    !!fn.body &&
    ts.isBlock(fn.body) &&
    !fn.body.statements.length
  );
}

const callsAssign = (node: ts.Node): node is ts.CallExpression => {
  if (!ts.isCallExpression(node)) return false;
  const callee = onlyValue(node.expression);
  return (
    ts.isPropertyAccessExpression(callee) && callee.name.text === 'assign' && isGlobalName(callee.expression, 'Object')
  );
};
const definesConsole = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  reflected(node) === 'defineProperties' &&
  !!node.arguments[0] &&
  isGlobalName(unwrap(node.arguments[0]), 'console');

/** Whether an object literal, or a variable with one that no code can change, describes a property with a quiet value. */
function isQuietPart(given: ts.Expression): boolean {
  const object = onlyValue(given);
  if (!ts.isObjectLiteralExpression(object)) return false;
  const name = object === unwrap(given) ? undefined : closedName(unwrap(given));
  // Only these uses give no other code the object.
  const kept = (use: ts.Identifier) => {
    const { parent } = use;
    if (callsAssign(parent)) return parent.arguments.indexOf(use) > 0;
    const call = parent.parent.parent;
    return ts.isPropertyAssignment(parent) && definesConsole(call) && call.arguments[1] === parent.parent;
  };
  if (name && ts.getCombinedModifierFlags(name.parent as ts.Declaration)) return false;
  if (name)
    for (const use of namesOf(name.getSourceFile()).get(name.text)!)
      if (use !== name && bindingOf(use) === name && !kept(use)) return false;
  return object.properties.every((p) => {
    if (!ts.isPropertyAssignment(p)) return false;
    const key = memberKey(p.name);
    // Minified code writes `!0` for true.
    const flag = ts.isPrefixUnaryExpression(p.initializer) ? p.initializer.operand : p.initializer;
    return key === 'value'
      ? isQuiet(p.initializer)
      : ['configurable', 'enumerable', 'writable'].includes(key ?? '') &&
          (ts.isNumericLiteral(flag) ||
            flag.kind === ts.SyntaxKind.TrueKeyword ||
            flag.kind === ts.SyntaxKind.FalseKeyword);
  });
}

/**
 * Whether a call only turns methods of `console` off and on again, as React does. A method gives nothing and stores
 * nothing then, as before. With any other function a call of it could give or store a value that no check sees.
 */
function silencesConsole(call: ts.CallExpression): boolean {
  const methods = call.arguments[1];
  return (
    definesConsole(call) &&
    !!methods &&
    ts.isObjectLiteralExpression(methods) &&
    methods.properties.every((p) => {
      if (!ts.isPropertyAssignment(p) || !outputs.has(memberKey(p.name) ?? '')) return false;
      const given = unwrap(p.initializer);
      if (!callsAssign(given)) return isQuietPart(given);
      return ts.isObjectLiteralExpression(given.arguments[0] ?? given) && given.arguments.every(isQuietPart);
    })
  );
}

// A data descriptor written out in full cannot run code on a read.
export function dataDescriptor(node: ts.Expression | undefined) {
  return (
    !!node &&
    ts.isObjectLiteralExpression(node) &&
    node.properties.every(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        ['value', 'writable', 'enumerable', 'configurable'].includes(memberKey(p.name) ?? ''),
    )
  );
}

// The value that a descriptor gives a property.
function describedValue(node: ts.Expression | undefined): Stored {
  const value =
    node && ts.isObjectLiteralExpression(node)
      ? node.properties.filter(ts.isPropertyAssignment).find((p) => memberKey(p.name) === 'value')
      : undefined;
  return value?.initializer ?? 'unseen';
}

// Other assignment operators store a number or a string.
export const storing: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

// Contract functions that projections expand by name.
const contractFunctions = new Set(['old', 'implies', ...errorChecks]);

const confused = (name: string) => `The name ${name} would be confused with the contract function ${name}`;

/** A top-level function, variable or import that a contract would mistake for its own function. */
function contractName(file: ts.SourceFile) {
  for (const node of file.statements) {
    if (isEntryDeclaration(node)) continue;
    const declared: (ts.Node | undefined)[] = ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => d.name)
      : ts.isFunctionDeclaration(node)
        ? [node.name]
        : ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text !== '@verifyscript/core'
          ? [node.importClause?.name, ...importNames(node)]
          : [];
    for (const name of declared)
      if (name && ts.isIdentifier(name) && contractFunctions.has(name.text)) return name.text;
  }
}

/**
 * A binding in any scope, or a property of the global object, that has the name of a contract limit, in a file whose contracts may use limits.
 * Limits are replaced by name, so a contract would read the user's own `Int32` as the limit.
 */
export function ownLimit(file: ts.SourceFile, text = file.text): ts.Identifier | undefined {
  if (!text.includes('_VALUE')) return;
  const visit = (node: ts.Node): ts.Identifier | undefined =>
    ts.isIdentifier(node) && limitName.test(node.text) && (bindingName(node) || globalMember(node))
      ? node
      : ts.forEachChild(node, visit);
  return visit(file);
}

// Another way to write a global that a contract would read by its bare name.
const globalObjects = new Set(['globalThis', 'window', 'self', 'global']);
function globalMember(node: ts.Identifier) {
  const { parent } = node;
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.name === node &&
    ts.isIdentifier(parent.expression) &&
    globalObjects.has(parent.expression.text)
  );
}

// An import that keeps the name which this package gives to a contract function.
function coreImport(node: ts.Node) {
  const parent = node.parent;
  if (!ts.isImportSpecifier(parent) || parent.propertyName) return false;
  const { moduleSpecifier } = parent.parent.parent.parent as ts.ImportDeclaration;
  return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === '@verifyscript/core';
}

/**
 * The functions that the contracts of a file call by their bare name. The checker resolves the calls in a
 * contract on a top-level function, except for `implies`. A projection, like a class contract, reads every call by name.
 */
export function contractCalls(file: ts.SourceFile, byName: boolean) {
  const calls: { name: string; tag: ts.JSDocTag; host: ts.Node }[] = [];
  for (const statement of file.statements) {
    const members = ts.isClassDeclaration(statement) ? statement.members : [];
    for (const host of [statement, ...members])
      for (const tag of [...ts.getJSDocTags(host), ...bodyTags(host)]) {
        if (!['requires', 'ensures', 'invariant', 'decreases', 'assert'].includes(tag.tagName.text)) continue;
        for (const name of clauseCalls(tag))
          if (byName || ts.isClassDeclaration(statement) || name === 'implies') calls.push({ name, tag, host });
      }
  }
  return calls;
}

// A contract reads these by their name, also where a parameter has the name.
const reserved = new Set([...operations, ...errorChecks, 'implies', 'old']);

/** The parameters that a contract states to be functions without effects, as in `@pure test`. */
export const pureParameters = (fn: ts.Node): string[] =>
  ts
    .getJSDocTags(fn)
    .filter(({ tagName }) => tagName.text === 'pure')
    .map(({ comment }) => (ts.getTextOfJSDocComment(comment) ?? '').trim().split(/\s/)[0]!);

/** The tag that says that each call makes the object that it returns. */
export const freshTag = (fn: ts.Node) => ts.getJSDocTags(fn).find(({ tagName }) => tagName.text === 'fresh');

export const ownCall = (name: string) =>
  `Contracts cannot call ${name}, because the program declares or imports a value with that name`;

/**
 * A contract call whose name is bound at the top level or by a parameter.
 * Isolated top-level functions keep checked specification definitions in scope.
 */
export function ownFunction(file: ts.SourceFile, byName: boolean) {
  const calls = contractCalls(file, byName);
  if (!calls.length) return;
  const specs = new Set<string>();
  function collect(names: Set<string>, node: ts.Node, nested = false) {
    if (isEntryDeclaration(node)) return names;
    if (ts.isIdentifier(node) && (globalMember(node) || (!nested && bindingName(node) && !coreImport(node)))) {
      const fn = node.parent;
      if (
        byName &&
        ts.isFunctionDeclaration(fn) &&
        fn.name === node &&
        fn.body &&
        ts.isSourceFile(fn.parent) &&
        ts.getJSDocTags(fn).some((t) => t.tagName.text === 'spec')
      )
        specs.add(node.text);
      else names.add(node.text);
    }
    const scope = ts.isFunctionLike(node) || ts.isClassLike(node);
    // A truthy result would stop the walk at the first child.
    ts.forEachChild(node, (child) => void collect(names, child, nested || (scope && child !== node.name)));
    return names;
  }
  const module = collect(new Set(), file);
  return calls.find(({ name, host }) => {
    if (module.has(name) || (specs.has(name) && (!ts.isFunctionDeclaration(host) || reserved.has(name)))) return true;
    const fn = ts.isVariableStatement(host) ? host.declarationList.declarations[0]?.initializer : host;
    if (!fn || !ts.isFunctionLike(fn) || (pureParameters(fn).includes(name) && !reserved.has(name))) return false;
    return fn.parameters.some((p) => collect(new Set(), p).has(name));
  });
}

/** Values that a file declares for every other file. */
export function globalValues(file: ts.SourceFile): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const add = (name: ts.Node | undefined) => {
    if (name && ts.isIdentifier(name) && bindingName(name)) found.push(name);
  };
  const scan = (statements: readonly ts.Statement[], global: boolean) => {
    for (const node of statements) {
      if (ts.isModuleDeclaration(node) && node.flags & ts.NodeFlags.GlobalAugmentation && node.body)
        scan((node.body as ts.ModuleBlock).statements, true);
      else if (global && ts.isVariableStatement(node)) for (const d of node.declarationList.declarations) add(d.name);
      else if (global) add((node as ts.DeclarationStatement).name);
    }
  };
  scan(file.statements, !ts.isExternalModule(file));
  return found;
}

function importNames(node: ts.ImportDeclaration) {
  const bindings = node.importClause?.namedBindings;
  return bindings ? (ts.isNamedImports(bindings) ? bindings.elements.map((e) => e.name) : [bindings.name]) : [];
}

// An array or object literal on the left of an assignment or of `for ... of`, or what it assigns, as `n` in `({ n } = q)`.
export function isPattern(node: ts.Node): boolean {
  const write = writeAt(node);
  return (
    write?.kind === 'loop' ||
    (write?.kind === 'assignment' &&
      ts.isBinaryExpression(write.target.parent) &&
      write.target.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
}

/**
 * Reports each type name of a built-in that may mean something else in a file. The analysis reads type names as text, so
 * a checked file cannot declare such a type, or use the name for a type next to a local value: TypeScript also takes a
 * type from an `@enum` or a `require`.
 */
function ownTypes(file: ts.SourceFile, report: (node: ts.Node, message: string) => void) {
  const declares = (node: ts.Node) =>
    ts.isJSDocTypedefTag(node) ||
    ts.isJSDocCallbackTag(node) ||
    ts.isTypeParameterDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    !!ts.findAncestor(node, ts.isJSDocImportTag);
  for (const statement of [...file.statements, file.endOfFileToken]) {
    const bound = new Set<string>();
    const named: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
      // The members of `declare global` add to the built-in.
      if (ts.isModuleDeclaration(node) && node.flags & ts.NodeFlags.GlobalAugmentation) return;
      const unnamed = unnamedType(node);
      if (unnamed && intrinsics.has(unnamed.text)) report(unnamed, shadowed(unnamed.text));
      if (ts.isIdentifier(node) && intrinsics.has(node.text)) {
        if (declares(node.parent) && (node.parent as ts.NamedDeclaration).name === node)
          report(node, shadowed(node.text));
        if (bindingName(node)) bound.add(node.text);
        if (ts.isTypeReferenceNode(node.parent)) named.push(node);
      }
      node.getChildren(file).forEach(visit);
    };
    visit(statement);
    const use = named.find((name) => bound.has(name.text));
    if (use) report(use, shadowed(use.text));
  }
}

// Whether every value a body returns satisfies `test`.
export function returnsOnly(node: ts.Node, test: (value: ts.Expression) => boolean): boolean {
  if (ts.isReturnStatement(node)) return !node.expression || test(node.expression);
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return true;
  return !ts.forEachChild(node, (child) => !returnsOnly(child, test));
}

// Whether an identifier is used as a value: not called, not the object of a member access, and not only a name.
function valueUse(node: ts.Node) {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return !comparisons.has(parent.operatorToken.kind);
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node && ts.isIdentifier(node) && globalMember(node);
  return !(
    ts.isTypeNode(parent) ||
    ((ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent)) && parent.name === node) ||
    (ts.isEnumMember(parent) && parent.name === node) ||
    ts.isQualifiedName(parent) ||
    ts.isTypeOfExpression(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent) ||
    // An export can only name a declaration of a module.
    ts.isExportSpecifier(parent) ||
    // The name of an export of another module.
    (ts.isImportSpecifier(parent) && parent.propertyName === node) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isTypeElement(parent)) && parent.name === node)
  );
}

/** A use of `eval`, which can also give a function or a constant of the module another value. */
export const usesEval = (node: ts.Node): ts.Node | undefined =>
  ts.isIdentifier(node) && node.text === 'eval' && runsText(node) ? node : ts.forEachChild(node, usesEval);

/**
 * Code that can give a function or a constant of the module another value. The text that `Function` runs does not see
 * the names of a module, but it sees those of a script.
 */
export const replacesDeclarations = (
  node: ts.Node,
  script: boolean,
  trusted: ReadonlySet<ts.Node>,
): ts.Identifier | ts.WithStatement | undefined =>
  trusted.has(node)
    ? undefined
    : ts.isWithStatement(node) || (ts.isIdentifier(node) && (script || node.text === 'eval') && runsText(node))
      ? node
      : ts.forEachChild(node, (child) => replacesDeclarations(child, script, trusted));

// `eval` and `Function` run text that this package does not read.
export function runsText(node: ts.Identifier) {
  if (node.text === 'eval')
    return valueUse(node) || (ts.isCallExpression(node.parent) && node.parent.expression === node);
  return (
    node.text === 'Function' &&
    (valueUse(node) ||
      ts.isCallExpression(node.parent) ||
      ts.isNewExpression(node.parent) ||
      (ts.isExpressionWithTypeArguments(node.parent) && ts.isClassLike(node.parent.parent.parent)))
  );
}

const cache = new WeakMap<ts.SourceFile, ModuleWrites>();
export const shadowed = (name: string) => `Shadowed intrinsics are unsupported. Rename the variable ${name}`;
const replaced = (name: string) =>
  `Shadowed intrinsics are unsupported. This may replace ${name} or one of its members`;

/** Whether a node binds the name of a built-in. */
export const shadows = (node: ts.Node): node is ts.Identifier =>
  ts.isIdentifier(node) && intrinsics.has(node.text) && bindingName(node);

// Any code with one of these is checked, or stops the check of its file.
const contractTag = /@(?:requires|ensures|decreases|invariant|assert|snapshot|reads|writes|preserves)\b/;

// Whether only unchecked code can see a name: a parameter or a variable in a function without a contract. The
// members of a top-level class are out, because a checked method can expand them. `helper` rejects such a function.
function unchecked(name: ts.Identifier) {
  let node: ts.Node = name.parent;
  while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
  if (!ts.isParameter(node) && !ts.isVariableDeclaration(node)) return false;
  let local = false;
  for (; !ts.isSourceFile(node); node = node.parent) {
    local ||= ts.isFunctionLike(node);
    if (ts.isSourceFile(node.parent) && (ts.isClassDeclaration(node) || contractTag.test(node.getFullText())))
      return false;
  }
  return local;
}

/** What a file changes. It fails for a name that the check of the file itself would mistake for a built-in. */
export function moduleWrites(file: ts.SourceFile): ModuleWrites {
  const writes = foreignWrites(file);
  if (writes.shadowing[0]) throw writes.shadowing[0];
  return writes;
}

/** What a file changes. The names that a module declares or imports have no effect on other files. */
export function foreignWrites(file: ts.SourceFile): ModuleWrites {
  const writes = namedWrites(file);
  if (writes.text) throw writes.text;
  return writes;
}

/** What the code of a file names as changed. A text that it runs is assumed to change nothing. */
export function namedWrites(file: ts.SourceFile): ModuleWrites {
  const cached = cache.get(file);
  if (cached) return cached;
  const writes: ModuleWrites = {
    bindings: new Set(),
    moduleBindings: new Set(),
    properties: new Set(),
    foreign: new Map(),
    own: new Map(),
    computed: [],
    unnamed: [],
    stores: new Map(),
    added: new Map(),
    accessors: new Map(),
    redefined: new Map(),
    classes: [],
    globals: new Map(),
    refused: new Map(),
    shadowing: [],
  };
  const note = (node: ts.Node, message: string) => void writes.shadowing.push(new Unsupported(node, message));
  const declared = new Set<string>();

  // Code in a trusted body is no reason to refuse the file.
  let trusted: ts.Node | undefined;
  const reject = (node: ts.Node, message: string) => {
    if (!trusted) fail(node, message);
    if (!writes.refused.has(trusted)) writes.refused.set(trusted, new Unsupported(node, message));
  };
  const refuse = (changed: ReturnType<typeof builtin>) => {
    if (changed && !(isAccess(changed.parent) && isOwnMember(changed.parent))) reject(changed, replaced(changed.text));
  };
  const put = <T>(names: Map<string, T[]>, key: string, value: T) => names.set(key, [...(names.get(key) ?? []), value]);
  function property(key: string, object: ts.Expression, value?: Stored) {
    if (key === '__proto__') writes.changesPrototype = true;
    writes.properties.add(key);
    if (value) put(writes.stores, key, value);
    // A function can run a method of a class with itself as `this`.
    if (ownInstance(object) && key !== 'prototype') {
      // The object in a constructor or an initializer is a new one.
      const member = ts.findAncestor(object, ts.isClassElement)!;
      const isNew = ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member);
      writes.own.set(key, isNew && writes.own.get(key) !== false);
    }
    // As in `const modes = {}; modes.add = [1, 1]`. This object is no instance of a class. If a cast or a prototype
    // makes it one, a call of the member throws and gives no wrong result. A function there still counts.
    else if (isPlainValue(value) && key !== 'prototype' && isNewObject(object)) put(writes.added, key, object);
    else put(writes.foreign, key, object);
    // `window.one = one` keeps the function.
    if (!globalReceiver(object) || (value && value !== 'unseen' && value.getText() === key)) return;
    writes.globals.set(key, object);
    const replaces = (node: ts.Statement) => ts.isFunctionDeclaration(node) && node.name?.text === key;
    if (!ts.isExternalModule(file) && file.statements.some(replaces)) writes.moduleBindings.add(key);
  }
  function unknownNames(object: ts.Expression, accessors: boolean, source?: ts.Expression) {
    writes.unnamed.push(object);
    if (accessors) writes.changesPrototype = true;
    const name = className(object);
    if (!name) return;
    // A global that the file does not declare, such as `performance`, is a built-in object of the platform.
    const { parent } = name;
    const platform =
      isAccess(parent) && parent.expression !== name
        ? globalObject(parent.expression)
        : ts.isIdentifier(name) && !['exports', 'module'].includes(name.text) && isGlobal(name);
    if (platform) reject(name, replaced(name.text));
    writes.classes.push({ name, accessors, source });
  }
  /** A definition or a deletion, which can replace an accessor. It counts for one class if that is known. */
  function redefine(key: string, object: ts.Expression, accessors: boolean) {
    const named = className(object);
    const name = ownInstance(object) ? instanceClass(object)!.name : named && classBinding(named) && named;
    if (name) return writes.classes.push({ name, key, accessors });
    if (accessors) put(writes.accessors, key, object);
    if (accessors || !isNewObject(object)) put(writes.redefined, key, object);
  }
  function target(givenNode: ts.Expression, value?: Stored): void {
    const node = unwrap(givenNode);
    // A member of a local value still counts, as in `const Math = globalThis.Math; Math.max = f`.
    if (!keepsStack(node, value) && (!ts.isIdentifier(node) || !isOwnVariable(node))) {
      const changed = builtin(node);
      if (changed?.text !== 'globalThis' || !symbolSlot(node)) refuse(changed);
    }
    if (ts.isIdentifier(node)) {
      // A local variable can have the same spelling as a top-level function.
      // Keep ambiguous writes and writes to the module binding itself.
      writes.bindings.add(node.text);
      const binding = bindingOf(node);
      if (
        !binding ||
        (!ts.isParameter(binding.parent) && !ts.isVariableDeclaration(binding.parent)) ||
        !ts.findAncestor(binding, ts.isFunctionLike)
      )
        writes.moduleBindings.add(node.text);
    } else if (isAccess(node)) {
      const record = (key: string) => {
        if (key === '__proto__') unknownNames(node.expression, true);
        else property(key, node.expression, value);
      };
      if (ts.isPropertyAccessExpression(node)) return record(node.name.text);
      const key = constantKey(node.argumentExpression);
      if (key !== undefined) return record(key);
      // A write using a literal union can replace any member named by it.
      const index = unwrap(node.argumentExpression);
      const binding = ts.isIdentifier(index) && bindingOf(index)?.parent;
      const type = binding && (ts.isVariableDeclaration(binding) || ts.isParameter(binding)) && binding.type;
      if (type) {
        for (const part of ts.isUnionTypeNode(type) ? type.types : [type])
          if (ts.isLiteralTypeNode(part) && ts.isStringLiteralLike(part.literal)) record(part.literal.text);
      }
      writes.computed.push(node.expression);
      writes.unnamed.push(node.expression);
    } else if (ts.isArrayLiteralExpression(node)) node.elements.forEach((item) => target(item, 'unseen'));
    else if (ts.isSpreadElement(node)) target(node.expression, 'unseen');
    else if (ts.isBinaryExpression(node)) target(node.left, 'unseen');
    else if (ts.isObjectLiteralExpression(node))
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p)) target(p.initializer, 'unseen');
        else if (ts.isShorthandPropertyAssignment(p)) target(p.name);
        else if (ts.isSpreadAssignment(p)) target(p.expression, 'unseen');
      }
  }
  function remove(object: ts.Expression, key: string | undefined) {
    // An accessor is never a member of the instance.
    const node = unwrap(object);
    if (key !== undefined && isAccess(node) && accessKey(node)?.text === 'prototype') redefine(key, node, false);
  }
  // Object.assign, Object.defineProperty and their relatives.
  function reflective(call: ts.CallExpression) {
    const callee = call.expression;
    const old = isAccess(callee) && /^__define[GS]etter__$/.test(accessKey(callee)?.text ?? '');
    const [object, key, value] = old ? [callee.expression, call.arguments[0]] : call.arguments;
    const name = old ? 'defineProperty' : reflected(call);
    if (!name || !object || silencesConsole(call)) return;
    // Reflect.apply gives its second argument to the method as this. Reflect.construct gives
    // the constructor access to the third argument's prototype through new.target.
    const receiver = name === 'apply' ? key : name === 'construct' ? value : undefined;
    if (receiver) refuse(builtinReceiver(receiver));
    const change = (key: string | undefined, value?: Stored, accessor = false, source?: ts.Expression) => {
      if (!globalReceiver(object)) refuse(builtin(object, true));
      else if (key === undefined || intrinsics.has(key)) reject(object, replaced(key ?? object.getText()));
      if (key === undefined) return unknownNames(object, accessor, source);
      if (name !== 'assign' || !isNewObject(object)) property(key, object, value);
      else put(writes.added, key, object);
    };
    const define = (key: string | undefined, descriptor?: ts.Expression) => {
      change(key, describedValue(descriptor), true);
      if (key !== undefined) redefine(key, object, !dataDescriptor(descriptor));
    };
    const each = (list: ts.Expression | undefined, found: typeof define) => {
      // `Object.defineProperties(counter, members)` with a constant `members`, which other code can still change.
      const members = list && name !== 'assign' ? constantValue(list) : list;
      if (!members || !ts.isObjectLiteralExpression(members)) return found(undefined);
      if (members !== list) found(undefined);
      for (const p of members.properties)
        found(p.name && memberKey(p.name), ts.isPropertyAssignment(p) ? p.initializer : undefined);
    };
    const literal = key && constantKey(key);
    if (name === 'defineProperty') define(literal, value);
    else if (name === 'defineProperties') each(key, define);
    else if (name === 'setPrototypeOf') {
      define(undefined);
      // A member of a newly constructed prototype can replace a method even though setting
      // the member on the new object alone does not affect any built-in.
      const proto = key && constantValue(key);
      const cls = proto && ts.isNewExpression(proto) && classBinding(proto.expression);
      if (cls && ts.isClassLike(cls))
        for (const member of cls.members) {
          if (!member.name || ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) continue;
          const name = memberKey(member.name);
          if (name !== undefined) property(name, object, 'unseen');
        }
    } else if (name === 'set') change(literal, 'unseen');
    else if (name === 'deleteProperty') {
      remove(object, literal);
      if (key && symbolCleanup(call, object, key)) unknownNames(object, false);
      else change(literal);
    } else if (name === 'assign')
      for (const source of call.arguments.slice(1))
        each(source, (key, value) => change(key, value ?? 'unseen', false, source));
  }
  function variable(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) writes.moduleBindings.add(name.text);
    else for (const item of name.elements) if (ts.isBindingElement(item)) variable(item.name);
  }
  function visit(node: ts.Node): void {
    // Any name in it may be a property: `with (Q.prototype) { a = f; }`.
    if (ts.isWithStatement(node)) reject(node, replacesNames(node));
    // The checks below go by name, so they also apply to every use of a local name.
    if (shadows(node) && unchecked(node)) return;
    if (shadows(node)) {
      const local = !trusted && !isGlobal(node) && !ts.findAncestor(node, ts.isModuleDeclaration);
      (local ? note : reject)(node, shadowed(node.text));
    }
    if (ts.isIdentifier(node) && runsText(node)) {
      if (trusted) reject(node, replacesNames(node));
      else writes.text ??= new Unsupported(node, replacesNames(node));
    }
    const write = directWrite(node);
    if (write && !(ts.isBinaryExpression(node) && bindsItself(node))) {
      const member = unwrap(write.target);
      if (write.kind === 'delete' && isAccess(member)) remove(member.expression, accessKey(member)?.text);
      target(write.target, write.kind === 'loop' ? 'unseen' : write.value);
    }
    if (ts.isCallExpression(node)) reflective(node);
    if (ts.isNewExpression(node) && node.arguments?.length) {
      // A base constructor may return one of the arguments. The derived class initializes
      // its fields on that object, even if its constructor contains no explicit assignment.
      const cls = classBinding(node.expression);
      if (cls && ts.isClassLike(cls) && cls.heritageClauses)
        for (const arg of node.arguments) {
          const receiver = builtinReceiver(arg);
          if (receiver && baseReturnsValue(cls)) refuse(receiver);
        }
    }
    // A comparison such as `key === 'prototype'` gives nothing.
    const compared =
      !ts.isSourceFile(node) &&
      ts.isBinaryExpression(node.parent) &&
      /^[!=]==?$/.test(node.parent.operatorToken.getText());
    const named =
      ts.isIdentifier(node) &&
      (ts.isObjectLiteralElementLike(node.parent) || ts.isClassElement(node.parent)) &&
      node.parent.name === node;
    if ((ts.isStringLiteralLike(node) || named) && node.text === 'prototype' && !compared) writes.computed.push(node);
    // Scripts allow a second declaration of a function, and a nested one can
    // be hoisted over it.
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
      if (declared.has(node.name.text)) writes.moduleBindings.add(node.name.text);
      declared.add(node.name.text);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isVariableDeclarationList(node.parent) &&
      !(node.parent.flags & ts.NodeFlags.BlockScoped)
    )
      variable(node.name);
    const body = trustedBody(node);
    ts.forEachChild(node, (child) => {
      if (child === body) trusted = body;
      visit(child);
      if (child === body) trusted = undefined;
    });
  }
  const taken = contractName(file);
  if (taken) note(file, confused(taken));
  const limit = ownLimit(file);
  if (limit) fail(limit, confusedLimit(limit.text));
  const call = ownFunction(file, false);
  if (call) note(call.tag, ownCall(call.name));
  ownTypes(file, note);
  visit(file);
  for (const name of writes.moduleBindings) writes.bindings.add(name);
  cache.set(file, writes);
  return writes;
}

/** Refuse a file for code in a trusted body too, where nothing knows yet whether that function is accepted. */
export function refuseTrustedCode(file: ts.SourceFile) {
  for (const problem of moduleWrites(file).refused.values()) throw problem;
}
