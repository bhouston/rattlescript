import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { builtIn, javascriptFile } from './extensions.js';
import { hasContractTag } from './contract-expression.js';
import { foreignWrites, namedWrites, isAccess, isNewObject, memberKey, wrapper, unwrap } from './module-writes.js';
import { constantTable, resolveSymbol, valueSymbol, type Constants } from './module-scope.js';
import { bindingOf } from './scopes.js';
import { location, Unsupported } from './unsupported.js';
import { assigned, literalValue } from './untrusted.js';

// Code that no check reads can replace a built-in object or method, or a method of a checked class. `moduleWrites` finds
// what it changes. This finds the checked code that depends on it.

/**
 * The first use of a built-in object or method, of the iterator of an array or of a default, all of which other code can
 * replace.
 * The value of a constant can depend on one too. Operators, the length of an array or string and its elements are fixed.
 */
export function builtinUse(
  node: ts.Node,
  checker: ts.TypeChecker,
  constants: Constants,
  /** The names that are written, if only those can be replaced. `limits.max = 5` cannot change `Math.max`. */
  names?: { has(name: string): boolean },
  /** Whether no code that writes to the name can replace this declaration of it. */
  isKept: (declaration: ts.Declaration) => boolean = () => false,
): ts.Node | undefined {
  if (ts.isTypeNode(node)) return;
  // The question which declaration a name has takes time.
  if (names && !constants.size && ts.isIdentifier(node) && !names.has(node.text)) return;
  // A read of a missing field reaches Object.prototype, and code that only reads a table calls built-in methods.
  if (!names && constantTable(node, checker, constants)) return node;
  if (ts.isIdentifier(node) && !['undefined', 'NaN', 'Infinity'].includes(node.text)) {
    const declarations = valueSymbol(node, checker)?.declarations;
    if (declarations?.some((d) => d.getSourceFile().isDeclarationFile))
      return declarations.every(ownLength) ||
        (names && declarations.every(isKept)) ||
        (names && (!names.has(node.text) || isStatic(node)))
        ? undefined
        : node;
    const value = resolveSymbol(node, checker)?.valueDeclaration;
    if (value && value !== node.parent && ts.isVariableDeclaration(value) && constants.has(value) && value.initializer)
      return builtinUse(value.initializer, checker, constants, names, isKept) && node;
  }
  if (!names) {
    if (ts.isSpreadElement(node) || ts.isForOfStatement(node) || ts.isArrayBindingPattern(node)) return node;
    const field = inheritedField(node, checker);
    if (field) return field;
  }
  return ts.forEachChild(node, (child) => builtinUse(child, checker, constants, names, isKept));
}

const isStatic = ({ parent }: ts.Node) =>
  ts.isPropertyAccessExpression(parent) && ['Math', 'Number', 'Object'].includes(parent.expression.getText());

// The length of a typed array comes from an accessor of its prototype.
export const typedLength = (d: ts.Declaration) =>
  ts.isPropertySignature(d) &&
  d.name.getText() === 'length' &&
  ts.isInterfaceDeclaration(d.parent) &&
  /^((Uint|Int)(8|16|32)|Uint8Clamped|Float(16|32|64)|Big(Uint|Int)64)Array$/.test(d.parent.name.text) &&
  builtIn(d);

// Web IDL makes a writable attribute an accessor of the prototype. A dictionary can miss an optional field.
export const webAttribute = (d: ts.Declaration) => webDeclaration(d) && !(d as ts.PropertySignature).modifiers;

/** Whether TypeScript's own library declares a field for the DOM that is always there. */
export const webDeclaration = (d: ts.Declaration) =>
  ((ts.isPropertySignature(d) && !d.questionToken) || ts.isAccessor(d)) && webType(d);

/** Whether TypeScript's own library declares something for the DOM. */
export const webType = (d: ts.Declaration) =>
  builtIn(d) && /^lib\.(dom|webworker)\b/.test(basename(d.getSourceFile().fileName));

const ownLength = (d: ts.Declaration) =>
  ts.isPropertySignature(d) &&
  d.name.getText() === 'length' &&
  ts.isInterfaceDeclaration(d.parent) &&
  ['Array', 'ReadonlyArray', 'String'].includes(d.parent.name.text);

/** The name of a field that can be absent. An object without the field has the one of Object.prototype. */
function inheritedField(node: ts.Node, checker: ts.TypeChecker) {
  const optional = (symbol: ts.Symbol | undefined) => !!symbol && !!(symbol.flags & ts.SymbolFlags.Optional);
  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;
    if (node.initializer) return name;
    const key = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? undefined : memberKey(name);
    return key && optional(checker.getTypeAtLocation(node.parent).getProperty(key)) ? name : undefined;
  }
  if (!ts.isPropertyAccessExpression(node)) return;
  return optional(checker.getSymbolAtLocation(node.name)) ? node.name : undefined;
}

