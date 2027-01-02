import ts from 'typescript';
import { unwrap } from './constant-tables.js';
import { hasContractTag } from './contract-expression.js';
import { nilOf } from './declared-sorts.js';
import { platformFile } from './library.js';
import { memberKey } from './module-writes.js';
import { resolveSymbol } from './module-scope.js';
import {
  derivedClasses,
  mayDerive,
  constructorOf,
  decorated,
  nameOf,
  replaced,
  returns,
  returnsGiven,
  changesInstanceof,
  instanceofChanged,
} from './patches.js';
import { baseClasses, numericConstructor } from './untrusted.js';

// A function that takes an instance of a class reads its fields, like those of an object of an interface. A field has
// to be plain data in every object of the class: no other class puts an accessor there, and every new object has it.

/** A field of a class, which JavaScript declares by an assignment to `this`. */
export type ClassField = ts.PropertyDeclaration | ts.ParameterDeclaration | ts.BinaryExpression;

export const isClassField = (node: ts.Node): node is ClassField =>
  ts.isPropertyDeclaration(node) || ts.isParameter(node) || ts.isBinaryExpression(node);

/** The name of a member of an object type or class. */
export function memberName(node: ts.TypeElement | ts.ClassElement | ClassField): ts.Node | undefined {
  if (!ts.isBinaryExpression(node)) return node.name;
  return ts.isPropertyAccessExpression(node.left) ? node.left.name : undefined;
}

const programs = new WeakMap<ts.TypeChecker, ts.Program>();
/** Give the files of a program, in which any class can derive from another. */
export const registerClasses = (program: ts.Program) => programs.set(program.getTypeChecker(), program);

/** Why a field can have no value, although its type does not say so. */
interface MissingValues {
  /** For a field of a class at the top level of a file. */
  unset: (file: string, cls: string, key: string) => string | undefined;
  /** Class fields read before initialization, by key for mapped types without a property signature. */
  uninitialized: ReadonlyMap<string, string>;
  /** For a member of an interface or of a type such as `{ x: number }`. */
  member: (declaration: ts.Node) => string | undefined;
}
type FieldQuestion = (
  /** A class, or an object type with its type arguments. */
  cls: ts.ClassDeclaration | ts.Type,
  key: string,
  isStatic?: boolean,
  explicitResult?: boolean,
) => string | undefined;
const wrongValues = new WeakMap<ts.TypeChecker, FieldQuestion>();
/** Give what finds the code of a program that stores a value of another type in a field of a class. */
export const registerWrong = (checker: ts.TypeChecker, found: FieldQuestion) => wrongValues.set(checker, found);

export const shapeStore = (type: ts.Type, key: string, checker: ts.TypeChecker, explicitResult = false) =>
  wrongValues.get(checker)?.(type, key, false, explicitResult);
const missingValues = new WeakMap<ts.TypeChecker, MissingValues>();
/** Give what the constructors of a program leave without a value. */
export const registerMissing = (checker: ts.TypeChecker, found: MissingValues) => missingValues.set(checker, found);
export const hasStoreChecks = (checker: ts.TypeChecker) => wrongValues.has(checker) && missingValues.has(checker);
export const uninitializedKey = (key: string, checker: ts.TypeChecker) =>
  missingValues.get(checker)?.uninitialized.get(key);
export const missingMember = (declaration: ts.Node, checker: ts.TypeChecker) =>
  missingValues.get(checker)?.member(declaration);

/** The values that an expression can have, one for each arm of a conditional. */
export function arms(given: ts.Expression): ts.Expression[] {
  const node = unwrap(given);
  return ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse].flatMap(arms) : [node];
}

/**
 * Whether an expression such as `undefined!` or `null as any` hides that a value of the type is missing. TypeScript
 * reports a plain `undefined` itself.
 */