/** Fails at a syntax error, because the rest of such a file can be anything. */
export function readable(file: ts.SourceFile) {
  const [error] = (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (!error) return;
  const at = file.statements.find(({ end }) => end >= error.start!) ?? file.endOfFileToken;
  throw new Unsupported(at, `TS${error.code} ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
}

export function mayReplace({ node, message }: Unsupported) {
  const { file, line } = location(node);
  return `may be replaced by code that is not checked, at ${basename(file)}:${line}. ${message}`;
}

/**
 * Calls `found` for each name that code gives a value. TypeScript allows `(f as any) = g` for a function. In a script
 * a function in a block gives its value to the one of the file with the same name. A module is not told apart, since a
 * file with contracts can have an import that this package adds.
 */
export function assignments(node: ts.Node, found: (name: ts.Identifier) => void): void {
  if (ts.isIdentifier(node) && assigned(node)) found(node);
  if (
    ts.isFunctionDeclaration(node) &&
    node.name &&
    !ts.isSourceFile(node.parent) &&
    !ts.findAncestor(node.parent, ts.isFunctionLike)
  )
    found(node.name);
  ts.forEachChild(node, (child) => assignments(child, found));
}

/** A member of a class that a checked class uses, with the place in the checked class to report. */
export interface MemberUse {
  cls: ts.ClassDeclaration;
  key: string;
  /** A field. Only an accessor of a derived class changes how it is read. */
  data: boolean;
  /** Whether it is only used of the object that the method is called on. */
  self: boolean;
  /** Whether it is used through `super`, which no derived class can change. */
  above?: boolean;
  at: ts.Node;
}

/**
 * Tags of other tools, with prose, an example or a type. No contract is in their text. The text of any other tag counts
 * as code, so a new contract tag is read here without a change to this list.
 */
const proseTags = new Set(
  (
    'arg argument author category default defaultValue deprecated description document example link memberof param ' +
    'prop property remarks return returns see since summary template throws todo'
  ).split(' '),
);

const clauseTexts = new WeakMap<ts.ClassDeclaration, string>();
/** What the JSDoc comments of a class say apart from prose. It has at least the text of each clause, at any place. */
function clauseText(cls: ts.ClassDeclaration): string {
  let found = clauseTexts.get(cls);
  if (found === undefined) {
    const comments = cls.getFullText().match(/\/\*\*[\s\S]*?\*\//g) ?? [];
    const clauses = comments.flatMap((comment) => {
      const [statement] = ts.createSourceFile('comment.ts', comment + ';', ts.ScriptTarget.ES2022).statements;
      const doc = (statement as { jsDoc?: ts.JSDoc[] } | undefined)?.jsDoc?.[0];
      // The first `/**` of two is in a string or in prose, and what TypeScript makes of the text is no guide.
      if (!doc || comment.includes('/**', 1)) return comment;
      const tags = doc.tags ?? [];
      return tags.flatMap(({ pos, tagName }, i) =>
        proseTags.has(tagName.text) ? [] : comment.slice(pos, tags[i + 1]?.pos),
      );
    });
    clauseTexts.set(cls, (found = clauses.join('\n')));
  }
  return found;
}

/**
 * The other classes whose methods and accessors a checked class uses, also through another class, each with a place in
 * the checked class to report, and the members that it uses. A contract can only read a getter or a field. Comments have
 * no symbols, so that goes by name.
 */
export function usedClasses(user: ts.ClassDeclaration, checker: ts.TypeChecker, files: Iterable<ts.SourceFile>) {
  const found = new Map<ts.ClassDeclaration, ts.Node>();
  const members: MemberUse[] = [];
  const add = (d: ts.Declaration, key: string, self: boolean, at: ts.Node, above = false) => {
    const data = !ts.isMethodDeclaration(d) && !ts.isAccessor(d);
    // In JavaScript an assignment in the constructor declares a field.
    const cls = data ? ts.findAncestor(d, ts.isClassDeclaration) : d.parent;
    if (!cls || !ts.isClassDeclaration(cls) || cls.getSourceFile().isDeclarationFile) return;
    members.push({ cls, key, data, self, above, at });
    if (data || cls === user || found.has(cls)) return;
    found.set(cls, at);
    search(cls, at);
  };
  function search(cls: ts.ClassDeclaration, at?: ts.Node) {
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const above = node.expression.kind === ts.SyntaxKind.SuperKeyword;
        const self = above || node.expression.kind === ts.SyntaxKind.ThisKeyword;
        for (const d of checker.getSymbolAtLocation(node.name)?.declarations ?? [])
          add(d, node.name.text, self, at ?? node, above);
      }
      ts.forEachChild(node, visit);
    };
    visit(cls);
    const read = new Map<string, boolean>();
    for (const [, self, key] of clauseText(cls).matchAll(/(\bthis\s*)?\.\s*([\w$]+)/g))
      read.set(key!, !!self && read.get(key!) !== false);
    for (const [key, self] of read) members.push({ cls, key, data: true, self, at: at ?? cls });
    for (const file of read.size ? files : [])
      for (const other of file.statements)
        for (const member of ts.isClassDeclaration(other) ? other.members : [])
          if (ts.isGetAccessor(member) && read.has(member.name.getText()))
            add(member, member.name.getText(), read.get(member.name.getText())!, at ?? cls);
  }
  search(user);
  return { found, members };
}

/** A class in another file that overrides a member. */
export interface Overrider {
  /** The original source shows that this class directly extends the member's owner. */
  direct?: boolean;
  file: string;
  name: string;
  /** What to say about a use of the member, if the two contracts cannot be compared. */
  problem?: string;
}

/** A name for a member of a class in a file. */
export const memberPlace = (file: string, cls: ts.ClassDeclaration, key: string) =>
  [resolve(file), cls.name?.text, key].join('\0');

export const baseOf = (cls: ts.ClassLikeDeclaration) =>
  cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];

const derivedBySource = new WeakMap<ts.SourceFile, readonly ts.ClassLikeDeclaration[]>();

/** Every class of a file with a base class, also one in a function or an expression. */
export function derivedClasses(file: ts.SourceFile): readonly ts.ClassLikeDeclaration[] {
  const cached = derivedBySource.get(file);
  if (cached) return cached;
  const found: ts.ClassLikeDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node) && baseOf(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  derivedBySource.set(file, found);
  return found;
}

export const nameOf = (cls: ts.ClassLikeDeclaration) => cls.name?.text ?? 'a class without a name';
export const decorated = (node: ts.Node) => ts.canHaveDecorators(node) && !!ts.getDecorators(node)?.length;

/** Whether a `return` can end the constructor in a statement, any one or only one with or without a value. */
export const returns = (node: ts.Node, value?: boolean): boolean =>
  !ts.isFunctionLike(node) &&
  !ts.isClassLike(node) &&
  ((ts.isReturnStatement(node) && (value === undefined || value === !!node.expression)) ||
    !!ts.forEachChild(node, (child) => returns(child, value) || undefined));

export const constructorOf = (cls: ts.ClassLikeDeclaration) =>
  cls.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body);

/**
 * Whether the constructor returns a value, and each one is an instance that it got: `if (x instanceof C) return x;`, before any
 * use of `this`. Then `new C(...)` gives an object of the class, but not always a new one, and no object of a subclass.
 */
export function returnsGiven(cls: ts.ClassLikeDeclaration): boolean {
  const own = constructorOf(cls);
  const usesThis = (node: ts.Node, end: number): boolean =>
    node.pos < end &&
    (node.kind === ts.SyntaxKind.ThisKeyword ||
      node.kind === ts.SyntaxKind.SuperKeyword ||
      !!ts.forEachChild(node, (child) => usesThis(child, end) || undefined));
  const changes = (node: ts.Node, name: ts.Identifier): boolean =>
    (ts.isIdentifier(node) && assigned(node) && bindingOf(node) === name) ||
    !!ts.forEachChild(node, (child) => changes(child, name) || undefined);
  const isInstance = (node: ts.ReturnStatement): boolean => {
    const value = node.expression && unwrap(node.expression);
    const holder = ts.isBlock(node.parent) ? node.parent : node;
    const test = holder.parent;
    if (!value || !ts.isIdentifier(value) || !ts.isIfStatement(test) || test.thenStatement !== holder) return false;
    const condition = unwrap(test.expression);
    const binding = bindingOf(value);
    return (
      test.parent === own!.body &&
      ts.isBinaryExpression(condition) &&
      condition.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      ts.isIdentifier(condition.left) &&
      ts.isIdentifier(condition.right) &&
      !!cls.name &&
      bindingOf(condition.right) === cls.name &&
      !!binding &&
      ts.isParameter(binding.parent) &&
      binding.parent.parent === own &&
      bindingOf(condition.left) === binding &&
      !changes(own!, binding) &&
      !usesThis(own!, node.end)
    );
  };
  const given = (node: ts.Node): boolean =>
    ts.isReturnStatement(node)
      ? !node.expression || isInstance(node)
      : ts.isFunctionLike(node) ||
        ts.isClassLike(node) ||
        !ts.forEachChild(node, (child) => !given(child) || undefined);
  return (
    !!own &&
    returns(own.body!, true) &&
    given(own.body!) &&
    // The class can say itself what `instanceof` means, and the initializer of a field can keep the unfinished object.
    cls.members.every((m) =>
      isStaticMember(m)
        ? !m.name || !ts.isComputedPropertyName(m.name)
        : !ts.isPropertyDeclaration(m) || !m.initializer || !usesThis(m.initializer, m.end),
    )
  );
}

/**
 * Whether code of the project can change the answer of `instanceof`, so that `returnsGiven` says nothing about the object.
 * ponytail: any mention of the name counts. Look for the class that gets it if a project needs both.
 */
export const changesInstanceof = (files: readonly ts.SourceFile[]) =>
  files.some((file) => !file.isDeclarationFile && file.text.includes('hasInstance'));

export const instanceofChanged = (name: string) =>
  `The constructor of ${name} returns a value after a test with instanceof, and code of the project mentions Symbol.hasInstance, which can change that test`;

/** The class that a parameter of a constructor is no instance of where a name uses it, because the constructor has returned it. */
export function returnedBefore(use: ts.Identifier): ts.ClassLikeDeclaration | undefined {
  const name = bindingOf(use);
  const own = name && ts.isParameter(name.parent) && name.parent.parent;
  if (!own || !ts.isConstructorDeclaration(own) || !own.body || !returnsGiven(own.parent)) return;
  const returned = (node: ts.Node): boolean =>
    node.end < use.pos && ts.isReturnStatement(node)
      ? !!node.expression && bindingOf(unwrap(node.expression) as ts.Identifier) === name
      : !ts.isFunctionLike(node) && !!ts.forEachChild(node, (child) => returned(child) || undefined);
  return returned(own.body) ? own.parent : undefined;
}

/** A numeric wrapper can replace itself once by calling its own constructor with the flag cleared.
 * Both paths give an instance with the same field. A subclass cannot rely on getting a subclass instance. */
export function freshWrapper(cls: ts.ClassLikeDeclaration) {
  if (
    !ts.isClassDeclaration(cls) ||
    !ts.isSourceFile(cls.parent) ||
    !cls.name ||
    cls.heritageClauses ||
    decorated(cls) ||
    assignable(cls)
  )
    return;
  const ctor = constructorOf(cls);
  if (
    !ctor?.body ||
    hasContractTag(ctor) ||
    ctor.parameters.length !== 2 ||
    ctor.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || decorated(p)) ||
    cls.members.some((m) => m !== ctor && (!ts.isMethodDeclaration(m) || !ts.isIdentifier(m.name) || decorated(m)))
  )
    return;
  const [input, flag] = ctor.parameters;
  if (
    (input!.type ?? ts.getJSDocType(input!))?.kind !== ts.SyntaxKind.NumberKeyword ||
    (flag!.type ?? ts.getJSDocType(flag!))?.kind !== ts.SyntaxKind.BooleanKeyword
  )
    return;
  const [store, branch, ...rest] = ctor.body.statements;
  if (
    !store ||
    !ts.isExpressionStatement(store) ||
    !branch ||
    !ts.isIfStatement(branch) ||
    rest.length ||
    branch.elseStatement ||
    !ts.isIdentifier(branch.expression) ||
    bindingOf(branch.expression) !== flag!.name
  )
    return;
  const write = store.expression;
  if (
    !ts.isBinaryExpression(write) ||
    write.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(write.left) ||
    write.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(write.left.name) ||
    !ts.isIdentifier(write.right) ||
    bindingOf(write.right) !== input!.name
  )
    return;
  if (ts.getJSDocType(store)?.kind !== ts.SyntaxKind.NumberKeyword) return;
  const key = write.left.name.text;
  if (key === '__proto__' || key === 'constructor' || cls.members.some((m) => m.name?.getText() === key)) return;
  const arm = branch.thenStatement;
  const line = ts.isBlock(arm) && arm.statements.length === 1 ? arm.statements[0]! : arm;
  const value = ts.isReturnStatement(line) && line.expression;
  if (
    !value ||
    !ts.isNewExpression(value) ||
    !ts.isIdentifier(value.expression) ||
    bindingOf(value.expression) !== cls.name ||
    value.arguments?.length !== 2 ||
    value.arguments[1]!.kind !== ts.SyntaxKind.FalseKeyword
  )
    return;
  const arg = value.arguments[0]!;
  if (
    !ts.isPrefixUnaryExpression(arg) ||
    arg.operator !== ts.SyntaxKind.MinusToken ||
    !ts.isIdentifier(arg.operand) ||
    bindingOf(arg.operand) !== input!.name
  )
    return;
  return key;
}