export function hidesNil(value: ts.Expression, type: ts.Type, checker: ts.TypeChecker) {
  const any = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  if (type.flags & any) return false;
  const nil = nilOf(type);
  const given = checker.getTypeAtLocation(value);
  const seen = given.flags & any ? { null: false, undefined: false } : nilOf(given);
  if ((seen.null && !nil.null) || (seen.undefined && !nil.undefined)) return false;
  return arms(value).some((node) =>
    node.kind === ts.SyntaxKind.NullKeyword
      ? !nil.null
      : !nil.undefined && (ts.isVoidExpression(node) || (ts.isIdentifier(node) && node.text === 'undefined')),
  );
}

const derived = new WeakMap<ts.Program, ts.ClassLikeDeclaration[]>();
function subclasses(cls: ts.ClassDeclaration, checker: ts.TypeChecker) {
  const program = programs.get(checker);
  if (!program) return;
  if (!derived.has(program))
    derived.set(
      program,
      program
        .getSourceFiles()
        .filter((file) => !platformFile(file))
        .flatMap(derivedClasses),
    );
  return derived
    .get(program)!
    .filter((other) => other !== cls && (mayDerive(other, cls, checker) || baseClasses(other, checker).has(cls)));
}

const has = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && !!node.modifiers?.some((m) => m.kind === kind);
/** Whether a declaration has no source here, as in a `.d.ts` file. */
export const ambient = (node: ts.Node) =>
  node.getSourceFile().isDeclarationFile ||
  !!(ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Ambient);

/** Whether a member of an object has a name. A computed name can be any, unless it is a symbol. */
function named(member: ts.ClassElement, key: string, checker: ts.TypeChecker) {
  const { name } = member;
  if (!name || has(member, ts.SyntaxKind.StaticKeyword)) return false;
  if (ts.isComputedPropertyName(name))
    if (checker.getTypeAtLocation(name.expression).flags & ts.TypeFlags.ESSymbolLike) return false;
  return (memberKey(name) ?? key) === key;
}

/** Whether a constructor or method always assigns `this.key`, in a statement of its own, or does so before `read`. */
export function setsField(
  body: ts.Block | undefined,
  key: string,
  read?: ts.Node,
  callsStore?: (call: ts.CallExpression) => boolean,
): boolean {
  // A nested function can be called before the statements above it.
  if (read && ts.findAncestor(read, (at) => at === body || ts.isFunctionDeclaration(at)) !== body) return false;
  // The new object of a constructor that returns another one is lost.
  const lost = body && ts.isConstructorDeclaration(body.parent) && returnsGiven(body.parent.parent);
  for (const statement of body?.statements ?? []) {
    if (read ? statement.end > read.pos : returns(statement, lost ? false : undefined)) return false;
    let value = ts.isExpressionStatement(statement) ? statement.expression : undefined;
    if (value && ts.isCallExpression(value) && callsStore?.(value)) return true;
    while (value && ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left } = value;
      if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword)
        if (left.name.text === key) return true;
      value = value.right;
    }
  }
  return false;
}

export const canBeUnset = (key: string, cls: ts.ClassLikeDeclaration, where = 'in the constructor outside of if') =>
  `${key} can be undefined in a new ${cls.name?.text ?? 'object of a class without a name'}. Give it an initializer, assign it ${where}, or add undefined to its type`;

/** Why a declaration does not show that every new object has the field as plain data. */
function unset(field: ClassField, cls: ts.ClassLikeDeclaration, key: string, type: ts.Type): string | undefined {
  if (ts.isParameter(field)) {
    if (
      !cls.heritageClauses &&
      !decorated(cls) &&
      cls.members.length === 1 &&
      ts.isConstructorDeclaration(field.parent) &&
      numericConstructor(field.parent) &&
      has(field, ts.SyntaxKind.ReadonlyKeyword)
    )
      return;
    return `${key} is a parameter property, which is unsupported in checked code. Declare the field ${key}, and assign it in the constructor`;
  }
  if (ts.isPropertyDeclaration(field)) {
    if (has(field, ts.SyntaxKind.AccessorKeyword)) return `${key} is an accessor, so reading it runs code`;
    if (decorated(field)) return `${key} has a decorator, which can turn it into an accessor`;
    if (has(field, ts.SyntaxKind.AbstractKeyword))
      return `${key} is abstract, so a subclass can declare it as a getter`;
    if (ambient(cls)) return;
    if (has(field, ts.SyntaxKind.DeclareKeyword) || field.exclamationToken)
      return `Nothing checks that ${nameOf(cls)} sets ${key}. Declare it without ${field.exclamationToken ? '!' : 'declare'}, and give it an initializer`;
    if (field.initializer) return;
  }
  if (key in Object.prototype) return `Every object has a member ${key}, so this field needs an initializer`;
  if (nilOf(type).undefined || setsField(constructorOf(cls)?.body, key)) return;
  return canBeUnset(key, cls);
}