/** Why the objects that `new` makes can be other ones than the class describes. */
export function replaced(cls: ts.ClassLikeDeclaration, given = false): string | undefined {
  if (decorated(cls)) return `${nameOf(cls)} has a decorator, which can replace the class`;
  const body = constructorOf(cls)?.body;
  if (body && returns(body, true) && !(given && (returnsGiven(cls) || freshWrapper(cls))))
    return `The constructor of ${nameOf(cls)} returns a value, which can be any object`;
}

/** Whether code can assign another value to the name of a declaration. */
function assignable({ name }: { name?: ts.Node }) {
  try {
    return !!name && (!ts.isIdentifier(name) || foreignWrites(name.getSourceFile()).bindings.has(name.text));
  } catch {
    // The file can run any text.
    return true;
  }
}

/** The argument that a call of a mixin extends, as in `mix(One)` with `const mix = (Base) => class extends Base {}`. */
function mixedIn(
  { expression: callee, arguments: args }: ts.CallExpression,
  checker: ts.TypeChecker,
  seen: readonly ts.Node[] = [],
): ts.Expression | undefined {
  // The type of another object says nothing about the function that it holds.
  if (ts.isPropertyAccessExpression(callee) ? !namesModule(callee.expression, checker) : !ts.isIdentifier(callee))
    return;
  const all = resolveSymbol(callee, checker)?.declarations ?? [];
  const d = all.length === 1 ? all[0]! : undefined;
  const constant = d && ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const;
  const fn = constant ? d.initializer && unwrap(d.initializer) : d;
  if (
    !fn ||
    seen.includes(fn) ||
    !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
    !fn.body
  )
    return;
  if (ts.isFunctionDeclaration(fn) && assignable(fn)) return;
  const statements = ts.isBlock(fn.body) ? fn.body.statements : [];
  const last = statements.at(-1);
  const value = ts.isBlock(fn.body) ? last && ts.isReturnStatement(last) && last.expression : fn.body;
  const result = value && unwrap(value);
  // The class can have a name first, as in `class Mixed extends Base {} return Mixed;`.
  const named = statements.length === 2 ? statements[0]! : undefined;
  const cls =
    named && ts.isClassDeclaration(named) && result && ts.isIdentifier(result) && result.text === named.name?.text
      ? named
      : statements.length < 2 && result && ts.isClassExpression(result) && result;
  if (!cls || replaced(cls)) return;
  const base = baseOf(cls)?.expression;
  if (!base) return;
  const expression = unwrap(base);
  const argument = ts.isCallExpression(expression) ? mixedIn(expression, checker, [...seen, fn]) : expression;
  const from = argument && resolveSymbol(unwrap(argument), checker)?.valueDeclaration;
  const at = fn.parameters.findIndex((param) => param === from);
  const param = fn.parameters[at];
  // No argument belongs to a parameter `this`.
  if (!param || fn.parameters.some(({ name }) => name.getText() === 'this')) return;
  if (param.dotDotDotToken || param.initializer || assignable(param) || args.some(ts.isSpreadElement)) return;
  return args[at];
}

/** Whether a declaration file gives the objects of a constructor a type of its own, as for `Error`. */
function makesPackageObjects(node: ts.Expression, checker: ts.TypeChecker) {
  const made = checker.getTypeAtLocation(node).getConstructSignatures();
  const own = (type: ts.Type) => {
    const declared = (type.symbol as ts.Symbol | undefined)?.declarations;
    return !!declared?.length && declared.every((d) => d.getSourceFile().isDeclarationFile);
  };
  return made.length > 0 && made.every((signature) => own(signature.getReturnType()));
}

/** Whether an expression names a module, or a namespace of a package. Another object with that type can have other values. */
function namesModule(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isPropertyAccessExpression(node) && !namesModule(node.expression, checker)) return false;
  const d = resolveSymbol(node, checker)?.declarations;
  return (
    !!d?.length &&
    d.every((d) => ts.isSourceFile(d) || (ts.isModuleDeclaration(d) && d.getSourceFile().isDeclarationFile))
  );
}

/** A fresh registry immediately before its use as a base. Neither const nor readonly
 * prevents an alias from replacing a member, so allow no intervening code. */
function freshBase(node: ts.PropertyAccessExpression, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(node.expression) || !ts.isExpressionWithTypeArguments(node.parent)) return;
  const cls = node.parent.parent.parent;
  if (!ts.isClassDeclaration(cls) || !ts.isSourceFile(cls.parent) || baseOf(cls)?.expression !== node || decorated(cls))
    return;
  const statements = cls.parent.statements;
  let i = statements.indexOf(cls) - 1;
  while (i >= 0 && ts.isEmptyStatement(statements[i]!)) i--;
  const before = statements[i];
  const owner = resolveSymbol(node.expression, checker)?.valueDeclaration;
  if (!before || !owner) return;
  if (ts.isClassDeclaration(owner) && before === owner && !decorated(owner) && !baseOf(owner)) {
    const [field, ...others] = owner.members;
    if (
      !field ||
      others.length ||
      !ts.isPropertyDeclaration(field) ||
      decorated(field) ||
      !ts.isIdentifier(field.name) ||
      field.name.text !== node.name.text
    )
      return;
    const flags = ts.getCombinedModifierFlags(field);
    if (
      flags & ts.ModifierFlags.Static &&
      flags & ts.ModifierFlags.Readonly &&
      field.initializer &&
      ts.isIdentifier(field.initializer)
    )
      return field.initializer;
  }
  if (
    !ts.isVariableDeclaration(owner) ||
    !ts.isVariableStatement(before) ||
    owner.parent !== before.declarationList ||
    !(owner.parent.flags & ts.NodeFlags.Const) ||
    owner.parent.declarations.length !== 1 ||
    !ts.isIdentifier(owner.name) ||
    !owner.initializer ||
    !ts.isObjectLiteralExpression(owner.initializer)
  )
    return;
  let found: ts.Identifier | undefined;
  for (const field of owner.initializer.properties) {
    if (!ts.isShorthandPropertyAssignment(field) && !ts.isPropertyAssignment(field)) return;
    const value = ts.isShorthandPropertyAssignment(field) ? field.name : field.initializer;
    if (!ts.isIdentifier(value) || !ts.isIdentifier(field.name) || field.name.text === '__proto__') return;
    if (field.name.text !== node.name.text) continue;
    if (found) return;
    found = value;
  }
  return found;
}

/**
 * The classes that an expression can give, or undefined if the code does not show them. A class of the language or of a
 * package is `other`, since it does not derive from those of the program. A type does not count, because it can be
 * wider than the value, as in `const X: typeof A = B`.
 */
export function classesIn(
  node: ts.Expression,
  checker: ts.TypeChecker,
  seen: readonly ts.Node[] = [],
): (ts.ClassLikeDeclaration | 'other')[] | undefined {
  const all = (nodes: readonly ts.Expression[]) => {
    const found = nodes.map((part) => classesIn(part, checker, seen));
    return found.every((part) => !!part) ? found.flat() : undefined;
  };
  if (ts.isClassExpression(node)) return replaced(node) ? undefined : [node];
  if (wrapper(node)) return classesIn(node.expression, checker, seen);
  if (ts.isConditionalExpression(node)) return all([node.whenTrue, node.whenFalse]);
  if (node.kind === ts.SyntaxKind.NullKeyword) return ['other'];
  if (ts.isCallExpression(node)) {
    const base = mixedIn(node, checker);
    return base && classesIn(base, checker, seen);
  }
  if (ts.isPropertyAccessExpression(node) && !namesModule(node.expression, checker)) {
    const value = freshBase(node, checker);
    return value && classesIn(value, checker, seen);
  }
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return;
  const symbol = resolveSymbol(node, checker);
  const d = symbol?.valueDeclaration ?? symbol?.declarations?.find(ts.isExportAssignment);
  if (!d || seen.includes(d)) return;
  if (d.getSourceFile().isDeclarationFile)
    return ts.isClassDeclaration(d) || makesPackageObjects(node, checker) ? ['other'] : undefined;
  if (ts.isClassDeclaration(d)) return replaced(d) || assignable(d) ? undefined : [d];
  if (ts.isExportAssignment(d)) return classesIn(d.expression, checker, [...seen, d]);
  const fixed = ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const;
  return fixed && d.initializer && ts.isIdentifier(d.name)
    ? classesIn(d.initializer, checker, [...seen, d])
    : undefined;
}

const derivations = new WeakMap<ts.TypeChecker, Map<ts.ClassLikeDeclaration, Map<ts.ClassLikeDeclaration, boolean>>>();
/** Whether a class derives from another one. A base class that the code does not show may be any class. */
export function mayDerive(cls: ts.ClassLikeDeclaration, from: ts.ClassLikeDeclaration, checker: ts.TypeChecker) {
  const all = derivations.get(checker) ?? new Map<ts.ClassLikeDeclaration, Map<ts.ClassLikeDeclaration, boolean>>();
  derivations.set(checker, all);
  const known = all.get(cls) ?? new Map<ts.ClassLikeDeclaration, boolean>();
  all.set(cls, known);
  const found = known.get(from) ?? reaches(cls, from, checker, []);
  known.set(from, found);
  return found;
}

function reaches(
  cls: ts.ClassLikeDeclaration,
  from: ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
  above: readonly ts.Node[],
): boolean {
  const base = baseOf(cls);
  const classes = base ? classesIn(base.expression, checker) : [];
  // A class that derives from itself is an error, which TypeScript reports.
  if (!classes || above.includes(cls)) return true;
  return classes.some((c) => c !== 'other' && (c === from || reaches(c, from, checker, [...above, cls])));
}

const isStaticMember = (member: ts.ClassElement) =>
  ts.isClassStaticBlockDeclaration(member) || !!(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static);

/** Whether code uses `this` other than as `this.member` or `new this()`, so that any code can get the object. */
const passesThis = (node: ts.Node): boolean =>
  ((node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) &&
    !ts.isPropertyAccessExpression(node.parent) &&
    !ts.isNewExpression(node.parent)) ||
  !!ts.forEachChild(node, (child) => passesThis(child) || undefined);

/** Whether a use of the name of a class gives the class to no other code, and to no other name. */
function keepsClass(name: ts.Expression): boolean {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === name || keepsClass(parent);
  return (
    (ts.isClassDeclaration(parent) &&
      !(ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Default) &&
      parent.name === name) ||
    (ts.isNewExpression(parent) && parent.expression === name) ||
    ts.isExpressionWithTypeArguments(parent) ||
    (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) ||
    ((ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) && !parent.propertyName)
  );
}

/**
 * Every value that the program gives a static field, or undefined if the code does not show them all. Every store under
 * the name of the field counts, on any object. Code that gets the class as a value could store under a calculated key.
 */
function staticValues(field: ts.PropertyDeclaration, files: readonly ts.SourceFile[], checker: ts.TypeChecker) {
  const key = memberKey(field.name);
  const owner = field.parent;
  if (key === undefined || !ts.isClassDeclaration(owner) || !owner.name) return;
  const { text } = owner.name;
  const chain: ts.ClassLikeDeclaration[] = [owner];
  for (const cls of chain) {
    const hides = (member: ts.ClassElement) => {
      const name = member.name && memberKey(member.name);
      const other = ts.isAccessor(member) || decorated(member);
      return (member.name && (name === undefined || (name === key && other))) || passesThis(member);
    };
    if (cls.members.some((member) => isStaticMember(member) && hides(member))) return;
    const base = baseOf(cls);
    const classes = base ? classesIn(base.expression, checker) : [];
    if (!classes) return;
    for (const c of classes) if (c !== 'other' && !chain.includes(c)) chain.push(c);
  }
  const values: ts.Expression[] = [];
  /** Whether a part of a file leaves every value of the field known. */
  const known = (node: ts.Node): boolean => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
    if (ts.isIdentifier(node) && node.text === text && !keepsClass(node)) return false;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      if (node.argumentExpression.text === text) return false;
    if (ts.isPropertyDeclaration(node) && isStaticMember(node) && node.initializer)
      if (memberKey(node.name) === key) values.push(node.initializer);
    return !ts.forEachChild(node, (child) => !known(child) || undefined);
  };
  /** Whether a store is a statement such as `Texture.EMPTY = value`. */
  const plain = ({ parent: access }: ts.Expression) => {
    const store = access.parent;
    if (!isAccess(access) || !ts.isBinaryExpression(store) || !ts.isExpressionStatement(store.parent)) return false;
    if (store.left !== access || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    values.push(store.right);
    return true;
  };
  try {
    return files.every((file) => known(file) && (foreignWrites(file).foreign.get(key) ?? []).every(plain))
      ? values
      : undefined;
  } catch {
    // The file replaces a built-in or runs a text, which can do anything.
    return;
  }
}