/** The base class, `null` for a class without one that can be read, and undefined for one that cannot be told. */
function baseClass(cls: ts.ClassLikeDeclaration, checker: ts.TypeChecker) {
  const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  if (!base) return null;
  const { expression } = base;
  const symbol =
    ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)
      ? resolveSymbol(expression, checker)
      : undefined;
  const declarations = symbol?.declarations ?? [];
  if (declarations.length && declarations.every((d) => platformFile(d.getSourceFile()))) return null;
  const [found] = declarations.filter(ts.isClassDeclaration);
  return declarations.length === 1 ? found : undefined;
}

/** A class and those that it derives from, up to one that is built in or cannot be told. */
export function classChain(cls: ts.ClassDeclaration, checker: ts.TypeChecker): ts.ClassDeclaration[] {
  const chain: ts.ClassDeclaration[] = [];
  // A class that derives from itself is an error of TypeScript.
  for (let at: ts.ClassDeclaration | null | undefined = cls; at && !chain.includes(at); at = baseClass(at, checker))
    chain.push(at);
  return chain;
}

/** Why a function cannot read the instances of a class at all. */
export function classProblem(cls: ts.ClassDeclaration, checker: ts.TypeChecker): string | undefined {
  for (const at of classChain(cls, checker)) {
    // `new Child(x)` can give an instance of a base class that is no `Child`.
    const problem = replaced(at, at === cls);
    if (problem) return problem;
    if (returnsGiven(at) && changesInstanceof(programs.get(checker)?.getSourceFiles() ?? [at.getSourceFile()]))
      return instanceofChanged(nameOf(at));
    if (checker.getTypeAtLocation(at).symbol.declarations?.length !== 1)
      return `${nameOf(at)} has more than one declaration, so its fields cannot be told`;
    if (baseClass(at, checker) === undefined) {
      const base = at.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (base && ts.isCallExpression(base))
        return `The base class of ${nameOf(at)} comes from ${base.getText()}. Its constructor can return a Proxy that changes reads even of readonly fields`;
      return `The base class of ${nameOf(at)} cannot be told, so it can have any member`;
    }
  }
}

/**
 * Whether the instances of a class are plain data that any code may change: public methods can specify their
 * own effects, but outside writes must never bypass a class invariant or a subclass restriction.
 */
export function plainInstances(cls: ts.Declaration | undefined, checker: ts.TypeChecker, contracted: boolean): boolean {
  if (!cls || !ts.isClassDeclaration(cls) || ambient(cls) || cls.heritageClauses || cls.typeParameters) return false;
  if (classProblem(cls, checker) || /@invariant\b/.test(cls.getFullText()) || subclasses(cls, checker)?.length !== 0)
    return false;
  if (cls.members.some((m) => !ts.isMethodDeclaration(m) && hasContractTag(m))) return false;
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected | ts.ModifierFlags.Accessor;
  const open = checker
    .getPropertiesOfType(checker.getTypeAtLocation(cls))
    .every(
      ({ valueDeclaration: d }) =>
        !!d &&
        (!ts.isFunctionLike(d) || (contracted && ts.isMethodDeclaration(d))) &&
        !decorated(d) &&
        !(ts.getCombinedModifierFlags(d) & hidden),
    );
  return open && !cls.members.some((m) => !!m.name && ts.isPrivateIdentifier(m.name));
}

/** Whether a class stands for an interface in the JavaScript form of a TypeScript file. */
export const structural = (cls: ts.ClassLikeDeclaration) =>
  ts.getJSDocTags(cls).some((tag) => tag.tagName.text === 'structural');

/** The same where no program is registered, which is so only for the forms of single files. */
export const interfaceForm = (cls: ts.Node | undefined, checker: ts.TypeChecker) =>
  !!cls && ts.isClassLike(cls) && structural(cls) && !programs.has(checker);

/** The implicit stores have no assignment node for the normal store check to follow.
 * Only accept uses as a type or direct construction from numeric literals. */
function plainConstruction(cls: ts.ClassDeclaration, checker: ts.TypeChecker) {
  const program = programs.get(checker);
  const ctor = constructorOf(cls);
  if (!program || !ctor || !cls.name || subclasses(cls, checker)?.length !== 0) return false;
  const arity = ctor.parameters.length;
  const target = checker.getSymbolAtLocation(cls.name);
  if (!target) return false;
  function unsafe(node: ts.Node): boolean {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return false;
    if (ts.isElementAccessExpression(node) && checker.getTypeAtLocation(node).symbol === target) return true;
    if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === target)
      return true;
    if (ts.isIdentifier(node) && node !== cls.name && resolveSymbol(node, checker) === target) {
      const call = node.parent;
      return (
        !ts.isNewExpression(call) ||
        call.expression !== node ||
        call.arguments?.length !== arity ||
        !call.arguments.every(ts.isNumericLiteral)
      );
    }
    return !!ts.forEachChild(node, unsafe);
  }
  return !program.getSourceFiles().some((file) => !file.isDeclarationFile && !platformFile(file) && unsafe(file));
}

/** Why a function cannot read a field of a class. */
export function fieldProblem(field: ClassField, type: ts.Type, checker: ts.TypeChecker): string | undefined {
  const cls = ts.findAncestor(field, ts.isClassLike);
  // `plainFields` of method-lowering.ts looks for accessors.
  if (interfaceForm(cls, checker)) return;
  const key = memberName(field)?.getText();
  if (!cls || !ts.isClassDeclaration(cls) || key === undefined) return 'Expected a field of a class declaration';
  const problem =
    unset(field, cls, key, type) ?? missingValues.get(checker)?.unset(cls.getSourceFile().fileName, nameOf(cls), key);
  if (problem) return problem;
  if (ts.isParameter(field) && !plainConstruction(cls, checker))
    return `Cannot check the arguments that initialize parameter property ${key} of ${nameOf(cls)}`;
  const taken = (at: ts.ClassLikeDeclaration) =>
    at.members.some((m) => !ts.isPropertyDeclaration(m) && named(m, key, checker))
      ? `${nameOf(at)} has a method or accessor ${key}, so reading it can run code`
      : undefined;
  const chain = classChain(cls, checker);
  for (const at of chain) {
    const found = taken(at);
    if (found) return found;
  }
  const builtIn = chain.at(-1)!.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  if (builtIn && checker.getTypeAtLocation(builtIn).getProperty(key))
    return `${key} is also a property of ${builtIn.getText()}, which can be a getter`;
  const others = subclasses(cls, checker);
  if (!others) return `Cannot check whether a subclass of ${nameOf(cls)} replaces ${key} with an accessor here`;
  for (const other of others) {
    const found = replaced(other) ?? taken(other);
    if (found) return found;
    for (const own of other.members) {
      if (!ts.isPropertyDeclaration(own) || !named(own, key, checker)) continue;
      // Neither leaves any code.
      if (has(own, ts.SyntaxKind.DeclareKeyword) || has(own, ts.SyntaxKind.AbstractKeyword)) continue;
      const given = checker.getTypeAtLocation(own);
      const why =
        unset(own, other, key, given) ??
        (checker.isTypeAssignableTo(given, type) ? undefined : `${nameOf(other)} gives ${key} another type`);
      if (why) return why;
    }
  }
  return wrongValues.get(checker)?.(cls, key, has(field, ts.SyntaxKind.StaticKeyword));
}