/** Whether the code of a class is not there, as in `declare class Counter`. */
const declared = (cls: ts.ClassLikeDeclaration) =>
  cls.getSourceFile().isDeclarationFile ||
  !!ts.findAncestor(cls, (at) => ts.canHaveModifiers(at) && !!at.modifiers?.some(isDeclare));
const isDeclare = ({ kind }: ts.ModifierLike) => kind === ts.SyntaxKind.DeclareKeyword;

/**
 * Whether no base class of a package gets a value, which it could return in place of a new object. The code shows every
 * other base class.
 */
function makesItsObjects(cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker): boolean {
  if (declared(cls)) return false;
  const base = baseOf(cls)?.expression;
  if (!base) return true;
  const withoutArguments = (node: ts.Node): boolean =>
    !(ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword && node.arguments.length) &&
    !ts.forEachChild(node, (child) => !withoutArguments(child) || undefined);
  const own = constructorOf(cls);
  return !!classesIn(base, checker)?.every((c) =>
    c === 'other' || declared(c)
      ? !!own && !ts.isCallExpression(unwrap(base)) && withoutArguments(own)
      : makesItsObjects(c, checker),
  );
}

/**
 * Finds the objects that `new` of a class makes, if that class is unrelated to a given one: `this` in its constructor, a
 * constant and a static field. The type of an object shows nothing, because a cast, a type predicate, `any` or the shape
 * of an object can give it the type of another class.
 */
export function unrelatedObjects(files: readonly ts.SourceFile[], checker: ts.TypeChecker) {
  const fields = new Map<ts.PropertyDeclaration, ts.Expression[] | undefined>();
  const valuesOf = (field: ts.PropertyDeclaration) => {
    if (!fields.has(field)) fields.set(field, staticValues(field, files, checker));
    return fields.get(field);
  };
  // The search for a base class also refuses one whose constructor returns a value.
  const unrelated = (made: ts.ClassLikeDeclaration, cls: ts.ClassDeclaration) =>
    made !== cls &&
    !replaced(made) &&
    !mayDerive(made, cls, checker) &&
    !mayDerive(cls, made, checker) &&
    makesItsObjects(made, checker);
  return (object: ts.Expression, cls: ts.ClassDeclaration): boolean => {
    const node = unwrap(object);
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const scope = ts.findAncestor(
        node,
        (at) => ts.isClassElement(at) || (ts.isFunctionLike(at) && !ts.isArrowFunction(at)),
      );
      return !!scope && ts.isConstructorDeclaration(scope) && unrelated(scope.parent, cls);
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
    const d = resolveSymbol(node, checker)?.valueDeclaration;
    let values: readonly ts.Expression[] | undefined;
    if (ts.isIdentifier(node)) {
      if (d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && d.initializer)
        values = ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? [d.initializer] : undefined;
    } else if (d && ts.isPropertyDeclaration(d) && isStaticMember(d)) {
      // The type of another object can be the one of the class.
      const holders = classesIn(node.expression, checker);
      if (holders?.length === 1 && holders[0] === d.parent) values = valuesOf(d);
    }
    if (!values?.length) return false;
    return values.every((value) => {
      const made = unwrap(value);
      const classes = ts.isNewExpression(made) ? classesIn(made.expression, checker) : undefined;
      return !!classes?.every((c) => c !== 'other' && unrelated(c, cls));
    });
  };
}

/** Whether every object of a class is one of another class, which the values of the base classes show. */
export function derives(
  cls: ts.ClassLikeDeclaration,
  from: ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
  above: readonly ts.Node[] = [],
): boolean {
  const base = baseOf(cls);
  const classes = base && !replaced(cls) && !above.includes(cls) && classesIn(base.expression, checker);
  return !!classes && classes.every((c) => c !== 'other' && (c === from || derives(c, from, checker, [...above, cls])));
}

/** Why a class may derive from any class, as the end of a message. */
export function unseenBase(
  cls: ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
  above: readonly ts.Node[] = [],
): string {
  const base = baseOf(cls);
  if (!base || above.includes(cls)) return '';
  const classes = classesIn(base.expression, checker);
  if (classes)
    return classes.map((c) => c !== 'other' && unseenBase(c, checker, [...above, cls])).find((text) => !!text) || '';
  return `. The code does not show which class ${base.expression.getText()} is, the base of ${cls.name?.text ?? 'a class expression'}`;
}

/** Whether a class and its base class both have a contract for a method or a getter, so that the two can be compared. */
export function comparable(cls: ts.ClassLikeDeclaration, { cls: base, key }: MemberUse) {
  const kind = (of: ts.ClassLikeDeclaration) => {
    const members = of.members.filter((m) => m.name && (memberKey(m.name) ?? key) === key);
    const [found, ...more] = members.filter((m) => !ts.isSetAccessorDeclaration(m));
    const read = found && (ts.isMethodDeclaration(found) || ts.isGetAccessorDeclaration(found));
    return !more.length && read && !!found.body && hasContractTag(found) ? found.kind : undefined;
  };
  const own = kind(cls);
  return !!cls.name && ts.isClassDeclaration(cls) && ts.isSourceFile(cls.parent) && !!own && own === kind(base);
}

/** Whether a derived class declares another member in place of one that a checked class uses. */
export const overrides = (cls: ts.ClassLikeDeclaration, { key, data, above }: MemberUse) =>
  !above &&
  cls.members.some(
    (m) =>
      m.name &&
      !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) &&
      !(data && ts.isPropertyDeclaration(m)) &&
      (memberKey(m.name) ?? key) === key,
  );

/** Whether each `this` in a static member reads a member or calls a method of the class that runs it, and why not. */
export function strayThis(member: ts.ClassElement): string | undefined {
  const stray = (node: ts.Node): boolean => {
    if (node.kind === ts.SyntaxKind.SuperKeyword) return true;
    if (node.kind === ts.SyntaxKind.ThisKeyword && ts.isNewExpression(node.parent) && node.parent.expression === node)
      return false;
    if (node.kind === ts.SyntaxKind.ThisKeyword)
      return (
        !ts.isPropertyAccessExpression(node.parent) ||
        assigned(node.parent) ||
        ts.isDeleteExpression(node.parent.parent)
      );
    // Another function has its own `this`.
    if (node !== member && ts.isFunctionLike(node) && !ts.isArrowFunction(node))
      return !!ts.forEachChild(node, function find(n): boolean {
        return n.kind === ts.SyntaxKind.ThisKeyword || !!ts.forEachChild(n, find);
      });
    return !!ts.forEachChild(node, stray);
  };
  return ts.forEachChild(member, stray)
    ? 'A static method can use this only to read a static field or to call a static method, as in this.size'
    : undefined;
}

/** Direct replacements can change the result of Object.hasOwn on a fresh receiver. */
export function hasOwnChanged(files: Iterable<ts.SourceFile>) {
  for (const file of files) {
    if (file.isDeclarationFile) continue;
    try {
      const writes = namedWrites(file);
      if (writes.properties.has('hasOwn') || writes.bindings.has('Object')) return true;
    } catch (error) {
      if (error instanceof Unsupported) return true;
      throw error;
    }
  }
  return false;
}

/** A private counter initialized before any static code and written only by its own increment. */
export function privateCounter({ cls, files, stored }: StaticScope, name: string) {
  if (!stored || !cls.name || javascriptFile.test(cls.getSourceFile().fileName) || decorated(cls)) return;
  const members = cls.members.filter((m) => isStaticMember(m) && m.name && memberKey(m.name) === name);
  const method = members[0];
  if (
    members.length !== 1 ||
    !method ||
    !ts.isMethodDeclaration(method) ||
    !method.body ||
    method.parameters.length ||
    decorated(method)
  )
    return;
  const statements = method.body.statements;
  const [first, second, last] = statements;
  let read: ts.Expression, write: ts.Expression;
  if (
    statements.length === 1 &&
    first &&
    ts.isReturnStatement(first) &&
    first.expression &&
    ts.isPostfixUnaryExpression(first.expression) &&
    first.expression.operator === ts.SyntaxKind.PlusPlusToken
  ) {
    read = write = first.expression.operand;
  } else {
    if (
      statements.length !== 3 ||
      !first ||
      !ts.isVariableStatement(first) ||
      !(first.declarationList.flags & ts.NodeFlags.Const) ||
      first.declarationList.declarations.length !== 1 ||
      !second ||
      !ts.isExpressionStatement(second) ||
      !ts.isBinaryExpression(second.expression) ||
      second.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !last ||
      !ts.isReturnStatement(last) ||
      !last.expression ||
      !ts.isIdentifier(last.expression)
    )
      return;
    const id = first.declarationList.declarations[0]!;
    const sum = second.expression.right;
    if (
      !ts.isIdentifier(id.name) ||
      !id.initializer ||
      last.expression.text !== id.name.text ||
      !ts.isBinaryExpression(sum) ||
      sum.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
      !ts.isIdentifier(sum.left) ||
      sum.left.text !== id.name.text ||
      !ts.isNumericLiteral(sum.right) ||
      sum.right.text !== '1'
    )
      return;
    read = id.initializer;
    write = second.expression.left;
  }
  if (
    !ts.isPropertyAccessExpression(read) ||
    !ts.isPropertyAccessExpression(write) ||
    !ts.isIdentifier(read.expression) ||
    bindingOf(read.expression) !== cls.name ||
    !ts.isIdentifier(write.expression) ||
    bindingOf(write.expression) !== cls.name ||
    read.name.text !== write.name.text
  )
    return;
  const key = read.name.text;
  const field = cls.members[0];
  if (
    !field ||
    !ts.isPropertyDeclaration(field) ||
    !isStaticMember(field) ||
    !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Private) ||
    !ts.isIdentifier(field.name) ||
    field.name.text !== key ||
    !field.initializer ||
    !ts.isNumericLiteral(field.initializer) ||
    decorated(field) ||
    cls.members.some((m) => m !== field && isStaticMember(m) && m.name && (memberKey(m.name) ?? key) === key)
  )
    return;
  const target = write.expression;
  for (const file of files) {
    const writes = foreignWrites(file);
    if (
      writes.unnamed.length ||
      writes.accessors.has(key) ||
      writes.redefined.has(key) ||
      writes.foreign.get(key)?.some((object) => object !== target)
    )
      return;
  }
  return cls.name.text + '.' + key;
}

/** What a search for the changes of static members looks at. An isolated check knows no types, so any object can be the class. */
export interface StaticScope {
  /** The class as the user wrote it. The JavaScript form of a TypeScript class has no values of static fields. */
  cls: ts.ClassDeclaration;
  files: readonly ts.SourceFile[];
  /** A store that can change a static member of the class or of a subclass. */
  stored?: (key: string) => ts.Node | undefined;
  /** Whether a class can be a subclass. */
  derives?: (other: ts.ClassLikeDeclaration) => boolean;
}

/**
 * Why a static member may not be the one that its class declares: code can write to it, or, if code reads it from `this`,
 * a subclass has its own.
 */
export function staticChange(
  { cls, files, stored, derives = () => true }: StaticScope,
  key: string,
  inherited: boolean,
): string | undefined {
  const byName = () =>
    files
      .map(foreignWrites)
      .flatMap(({ foreign, unnamed }) => [...(foreign.get(key) ?? []), ...unnamed])
      .find((object) => !isNewObject(object));
  const at = stored ? stored(key) : byName();
  if (at) return `code in ${basename(at.getSourceFile().fileName)}:${location(at).line} can change it`;
  for (const file of files) {
    const name = basename(file.fileName);
    const own = (m: ts.ClassElement) =>
      ts.isClassStaticBlockDeclaration(m) || (isStaticMember(m) && !!m.name && (memberKey(m.name) ?? key) === key);
    const other = inherited && derivedClasses(file).find((c) => c !== cls && c.members.some(own) && derives(c));
    if (other) return `${nameOf(other)} in ${name} can have its own. Use ${nameOf(cls)}.${key} in place of this.${key}`;
  }
}

// In isolated JavaScript, a client must leave a constant alone after module initialization.
// There must be no opportunity to use the class between its definition and the store.
function assignedConstant({ cls, files, stored }: StaticScope, key: string) {
  const file = cls.getSourceFile();
  if (
    stored ||
    !javascriptFile.test(file.fileName) ||
    !ts.isExternalModule(file) ||
    cls.parent !== file ||
    !cls.name ||
    cls.heritageClauses ||
    !/^[A-Z][A-Z_0-9]*$/.test(key) ||
    decorated(cls) ||
    cls.members.some(
      (m) => isStaticMember(m) || ts.isClassStaticBlockDeclaration(m) || (m.name && ts.isComputedPropertyName(m.name)),
    )
  )
    return;
  const next = file.statements[file.statements.indexOf(cls) + 1];
  if (!next || !ts.isExpressionStatement(next)) return;
  const store = next.expression;
  if (
    !ts.isBinaryExpression(store) ||
    store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(store.left) ||
    store.left.name.text !== key ||
    !ts.isIdentifier(store.left.expression) ||
    bindingOf(store.left.expression) !== cls.name ||
    !literalValue(store.right) ||
    ts.isRegularExpressionLiteral(store.right)
  )
    return;
  const target = store.left.expression;
  for (const source of files) {
    const writes = foreignWrites(source);
    if (
      writes.unnamed.length ||
      writes.changesPrototype ||
      writes.accessors.has(key) ||
      writes.foreign.get(key)?.some((object) => object !== target)
    )
      return;
  }
  return store.right.getText();
}

/** The text of the literal that a static field always has as its value. Undefined if the class has no such field. */
export function staticValue(scope: StaticScope, key: string, inherited: boolean): string | undefined {
  const { cls } = scope;
  const statics = cls.members.filter(isStaticMember);
  const at = statics.findIndex((m) => m.name && ts.isIdentifier(m.name) && m.name.text === key);
  const field = statics[at];
  if (!field && !inherited) return assignedConstant(scope, key);
  if (!field || !ts.isPropertyDeclaration(field)) return;
  const label = `${nameOf(cls)}.${key}`;
  // An earlier initializer can call a method before this field has its value.
  const simple = (m: ts.ClassElement) =>
    ts.isMethodDeclaration(m) || (ts.isPropertyDeclaration(m) && !!m.initializer && literalValue(m.initializer));
  if (
    !field.initializer ||
    ts.isRegularExpressionLiteral(field.initializer) ||
    !statics.slice(0, at + 1).every(simple) ||
    statics.some((m) => m !== field && (memberKey(m.name!) ?? key) === key) ||
    [cls, field].some(decorated)
  )
    throw new Error(
      `The value of ${label} is unknown here. It needs a number, a string or a boolean as its value, and so does each static field before it`,
    );
  // Code outside the check can use the class.
  if (
    !(ts.getCombinedModifierFlags(field) & (ts.ModifierFlags.Readonly | ts.ModifierFlags.Private)) &&
    !ts.getJSDocReadonlyTag(field)
  )
    throw new Error(
      `The value of ${label} is unknown here, because code in another file can change it. Declare it as ${javascriptFile.test(cls.getSourceFile().fileName) ? '`@readonly`' : '`static readonly`'}`,
    );
  const change = staticChange(scope, key, inherited);
  if (change) throw new Error(`The value of ${label} is unknown here, because ${change}`);
  return field.initializer.getText();
}

/** A private list with no access to the array itself. Readonly alone would still allow a push through an alias. */
export function staticStrings(scope: StaticScope, key: string): string[] | undefined {
  const { cls, files } = scope;
  const field = cls.members.find((m) => isStaticMember(m) && m.name && memberKey(m.name) === key);
  if (
    !field ||
    !ts.isPropertyDeclaration(field) ||
    !field.initializer ||
    !ts.isArrayLiteralExpression(field.initializer)
  )
    return;
  const elements = [...field.initializer.elements];
  const flags = ts.getCombinedModifierFlags(field);
  if (
    !(flags & ts.ModifierFlags.Private) ||
    !(flags & ts.ModifierFlags.Readonly) ||
    !elements.length ||
    !elements.every(ts.isStringLiteral) ||
    [cls, field].some(decorated) ||
    cls.members.some(
      (m) =>
        isStaticMember(m) &&
        m !== field &&
        (!ts.isMethodDeclaration(m) || !ts.isIdentifier(m.name) || m.name.text === key || decorated(m)),
    ) ||
    staticChange(scope, key, true)
  )
    return;
  const escape = (node: ts.Node): boolean => {
    if (node === field || ts.isTypeNode(node)) return false;
    if (ts.isIdentifier(node) && node.text === key) {
      const read = node.parent;
      if (
        !ts.isPropertyAccessExpression(read) ||
        read.name !== node ||
        read.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        ts.findAncestor(read, ts.isClassLike) !== cls
      )
        return true;
      const use = read.parent;
      if (ts.isSpreadElement(use) && ts.isArrayLiteralExpression(use.parent)) return false;
      return !(
        ts.isPropertyAccessExpression(use) &&
        use.name.text === 'includes' &&
        ts.isCallExpression(use.parent) &&
        use.parent.expression === use
      );
    }
    // A computed key or reflection can read a private TypeScript field at run time.
    if (
      (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression)) ||
      (ts.isStringLiteral(node) && node.text === key) ||
      ts.isSpreadAssignment(node) ||
      ts.isObjectBindingPattern(node) ||
      (ts.isIdentifier(node) && ['Object', 'Reflect', 'eval', 'Function'].includes(node.text))
    )
      return true;
    return ts.forEachChild(node, escape) === true;
  };
  if (files.some((file) => foreignWrites(file).properties.has('includes') || escape(file))) return;
  return elements.map((e) => e.text);
}
