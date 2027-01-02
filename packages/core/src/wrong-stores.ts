import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { builtIn, javascriptFile } from './extensions.js';
import { platformFile } from './library.js';
import { onlyStored, testedKind } from './checked-values.js';
import { contractTag } from './contract-expression.js';
import { hidesNil } from './class-fields.js';
import type { UnsetField } from './early-reads.js';
import { copiedValues, givenTo, type Given } from './copied-values.js';
import {
  argumentsFor,
  callsOf,
  calculates,
  castType,
  changed,
  fieldChanges,
  filteredKey,
  heldField,
  insertionAt,
  modifies,
  placesOf,
  placeValue,
  reassigned,
  replaces,
  type FieldChange,
  type TypedPlace,
} from './field-types.js';
import { knownNumericType } from './jsdoc-numeric.js';
import { misfitsOf } from './method-source.js';
import { classesOf, classStandIns, typeAt } from './class-types.js';
import {
  accessorAdvice,
  accessorsOfObjects,
  browserAttribute,
  classPlace,
  fieldRead,
  userCollectionMethod,
  directCollectionCall,
  setObservation,
  readsOnly,
  misfitOf,
  type ClassRef,
} from './methods.js';
import {
  accessKey,
  dataDescriptor,
  isAccess,
  isConstant,
  isPattern,
  literalKey,
  memberKey,
  mentionsPrototype,
  namedWrites,
  privateEntries,
  reflected,
  returnsOnly,
  unwrap,
  wrapper,
} from './module-writes.js';
import type { MethodSources, Misfit } from './method-source.js';
import { anyArguments, canName, changes, keyOf, outsideStores } from './outside-stores.js';
import { derivedClasses, mayDerive, unseenBase, webAttribute, webType } from './patches.js';
import { bindingOf, isGlobal, namesOf } from './scopes.js';
import { sharedArrays } from './shared-arrays.js';
import { beforeGuard, finiteCast, testedCast, testedItem } from './tested-casts.js';
import {
  appendedCopies,
  element,
  heldArray,
  hiddenIn,
  literalProperty,
  lostMember,
  lostMembers,
  membersOf,
  missingCopies,
  optional,
  type ReadPath,
  typeErrors,
  unsetField,
  unsetNames,
  wrongCopy,
} from './undone-checks.js';
import { visitAll } from './untrusted.js';
import { Unsupported } from './unsupported.js';
import type { Location } from '@verifyscript/ir';

/**
 * The problem of a field that some code gives a value of another type, for a class of the second pass, the name of an
 * interface or an object type. Without a field, that of the invariants of the class.
 */
export type WrongStore = (
  type: ts.ClassDeclaration | ts.Type | ClassRef | ts.ParameterDeclaration,
  key?: string,
  isStatic?: boolean,
  /** The member of the class whose check asks. */
  checking?: ts.ClassElement,
  /** A checked result with explicit scalar fields at every return. */
  explicitResult?: boolean,
) => string | undefined;

// For a store in a field or an array that is read-only, or a `delete` of such a field, TypeScript reports only that.
// The last code is for a derived class that declares a field with another type.
const otherCodes = new Set([2540, 2542, 2704, 2416]);
// A property that does not exist gives undefined, and a cast can be wrong. In JavaScript, TypeScript often does not know
// a property that is there.
const typescriptCodes = new Set([2339, 2352, 2551, 7053]);

/** Whether the object of a store may be an instance of a class or share its fields. */
function mayHold(
  object: FieldChange['object'],
  cls: ts.ClassDeclaration,
  /** The classes that extend this one. An object of one of them may have members that an interface asks for. */
  derived: ts.ClassLikeDeclaration[],
  checker: ts.TypeChecker,
): boolean {
  const related = (other: ts.ClassLikeDeclaration) =>
    other === cls || mayDerive(other, cls, checker) || mayDerive(cls, other, checker);
  if (ts.isClassLike(object)) return related(object);
  const holds = (type: ts.Type): boolean => {
    if (type.isUnionOrIntersection()) return type.types.some(holds);
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) return true;
    // The class of an object of type `any` is unknown, and such a store is assumed to fit.
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const declarations = type.getSymbol()?.declarations ?? [];
    const other = declarations.find(ts.isClassLike);
    if (other) return related(other);
    // Any object of its shape may stand for an interface.
    return [cls, ...derived].some((c) => {
      const own = anyArguments(c, checker);
      // `C<any>` does not fit each type that some `C<T>` fits, so only the names of its members count.
      return c.typeParameters
        ? type.getProperties().every((p) => p.flags & ts.SymbolFlags.Optional || checker.getPropertyOfType(own, p.name))
        : checker.isTypeAssignableTo(own, type);
    });
  };
  const type = typeAt(object, checker);
  return holds(checker.getBaseConstraintOfType(type) ?? type);
}

const mayDefineAccessor = new WeakSet<ts.SourceFile>();
const reflectCalls = new WeakMap<ts.SourceFile, ts.CallExpression[]>();
/** The calls of functions such as `Object.assign` and `Reflect.set` in a file. */
function reflections(source: ts.SourceFile) {
  let calls = reflectCalls.get(source);
  if (calls) return calls;
  reflectCalls.set(source, (calls = []));
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = reflected(node);
      if (name) calls.push(node);
      if (
        name === 'defineProperty' ||
        name === 'defineProperties' ||
        (isAccess(node.expression) && /^__define[GS]etter__$/.test(keyOf(node.expression) ?? ''))
      )
        mayDefineAccessor.add(source);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/** Whether an object is the prototype of a class. Each object has the fields itself, so a value there does not change them. */
const prototypeClass = (object: ts.Expression, checker: ts.TypeChecker) => {
  const node = unwrap(object);
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'prototype') return;
  const symbol = checker.getSymbolAtLocation(node.expression);
  const cls = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  // A parameter of the type `typeof C` can have any object in its `prototype`.
  return cls && cls.flags & ts.SymbolFlags.Class ? cls : undefined;
};

/** Whether an object is a constant that starts as an object literal and is not declared as an object of a class. */
function writtenHere(object: ts.Expression, checker: ts.TypeChecker) {
  const at = ts.isIdentifier(object) && checker.getSymbolAtLocation(object)?.valueDeclaration;
  if (!at || !ts.isVariableDeclaration(at) || !(ts.getCombinedNodeFlags(at) & ts.NodeFlags.Const)) return false;
  return !at.type && !!at.initializer && ts.isObjectLiteralExpression(unwrap(at.initializer));
}

function constantBinding(id: ts.Expression, checker: ts.TypeChecker) {
  const d = ts.isIdentifier(id) && checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (
    d &&
    ts.isVariableDeclaration(d) &&
    ts.isIdentifier(d.name) &&
    ts.isVariableDeclarationList(d.parent) &&
    d.parent.flags & ts.NodeFlags.Const
  )
    return { declaration: d, list: d.parent };
}

/**
 * A generic helper can cast a union of arrays and numeric records to a record
 * before indexing. Its uninstantiated element T says nothing about the store.
 * For a private table used just here, check every possible literal instead.
 */
function guardedLookup(call: ts.CallExpression, fn: ts.FunctionDeclaration, target: ts.Type, checker: ts.TypeChecker) {
  const body = fn.body?.statements;
  if (
    !fn.typeParameters ||
    !fn.name ||
    reassigned(fn.name) ||
    body?.length !== 3 ||
    !ts.isIdentifier(call.expression) ||
    bindingOf(call.expression) !== fn.name ||
    fn.parameters.some((p) => !!p.initializer || !!p.dotDotDotToken || !ts.isIdentifier(p.name)) ||
    call.arguments.some(ts.isSpreadElement)
  )
    return false;
  const [read, guard, result] = body;
  if (
    !read ||
    !guard ||
    !result ||
    !ts.isVariableStatement(read) ||
    read.declarationList.declarations.length !== 1 ||
    !ts.isIfStatement(guard) ||
    guard.elseStatement ||
    !ts.isThrowStatement(guard.thenStatement) ||
    !ts.isReturnStatement(result) ||
    !result.expression
  )
    return false;
  const local = read.declarationList.declarations[0]!;
  const lookup = local.initializer;
  const test = guard.expression;
  if (
    !isConstant(local) ||
    !ts.isIdentifier(local.name) ||
    !lookup ||
    !ts.isElementAccessExpression(lookup) ||
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !ts.isIdentifier(test.right) ||
    test.right.text !== 'undefined' ||
    !isGlobal(test.right) ||
    !ts.isIdentifier(test.left) ||
    bindingOf(test.left) !== local.name ||
    !ts.isIdentifier(result.expression) ||
    bindingOf(result.expression) !== local.name
  )
    return false;
  const argument = (value: ts.Expression) => {
    if (!ts.isIdentifier(value)) return;
    const parameter = bindingOf(value);
    return call.arguments[fn.parameters.findIndex((p) => p.name === parameter)];
  };
  const index = argument(lookup.argumentExpression);
  const receiver = unwrap(lookup.expression);
  if (!ts.isIdentifier(receiver)) return false;
  // Even a throwing call could mutate the table or hand it to another caller.
  const exposes = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && (node.text === receiver.text || node.text === 'arguments')) ||
    !!ts.forEachChild(node, exposes);
  if (exposes(guard.thenStatement)) return false;
  const table = argument(receiver);
  if (!index || !table || !ts.isIdentifier(table) || !(typeAt(unwrap(index), checker).flags & ts.TypeFlags.NumberLike))
    return false;
  const declaration = constantBinding(table, checker)?.declaration;
  const source = table.getSourceFile();
  if (
    !declaration?.initializer ||
    !ts.isExternalModule(source) ||
    declaration.getSourceFile() !== source ||
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export ||
    namesOf(source)
      .get(table.text)
      ?.some((use) => use !== declaration.name && use !== table)
  )
    return false;
  const literal = declaration.initializer;
  const fits = (value: ts.Expression) =>
    (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) &&
    checker.isTypeAssignableTo(typeAt(value, checker), target);
  return ts.isArrayLiteralExpression(literal)
    ? literal.elements.every(fits)
    : ts.isObjectLiteralExpression(literal) &&
        literal.properties.every(
          (p) => ts.isPropertyAssignment(p) && ts.isNumericLiteral(p.name) && fits(p.initializer),
        );
}

/** A for-in copy can use only the literal's keys if nothing can add a member or expose the prototype. */
function otherObjectKeys(loop: ts.ForInStatement, index: ts.Expression, key: string, checker: ts.TypeChecker) {
  const binding = constantBinding(loop.expression, checker);
  if (!binding || !ts.isIdentifier(binding.declaration.name)) return false;
  const { name, initializer } = binding.declaration;
  if (
    !initializer ||
    !ts.isObjectLiteralExpression(initializer) ||
    !initializer.properties.every((p) => {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return false;
      const own = memberKey(p.name);
      return own !== undefined && own !== key && own !== '__proto__';
    })
  )
    return false;
  const block = binding.list.parent.parent;
  if (!ts.isBlock(block)) return false;
  // One arm can install the object while the other copies its members.
  const branch = ts.isBlock(loop.parent) ? loop.parent : loop;
  const choice = branch.parent;
  const other =
    ts.isIfStatement(choice) &&
    choice.parent === block &&
    (choice.elseStatement === branch ? choice.thenStatement : choice.thenStatement === branch && choice.elseStatement);
  if (!other && loop.parent !== block) return false;
  for (const use of namesOf(loop.getSourceFile()).get(name.text) ?? []) {
    if (use === name || use === loop.expression || use.pos < block.pos || use.end > block.end) continue;
    if (other && other.pos <= use.pos && use.end <= other.end) continue;
    const read = use.parent;
    if (
      !ts.isElementAccessExpression(read) ||
      read.expression !== use ||
      !ts.isIdentifier(read.argumentExpression) ||
      !ts.isIdentifier(index) ||
      bindingOf(read.argumentExpression) !== bindingOf(index) ||
      !ts.isBinaryExpression(read.parent) ||
      read.parent.right !== read ||
      read.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    )
      return false;
  }
  return true;
}

/** TypeScript widens the key in `for (const k of ['s'])` to string. */
function otherLoopKeys(index: ts.Expression, key: string, checker: ts.TypeChecker, exposedPrototype: () => boolean) {
  const loop = constantBinding(index, checker)?.list.parent;
  if (!loop) return false;
  if (ts.isForInStatement(loop)) return otherObjectKeys(loop, index, key, checker) && !exposedPrototype();
  return (
    ts.isForOfStatement(loop) &&
    ts.isArrayLiteralExpression(loop.expression) &&
    loop.expression.elements.every((e) => ts.isStringLiteralLike(e) && e.text !== key)
  );
}

/** What `typeof` gives for each value of a primitive type. The type `1 | 2` or `'on'` needs more than that test. */
const primitives = new Map([
  [ts.TypeFlags.Number, 'number'],
  [ts.TypeFlags.String, 'string'],
  [ts.TypeFlags.Boolean, 'boolean'],
  [ts.TypeFlags.BigInt, 'bigint'],
]);
/** Whether a value has its type whatever other code does: a literal, or a constant after a test with `typeof`. */
function isTested(value: ts.Expression, checker: ts.TypeChecker): boolean {
  // A cast, also one in a comment, can give the place another type than the tested one.
  if (ts.isParenthesizedExpression(value)) return !castType(value) && isTested(value.expression, checker);
  if (ts.isConditionalExpression(value)) return isTested(value.whenTrue, checker) && isTested(value.whenFalse, checker);
  if (ts.isLiteralExpression(value)) return true;
  // TypeScript gives boolean the flags of a union, too.
  const kind = primitives.get(typeAt(value, checker).flags & ~ts.TypeFlags.Union);
  return !!kind && ts.isIdentifier(value) && testedKind(value) === kind;
}

/** Match only fixed text. A numeric operand of `+` might take part in addition before concatenation. */
function matchesKey(given: ts.Expression, name: string): boolean {
  const key = unwrap(given);
  const literal = literalKey(key);
  if (literal !== undefined) return literal === name;
  if (ts.isTemplateExpression(key)) {
    const prefix = key.head.text;
    const suffix = key.templateSpans.at(-1)!.literal.text;
    return name.length >= prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix);
  }
  if (ts.isBinaryExpression(key) && key.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = unwrap(key.left);
    const right = unwrap(key.right);
    if (ts.isStringLiteralLike(left))
      return name.startsWith(left.text) && matchesKey(right, name.slice(left.text.length));
    if (ts.isStringLiteralLike(right))
      return name.endsWith(right.text) && matchesKey(left, name.slice(0, name.length - right.text.length));
  }
  return true;
}

/** A private dictionary builder cannot change an existing record. Check
 * every receiver and reject aliases, including a return as the record type. */
function buildsDictionaries(call: ts.CallExpression, shape: ts.Type, checker: ts.TypeChecker) {
  const object = call.arguments[0];
  if (!object || !ts.isIdentifier(object) || !ts.isExpressionStatement(call.parent)) return false;
  const binding = bindingOf(object);
  if (!binding) return false;
  const args = argumentsFor(binding);
  if (!args?.length) return false;
  // The helper must not expose its receiver through a second use.
  for (const use of namesOf(call.getSourceFile()).get(object.text) ?? [])
    if (use !== binding && use !== object && bindingOf(use) === binding) return false;
  const body = call.parent.parent;
  if (
    !ts.isBlock(body) ||
    body.parent !== binding.parent.parent ||
    body.statements.length !== 1 ||
    namesOf(call.getSourceFile())
      .get('arguments')
      ?.some((use) => body.pos <= use.pos && use.end <= body.end)
  )
    return false;
  const separate = (type: ts.Type) =>
    (type.isUnion() ? type.types : [type]).every(
      (part) =>
        !!(part.flags & ts.TypeFlags.StringLike) ||
        (!!part.getStringIndexType() && !compareShape(part, shape, checker, true)),
    );
  return args.every((arg) => {
    const d = constantBinding(arg, checker)?.declaration;
    if (
      !d ||
      !ts.isIdentifier(d.name) ||
      !d.initializer ||
      !ts.isObjectLiteralExpression(d.initializer) ||
      d.initializer.properties.length ||
      !separate(typeAt(d.name, checker))
    )
      return false;
    const fn = ts.findAncestor(d, ts.isFunctionLike);
    if (!fn) return false;
    for (const use of namesOf(arg.getSourceFile()).get(d.name.text) ?? []) {
      if (use === d.name || args.includes(use) || bindingOf(use) !== d.name) continue;
      const parent = use.parent;
      if (
        ts.isCallExpression(parent) &&
        parent.arguments[0] === use &&
        ts.isPropertyAccessExpression(parent.expression) &&
        parent.expression.getText() === 'Object.hasOwn' &&
        builtIn(checker.getSymbolAtLocation(parent.expression.expression)?.valueDeclaration)
      )
        continue;
      const result = outermost(use);
      if (
        !ts.isReturnStatement(result.parent) ||
        ts.findAncestor(result, ts.isFunctionLike) !== fn ||
        !separate(typeAt(result, checker))
      )
        return false;
      const signature = checker.getSignatureFromDeclaration(fn);
      if (!signature || !separate(signature.getReturnType())) return false;
    }
    return true;
  });
}

/** A private recursive builder may only receive dictionaries made by its callers.
 * No caller passes one on as an object, and the builder only indexes it to write. */
function privateTable(object: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(object)) return false;
  const param = bindingOf(object);
  if (!param || !ts.isParameter(param.parent) || !ts.isArrowFunction(param.parent.parent)) return false;
  // reassigned also flags writes to unrelated names. Check every use of this binding below instead.
  const args = argumentsFor(param, true);
  if (!args?.length) return false;
  const names = namesOf(object.getSourceFile());
  if (names.has('eval')) return false;
  for (const use of names.get(param.text) ?? []) {
    if (use === param || args.includes(use) || bindingOf(use) !== param) continue;
    const access = use.parent;
    if (
      !ts.isElementAccessExpression(access) ||
      access.expression !== use ||
      !ts.isBinaryExpression(access.parent) ||
      access.parent.left !== access ||
      access.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    )
      return false;
  }
  let fresh = false;
  for (const arg of args) {
    if (!ts.isIdentifier(arg)) return false;
    if (bindingOf(arg) === param) continue;
    const decl = constantBinding(arg, checker)?.declaration;
    if (!decl || !ts.isIdentifier(decl.name) || !ts.findAncestor(decl, ts.isFunctionLike)) return false;
    const init = decl.initializer;
    if (
      !init ||
      !ts.isCallExpression(init) ||
      init.arguments.length !== 1 ||
      init.arguments[0]!.kind !== ts.SyntaxKind.NullKeyword ||
      !ts.isPropertyAccessExpression(init.expression) ||
      init.expression.getText() !== 'Object.create' ||
      !builtIn(checker.getSymbolAtLocation(init.expression.expression)?.valueDeclaration)
    )
      return false;
    for (const use of names.get(arg.text) ?? []) {
      if (use === decl.name || args.includes(use) || bindingOf(use) !== decl.name) continue;
      const at = use.parent;
      if (ts.isForInStatement(at) && at.expression === use) continue;
      if (
        ts.isCallExpression(at) &&
        at.arguments[0] === use &&
        ts.isPropertyAccessExpression(at.expression) &&
        at.expression.getText() === 'Object.keys' &&
        builtIn(checker.getSymbolAtLocation(at.expression.expression)?.valueDeclaration)
      )
        continue;
      if (
        ts.isElementAccessExpression(at) &&
        at.expression === use &&
        ts.isVariableDeclaration(at.parent) &&
        at.parent.initializer === at &&
        ts.isArrayBindingPattern(at.parent.name)
      )
        continue;
      return false;
    }
    fresh = true;
  }
  return fresh;
}

/** An ignored Object.assign into a fresh dictionary cannot change a named
 * record if only its entries leave the function and its local helpers. */
function localAssignment(call: ts.CallExpression, checker: ts.TypeChecker) {
  const target = call.arguments[0];
  if (!target || !ts.isExpressionStatement(call.parent)) return false;
  const d = constantBinding(target, checker)?.declaration;
  if (
    !d ||
    !ts.isIdentifier(d.name) ||
    !d.initializer ||
    !ts.isObjectLiteralExpression(d.initializer) ||
    d.initializer.properties.length ||
    !ts.findAncestor(d, ts.isFunctionLike)
  )
    return false;
  const source = call.getSourceFile();
  const names = namesOf(source);
  const examined = new Set<ts.Identifier>();
  const confined = (name: ts.Identifier): boolean => {
    if (examined.has(name)) return true;
    examined.add(name);
    const type = checker.getNonNullableType(typeAt(name, checker));
    if (type.getStringIndexType()?.flags !== ts.TypeFlags.Unknown || type.getProperties().length) return false;
    for (const use of names.get(name.text) ?? []) {
      if (use === name || use === target || bindingOf(use) !== name) continue;
      const parent = use.parent;
      if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        parent.right === use
      )
        continue;
      if (isAccess(parent) && parent.expression === use) {
        const outer = parent.parent;
        if (
          ts.isBinaryExpression(outer) &&
          outer.left === parent &&
          outer.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(parent) &&
          parent.name.text !== '__proto__'
        )
          continue;
        // A method call or tag would also pass the dictionary as this.
        if (
          ts.isElementAccessExpression(parent) &&
          ts.isCallExpression(outer) &&
          outer.arguments.includes(parent) &&
          typeAt(parent, checker).flags & ts.TypeFlags.Unknown
        )
          continue;
      }
      if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        parent.left === use &&
        ts.isObjectLiteralExpression(parent.right) &&
        !parent.right.properties.length &&
        ts.isVariableDeclaration(parent.parent) &&
        isConstant(parent.parent) &&
        ts.isIdentifier(parent.parent.name) &&
        confined(parent.parent.name)
      )
        continue;
      if (!ts.isCallExpression(parent)) return false;
      const at = parent.arguments.indexOf(use);
      if (
        at === 0 &&
        ts.isPropertyAccessExpression(parent.expression) &&
        parent.expression.getText() === 'Object.entries' &&
        builtIn(checker.getSymbolAtLocation(parent.expression.expression)?.valueDeclaration)
      )
        continue;
      if (at < 0 || !ts.isIdentifier(parent.expression) || parent.arguments.some(ts.isSpreadElement)) return false;
      const fn = bindingOf(parent.expression)?.parent;
      if (
        !fn ||
        !ts.isFunctionDeclaration(fn) ||
        !fn.body ||
        !fn.name ||
        reassigned(fn.name) ||
        fn.parameters.some((p) => !!p.dotDotDotToken || p.name.getText() === 'this') ||
        names.get('arguments')?.some((id) => fn.pos <= id.pos && id.end <= fn.end)
      )
        return false;
      const param = fn.parameters[at];
      if (!param || !ts.isIdentifier(param.name) || !confined(param.name)) return false;
    }
    return true;
  };
  return confined(d.name);
}

/** A fresh list passed only to this helper and populated only with push. */
function localItems(arg: ts.Expression, args: ts.Expression[], checker: ts.TypeChecker) {
  if (ts.isArrayLiteralExpression(arg)) return arg.elements;
  const declaration = constantBinding(arg, checker)?.declaration;
  if (!declaration?.initializer || !ts.isArrayLiteralExpression(declaration.initializer)) return;
  const name = declaration.name;
  if (!ts.isIdentifier(name) || !ts.findAncestor(declaration, ts.isFunctionLike)) return;
  const items = [...declaration.initializer.elements];
  for (const use of namesOf(arg.getSourceFile()).get(name.text) ?? []) {
    if (use === name || args.includes(use) || bindingOf(use) !== name) continue;
    const access = use.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== use) return;
    // Clearing the list can remove receivers but cannot introduce a new one.
    const write = access.parent;
    if (
      access.name.text === 'length' &&
      ts.isBinaryExpression(write) &&
      write.left === access &&
      write.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isNumericLiteral(write.right) &&
      write.right.text === '0'
    )
      continue;
    if (access.name.text !== 'push') return;
    if (!ts.isCallExpression(write) || write.expression !== access) return;
    items.push(...write.arguments);
  }
  return items;
}

/** Receivers taken from fresh records in a local helper's only use of its list parameter. */
function loopReceivers(object: ts.Expression, index: ts.Expression, key: string, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(object)) return;
  const part = checker.getSymbolAtLocation(object)?.valueDeclaration;
  if (
    !part ||
    !ts.isBindingElement(part) ||
    part.initializer ||
    part.dotDotDotToken ||
    !ts.isObjectBindingPattern(part.parent)
  )
    return;
  const field = part.propertyName ?? part.name;
  const variable = part.parent.parent;
  if (!ts.isIdentifier(field) || !ts.isVariableDeclaration(variable)) return;
  const list = variable.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return;
  const loop = list.parent;
  if (!ts.isForOfStatement(loop)) return;
  let input = loop.expression;
  if (
    ts.isCallExpression(input) &&
    ts.isPropertyAccessExpression(input.expression) &&
    input.expression.name.text === 'toReversed' &&
    !input.arguments.length
  )
    input = input.expression.expression;
  if (!ts.isIdentifier(input)) return;
  const parameter = bindingOf(input);
  if (
    !parameter ||
    !ts.isParameter(parameter.parent) ||
    parameter.parent.name !== parameter ||
    !ts.isArrowFunction(parameter.parent.parent)
  )
    return;
  // A push, an alias, or passing the parameter on can introduce other receivers.
  const uses = namesOf(loop.getSourceFile()).get(parameter.text) ?? [];
  if (uses.some((use) => use !== parameter && use !== input && bindingOf(use) === parameter)) return;
  const args = argumentsFor(parameter);
  if (!args?.length) return;
  const sibling = checker.getSymbolAtLocation(index)?.valueDeclaration;
  const k =
    sibling &&
    ts.isBindingElement(sibling) &&
    sibling.parent === part.parent &&
    !sibling.initializer &&
    !sibling.dotDotDotToken
      ? (sibling.propertyName ?? sibling.name)
      : undefined;
  const receivers: ts.Expression[] = [];
  for (const arg of args) {
    const items = localItems(arg, args, checker);
    if (!items) return;
    for (const item of items) {
      if (!ts.isObjectLiteralExpression(item)) return;
      const values = new Map<string, ts.Expression>();
      for (const prop of item.properties) {
        if (
          !(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) ||
          ts.isComputedPropertyName(prop.name)
        )
          return;
        values.set(prop.name.text, ts.isPropertyAssignment(prop) ? prop.initializer : prop.name);
      }
      const at = k && ts.isIdentifier(k) && values.get(k.text);
      if (at && ts.isStringLiteralLike(at) && at.text !== key) continue;
      const value = values.get(field.text);
      if (!value) return;
      const name = ts.isIdentifier(value) && bindingOf(value);
      const initial = name && constantBinding(name, checker)?.declaration.initializer;
      receivers.push(unwrap(initial || value));
    }
  }
  return receivers;
}

/** A fresh dictionary copied in the next statement can only contribute its own literal keys. */
function omitsKey(call: ts.CallExpression, from: ts.Expression, key: string, checker: ts.TypeChecker) {
  const [target, patch] = call.arguments;
  if (
    !target ||
    !(ts.isIdentifier(target) || target.kind === ts.SyntaxKind.ThisKeyword) ||
    patch !== from ||
    call.arguments.length !== 2 ||
    !ts.isExpressionStatement(call.parent)
  )
    return false;
  const binding = constantBinding(from, checker);
  if (!binding || binding.list.declarations.length !== 1) return false;
  const { initializer } = binding.declaration;
  if (!initializer || !ts.isObjectLiteralExpression(initializer)) return false;
  const statement = binding.list.parent;
  return (
    ts.isVariableStatement(statement) &&
    statement.parent === call.parent.parent &&
    statement.end === call.parent.pos &&
    initializer.properties.every((p) => p.name && ![undefined, key].includes(memberKey(p.name)))
  );
}

/** The line of a node in the file that the user wrote. */
function lineOf(source: ts.SourceFile, offset: number, original: (loc: Location) => Location) {
  const { line, character } = source.getLineAndCharacterOfPosition(offset);
  return original({ file: source.fileName, line: line + 1, column: character + 1 });
}

/** Whether a receiver type can be used as a shape. */
function compareShape(given: ts.Type, shape: ts.Type, checker: ts.TypeChecker, declared: boolean): boolean {
  const reference = 'objectFlags' in shape && (shape as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
  const own = reference ? checker.getTypeArguments(shape as ts.TypeReference) : [];
  const args = [...(shape.aliasTypeArguments ?? []), ...own];
  const open = !!shape.symbol && args.some(({ flags }) => flags & ts.TypeFlags.TypeParameter);
  const fits = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(fits);
    if (type.flags & ts.TypeFlags.IndexedAccess && !checker.getBaseConstraintOfType(type)) return true;
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) return !exact;
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return false;
    // A parameter `b: Box<T>` of a function with the type parameter T can get a Box<number>.
    if (open && type.symbol === shape.symbol) return true;
    return checker.isTypeAssignableTo(type, shape) || (!exact && checker.isTypeAssignableTo(shape, type));
  };
  // The type of a literal itself allows no other members, but TypeScript accepts its object with them from a variable.
  const type = checker.getWidenedType(given);
  const exact = declared && !(type.flags & ts.TypeFlags.TypeParameter);
  return fits(checker.getBaseConstraintOfType(type) ?? type);
}

const isDeclared = (type: ts.Type, checker: ts.TypeChecker) =>
  !!type.symbol?.declarations?.some((d) => typeAt(d, checker) === type);

const ofGeneric = ({ symbol }: ts.Type) =>
  !!symbol?.declarations?.some((d) =>
    ts.findAncestor(d, (n) => (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) && !!n.typeParameters),
  );

/** Whether a type still has a type parameter, as `T[]` in the declaration of `Box<T>`, and not `number[]` in `Box<number>`. */
function hasTypeParameter(type: ts.Type, checker: ts.TypeChecker, seen = new Set<ts.Type>()): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.flags & ts.TypeFlags.TypeParameter) return true;
  if (type.isUnionOrIntersection()) return type.types.some((part) => hasTypeParameter(part, checker, seen));
  if (type.symbol?.flags & ts.SymbolFlags.TypeLiteral && ofGeneric(type) && isDeclared(type, checker)) return true;
  const reference = type as ts.TypeReference;
  const args = type.aliasTypeArguments ?? (reference.target ? checker.getTypeArguments(reference) : []);
  return args.some((arg) => arg !== type && hasTypeParameter(arg, checker, seen));
}

/** The array or the element that a change such as `(l.xs as any)[0] = 1` is to, and its keys in the field. */
function changedElement(change: Pick<FieldChange, 'node'>) {
  let { node } = change;
  const keys: (string | undefined)[] = [];
  for (;;) {
    const { parent } = node;
    if (ts.isElementAccessExpression(parent) && parent.expression === node && !insertionAt(node))
      keys.push(literalKey(parent.argumentExpression));
    else if (!wrapper(parent)) return { node, keys };
    node = parent;
  }
}

const lazy = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken];
/** Whether an operator such as `||` or a comma can give the value of this operand. */
const gives = (node: ts.Node, operand: ts.Expression): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  (lazy.includes(node.operatorToken.kind) ||
    (node.operatorToken.kind === ts.SyntaxKind.CommaToken && node.right === operand));

/** An expression with the parentheses and the casts around it. */
function outermost(node: ts.Expression): ts.Expression {
  return wrapper(node.parent) ? outermost(node.parent) : node;
}

/** The name of the member that an error is about, as in `o.v = 'a'` and `{ v: 'a' }`. */
function memberAt(source: ts.SourceFile, { start, end }: { start: number; end: number }): string | undefined {
  const find = (node: ts.Node): string | undefined => {
    const inner = ts.forEachChild(node, (child) => (child.pos <= start && end <= child.end ? find(child) : undefined));
    if (inner !== undefined || node.end !== end || node.getStart() !== start) return inner;
    if (isAccess(node)) return accessKey(node)?.text;
    const { parent } = node;
    return ts.isObjectLiteralElementLike(parent) && parent.name === node ? memberKey(parent.name) : undefined;
  };
  return find(source);
}

/** The function, with its results kept for each argument. */
function memo<K, V>(of: (key: K) => V): (key: K) => V {
  const known = new Map<K, { value: V }>();
  return (key) => {
    const found = known.get(key) ?? { value: of(key) };
    known.set(key, found);
    return found.value;
  };
}

/** Whether an error is about one of these members, or about a whole value. An error of `x.a = null` says nothing about `x.b`. */
function isAbout(source: ts.SourceFile, misfit: { message: string } & Partial<Misfit>, names: readonly string[]) {
  const { start, end } = misfit;
  const member = start === undefined || end === undefined ? undefined : memberAt(source, { start, end });
  return member === undefined || names.includes(member);
}

const wordsOf = (node: ts.Node) => node.getFullText().match(/[\w$]+/g) ?? [];

/**
 * Finds the stores of a value of another type in a field, in any code of the files, and each store in code that is not
 * checked that can break an invariant or the range of a numeric type.
 */
export function wrongStores(
  program: ts.Program,
  files: ts.SourceFile[],
  /** The path of the file that the user wrote. */
  written: (path: string) => string,
  /** The place in the file that the user wrote. */
  original: (loc: Location) => Location,
  generated: NonNullable<MethodSources['generated']>,
  /** The files that run and that no import connects with these. No check reads them. */
  apart: ts.SourceFile[],
  /** Why `new` can leave a field without a value. */
  unset: UnsetField,
  /**
   * The same program without `strictNullChecks`, for a project that turns it off. No proof covers a null or undefined that
   * such a project gives another place, so only the stores in the field and the direct copies of it count then.
   */
  withoutNullChecks?: () => ts.Program,
  assumeNoExternalAliasing = false,
): WrongStore {
  const checker = program.getTypeChecker();
  // Distinct writes and copies can compare the same two types repeatedly. Keep the
  // two directions separate: a declared receiver must itself have the required members.
  const matches = memo((shape: ts.Type) => ({
    declared: memo((given: ts.Type) => compareShape(given, shape, checker, true)),
    possible: memo((given: ts.Type) => compareShape(given, shape, checker, false)),
  }));
  const mayFitType = (given: ts.Type, shape: ts.Type, declared: boolean) =>
    (declared ? matches(shape).declared : matches(shape).possible)(given);
  const mayFit = (object: FieldChange['object'], shape: ts.Type, declared = false): boolean => {
    if (ts.isClassLike(object) && object.typeParameters) return true;
    return mayFitType(typeAt(object, checker), shape, declared);
  };
  /** A new copy of T in a private function. Its constraint can be much wider than every actual T. */
  const unrelatedCopy = ({ object, node }: FieldChange, shape: ts.Type, key: string) => {
    if (!ts.isIdentifier(object)) return false;
    const declaration = constantBinding(object, checker)?.declaration;
    const init = declaration?.initializer;
    if (
      !declaration ||
      !init ||
      declaration.type ||
      !ts.isObjectLiteralExpression(init) ||
      init.properties.length !== 1
    )
      return false;
    const spread = init.properties[0]!;
    if (!ts.isSpreadAssignment(spread) || !ts.isIdentifier(spread.expression)) return false;
    if (!ts.isElementAccessExpression(node)) return false;
    const value = assignedTo(node);
    if (!value || ts.isAssertionExpression(value)) return false;
    const read = checker.getTypeAtLocation(value) as ts.IndexedAccessType;
    if (
      !(read.flags & ts.TypeFlags.IndexedAccess) ||
      read.objectType !== checker.getTypeAtLocation(object) ||
      read.indexType !== checker.getTypeAtLocation(node.argumentExpression)
    )
      return false;
    const scope = ts.findAncestor(declaration, ts.isFunctionLike);
    // An alias or a cast of the copy can give it another type before the function returns it.
    for (const use of namesOf(object.getSourceFile()).get(object.text) ?? []) {
      if (bindingOf(use) !== declaration.name || use === declaration.name || use === object) continue;
      if (
        !ts.isReturnStatement(use.parent) ||
        use.parent.expression !== use ||
        ts.findAncestor(use, ts.isFunctionLike) !== scope
      )
        return false;
    }
    const parameter = checker.getTypeAtLocation(object);
    if (!(parameter.flags & ts.TypeFlags.TypeParameter) || parameter !== checker.getTypeAtLocation(spread.expression))
      return false;
    const binding = parameter.symbol?.declarations?.find(ts.isTypeParameterDeclaration);
    if (!binding || !ts.isFunctionDeclaration(binding.parent)) return false;
    const fn = binding.parent;
    const result = checker.getSignatureFromDeclaration(fn)?.getReturnType();
    if (
      !result ||
      !(result === parameter || (checker.isArrayType(result) && result.getNumberIndexType() === parameter))
    )
      return false;
    const at = fn.typeParameters!.indexOf(binding);
    const calls = callsOf(fn);
    return (
      !!calls?.length &&
      calls.every((call) => {
        const signature = checker.getResolvedSignature(call);
        if (signature?.declaration !== fn) return false;
        const actual = checker.getTypeArgumentsForResolvedSignature(signature)?.[at];
        return (
          !!actual &&
          !!(actual.flags & ts.TypeFlags.Object) &&
          !actual.getStringIndexType() &&
          !checker.getPropertyOfType(actual, key) &&
          !mayFitType(actual, shape, false)
        );
      })
    );
  };
  const placeOf = (source: ts.SourceFile, offset: number) => lineOf(source, offset, original);
  const whereOf = (node: ts.Node) => {
    const place = placeOf(node.getSourceFile(), node.getStart());
    return `in line ${place.line} of ${basename(place.file)}`;
  };
  let names: ReturnType<typeof unsetNames> | undefined;
  const passed = () => (names ??= unsetNames([...files, ...apart], checker, unset));
  const find = (source: ts.SourceFile) => {
    const line = (offset: number) => placeOf(source, offset).line;
    const codes = javascriptFile.test(source.fileName) ? otherCodes : new Set([...otherCodes, ...typescriptCodes]);
    const errors = typeErrors(source, checker).map((error) =>
      codes.has(error.code) ? { ...error, code: 2322 } : error,
    );
    return misfitsOf(source, checker, errors, unset, passed(), line);
  };
  /** Whether a store such as `this.x = undefined!` hides a type error. The walk through a constructor finds its own. */
  const hiding = (store: FieldChange) => {
    if (ts.isClassLike(store.object)) return false;
    const code = store.object.kind === ts.SyntaxKind.ThisKeyword && ts.findAncestor(store.node, ts.isFunctionLike);
    if (code && ts.isConstructorDeclaration(code)) return false;
    const value = placeValue(store);
    return !!value && ts.isExpression(store.node) && hidesNil(value, typeAt(store.node, checker), checker);
  };
  const mismatch = (type: ts.Type, target: ts.Type) =>
    checker.isTypeAssignableTo(type, target)
      ? undefined
      : { message: `Type ${checker.typeToString(type)} is not assignable to type ${checker.typeToString(target)}` };
  /** The same for what a path of members reads from the value. Only a plain read from null or undefined throws. */
  const mismatchAt = (type: ts.Type, target: ts.Type, [name, ...rest]: ReadPath): { message: string } | undefined => {
    if (name === undefined) return mismatch(type, target);
    if (name === optional)
      return partsOf(type).some((part) => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) &&
        checker.getNonNullableType(target) === target
        ? mismatch(type, target)
        : undefined;
    const [given, wanted] = [checker.getNonNullableType(type), checker.getNonNullableType(target)];
    if (given.flags & ts.TypeFlags.Never) return;
    if (name === element) {
      const item = memberType(wanted, undefined);
      for (const part of item ? partsOf(given) : []) {
        const own = memberType(part, undefined);
        const found = own ? mismatchAt(own, item!, rest) : mismatch(part, wanted);
        if (found) return found;
      }
      return;
    }
    const member = checker.getPropertyOfType(wanted, name);
    if (!member || checker.isTypeAssignableTo(given, wanted)) return;
    for (const part of given.isUnion() ? given.types : [given]) {
      const own = checker.getPropertyOfType(part, name);
      const found = mismatchAt(
        own ? checker.getTypeOfSymbol(own) : checker.getUndefinedType(),
        checker.getTypeOfSymbol(member),
        rest,
      );
      if (found) return own ? found : mismatch(part, wanted);
    }
  };
  /** The same for a member that a spread in one of the values makes `undefined`. */
  const lostIn = (values: readonly ts.Expression[], path: ReadPath) => {
    if (!path.every((part) => part !== optional)) return;
    const [message] = values.flatMap((one) => lostMember(one, path, checker) ?? []);
    return message === undefined ? undefined : { message };
  };
  /**
   * Whether a cast picks some types of a union, as in `flat as number[]` for an array of numbers or of points. TypeScript
   * accepts it, and the code can have tested the value in a way that its type does not show.
   */
  const choosesPart = (value: ts.Expression | undefined) => {
    let node = value;
    while (node && ts.isParenthesizedExpression(node) && !ts.getJSDocType(node)) node = node.expression;
    if (!node || !(ts.isAssertionExpression(node) || ts.isParenthesizedExpression(node))) return false;
    // Another cast in it, such as one to unknown, can hide the type of the value.
    let operand = node.expression;
    while (ts.isParenthesizedExpression(operand) && !ts.getJSDocType(operand)) operand = operand.expression;
    if (operand !== unwrap(operand)) return false;
    const [given, chosen] = [operand, node].map((at) => partsOf(typeAt(at, checker)));
    const isNil = ({ flags }: ts.Type) => !!(flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
    // The type any says nothing about what the cast leaves out.
    const written = [operand, node].map((at) =>
      checker.typeToString(typeAt(at, checker), at, ts.TypeFormatFlags.NoTruncation),
    );
    return (
      given!.length > 1 &&
      !written.some((type) => /\bany\b/.test(type)) &&
      chosen!.every((part) => given!.includes(part)) &&
      given!.every((part) => !isNil(part) || chosen!.includes(part))
    );
  };
  const isRight = (value: ts.Expression, target: ts.Type) =>
    testedCast(value, checker) && checker.isTypeAssignableTo(typeAt(value, checker), target);
  // A reader need not call the tested method itself, so its own checks of built-ins do not protect the guard.
  const keepsTest = (file: ts.SourceFile, method: string, owner = 'Number') => {
    try {
      const writes = namedWrites(file);
      return (
        !writes.text &&
        !writes.refused.size &&
        !writes.globals.has(owner) &&
        !writes.bindings.has(owner) &&
        !writes.properties.has(method) &&
        !writes.shadowing.some(({ node }) => ts.isIdentifier(node) && node.text === owner)
      );
    } catch (error) {
      if (error instanceof Unsupported) return false;
      throw error;
    }
  };
  const intact = memo((method: string) => [...files, ...apart].every((file) => keepsTest(file, method)));
  let guardsIntact: boolean | undefined;
  const keepsGuards = () =>
    (guardsIntact ??= [...files, ...apart].every(
      (file) =>
        keepsTest(file, 'has', 'Set') &&
        keepsTest(file, 'add', 'Set') &&
        keepsTest(file, 'startsWith', 'String') &&
        keepsTest(file, 'iterator', 'Array'),
    ));
  const inElement = (path: ReadPath) => (path[0] === element ? path.slice(1) : path);
  /** The first parameter of the callback to `xs.forEach` takes its value from `xs`. */
  const callbackArray = (parameter: ts.Node | false | undefined) => {
    if (!parameter || !ts.isParameter(parameter)) return;
    const fn = parameter.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== parameter) return;
    const call = fn.parent;
    if (
      ts.isCallExpression(call) &&
      call.arguments[0] === fn &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === 'forEach'
    )
      return call.expression.expression;
  };
  /**
   * Find casts that hide a wrong value anywhere in a stored literal. `path` is what a copy reads from the value.
   * One local can supply several members, each of which needs its own comparison with the type of the member.
   */
  const pickedMismatch = (
    value: ts.Expression,
    target: ts.Type,
    path: ReadPath = [],
    seen = new Map<ts.Expression, Map<ts.Type, Set<string>>>(),
  ): { message: string } | undefined => {
    // Share visits to the same key across repeated spreads so that two copies of
    // each preceding value take linear work. Each key needs its own comparison.
    const types = seen.get(value) ?? new Map<ts.Type, Set<string>>();
    const paths = types.get(target) ?? new Set<string>();
    const keyPath = JSON.stringify(path);
    if (paths.has(keyPath)) return;
    paths.add(keyPath);
    types.set(target, paths);
    seen.set(value, types);
    const among = (one: ts.Expression, type = target) => pickedMismatch(one, type, path, seen);
    // The primitive test applies to the stored constant itself, even if a predicate
    // supplied the type of the object that its initializer read.
    if (
      !path.length &&
      ts.isIdentifier(value) &&
      isTested(value, checker) &&
      checker.isTypeAssignableTo(typeAt(value, checker), target)
    )
      return;
    const before = beforeGuard(value, checker);
    if (before) {
      const possible = before.flags & ts.TypeFlags.Any ? checker.getUnknownType() : before;
      const problem = mismatchAt(possible, target, path);
      if (problem)
        return {
          message: problem.message + '. The store relies on an unchecked type guard. Test the value directly instead',
        };
    }
    if (ts.isNonNullExpression(value) && hidesNil(value, target, checker))
      return { message: `${value.getText()} hides that the value is missing` };
    if (ts.isAssertionExpression(value) || castType(value)) {
      const method = !path.length && finiteCast(value, checker);
      if (method && intact(method)) return mismatch(checker.getNumberType(), target);
      const from = unwrap(value);
      const [given, chosen] = [from, value].map((at) => checker.getNonNullableType(typeAt(at, checker)));
      const parts = partsOf(given!);
      const picks = parts.length > 1 && partsOf(chosen!).every((part) => parts.includes(part));
      if (!picks) {
        const type = typeAt(from, checker);
        const found = mismatchAt(type, target, path);
        if (!found) return among(from);
        return { message: `${found.message}. The cast to ${checker.typeToString(chosen!)} hides it` };
      }
      if (testedCast(value, checker)) {
        if (checker.isTypeAssignableTo(typeAt(value, checker), target)) return;
        // The test establishes the chosen type, but a wider alias can accept more than the field does.
        return mismatchAt(chosen!, target, path) ?? mismatchAt(given!, target, path);
      }
      const found = mismatchAt(given!, target, path);
      if (!found) return among(from);
      const type = checker.typeToString(chosen!);
      const way = checker.isArrayType(chosen!)
        ? '. Copy the values into a new array instead, with a test of each, as in for (const x of v) p.push(typeof x === "number" ? x : x.x)'
        : '. Test the value first, so that the code needs no cast';
      return { message: `${found.message}. The cast to ${type} picks a part of a union without a test${way}` };
    }
    if (wrapper(value)) return among(value.expression);
    if (ts.isConditionalExpression(value)) return among(value.whenTrue) ?? among(value.whenFalse);
    if (ts.isBinaryExpression(value) && ['??', '||', '&&'].includes(value.operatorToken.getText())) {
      // The left side of `??` or `||` cannot store null or undefined.
      const isAnd = value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      const left = isAnd ? target : checker.getNullableType(target, ts.TypeFlags.Null | ts.TypeFlags.Undefined);
      return among(value.left, left) ?? among(value.right);
    }
    if (ts.isArrayLiteralExpression(value)) {
      for (const [i, item] of value.elements.entries()) {
        const spread = ts.isSpreadElement(item);
        const type = spread ? target : memberType(checker.getNonNullableType(target), String(i));
        const found =
          type && pickedMismatch(spread ? item.expression : item, type, spread ? path : inElement(path), seen);
        if (found) return found;
      }
      return;
    }
    if (ts.isObjectLiteralExpression(value)) {
      for (const member of value.properties) {
        if (ts.isSpreadAssignment(member)) {
          // A spread supplies only its own members. Its cast need not supply the other members of the field.
          const spread = typeAt(member.expression, checker);
          const keys = checker.getPropertiesOfType(spread);
          if (keys.length && !checker.getIndexInfosOfType(spread).length && !spread.isUnion()) {
            for (const { name } of keys) {
              if (path.length && path[0] !== name) continue;
              const found = pickedMismatch(member.expression, target, path.length ? path : [name], seen);
              if (found) return found;
            }
          } else {
            const found = among(member.expression, spread);
            if (found) return found;
          }
          continue;
        }
        if (!ts.isPropertyAssignment(member) && !ts.isShorthandPropertyAssignment(member)) continue;
        const item = ts.isPropertyAssignment(member) ? member.initializer : member.name;
        const key = memberKey(member.name);
        if (path.length && key !== undefined && path[0] !== key && path[0] !== element) continue;
        const type = checker.getNonNullableType(target);
        const common = memberType(type, key);
        const choices = common ? [common] : partsOf(type).flatMap((part) => memberType(part, key) ?? []);
        const found = [...new Set(choices)].map((one) => pickedMismatch(item, one, path.slice(1), seen));
        if (found.length && found.every(Boolean)) return found[0];
      }
      return;
    }
    const variable = ts.isIdentifier(value) && bindingOf(value)?.parent;
    if (variable && ts.isParameter(variable)) {
      const initial = variable.initializer && among(variable.initializer);
      if (initial) return initial;
      // A directly called method can receive a cast even though its parameter has the right type.
      const method = variable.parent;
      if (ts.isMethodDeclaration(method) && ts.isIdentifier(method.name)) {
        const index = method.parameters.indexOf(variable);
        for (const name of namesOf(method.getSourceFile()).get(method.name.text) ?? []) {
          const access = name.parent;
          if (!ts.isPropertyAccessExpression(access) || access.name !== name) continue;
          const call = access.parent;
          if (
            !ts.isCallExpression(call) ||
            call.expression !== access ||
            checker.getResolvedSignature(call)?.declaration !== method
          )
            continue;
          const argument = call.arguments[index];
          const found = argument && among(argument);
          if (found) return found;
        }
      }
    }
    if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
      const args = value.arguments ?? [];
      const callee = value.expression;
      const name = callee.getText();
      const signature = checker.getResolvedSignature(value)?.declaration;
      if (
        signature &&
        'body' in signature &&
        signature.body &&
        !signature.asteriskToken &&
        !signature.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      ) {
        if (
          !path.length &&
          ts.isCallExpression(value) &&
          ts.isFunctionDeclaration(signature) &&
          guardedLookup(value, signature, target, checker)
        )
          return;
        if (!ts.isBlock(signature.body)) return among(signature.body);
        let problem: { message: string } | undefined;
        returnsOnly(signature.body, (result) => {
          problem = among(result);
          return !problem;
        });
        if (problem) return problem;
      }
      if (checker.isArrayType(target)) {
        if (name === 'Array.from' && args.length === 1) return among(args[0]!);
        const method = ts.isPropertyAccessExpression(callee) && callee.name.text;
        if (
          method === 'map' &&
          ts.isPropertyAccessExpression(callee) &&
          args[0] &&
          (ts.isArrowFunction(args[0]) || ts.isFunctionExpression(args[0]))
        ) {
          const [item] = args[0].parameters;
          const body = args[0].body;
          const returnsItem = (result: ts.Expression) =>
            !!item && ts.isIdentifier(result) && bindingOf(result) === item.name;
          if (ts.isBlock(body) ? !returnsOnly(body, (result) => !returnsItem(result)) : returnsItem(body))
            return among(callee.expression);
        }
        if (
          method &&
          ['slice', 'toSorted', 'toReversed', 'concat'].includes(method) &&
          ts.isPropertyAccessExpression(callee)
        ) {
          const found = among(callee.expression);
          if (found) return found;
        }
        if (name === 'Array.of' || name === 'Array' || method === 'concat') {
          const item = memberType(target, undefined)!;
          for (const arg of args) {
            const spread = ts.isSpreadElement(arg);
            const list = spread || (method === 'concat' && checker.isArrayType(typeAt(arg, checker)));
            const found = list
              ? among(spread ? arg.expression : arg)
              : pickedMismatch(arg, item, inElement(path), seen);
            if (found) return found;
          }
        }
      }
    }
    if (ts.isCallExpression(value) && value.arguments[0] && reflected(value) === 'freeze')
      return among(value.arguments[0]);
    if (
      ts.isBinaryExpression(value) &&
      [ts.SyntaxKind.CommaToken, ts.SyntaxKind.EqualsToken].includes(value.operatorToken.kind)
    )
      return among(value.right);
    if (variable && ts.isVariableDeclaration(variable) && ts.isIdentifier(variable.name)) {
      const initial = variable.initializer && among(variable.initializer);
      if (initial) return initial;
      for (const assigned of reassigned(variable.name) ?? []) {
        const found = among(assigned);
        if (found) return found;
      }
    }
    if (variable && ts.isBindingElement(variable)) {
      const pattern = variable.parent;
      if (ts.isObjectBindingPattern(pattern)) {
        const property = literalProperty(value, checker);
        if (property) return among(property);
      } else {
        const list = pattern.parent.initializer;
        const item = list && ts.isArrayLiteralExpression(list) && list.elements[pattern.elements.indexOf(variable)];
        if (item) return among(item);
      }
    }
    // Check the element type of the array before the cast, even when a loop supplies the element.
    const list = heldArray(value, checker) ?? callbackArray(variable);
    if (list && choosesPart(list) && !testedCast(list, checker)) {
      const type = typeAt(unwrap(list), checker);
      for (const part of partsOf(type)) {
        const item = memberType(part, undefined);
        const found = item && mismatchAt(item, target, path);
        if (found) return found;
      }
    }
  };
  const isParameter = (node: ts.Node) => !!(typeAt(node, checker).flags & ts.TypeFlags.TypeParameter);
  const isAny = (node: ts.Node) => !!(typeAt(node, checker).flags & ts.TypeFlags.Any);
  const partsOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  /** TypeScript accepts a member of `any` in every field. Check the type at the store so a test can narrow it. */
  const uncheckedMember = (value: ts.Expression, target: ts.Type) => {
    if (target.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || !isAny(value)) return;
    const member = heldField(value);
    if (member && isAny(member.object))
      return {
        message: `${value.getText()} comes from a member of a value of type any. Read it once into a constant and check that it has type ${checker.typeToString(target)} before storing it`,
      };
  };
  /** The type of a member of an object, or of any element without a key. */
  const memberType = (type: ts.Type, key: string | undefined): ts.Type | undefined => {
    if (type.flags & ts.TypeFlags.Any) return type;
    const property = key === undefined ? undefined : checker.getPropertyOfType(type, key);
    if (property) return checker.getTypeOfSymbol(property);
    if (type.flags & ts.TypeFlags.StringLike) return checker.getStringType();
    return type.getNumberIndexType() ?? type.getStringIndexType();
  };
  const holdsAny = (type: ts.Type) =>
    [type, memberType(checker.getNonNullableType(type), undefined)].some((t) => !!t && !!(t.flags & ts.TypeFlags.Any));
  /** The object under a cast, also if a constant of the type `any` holds it. */
  const origin = (object: ts.Expression): ts.Expression => {
    const node = unwrap(object);
    const initial = constantBinding(node, checker)?.declaration.initializer;
    const from = isAny(node) || initial?.kind === ts.SyntaxKind.ThisKeyword ? initial : undefined;
    return from ? origin(from) : node;
  };
  /** The types of the values that an assignment, a pattern, the head of a loop or `delete` gives a place, if they are known. */
  const storedTypes = (node: ts.Node): ts.Type[] | undefined => {
    const { parent } = node;
    const members = (types: ts.Type[] | undefined, key?: string) => {
      const found = types?.flatMap(partsOf).map((type) => memberType(type, key));
      return found?.every((type) => type !== undefined) ? found : undefined;
    };
    if (wrapper(parent)) return storedTypes(parent);
    if (ts.isDeleteExpression(parent)) return [checker.getUndefinedType()];
    if (ts.isForInStatement(parent)) return [checker.getStringType()];
    if (ts.isForOfStatement(parent)) return members([typeAt(parent.expression, checker)]);
    if (modifies(parent)) {
      // Arithmetic assignment stores the result. A missing numeric operand
      // converts to NaN (or zero for bitwise operations). Mixing with bigint
      // throws before the write. Addition may also concatenate strings.
      const op = calculates(node);
      if (
        op &&
        op !== '+=' &&
        partsOf(typeAt(unwrap(parent.right), checker)).every(
          (part) => part.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.Undefined),
        )
      )
        return [checker.getNumberType()];
      const given = [typeAt(parent.right, checker)];
      if (!isPattern(parent)) return given;
      // The right side is only a default.
      const own = storedTypes(parent)?.flatMap(partsOf);
      return own && [...own.filter(({ flags }) => !(flags & ts.TypeFlags.Undefined)), ...given];
    }
    if (ts.isPropertyAssignment(parent)) return members(storedTypes(parent.parent), memberKey(parent.name));
    if (ts.isArrayLiteralExpression(parent))
      return members(storedTypes(parent), String(parent.elements.indexOf(node as ts.Expression)));
    return;
  };
  /** The same for the change of an element, as in `(l.xs as any)[0] = 1` and `(l.xs as any).push(1)`. */
  const hiddenElement = (store: FieldChange, target: ts.Type) => {
    const { node, keys } = changedElement(store);
    let type: ts.Type | undefined = target;
    for (const key of keys) type = type && memberType(checker.getNonNullableType(type), key);
    // If the place has the type of the field, TypeScript reports a wrong value itself.
    const own = typeAt(node, checker);
    if (!type || (!holdsAny(own) && checker.isTypeAssignableTo(own, type))) return;
    const values = insertionAt(node)?.values;
    if (!values) return replacedBy(node, placeValue({ node, object: store.object }), type);
    const element = memberType(checker.getNonNullableType(type), undefined);
    for (const value of element ? values : []) {
      const given = typeAt(ts.isSpreadElement(value) ? value.expression : value, checker);
      const found = mismatch(
        (ts.isSpreadElement(value) ? memberType(given, undefined) : given) ?? checker.getUnknownType(),
        element!,
      );
      if (found) return found;
    }
  };
  /** The same for a store to a field with the type `target`, or to an element of the array in it. */
  const pickedStore = (store: FieldChange, target: ts.Type, from: ReadPath = []) => {
    const { node, keys } = changedElement(store);
    let type: ts.Type | undefined = target;
    let path = from;
    for (const key of keys) {
      type = type && memberType(checker.getNonNullableType(type), key);
      path = inElement(path);
    }
    if (!type) return;
    const added = insertionAt(node)?.values;
    const pattern = node.parent;
    if (
      ts.isArrayLiteralExpression(pattern) &&
      ts.isExpression(node) &&
      modifies(pattern.parent) &&
      pattern.parent.left === pattern &&
      ts.isArrayLiteralExpression(pattern.parent.right)
    ) {
      const item = pattern.parent.right.elements[pattern.elements.indexOf(node)];
      if (item) return pickedMismatch(item, type, path);
    }
    const value = added ? undefined : placeValue({ node, object: store.object });
    // The constructor check judges a missing initial value, which the constructor can replace.
    if (value && ts.isClassLike(store.object) && hidesNil(value, type, checker)) return;
    if (!added) return value && pickedMismatch(value, type, path);
    const item = memberType(checker.getNonNullableType(type), undefined);
    for (const given of item ? added : []) {
      const found = ts.isSpreadElement(given)
        ? pickedMismatch(given.expression, type, path)
        : pickedMismatch(given, item!, inElement(path));
      if (found) return found;
    }
  };
  /** The problem of a store whose cast can hide it from TypeScript. */
  const hiddenMismatch = (store: FieldChange, target: ts.Type) =>
    replaces(store.node) ? replacedBy(store.node, placeValue(store), target) : hiddenElement(store, target);
  /** The problem of what a path of members reads from the value that a store gives a field or an element in it. */
  const storedMismatch = (
    store: FieldChange,
    target: ts.Type,
    from: ReadPath,
    misfit: { message: string } | undefined,
  ) => {
    const value = placeValue(store);
    if (replaces(store.node)) return value ? mismatchAt(typeAt(unwrap(value), checker), target, from) : misfit;
    const { node, keys } = changedElement(store);
    const values = insertionAt(node)?.values;
    if (values) keys.push(undefined);
    let type: ts.Type | undefined = target;
    for (const [i, key] of keys.entries()) {
      // The store is to another member.
      if (key !== undefined && from[i] !== undefined && from[i] !== element && from[i] !== key) return;
      type = type && memberType(checker.getNonNullableType(type), key);
    }
    const added = values?.map((one) => {
      const given = typeAt(ts.isSpreadElement(one) ? one.expression : one, checker);
      return ts.isSpreadElement(one) ? memberType(given, undefined) : given;
    });
    const given = added ?? storedTypes(node);
    if (!type || !given || from.length <= keys.length) return misfit;
    const place = type;
    return given.map((one) => one && mismatchAt(one, place, from.slice(keys.length))).find((found) => found);
  };
  const replacedBy = (place: ts.Node, value: ts.Expression | undefined, target: ts.Type) => {
    const operator = calculates(place);
    const stored = operator ? [] : (storedTypes(place) ?? [checker.getUnknownType()]);
    const types = value ? [typeAt(unwrap(value), checker)] : stored;
    const type = types[0];
    const wrong = types.map((given) => mismatch(given, target)).find((found) => found);
    if (wrong || !operator) return wrong;
    const isText = (t: ts.Type) => !!(t.flags & ts.TypeFlags.StringLike);
    const parts = target.isUnion() ? target.types : [target];
    const [number, bigint] = [checker.getNumberType(), checker.getBigIntType()];
    // The sum of a text and any other value is a text.
    const texts = operator === '+=' ? [...parts, ...(type ? [type] : [])].filter(isText) : [];
    return (
      (texts.length ? mismatch(checker.getStringType(), target) : undefined) ??
      (operator === '+=' && (parts.every(isText) || (type && isText(type)))
        ? undefined
        : mismatch(bigint, target) && mismatch(number, target))
    );
  };
  /** The problem of a store in a base class or an interface that gives the field a wider type than the class of the reader. */
  const widerStore = (store: FieldChange, key: string, target: ts.Type, indexed = false) => {
    const value = placeValue(store);
    const given = value ? (testedItem(value, checker) ?? [typeAt(value, checker)]) : storedTypes(store.node);
    if (!given || !ts.isExpression(store.node) || ts.isClassLike(store.object)) return;
    // The initializer in the derived class comes after the constructor of the base class.
    const code = store.object.kind === ts.SyntaxKind.ThisKeyword && ts.findAncestor(store.node, ts.isFunctionLike);
    if (code && ts.isConstructorDeclaration(code)) return;
    const receiver = typeAt(store.object, checker);
    const field = checker.getPropertyOfType(receiver, key);
    const type = field ? checker.getTypeOfSymbol(field) : indexed ? receiver.getStringIndexType() : undefined;
    if (!type || checker.isTypeAssignableTo(type, target)) return;
    const wrong = given.map((type) => mismatch(type, target)).find((found) => found);
    // The type of a new object does not say that a spread can make a member `undefined`.
    const lost = !wrong && value && lostMember(value, [], checker, target);
    return lost ? { message: lost } : wrong;
  };
  // A write to a prototype leaves an instance's own field alone. But in S.prototype.read()
  // the method reads the prototype itself.
  let receivers: Set<ts.Symbol> | undefined;
  const unusedPrototype = (object: ts.Expression) => {
    const cls = prototypeClass(object, checker);
    if (!cls) return false;
    if (!receivers) {
      const used = new Set<ts.Symbol>();
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && isAccess(node.expression)) {
          const receiver = prototypeClass(node.expression.expression, checker);
          if (receiver) used.add(receiver);
        }
        ts.forEachChild(node, visit);
      };
      [...files, ...apart].forEach(visit);
      receivers = used;
    }
    return !receivers.has(cls);
  };
  // A wrong member of a literal says nothing about its siblings or the object itself.
  const missing = new Map<ts.Node, Set<string>>();
  // In a source checkout the annotation helpers compare Array.prototype methods by identity.
  const helpers = fileURLToPath(new URL('./annotations', import.meta.url)).replaceAll('\\', '/') + '.ts';
  let exposedPrototype: boolean | undefined;
  const prototypeAccess = () =>
    (exposedPrototype ??= [...files, ...apart].some((file) => file.fileName !== helpers && mentionsPrototype(file)));
  /** Whether a key can be any text, or this one in a call of the local function that has it as a parameter. */
  const canBe = (index: ts.Expression, key: string, seen = new Set<ts.Identifier>()): boolean => {
    const type = typeAt(index, checker);
    const parts = type.isUnion() ? type.types : [type];
    const isAnyText = parts.some((part) =>
      (part.isIntersection() ? part.types : [part]).some(({ flags }) => flags & ts.TypeFlags.String),
    );
    if (!isAnyText || otherLoopKeys(index, key, checker, prototypeAccess)) return false;
    // An explicit string annotation can widen a constant whose initializer names a single key.
    const initial = constantBinding(index, checker)?.declaration.initializer;
    if (!matchesKey(initial ?? index, key)) return false;
    const name = ts.isIdentifier(index) ? bindingOf(index) : undefined;
    if (!name) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    return argumentsFor(name)?.some((arg) => canBe(arg, key, seen) || canName(arg, key, checker)) ?? true;
  };
  /** A cast to a record or a mapped type can hide the object of an unconstrained parameter. */
  const genericObject = (object: ts.Expression) => {
    const base = origin(object);
    const initial = constantBinding(base, checker)?.declaration.initializer;
    const from = initial ? unwrap(initial) : base;
    return partsOf(typeAt(from, checker)).some(
      (type) =>
        !!(type.flags & (ts.TypeFlags.Instantiable | ts.TypeFlags.Unknown)) ||
        !!(
          (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped &&
          type.aliasTypeArguments?.some((t) => t.flags & ts.TypeFlags.Instantiable)
        ),
    );
  };
  /** Whether a store has a calculated key that can be this field. A dictionary has a type for its values. */
  const isCalculated = (index: ts.Expression, object: ts.Expression, key: string) =>
    canBe(index, key) && (!typeAt(object, checker).getStringIndexType() || genericObject(object));
  /** The object in `target[key] = options[key]` that gives the target the member of the same name. */
  const sameKey = ({ node }: Pick<FieldChange, 'node'>): ts.Expression | undefined => {
    const value = ts.isElementAccessExpression(node) && assignedTo(node);
    return value ? sameKeyOf(node.argumentExpression, value) : undefined;
  };
  const assignedTo = (node: ts.Node) =>
    ts.isBinaryExpression(node.parent) &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    node.parent.left === node
      ? node.parent.right
      : undefined;
  /** The object `options` in a value `options[key]` for the same key. */
  const sameKeyOf = (given: ts.Expression, right: ts.Expression): ts.Expression | undefined => {
    const constantOf = (read: ts.Expression) => {
      let index = unwrap(read);
      // `const own = key as keyof T`
      for (;;) {
        const given = constantBinding(index, checker)?.declaration.initializer;
        if (!given || !ts.isIdentifier(unwrap(given))) break;
        index = unwrap(given);
      }
      const binding = ts.isIdentifier(index) && bindingOf(index);
      const uses = binding ? (namesOf(index.getSourceFile()).get(binding.text) ?? []) : [];
      return binding && uses.every((use) => bindingOf(use) !== binding || !changed(use)) ? binding : undefined;
    };
    const value = unwrap(right);
    const key = constantOf(given);
    return key && ts.isElementAccessExpression(value) && constantOf(value.argumentExpression) === key
      ? value.expression
      : undefined;
  };
  /**
   * The type of `options` in a value `options[key]` for the same key, and the types that its member `name` can have. A
   * constant can hold the value, as in `const v = patch[key]; if (v !== undefined) size[key] = v;`. The test excludes
   * the `undefined` of the member.
   */
  const sameMember = (index: ts.Expression, right: ts.Expression, name: string) => {
    const value = unwrap(right);
    const initial = constantBinding(value, checker)?.declaration.initializer;
    const from = sameKeyOf(index, value) ?? (initial && sameKeyOf(index, initial));
    if (!from) return;
    const source = typeAt(from, checker);
    const member = memberType(source, name);
    const read = typeAt(value, checker);
    // The type of a tested value is `T[K] & {}` or `T[K] & ({} | null)`.
    const tests = read.isIntersection() ? read.types.filter((type) => !isOpenKey(type)) : [];
    const isExcluded = (part: ts.Type) =>
      !!(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) &&
      tests.some((type) => !checker.isTypeAssignableTo(part, type));
    return { source, parts: member && partsOf(member).filter((part) => !isExcluded(part)) };
  };
  /**
   * Why a value of a type such as `T[K]` can have another type than the member `key`. TypeScript compares such a value
   * with the same `T[K]`, but a call can give K a union such as `'width' | 'name'`, and then the value of one field goes
   * to the other. Only the calls of a function that no other code can call show which keys there are.
   */
  const keyUnion = (
    index: ts.Expression,
    object: ts.Type | undefined,
    key: string,
    target: ts.Type,
    mayBe: (type: ts.Type) => boolean,
  ) => {
    const type = typeAt(index, checker);
    const open = openKeyOf(type);
    if (!open) return;
    const message = `A call can give ${checker.typeToString(open)} a union of keys, and then the value is not the one for the key. Store the field by its own name instead`;
    let code: ts.Node | undefined = index;
    let own: readonly ts.Type[] = [];
    while (code && !own.includes(open)) {
      code = ts.findAncestor(code.parent, ts.isFunctionLike);
      own = (code && checker.getSignatureFromDeclaration(code as ts.SignatureDeclaration)?.typeParameters) ?? [];
    }
    const fits = (call: ts.CallExpression) => {
      const signature = checker.getResolvedSignature(call);
      const given = signature && checker.getTypeArgumentsForResolvedSignature(signature);
      if (!given) return false;
      const standsFor = (one: ts.Type) => given[own.indexOf(one)] ?? one;
      const receiver = object && standsFor(object);
      if (object && own.includes(object) && !mayBe(receiver!)) return true;
      const names = partsOf(standsFor(open));
      if (!names.every((name) => name.isStringLiteral())) return false;
      if (!names.some((name) => name.value === key)) return true;
      // TypeScript does not compare an argument of the type any with the type for the key.
      if (!receiver || call.arguments.some(isAny)) return false;
      return names.every((name) => {
        const member = memberType(receiver, name.value);
        return !!member && !mismatch(member, target);
      });
    };
    return code && callsOf(code as ts.SignatureDeclaration)?.every(fits) ? undefined : message;
  };
  const openKeyOf = (type: ts.Type) => (type.isIntersection() ? type.types : [type]).find(isOpenKey);
  const isOpenKey = (type: ts.Type): boolean =>
    type.flags & ts.TypeFlags.TemplateLiteral
      ? (type as ts.TemplateLiteralType).types.some(isOpenKey)
      : !!(type.flags & ts.TypeFlags.Instantiable);
  type CalculatedMember = (ts.PropertyAssignment | ts.MethodDeclaration) & { name: ts.ComputedPropertyName };
  /** The members with a calculated name of new objects, as in `{ ...size, [key]: value }`. */
  let calculatedMembers: CalculatedMember[] | undefined;
  /** Why such a member can give the field a value of another type. TypeScript does not compare it with the field. */
  const calculatedMember = (key: string, target: ts.Type, from: ReadPath, shape: ts.Type) => {
    if (!calculatedMembers) {
      const found: CalculatedMember[] = [];
      for (const source of [...files, ...apart])
        visitAll(source, (node) => {
          if (
            (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
            ts.isObjectLiteralExpression(node.parent) &&
            ts.isComputedPropertyName(node.name) &&
            memberKey(node.name) === undefined &&
            !isPattern(node.parent)
          )
            found.push(node as CalculatedMember);
        });
      calculatedMembers = found;
    }
    for (const member of calculatedMembers) {
      const index = member.name.expression;
      const literal = member.parent as ts.ObjectLiteralExpression;
      const value = ts.isMethodDeclaration(member) ? undefined : member.initializer;
      if (!canBe(index, key) && !canName(index, key, checker)) continue;
      // The value of a later member with the name replaces this one.
      const later = literal.properties.slice(literal.properties.indexOf(member) + 1);
      const replaced = later.some((one) => {
        if (!ts.isSpreadAssignment(one)) return memberKey(one.name) === key;
        const own = checker.getPropertyOfType(typeAt(one.expression, checker), key);
        return !!own && !(own.flags & ts.SymbolFlags.Optional);
      });
      if (replaced) continue;
      const place = checker.getContextualType(literal);
      const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable;
      const type = place && !(place.flags & open) ? place : typeAt(literal, checker);
      // For `o: T`, the type of `{ ...o, [key]: value }` is T with any member more.
      const own = type.isIntersection() && type.types.find(({ flags }) => flags & ts.TypeFlags.Instantiable);
      if (!mayFitType(own || type, shape, !own)) continue;
      const same = value && sameMember(index, value, key);
      const access = typeAt(value ?? member, checker);
      // TypeScript compares a value of the type any with nothing.
      const problem =
        access.flags & ts.TypeFlags.Any && !(target.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
          ? { message: `${value!.getText()} has the type any` }
          : (same?.parts ?? [access]).map((type) => mismatchAt(type, target, from)).find((found) => found);
      if (!problem) continue;
      if (
        value &&
        literal.properties.length === 1 &&
        typeAt(index, checker).isTypeParameter() &&
        isolatedResult(literal)
      )
        continue;
      const object = access.flags & ts.TypeFlags.IndexedAccess ? (access as ts.IndexedAccessType) : undefined;
      const isSame = object?.indexType === typeAt(index, checker);
      const union = keyUnion(index, isSame ? object?.objectType : undefined, key, target, (one) =>
        mayFitType(one, shape, false),
      );
      if (!union && openKeyOf(typeAt(index, checker))) continue;
      return { node: member, message: union && !same?.parts ? `${problem.message}. ${union}` : problem.message };
    }
  };
  /** The stores of a value that the code copies from a field with a wrong one, each with the reason, by the wrong member. */
  const copies = new Map<ts.Node, { member: string; message: string }[]>();
  /** The paths in the values of stores that `follow` still has to trace. */
  let asked: { store: ts.Node; member: string; from: readonly string[] }[] = [];
  /** All of them, also those that `follow` has traced. */
  const paths = new Map<ts.Node, Set<string>>();
  /**
   * Why a store can give the field, or what a path of members and elements reads from it, a copy of such a value. If only a
   * part of the path is known to be wrong, as in `o.a` for `o.a.b`, the rest of it is traced first. With `isNew`, nothing is
   * known about the path.
   */
  const copyIn = (store: ts.Node, from?: ReadPath, isNew = false) => {
    const all = copies.get(store) ?? [];
    if (!from) return all[0]?.message;
    if (!from.every((step) => step !== optional))
      return missing.get(store)?.has(JSON.stringify(from.filter((step) => step !== element)))
        ? all[0]?.message
        : undefined;
    const names = from.filter((step) => step !== element);
    const [wanted, key] = [names.join('.'), from.join('.')];
    const starts = (a: string, b: string) => `${a}.`.startsWith(`${b}.`);
    const found = all.find(({ member }) => member === key || (wanted && starts(member, wanted)));
    if (!found && key && (isNew || all.some(({ member }) => !member || starts(wanted, member)))) {
      const known = paths.get(store) ?? new Set<string>();
      if (!known.has(key)) asked.push({ store, member: key, from });
      paths.set(store, known.add(key));
    }
    return found?.message;
  };
  /**
   * The members of an object of a type, also in an object in it, each as a path. An object of a class needs none, because the
   * fields of the class are checked themselves.
   */
  const pathsOf = (type: ts.Type, depth = 2): string[][] =>
    partsOf(checker.getNonNullableType(type)).flatMap((part) => {
      const own = part.isIntersection() ? part.types : [part];
      if (
        !depth ||
        !own.every((one) => one.flags & ts.TypeFlags.Object && one.symbol && !(one.symbol.flags & ts.SymbolFlags.Class))
      )
        return [];
      // The members of an array and of a function are not those of a new object.
      const item = part.getNumberIndexType();
      if (item && checker.isArrayType(part)) return pathsOf(item, depth - 1);
      if (item ?? part.getCallSignatures()[0]) return [];
      return checker
        .getPropertiesOfType(part)
        .filter(({ declarations }) => declarations?.some((d) => !d.getSourceFile().isDeclarationFile))
        .flatMap((member) => [
          [member.name],
          ...pathsOf(checker.getTypeOfSymbol(member), depth - 1).map((path) => [member.name, ...path]),
        ]);
    });
  /** Why a value that TypeScript accepts for a member can have another type. */
  const hiddenValue = (node: ts.Node, value: ts.Expression, target: ts.Type, path: ReadPath) => {
    const [hidden] = path.length ? [] : hiddenIn(node, value, target, { checker, unset, passed: passed() });
    if (!hidden) return pickedMismatch(value, target, path)?.message;
    return hidden.by
      ? `${hidden.message}, and the code ${whereOf(hidden.by)} can change it after a check. Copy it to a constant and check that`
      : hidden.message;
  };
  /** The stores of a value that does not fit by `Object.assign`, `Reflect.set` and the like, with the problem. */
  const reflectedStores = (source: ts.SourceFile, key: string, target: ts.Type, path: ReadPath = []) => {
    const found: { node: ts.Node; object: ts.Expression; message: string; dynamic?: boolean }[] = [];
    const add = (node: ts.Node, object: ts.Expression, type: ts.Type, fits = target, dynamic = false) => {
      if (checker.isTypeAssignableTo(type, fits)) return;
      const misfit = path.length ? mismatchAt(type, target, path) : mismatch(type, target);
      if (misfit) found.push({ node, object, message: misfit.message, dynamic });
    };
    const typeOf = (of: ts.Type, name: string, at: ts.Node) => {
      const property = checker.getPropertyOfType(of, name);
      return property && checker.getTypeOfSymbolAtLocation(property, at);
    };
    for (const place of placesOf(source).get(key) ?? []) {
      const value = placeValue(place);
      const call = ts.isCallExpression(place.node) || (ts.isObjectLiteralElementLike(place.node) && place.node.parent);
      const object = place.object as ts.Expression;
      if (!call || (reflected(place.node.parent.parent) === 'assign' && unusedPrototype(object))) continue;
      if (value) {
        add(place.node, object, typeAt(value, checker));
        const problem = hiddenValue(place.node, value, target, path) ?? copyIn(place.node, path);
        if (problem) found.push({ node: place.node, object, message: problem });
      } else if (ts.isGetAccessor(place.node)) add(place.node, object, typeAt(place.node, checker));
    }
    for (const call of reflections(source)) {
      const name = reflected(call);
      const [object, at, value, receiver] = call.arguments;
      if (!object || !at) continue;
      if (name === 'assign' && !unusedPrototype(object)) {
        // Nothing reads a new `{}` before the call ends, so a later literal with the name replaces the values before it.
        const isNew = ts.isObjectLiteralExpression(object) && !object.properties.length;
        // The store of the new object finds each member that can be `undefined` in it, unless the code checks it before.
        const known = isNew && onlyStored(call, checker);
        const sets = (p: ts.ObjectLiteralElementLike) =>
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && memberKey(p.name) === key;
        const first = call.arguments.findLastIndex(
          (given) => isNew && ts.isObjectLiteralExpression(given) && given.properties.some(sets),
        );
        for (const given of call.arguments.slice(Math.max(1, first))) {
          // The names in a literal are found above, but a spread after such a name replaces its value.
          const entries = ts.isObjectLiteralExpression(given) ? [...given.properties] : [];
          const last = entries.findLastIndex((p) => p.name && memberKey(p.name) === key);
          const copied =
            last < 0 ? [given] : entries.slice(last + 1).flatMap((p) => (ts.isSpreadAssignment(p) ? p.expression : []));
          for (const p of last < 0 ? [] : entries.slice(last + 1))
            if (
              ts.isPropertyAssignment(p) &&
              ts.isComputedPropertyName(p.name) &&
              isCalculated(p.name.expression, object, key)
            )
              add(call, object, typeAt(p.initializer, checker), target, true);
          for (const from of copied) {
            const loss = !known && lostMember(from, [key], checker);
            if (loss && !checker.isTypeAssignableTo(checker.getUndefinedType(), target))
              found.push({ node: call, object, message: loss });
            const type = typeAt(from, checker);
            for (const part of type.isUnion() ? type.types : [type]) {
              const index = part.getStringIndexType();
              const given =
                typeOf(part, key, from) ?? (index && !omitsKey(call, from, key, checker) ? index : undefined);
              if (
                given &&
                given === index &&
                given.flags & ts.TypeFlags.Any &&
                !(target.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
              )
                found.push({ node: call, object, message: `${from.getText()} has values of the type any` });
              for (const one of given?.isUnion() ? given.types : [given ?? []].flat())
                if (!known || !(one.flags & ts.TypeFlags.Undefined)) add(call, object, one);
              const symbol = checker.getPropertyOfType(part, key);
              const message = unsetField({ symbol, object: from }, from, { checker, unset, passed: passed() });
              if (message && !path.length && !checker.isTypeAssignableTo(checker.getUndefinedType(), target))
                found.push({ node: call, object, message });
            }
          }
        }
      }
      // The type of a key such as `const key = 'size'` lists its names. A key of the type string can be any name.
      const type = typeAt(at, checker);
      const to = (name === 'set' && receiver) || object;
      const listed = (type.isUnion() ? type.types : [type]).some((t) => t.isStringLiteral() && t.value === key);
      const calculated = isCalculated(at, to, key) || canName(at, key, checker);
      const dynamic = !listed && calculated && !unusedPrototype(to);
      const named = listed || dynamic;
      if (named && name === 'set' && value) add(call, to, typeAt(value, checker), target, dynamic);
      if (named && name === 'deleteProperty') add(call, object, checker.getUndefinedType(), target, dynamic);
      const descriptors: { type: ts.Type; dynamic: boolean }[] = [];
      if (named && name === 'defineProperty' && value) descriptors.push({ type: typeAt(value, checker), dynamic });
      if (name === 'defineProperties') {
        const isLiteral = ts.isObjectLiteralExpression(at) && !at.properties.some(ts.isSpreadAssignment);
        const own = typeOf(type, key, at);
        const index = isLiteral ? undefined : type.getStringIndexType();
        if (own) descriptors.push({ type: own, dynamic: false });
        if (index && !unusedPrototype(object)) descriptors.push({ type: index, dynamic: true });
        for (const p of isLiteral && !unusedPrototype(object) ? at.properties : [])
          if (
            ts.isPropertyAssignment(p) &&
            ts.isComputedPropertyName(p.name) &&
            isCalculated(p.name.expression, object, key)
          )
            descriptors.push({ type: typeAt(p.initializer, checker), dynamic: true });
      }
      for (const { type: descriptor, dynamic } of descriptors) {
        const got = typeOf(descriptor, 'get', at);
        const has = (one: string) => {
          const property = checker.getPropertyOfType(descriptor, one);
          return !!property && !(property.flags & ts.SymbolFlags.Optional);
        };
        // Without a getter the field reads as undefined.
        const isUnset = has('get') ? !!(got!.flags & ts.TypeFlags.Undefined) : !got && has('set');
        const read = isUnset ? checker.getUndefinedType() : got?.getCallSignatures()[0]?.getReturnType();
        // TypeScript widens 'on' in a descriptor to string.
        for (const given of [typeOf(descriptor, 'value', at), read])
          if (given) add(call, object, given, checker.getBaseTypeOfLiteralType(target), dynamic);
      }
    }
    return found.filter(({ object }) => !writtenHere(object, checker));
  };
  /** The problem of what the code gives an element, or what a call such as `xs.push(1)` adds to an array. */
  const elementMisfit = (place: ts.Expression, target: ts.Type) => {
    const values = ts.isElementAccessExpression(place) && replaces(place) ? undefined : insertionAt(place)?.values;
    if (!values) return replacedBy(place, placeValue({ node: place, object: place }), target);
    const added = values.map((value) => {
      const type = typeAt(ts.isSpreadElement(value) ? value.expression : value, checker);
      return ts.isSpreadElement(value) ? (memberType(type, undefined) ?? checker.getUnknownType()) : type;
    });
    return added.map((type) => mismatch(type, target)).find((found) => found);
  };
  const shared = sharedArrays([...files, ...apart], checker, elementMisfit);
  // The copied element can come directly from a parameter, without a field that holds the collection.
  const copiedElement = (value: ts.Expression) => {
    let node = unwrap(value);
    let read = false;
    // Indexing can alternate with Map.get, as in rows.get(key)![i]!.
    for (;;) {
      if (ts.isElementAccessExpression(node)) node = unwrap(node.expression);
      else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'get'
      ) {
        const map = unwrap(node.expression.expression);
        if (!['Map', 'ReadonlyMap'].includes(typeAt(map, checker).symbol?.name ?? '')) break;
        node = map;
      } else break;
      read = true;
    }
    if (!read) return;
    const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    return symbol && shared(symbol, typeAt(node, checker));
  };
  const sharedProblem = (key: string, found: NonNullable<ReturnType<typeof shared>>) => {
    const place = placeOf(found.store.getSourceFile(), found.store.getStart());
    const type = checker.typeToString(found.element);
    return `Field ${key} is given a value of another type in line ${place.line} of ${basename(place.file)}: ${found.message}. The collection of ${type} can be the one that this line changes. Give the code there a copy`;
  };
  // The trace of copies asks about many fields, so what does not depend on the field is looked up once.
  let stores: Map<string | undefined, FieldChange[]> | undefined;
  const misfitsIn = memo(find);
  // A namespace can call a reader with a computed key. A dynamic import can load any module.
  const namespaces = memo((file: ts.SourceFile) => {
    const loaded = new Set<ts.SourceFile>();
    let unknown = false;
    if (file.isDeclarationFile) return { loaded, unknown };
    visitAll(file, (node) => {
      if (node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(node.parent)) {
        const specifier = node.parent.arguments[0];
        const source =
          specifier && ts.isStringLiteralLike(specifier) && checker.getSymbolAtLocation(specifier)?.valueDeclaration;
        if (source && ts.isSourceFile(source)) loaded.add(source);
        else unknown = true;
      } else if (ts.isIdentifier(node) && node.text === 'require') {
        unknown = true;
      } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier;
        if (!specifier) return;
        const bindings = ts.isImportDeclaration(node) && node.importClause?.namedBindings;
        if (
          bindings &&
          ts.isNamedImports(bindings) &&
          !bindings.elements.some((p) => p.propertyName && ts.isStringLiteral(p.propertyName))
        )
          return;
        const source = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
        if (source && ts.isSourceFile(source)) loaded.add(source);
        else if (ts.isStringLiteralLike(specifier) && specifier.text.startsWith('.')) unknown = true;
      } else if (ts.isImportEqualsDeclaration(node)) unknown = true;
    });
    return { loaded, unknown };
  });
  // A fresh object in a returned dictionary cannot already be the argument of a reader.
  // Keep the store if code can pass it on, replace the parameter or call the reader without making a fresh argument.
  const entryParameter = memo((owner: ts.Type) => {
    const type = owner.symbol?.declarations?.[0];
    if (!type || !ts.isTypeLiteralNode(type) || !ts.isParameter(type.parent)) return false;
    const parameter = type.parent;
    const fn = parameter.parent;
    const source = type.getSourceFile();
    if (
      !ts.isIdentifier(parameter.name) ||
      parameter.initializer ||
      parameter.dotDotDotToken ||
      !ts.isFunctionDeclaration(fn) ||
      fn.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === 'this') ||
      !fn.name ||
      fn.parent !== source ||
      !ts.isExternalModule(source) ||
      ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Default
    )
      return false;
    for (const use of namesOf(source).get(parameter.name.text) ?? []) {
      if (use === parameter.name || bindingOf(use) !== parameter.name) continue;
      if (!ts.isPropertyAccessExpression(use.parent) || use.parent.expression !== use) return false;
    }
    const name = fn.name;
    const position = fn.parameters.indexOf(parameter);
    for (const file of [...files, ...apart]) {
      for (const id of namesOf(file).get(name.text) ?? []) {
        if (id === name || ts.isTypeQueryNode(id.parent)) continue;
        const call = id.parent;
        if (!ts.isCallExpression(call) || call.expression !== id || call.arguments.some(ts.isSpreadElement))
          return false;
        const argument = call.arguments[position];
        if (
          !argument ||
          !ts.isObjectLiteralExpression(argument) ||
          !argument.properties.every((p) => ts.isPropertyAssignment(p) && memberKey(p.name) !== '__proto__')
        )
          return false;
      }
      const { loaded, unknown } = namespaces(file);
      if (unknown || loaded.has(source)) return false;
    }
    return true;
  });
  const dictionaryEntry = memo((call: ts.CallExpression) => {
    const target = call.arguments[0];
    if (!target || !ts.isObjectLiteralExpression(target) || target.properties.length) return false;
    const callback = call.parent;
    if (!ts.isArrowFunction(callback) || callback.body !== call) return false;
    const map = callback.parent;
    if (
      !ts.isCallExpression(map) ||
      !ts.isPropertyAccessExpression(map.expression) ||
      map.expression.name.text !== 'map'
    )
      return false;
    const method = checker.getResolvedSignature(map)?.declaration;
    if (
      !method ||
      !platformFile(method.getSourceFile()) ||
      !partsOf(typeAt(map.expression.expression, checker)).every((t) => checker.isArrayType(t))
    )
      return false;
    const field = map.parent;
    if (
      !ts.isPropertyAssignment(field) ||
      !ts.isObjectLiteralExpression(field.parent) ||
      !ts.isReturnStatement(field.parent.parent)
    )
      return false;
    const result = checker.getContextualType(field.parent);
    return !!result && !result.getProperties().length && result.getStringIndexType()?.flags === ts.TypeFlags.Unknown;
  });
  const localAssignments = memo((call: ts.CallExpression) => localAssignment(call, checker));
  const misfitAt = (store: FieldChange, asks: Parameters<typeof misfitOf>[2]) => {
    // `xs.splice(i, 1)` adds nothing.
    const insertion = insertionAt(changedElement(store).node);
    if (insertion?.values.length === 0 && !insertion.unknownResult) return;
    if (
      insertion &&
      directCollectionCall(store.node) &&
      userCollectionMethod(
        partsOf(typeAt(insertion.receiver, checker)).map((t) => {
          const d = t.symbol?.valueDeclaration;
          return d && ts.isClassLike(d) ? d : undefined;
        }),
        insertion.name,
      )
    )
      return;
    const source = store.node.getSourceFile();
    const value = isApart.has(source) ? placeValue(store) : undefined;
    const misfits = misfitsIn(source);
    if (!value) return misfitOf(store.node, misfits, asks);
    const read = misfits.filter((one) => !unread(one, store.node));
    return misfitOf(store.node, read, { ...asks, value });
  };
  /** Whether an argument has a member of a name, any member, or the name as its value. */
  const mayName = (arg: ts.Expression, key: string) =>
    partsOf(typeAt(arg, checker)).some(
      (part) =>
        checker.getPropertyOfType(part, key) ??
        part.getStringIndexType() ??
        ((part.flags & ts.TypeFlags.String) !== 0 || (part.isStringLiteral() && part.value === key)),
    );
  const reflecting = memo((key: string) =>
    [...files, ...apart].filter(
      (source) =>
        placesOf(source).has(key) ||
        reflections(source).some((call) => call.arguments.some((arg) => mayName(arg, key))),
    ),
  );
  const maySame = memo((type: ts.Type) => memo((other: ts.Type) => outside.maySame(type, other)));
  let extending: ts.ClassLikeDeclaration[] | undefined;
  let traced: ReturnType<typeof copiedValues> | undefined;
  const flows = () =>
    (traced ??= copiedValues(
      [...files, ...apart],
      checker,
      whereOf,
      mismatchAt,
      (type, other) => maySame(type)(other),
      (type) => outside.shapeOf(type),
    ));
  const elsewhere = apart.length
    ? outsideStores(files, program, generated, apart, undefined, false, assumeNoExternalAliasing)
    : undefined;
  const outside = outsideStores(files, program, generated, undefined, elsewhere);
  /** The only escape of a fresh result is a direct return from an unreferenced generic builder.
   * An explicit return type could supply a reader with that type even without a call in this file. */
  const isolatedResult = memo((result: ts.Expression) => {
    const ret = result.parent;
    if (!ts.isReturnStatement(ret) || !ts.isBlock(ret.parent)) return false;
    const fn = ret.parent.parent;
    const source = result.getSourceFile();
    if (
      !ts.isFunctionDeclaration(fn) ||
      !fn.name ||
      !fn.typeParameters ||
      fn.type ||
      fn.parent !== source ||
      !ts.isExternalModule(source) ||
      fn.asteriskToken ||
      ts.getCombinedModifierFlags(fn) & (ts.ModifierFlags.Default | ts.ModifierFlags.Async) ||
      contractTag.test(source.text.slice(fn.pos, fn.getStart()))
    )
      return false;
    const names = namesOf(source);
    return !names.has('eval') && names.get(fn.name.text)?.length === 1 && !importedFiles().has(source);
  });
  /** A key union cannot put one member's value in another when Record<K, V> uses the same V for every K.
   * The empty object must stay local until the return. In particular, a record assertion on an input is no allocation. */
  const isolatedRecord = memo((node: ts.ElementAccessExpression) => {
    const receiver = node.expression;
    const d = constantBinding(receiver, checker)?.declaration;
    const initial = d?.initializer && unwrap(d.initializer);
    if (
      !d ||
      !initial ||
      !ts.isIdentifier(d.name) ||
      !ts.isObjectLiteralExpression(initial) ||
      initial.properties.length ||
      !assignedTo(node) ||
      !ts.isExpressionStatement(node.parent.parent)
    )
      return false;
    const type = typeAt(receiver, checker);
    const index = typeAt(node.argumentExpression, checker);
    if (
      type.aliasSymbol?.name !== 'Record' ||
      !type.aliasSymbol.declarations?.every((decl) => platformFile(decl.getSourceFile())) ||
      !index.isTypeParameter() ||
      type.aliasTypeArguments?.[0] !== index ||
      !type.aliasTypeArguments[1] ||
      hasTypeParameter(type.aliasTypeArguments[1], checker)
    )
      return false;
    let returned = false;
    for (const use of namesOf(node.getSourceFile()).get(d.name.text) ?? []) {
      if (use === d.name || use === receiver) continue;
      if (
        !isolatedResult(use) ||
        use.parent.parent !== d.parent.parent.parent ||
        ts.findAncestor(node, ts.isFunctionLike) !== use.parent.parent.parent
      )
        return false;
      returned = true;
    }
    return returned;
  });
  /** A spread makes a new object even when TypeScript gives it the type of the generic argument.
   * A write to the copy cannot reach any caller if only the function itself uses its result. */
  const isolatedCopy = memo((object: FieldChange['object']) => {
    if (!ts.isIdentifier(object)) return false;
    const d = constantBinding(object, checker)?.declaration;
    const initial = d?.initializer && unwrap(d.initializer);
    if (!d || !initial || !ts.isObjectLiteralExpression(initial) || initial.properties.length !== 1) return false;
    const spread = initial.properties[0]!;
    if (!ts.isSpreadAssignment(spread)) return false;
    // A wider constraint such as T extends object accepts ordinary class and interface
    // instances. A local Record annotation alone says nothing about those inputs.
    const input = typeAt(spread.expression, checker);
    if (!input.isTypeParameter()) return false;
    const entry = checker.getBaseConstraintOfType(input)?.getStringIndexType();
    if (!entry || !(entry.flags & ts.TypeFlags.Unknown)) return false;
    if (!((typeAt(object, checker).getStringIndexType()?.flags ?? 0) & ts.TypeFlags.Unknown)) return false;
    const source = object.getSourceFile();
    const fn = ts.findAncestor(d, ts.isFunctionLike);
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.name || fn.parent !== source || !ts.isExternalModule(source))
      return false;
    if (contractTag.test(source.text.slice(fn.pos, fn.getStart()))) return false;
    const names = namesOf(source);
    for (const use of names.get(object.text) ?? []) {
      if (use === d.name || bindingOf(use) !== d.name) continue;
      if (ts.findAncestor(use, ts.isFunctionLike) !== fn) return false;
      const access = use.parent;
      if (ts.isElementAccessExpression(access) && access.expression === use) {
        // A method could keep the receiver.
        if (ts.isCallExpression(outermost(access).parent)) return false;
      } else if (!ts.isReturnStatement(outermost(use).parent)) return false;
    }
    // Only direct recursive calls, no aliases or other entry points in the project.
    for (const use of names.get(fn.name.text) ?? []) {
      if (use === fn.name) continue;
      const call: ts.Node = use.parent;
      if (!ts.isCallExpression(call) || call.expression !== use || ts.findAncestor(call, ts.isFunctionLike) !== fn)
        return false;
    }
    return !importedFiles().has(source);
  });
  let imported: Set<ts.SourceFile> | undefined;
  function importedFiles() {
    if (imported) return imported;
    const found = new Set<ts.SourceFile>();
    let unknown = false;
    for (const file of [...files, ...apart])
      visitAll(file, (node) => {
        if (!file.isDeclarationFile && ts.isIdentifier(node) && node.text === 'require') unknown = true;
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const specifier = node.arguments[0];
          if (!specifier || !ts.isStringLiteralLike(specifier) || !checker.getSymbolAtLocation(specifier))
            unknown = true;
        }
        if (!ts.isStringLiteralLike(node)) return;
        const parent = node.parent;
        if (!(
          ts.isImportDeclaration(parent) ||
          ts.isExportDeclaration(parent) ||
          ts.isExternalModuleReference(parent) ||
          ts.isCallExpression(parent)
        ))
          return;
        for (const d of checker.getSymbolAtLocation(node)?.declarations ?? []) if (ts.isSourceFile(d)) found.add(d);
      });
    if (unknown) for (const file of [...files, ...apart]) found.add(file);
    imported = found;
    return found;
  }
  // A generic assertion erases the origin of a dictionary in the type of (this.table as any)[key].
  // Readonly alone is insufficient: a constructor, a subclass or an unchecked cast can replace the field.
  const privateTables = new Map<ts.Identifier, boolean>();
  const isPrivateTable = (object: FieldChange['object']) => {
    if (!ts.isIdentifier(object)) return false;
    const cached = privateTables.get(object);
    if (cached !== undefined) return cached;
    const result = privateTable(object, checker);
    privateTables.set(object, result);
    return result;
  };
  const dictionaries = new Map<ts.PropertyDeclaration, boolean>();
  const freshDictionary = (object: FieldChange['object']) => {
    if (ts.isClassLike(object)) return false;
    const access = unwrap(object);
    if (!ts.isPropertyAccessExpression(access) || access.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
    const field = checker.getSymbolAtLocation(access.name)?.valueDeclaration;
    if (!field || !ts.isPropertyDeclaration(field) || !field.initializer || !ts.isClassDeclaration(field.parent))
      return false;
    const cached = dictionaries.get(field);
    if (cached !== undefined) return cached;
    const flags = ts.getCombinedModifierFlags(field);
    const init = unwrap(field.initializer);
    if (
      !(flags & ts.ModifierFlags.Readonly) ||
      flags & ts.ModifierFlags.Static ||
      !ts.isCallExpression(init) ||
      init.arguments.length !== 1 ||
      init.arguments[0]!.kind !== ts.SyntaxKind.NullKeyword ||
      !ts.isPropertyAccessExpression(init.expression) ||
      init.expression.name.text !== 'create' ||
      !ts.isIdentifier(init.expression.expression) ||
      init.expression.expression.text !== 'Object' ||
      !builtIn(checker.getSymbolAtLocation(init.expression.expression)?.valueDeclaration)
    )
      return false;

    const owner = field.parent;
    const key = access.name.text;
    const read = { owner: typeAt(owner, checker), key };
    const ignored = (change: FieldChange) => {
      let { node } = change;
      if (node === field || !replaces(node)) return true;
      // Clearing a dictionary on disposal cannot make it an alias of another instance.
      while (wrapper(node.parent)) node = node.parent;
      const value = placeValue({ node, object: change.object });
      return !!value && unwrap(value).kind === ts.SyntaxKind.NullKeyword;
    };
    const replaced = outside.replacementOf(read, owner, ignored) ?? elsewhere?.replacementOf(read, owner, ignored);
    dictionaries.set(field, !replaced);
    return !replaced;
  };
  /** Each place that can read a member, by its name, or by '' for a key known only at run time. */
  let reads: Map<string, ts.Expression[]> | undefined;
  const readsOf = (name: string) => {
    if (!reads) {
      reads = new Map();
      const add = (key = '', node: ts.Expression) => {
        const list = reads!.get(key);
        if (list) list.push(node);
        else reads!.set(key, [node]);
      };
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node)) add(node.name.text, node);
        else if (
          ts.isCallExpression(node) &&
          node.arguments[0] &&
          ['Object.values', 'Object.entries'].includes(node.expression.getText())
        ) {
          for (const member of typeAt(node.arguments[0], checker).getProperties()) add(member.name, node);
        } else if (ts.isCallExpression(node) && node.arguments[1] && reflected(node) === 'get') {
          const key = literalKey(node.arguments[1]);
          if (key !== undefined) add(key, node);
        } else if (ts.isElementAccessExpression(node)) add(literalKey(node.argumentExpression), node);
        else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent))
          add(node.propertyName ? memberKey(node.propertyName) : node.name.getText(), node.name as ts.Expression);
        // Also the pattern of an assignment, as in `({ parts: x } = p)`.
        else if (ts.isPropertyAssignment(node)) add(memberKey(node.name), node.initializer);
        else if (ts.isShorthandPropertyAssignment(node)) add(node.name.text, node.name);
        ts.forEachChild(node, visit);
      };
      for (const source of [...files, ...apart]) visit(source);
    }
    const computed = (reads.get('') ?? []).filter(
      (node) =>
        !ts.isElementAccessExpression(node) ||
        isOpen(node) ||
        !!typeAt(node.expression, checker).getStringIndexType() ||
        // An object that `o?.[key]` reads can be undefined.
        checker.getPropertyOfType(
          checker.getApparentType(checker.getNonNullableType(typeAt(node.expression, checker))),
          name,
        ),
    );
    return [...(reads.get(name) ?? []), ...computed];
  };
  /** Whether an expression only asks for the names in an object, or whether it is there or the same as another one. */
  const onlyAsks = (node: ts.Expression) => {
    const { parent } = node;
    if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
    if (ts.isForInStatement(parent)) return parent.expression === node;
    if (ts.isCallExpression(parent)) return parent.arguments[0] === node && reflected(parent) === 'keys';
    if (!ts.isBinaryExpression(parent)) return false;
    const { kind } = parent.operatorToken;
    if (kind === ts.SyntaxKind.InKeyword) return parent.right === node;
    // `==` can call a function in the object.
    return kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  };
  /** Whether a type such as `T` or `this['parts']` can be any type. */
  const isOpen = (node: ts.Expression) => {
    const type = typeAt(node, checker);
    return !!(type.flags & ts.TypeFlags.Instantiable) && !checker.getBaseConstraintOfType(type);
  };
  /** Whether code of the run reads the dictionary in a field, or a field with the same name, as an object that `fits`. */
  const readsAs = (dictionary: ts.Expression, fits: (node: ts.Expression) => boolean) =>
    readsOf((unwrap(dictionary) as ts.PropertyAccessExpression).name.text).some((read) => {
      // A computed read such as lists[key] can get the dictionary from its owner or from a second
      // object that holds the same dictionary. Keep the read if either comparison admits an alias.
      if (ts.isElementAccessExpression(read) && literalKey(read.argumentExpression) === undefined) {
        const base = (unwrap(dictionary) as ts.PropertyAccessExpression).expression;
        const receiver = checker.getTypeAtLocation(read.expression);
        const owner = checker.getTypeAtLocation(base);
        if (
          !isAny(read) &&
          !isParameter(dictionary) &&
          !isOpen(dictionary) &&
          !mayFitType(checker.getTypeAtLocation(read), checker.getTypeAtLocation(dictionary), false) &&
          !maySame(receiver)(checker.getBaseConstraintOfType(owner) ?? owner)
        )
          return false;
      }
      const casts = [read];
      let node = read;
      while (wrapper(node.parent)) casts.push((node = node.parent as ts.Expression));
      if (onlyAsks(node)) return false;
      // A local can later be narrowed by a guard or a cast. Enumeration hands the dictionary to another expression.
      if (ts.isCallExpression(read) || (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)))
        return true;
      const generic = (cast: ts.Expression) => isParameter(cast) || isOpen(cast);
      if (casts.some((cast) => !generic(cast) && fits(cast))) return true;
      // Other code can use a value of the type `T` as any object. A read or a change of one of its members cannot.
      const { parent } = node;
      const member = isAccess(parent) && parent.expression === node;
      // Calling a member gives the dictionary itself to the function as its receiver.
      if (member && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return true;
      if (ts.isReturnStatement(parent)) return true;
      const replaced =
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      // The dictionary may escape through a read of type any, including Reflect.get(p, 'parts').
      return (
        !member && !replaced && casts.some((cast) => isAny(cast) || (generic(cast) && (isOpen(cast) || fits(cast))))
      );
    });
  const isApart = new Set(apart);
  const at = (node: ts.Node) => `${whereOf(node)} by code that is not checked`;
  const shapes = new Map<string, { type: ts.Type; fits: (object: FieldChange['object']) => boolean } | undefined>();
  /** Whether an object may be one that the code uses as the interface or the alias of that name. */
  const shapeOf = (source: ts.SourceFile, name: string) => {
    const id = `${source.fileName} ${name}`;
    if (!shapes.has(id)) {
      const symbol = checker
        .getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Alias)
        .find((found) => found.name === name);
      const type =
        generated.get(resolve(source.fileName) + '.js')?.packageTypes.get(name) ??
        (symbol && checker.getDeclaredTypeOfSymbol(checker.getExportSymbolOfSymbol(symbol)));
      const generic = type && (type.aliasTypeArguments ?? (type as ts.InterfaceType).typeParameters);
      shapes.set(id, type && { type, fits: (object) => !!generic || mayFit(object, type) });
    }
    return shapes.get(id);
  };
  const numeric = (property: ts.Symbol | undefined) =>
    property?.declarations?.some((d) =>
      wordsOf(ts.findAncestor(d, (node) => ts.isStatement(node) || ts.isClassElement(node)) ?? d).some(
        (word) => word !== 'float64' && knownNumericType(word),
      ),
    );
  /** The object types that a declared type writes out, also as the elements of an array, without those that were seen. */
  const literals = (type: ts.Type, seen: Set<ts.Type>): ts.Type[] => {
    // ponytail: `type T<X> = { next?: T<X[]> }` has no last type, so this follows ten forms of each declaration.
    if (seen.has(type) || seen.size > 1000) return [];
    const literal = !!type.symbol && !!(type.symbol.flags & ts.SymbolFlags.TypeLiteral);
    if (literal && [...seen].filter(({ symbol }) => symbol === type.symbol).length > 9) return [];
    seen.add(type);
    if (type.isUnion()) return type.types.flatMap((one) => literals(one, seen));
    if (checker.isArrayType(type) || checker.isTupleType(type))
      return checker.getTypeArguments(type as ts.TypeReference).flatMap((one) => literals(one, seen));
    return literal ? [type] : [];
  };
  /** Whether the object of a literal becomes a part of another one behind a cast, or a value of type `any`. */
  const hidden = (literal: ts.Expression) => {
    let node = literal;
    let inside = false;
    for (;;) {
      if ((checker.getContextualType(node)?.flags ?? 0) & ts.TypeFlags.Any) return true;
      const { parent } = node;
      if (ts.isPropertyAssignment(parent) || ts.isArrayLiteralExpression(parent)) {
        inside = true;
        node = ts.isPropertyAssignment(parent) ? parent.parent : parent;
      } else if (inside && ts.isSpreadAssignment(parent)) {
        // A spread copies the parts of the object as they are. It reads a getter of the object itself.
        node = parent.parent;
      } else if (inside && (isAccess(parent) || reflected(parent) === 'assign')) {
        node = parent as ts.Expression;
      } else if (wrapper(parent) || ts.isConditionalExpression(parent) || gives(parent, node)) {
        if (inside && ts.isAssertionExpression(parent) && !ts.isConstTypeReference(parent.type)) return true;
        node = parent;
      } else return false;
    }
  };
  /** Which object literals can be the target of an Object.assign, including an earlier call returning its target. */
  const literalsOf = (given: ts.Expression, seen = new Set<ts.Node>()): ts.Expression[] => {
    const node = unwrap(given);
    if (seen.has(node)) return [];
    seen.add(node);
    if (ts.isObjectLiteralExpression(node)) return [node];
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => literalsOf(element, seen));
    if (ts.isCallExpression(node) && !reflected(node)) {
      // A written return type can hide the target of Object.assign, even when its caller casts the result.
      const fn = checker.getResolvedSignature(node)?.declaration;
      if (fn && 'body' in fn && fn.body && !fn.getSourceFile().isDeclarationFile) {
        const values: ts.Expression[] = [];
        const collect = (part: ts.Node) => {
          if (ts.isReturnStatement(part) && part.expression) values.push(part.expression);
          else if (!ts.isFunctionLike(part)) ts.forEachChild(part, collect);
        };
        if (ts.isBlock(fn.body)) collect(fn.body);
        else values.push(fn.body);
        return values.flatMap((value) => literalsOf(value, seen));
      }
    }
    if (ts.isConditionalExpression(node))
      return [...literalsOf(node.whenTrue, seen), ...literalsOf(node.whenFalse, seen)];
    if (ts.isBinaryExpression(node))
      return [node.left, node.right].flatMap((part) => (gives(node, part) ? literalsOf(part, seen) : []));
    const from =
      ts.isCallExpression(node) && reflected(node) === 'assign'
        ? node.arguments[0]
        : constantBinding(node, checker)?.declaration.initializer;
    return from ? literalsOf(from, seen) : [];
  };
  // A constant of type any can hide the member types of an object returned as an interface.
  let returned: Map<string, { expression: ts.Expression; type: ts.Type; actual: ts.Type }[]> | undefined;
  const returnedLiterals = (key: string) => {
    if (!returned) {
      returned = new Map();
      for (const source of [...files, ...apart])
        visitAll(source, (node) => {
          if (!ts.isReturnStatement(node) || !node.expression || !isAny(node.expression)) return;
          const type = checker.getContextualType(node.expression);
          if (!type || type.flags & ts.TypeFlags.Any) return;
          for (const expression of literalsOf(node.expression)) {
            const actual = typeAt(expression, checker);
            if (checker.isTypeAssignableTo(actual, type)) continue;
            for (const member of checker.getPropertiesOfType(type)) {
              const values = returned!.get(member.name) ?? [];
              values.push({ expression, type, actual });
              returned!.set(member.name, values);
            }
          }
        });
    }
    return returned.get(key) ?? [];
  };
  let others: Map<ts.Node, (ts.Expression | undefined)[]> | undefined;
  /**
   * The calls and casts that give the object of a literal another type, as in `merge(lit, more)` and
   * `lit as unknown as B`, and undefined if it can get any other members, as the prototype of an object.
   */
  const othersOf = (literal: ts.Node) => {
    if (others) return others.get(literal) ?? [];
    const found = new Map<ts.Node, (ts.Expression | undefined)[]>();
    others = found;
    const add = (type: ts.Type, other?: ts.Expression): void => {
      if (type.isUnionOrIntersection()) return type.types.forEach((part) => add(part, other));
      for (const made of type.symbol?.declarations ?? [])
        if (ts.isObjectLiteralExpression(made)) found.set(made, [...(found.get(made) ?? []), other]);
    };
    const visit = (node: ts.Node) => {
      // Passing a named literal to an untyped binding or argument can erase its type.
      if (ts.isIdentifier(node) || ts.isCallExpression(node)) {
        const parent = node.parent;
        if (
          (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
          ts.isReturnStatement(parent) ||
          (ts.isCallExpression(parent) && parent.expression !== node) ||
          ts.isArrowFunction(parent)
        ) {
          const type = checker.getContextualType(node);
          if (type && type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) add(typeAt(node, checker));
        }
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isAccess(node.left) &&
        keyOf(node.left) === '__proto__'
      )
        add(typeAt(node.right, checker));
      if (wrapper(node)) {
        add(typeAt(node.expression, checker), outermost(node));
        if (ts.isAssertionExpression(node) && !ts.isConstTypeReference(node.type)) {
          for (const literal of literalsOf(node.expression)) {
            const cast = outermost(node);
            const target = typeAt(cast, checker);
            const array = checker.isArrayType(target) || checker.isTupleType(target);
            found.set(literal, [...(found.get(literal) ?? []), array ? undefined : cast]);
          }
        }
      } else if (ts.isPropertyAssignment(node) && memberKey(node.name) === '__proto__')
        add(typeAt(node.initializer, checker));
      else if (ts.isCallExpression(node)) {
        const type = typeAt(node, checker);
        add(type, node);
        // A predicate can make the argument appear to have additional members at the next read.
        const signature = checker.getResolvedSignature(node);
        const guard = signature && checker.getTypePredicateOfSignature(signature);
        if (guard?.parameterIndex !== undefined && guard.type) {
          const argument = node.arguments[guard.parameterIndex];
          if (argument) add(typeAt(argument, checker));
        }
        // A mapped result can still name the getter in the original literal through its property declaration.
        if (type.flags & ts.TypeFlags.Object && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)
          for (const member of checker.getPropertiesOfType(type))
            for (const d of member.declarations ?? [])
              if (ts.isAccessor(d) && ts.isObjectLiteralExpression(d.parent))
                found.set(d.parent, [...(found.get(d.parent) ?? []), node]);
        const name = reflected(node);
        // With many arguments, the result of `Object.assign` has the type `any`.
        const extended = name === 'create' || (name === 'assign' && type.flags & ts.TypeFlags.Any);
        const given = node.arguments[name === 'setPrototypeOf' ? 1 : 0];
        // A written type, as in `Object.assign<A, C>(lit, more)` or `const lit: A = { ... }`, does not name the literal.
        if (name === 'assign' && given)
          for (const made of literalsOf(given)) found.set(made, [...(found.get(made) ?? []), node, outermost(node)]);
        if (given && (extended || name === 'setPrototypeOf')) add(typeAt(given, checker));
      }
    };
    for (const source of [...files, ...apart]) visitAll(source, visit);
    return found.get(literal) ?? [];
  };
  /** The members that object literals give their new objects. No assignment follows, so each one is a store itself. */
  let literalMembers: Map<string, (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[]> | undefined;
  const membersNamed = (key: string) => {
    if (!literalMembers) {
      literalMembers = new Map();
      for (const source of [...files, ...apart])
        visitAll(source, (node) => {
          if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
          const name = isPattern(node.parent) ? undefined : memberKey(node.name);
          if (name === undefined) return;
          const list = literalMembers!.get(name) ?? [];
          list.push(node);
          literalMembers!.set(name, list);
        });
    }
    return literalMembers.get(key) ?? [];
  };
  /** Whether the check of a function with a contract covers the members of a literal, which is not in an inner function. */
  const provesMembers = (field: ts.Node) => {
    const source = field.getSourceFile();
    const code = ts.findAncestor(field, ts.isFunctionLike);
    if (!code || !ts.isFunctionDeclaration(code) || code.parent !== source || isApart.has(source)) return false;
    const comment = source.text.slice(code.pos, code.getStart());
    return contractTag.test(comment) && !/@trusted\b/.test(comment);
  };
  /** The type of the place that gets a new object, or its own type if the place says nothing. */
  const typeOfLiteral = (literal: ts.ObjectLiteralExpression) => {
    const place = checker.getContextualType(literal);
    const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable;
    return place && !(place.flags & open) ? place : typeAt(literal, checker);
  };
  /**
   * Whether a new object can have the type `owner`. TypeScript compares a literal such as `{ kind: 'open' }` with a whole
   * union, so the members of the union with another `kind` say nothing about it. A cast of `kind` counts as its type.
   */
  const variantsOf = (literal: ts.ObjectLiteralExpression) => {
    const own = typeAt(literal, checker);
    const units = (type: ts.Type) => (partsOf(type).every((part) => part.flags & ts.TypeFlags.Unit) ? type : undefined);
    const isOther = (part: ts.Type) =>
      checker.getPropertiesOfType(own).some((member) => {
        const tag = checker.getPropertyOfType(part, member.name);
        const wanted = tag && units(checker.getTypeOfSymbol(tag));
        const field = member.valueDeclaration;
        const value = wanted && field && ts.isPropertyAssignment(field) && typeAt(field.initializer, checker);
        return !!value && !!units(value) && partsOf(value).every((one) => !checker.isTypeAssignableTo(one, wanted));
      });
    const parts = partsOf(typeOfLiteral(literal));
    return parts.length < 2 ? parts : parts.filter((part) => !isOther(part));
  };
  const mayMake = (literal: ts.ObjectLiteralExpression, owner: ts.Type) =>
    variantsOf(literal).some((part) => mayFitType(part, owner, true));
  /** The members of literals whose values `follow` still has to trace, and all that it knows. */
  const untraced: ts.ObjectLiteralElementLike[] = [];
  const tracedMembers = new Set<ts.Node>();
  /** Why a member of a new object can have another type than the code that reads it expects. */
  const literalProblem = (
    field: ReturnType<typeof membersNamed>[number],
    target: ts.Type,
    path: ReadPath,
    generic: boolean,
  ) => {
    const value = placeValue({ node: field, object: field.parent })!;
    // The type of a generic reader says nothing about the value, and the check of a function proves the values in it.
    if (generic || provesMembers(field)) return pickedMismatch(value, target, path)?.message;
    const problem =
      mismatchAt(typeAt(value, checker), target, path)?.message ??
      hiddenValue(field, value, target, path) ??
      (path.length ? undefined : uncheckedMember(value, target)?.message);
    if (problem) return problem;
    if (!tracedMembers.has(field)) {
      tracedMembers.add(field);
      untraced.push(field);
    }
    return copyIn(field, path);
  };
  /** New objects that can lose a member even though no code writes directly to that member. */
  const spreads = (source: ts.SourceFile) => {
    const found: { node: ts.Expression; types: ts.Type[]; lost: ReturnType<typeof membersOf> }[] = [];
    visitAll(source, (node) => {
      if (
        !(ts.isObjectLiteralExpression(node) && node.properties.some(ts.isSpreadAssignment)) &&
        !(ts.isCallExpression(node) && reflected(node) === 'assign')
      )
        return;
      const contextual = checker.getContextualType(node);
      // A union can allow undefined on one branch while the tag of the new object selects another.
      if (ts.isObjectLiteralExpression(node) && contextual?.isUnion() && ts.isAssertionExpression(outermost(node))) {
        for (const variant of variantsOf(node)) {
          const lost = lostMembers(node, checker, [node], undefined, variant);
          if (lost.size) found.push({ node, types: [variant], lost });
        }
        return;
      }
      const lost = membersOf(node, checker, [node]);
      if (!lost.size) return;
      // A typed local exposes its declared shape. A later spread can replace an optional member.
      const types =
        contextual &&
        ts.isVariableDeclaration(node.parent) &&
        node.parent.type &&
        !(contextual.flags & ts.TypeFlags.Any)
          ? [contextual]
          : [typeAt(node, checker), contextual ?? []].flat();
      found.push({ node, types, lost });
    });
    return found;
  };
  let incomplete: ReturnType<typeof spreads> | undefined;
  /**
   * The places that get a dictionary as an object of a type without a string index. TypeScript accepts it if the members
   * that the type declares are optional, and does not compare them with the values of the dictionary. An empty type such
   * as `{}` or `object` declares no member, so it counts only if the code passes a value of it on to another type.
   */
  const dictionaryUses = () => {
    type Use = { node: ts.Node; from: ts.Type; values: ts.Type; to: ts.Type };
    const found: Use[] = [];
    const emptyUses: { node: ts.Node; from: ts.Type; to: ts.Type }[] = [];
    /** The dictionaries that a value of an empty type can be. */
    const held = new Map<ts.Symbol | undefined, Set<Use>>();
    const seen = new Map<ts.Type, Set<ts.Type>>();
    const objects = ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.NonPrimitive;
    const isObject = ({ flags }: ts.Type) => !!(flags & objects);
    const isEmpty = (type: ts.Type) =>
      !!(type.flags & ts.TypeFlags.NonPrimitive) ||
      (!!(type.flags & ts.TypeFlags.Object) &&
        !type.getProperties().length &&
        !type.getCallSignatures().length &&
        !type.getConstructSignatures().length &&
        !checker.getIndexInfosOfType(type).length);
    // The type of a literal `{}` is that of one expression. All other empty types count as one.
    const emptyKey = (type: ts.Type) =>
      type.symbol?.declarations?.some(ts.isObjectLiteralExpression) ? type.symbol : undefined;
    const hold = (type: ts.Type, use: Use) => {
      const key = emptyKey(type);
      const uses = held.get(key) ?? new Set();
      held.set(key, uses);
      return uses.size < uses.add(use).size;
    };
    const constraintOf = (type: ts.Type) =>
      type.flags & ts.TypeFlags.TypeParameter ? (checker.getBaseConstraintOfType(type) ?? type) : type;
    const argumentsOf = (type: ts.Type) => {
      const { target } = type as ts.TypeReference;
      return { target, types: target ? checker.getTypeArguments(type as ts.TypeReference) : [] };
    };
    /** Compares two types and what an object, an array, a Map or the result of a function of these types can hold. */
    const compare = (node: ts.Node, given: ts.Type, place: ts.Type, depth = 0) => {
      const own = constraintOf(given);
      // A type can contain itself with other type arguments, and so have no end.
      if (own === place || depth > 10 || seen.get(own)?.has(place)) return;
      seen.set(own, (seen.get(own) ?? new Set()).add(place));
      const next = (a: ts.Type, b: ts.Type) => compare(node, a, b, depth + 1);
      for (const from of partsOf(own).filter(isObject))
        for (const to of partsOf(place).filter(isObject)) {
          if (from === to) continue;
          const values = from.getStringIndexType();
          if (!to.getStringIndexType()) {
            if (values && isEmpty(to)) hold(to, { node, from, values, to });
            else if (values) found.push({ node, from, values, to });
            else if (isEmpty(from)) emptyUses.push({ node, from, to });
          }
          const [mine, theirs] = [argumentsOf(from), argumentsOf(to)];
          if (mine.target && mine.target === theirs.target)
            mine.types.forEach((type, i) => next(type, theirs.types[i]!));
          else
            for (const member of checker.getPropertiesOfType(to)) {
              const same = member.declarations?.some(builtIn)
                ? undefined
                : checker.getPropertyOfType(from, member.name);
              if (same) next(checker.getTypeOfSymbol(same), checker.getTypeOfSymbol(member));
            }
          for (const a of from.getCallSignatures())
            for (const b of to.getCallSignatures()) next(a.getReturnType(), b.getReturnType());
        }
    };
    const hasTypeParameter = (node: ts.Node): boolean =>
      (ts.isTypeReferenceNode(node) && !!(typeAt(node, checker).flags & ts.TypeFlags.TypeParameter)) ||
      !!ts.forEachChild(node, hasTypeParameter);
    /** The expression around a value that has the same value, as `a ?? b` around `b`. */
    const aroundOf = (node: ts.Node) => {
      const { parent } = node;
      const isPart =
        wrapper(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition !== node) ||
        (ts.isBinaryExpression(parent) && ['??', '||', '&&', ','].includes(parent.operatorToken.getText()));
      return isPart ? (parent as ts.Expression) : undefined;
    };
    /** Whether a function of the platform only reads a value, as `Object.keys` does. One with a type parameter can keep it. */
    const onlyRead = (node: ts.Expression) => {
      let value = node;
      for (let around = aroundOf(value); around; around = aroundOf(value)) value = around;
      const call = value.parent;
      if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || !call.arguments?.includes(value)) return false;
      const declared = checker.getResolvedSignature(call)?.declaration;
      if (!declared || !platformFile(declared.getSourceFile())) return false;
      const param = declared.parameters[Math.min(call.arguments.indexOf(value), declared.parameters.length - 1)];
      return !!param && !hasTypeParameter(param);
    };
    /** The type without an annotation that TypeScript gives several values together. It can leave out the dictionary. */
    const joinedType = (node: ts.Expression) => {
      const around = aroundOf(node);
      if (around) return typeAt(around, checker);
      const { parent } = node;
      if (ts.isArrayLiteralExpression(parent)) return typeAt(parent, checker).getNumberIndexType();
      const fn = ts.isReturnStatement(parent)
        ? ts.findAncestor(parent, ts.isFunctionLike)
        : ts.isArrowFunction(parent) && parent.body === node
          ? parent
          : undefined;
      const result = fn && checker.getSignatureFromDeclaration(fn as ts.SignatureDeclaration)?.getReturnType();
      return result && (checker.getAwaitedType(result) ?? result);
    };
    for (const source of [...files, ...apart])
      visitAll(source, (node) => {
        if (!ts.isExpression(node)) return;
        const own = typeAt(node, checker);
        if (!partsOf(constraintOf(own)).some(isObject)) return;
        // `const { min } = dictionary` only reads the members.
        const { parent } = node;
        if (ts.isVariableDeclaration(parent) && !parent.type && !ts.isIdentifier(parent.name)) return;
        if (onlyRead(node)) return;
        // The function of a parameter `o: T` with `T extends Options` sees the argument as its constraint.
        const param = argumentOf(node, checker)?.param;
        const declared =
          param && !platformFile(param.getSourceFile()) ? constraintOf(typeAt(param, checker)) : undefined;
        for (const place of [checker.getContextualType(node), declared, joinedType(node)])
          if (place) compare(node, own, place);
      });
    let changed = true;
    while (changed) {
      changed = false;
      for (const { from, to } of emptyUses)
        if (isEmpty(to)) for (const use of held.get(emptyKey(from)) ?? []) changed = hold(to, use) || changed;
    }
    for (const { node, from, to } of emptyUses)
      if (!isEmpty(to)) for (const use of held.get(emptyKey(from)) ?? []) found.push({ ...use, node, to });
    return found;
  };
  // A cast to T in a return hides the dictionary until a call chooses a concrete result type.
  const genericDictionaries = () => {
    const returns = new Map<ts.Node, ts.Type[]>();
    const calls: ts.CallExpression[] = [];
    for (const source of [...files, ...apart])
      visitAll(source, (node) => {
        if (ts.isCallExpression(node)) calls.push(node);
        if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return;
        const value = outermost(node);
        const parent = value.parent;
        const fn = ts.isReturnStatement(parent)
          ? ts.findAncestor(parent, ts.isFunctionLike)
          : ts.isArrowFunction(parent) && parent.body === value
            ? parent
            : undefined;
        if (!fn || !(checker.getTypeAtLocation(node).flags & ts.TypeFlags.TypeParameter)) return;
        const given = checker.getTypeAtLocation(unwrap(node.expression));
        for (const part of partsOf(given))
          if (part.getStringIndexType()) returns.set(fn, [...(returns.get(fn) ?? []), part]);
      });
    const uses: ReturnType<typeof dictionaryUses> = [];
    if (returns.size)
      for (const node of calls) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        if (!declaration) continue;
        for (const from of returns.get(declaration) ?? [])
          uses.push({ node, from, values: from.getStringIndexType()!, to: checker.getTypeAtLocation(node) });
      }
    return uses;
  };
  let genericPlaces: ReturnType<typeof genericDictionaries> | undefined;
  let dictionaryPlaces: ReturnType<typeof dictionaryUses> | undefined;
  /** Assignments to a descriptor map after its declaration do not change the type of the map. */
  const addedAccessor = (map: ts.Expression, key: string) => {
    if (!ts.isIdentifier(map)) return false;
    const binding = bindingOf(map);
    if (!binding) return false;
    return namesOf(map.getSourceFile())
      .get(map.text)
      ?.some((use) => {
        const access = use.parent;
        if (!isAccess(access) || access.expression !== use || bindingOf(use) !== binding) return false;
        const write = access.parent;
        if (
          !ts.isBinaryExpression(write) ||
          write.left !== access ||
          write.operatorToken.kind !== ts.SyntaxKind.EqualsToken
        )
          return false;
        return (
          (keyOf(access) === key ||
            (ts.isElementAccessExpression(access) && canName(access.argumentExpression, key, checker))) &&
          !dataDescriptor(unwrap(write.right))
        );
      });
  };
  /** An accessor of an object that can have a type which declares the member as data, from a literal or a definition. */
  const accessorIn = (key: string, fits: (object: FieldChange['object']) => boolean) => {
    // Callers of a generic function see its object with other types than the code there. A function can also get its type
    // parameters from its context, which getTypeAtLocation looks at.
    const generic = (node: ts.Node) =>
      ts.isClassLike(node)
        ? ts.getEffectiveTypeParameterDeclarations(node).length > 0
        : ts.isFunctionLike(node) &&
          !!typeAt(node, checker) &&
          !!checker.getSignatureFromDeclaration(node)?.typeParameters;
    const stands = (object?: ts.Expression) =>
      !object || fits(object) || !!(typeAt(object, checker).flags & ts.TypeFlags.Any);
    const mayStand = (object: ts.Expression) => {
      if (ts.findAncestor(object, generic)) return true;
      // The type `this` of a class is a type parameter too, as in `{ get a() { ... }, owner: this }`.
      const members = checker.getPropertiesOfType(typeAt(object, checker));
      if (members.some((member) => checker.getTypeOfSymbol(member).flags & ts.TypeFlags.TypeParameter)) return true;
      return (
        fits(object) ||
        // A cast such as `{ get a() { ... } } as unknown as B` gives the object another type.
        stands(outermost(object)) ||
        (ts.isObjectLiteralExpression(object) && (hidden(object) || othersOf(object).some(stands)))
      );
    };
    const sources = [...files, ...apart];
    const found = sources.flatMap(accessorsOfObjects).find(({ name, object }) => {
      const type = ts.isComputedPropertyName(name) && typeAt(name.expression, checker);
      const known = !type || type.isStringLiteral() || type.flags & ts.TypeFlags.ESSymbolLike;
      if (known && key !== (type && type.isStringLiteral() ? type.value : memberKey(name))) return false;
      return mayStand(object);
    });
    if (found) return found.name;
    for (const file of sources) {
      // Ordinary assignments cannot define accessors. Avoid reporting unrelated changes to built-ins here.
      reflections(file);
      if (!mayDefineAccessor.has(file)) continue;
      const accessor = namedWrites(file).accessors.get(key)?.find(mayStand);
      if (accessor) return accessor;
    }
    // TypeScript resolves literal keys and descriptor properties even across imports and object spreads.
    for (const source of sources)
      for (const call of reflections(source)) {
        const [object, at, descriptor] = call.arguments;
        if (!object || !at) continue;
        const name = reflected(call);
        if (name === 'defineProperty') {
          if (canName(at, key, checker) && !dataDescriptor(descriptor) && mayStand(object)) return at;
        } else if (name === 'defineProperties' || name === 'create') {
          if (addedAccessor(at, key) && mayStand(name === 'create' ? call : object)) return at;
          const member = checker.getPropertyOfType(typeAt(at, checker), key);
          if (!member) continue;
          const type = checker.getNonNullableType(checker.getTypeOfSymbol(member));
          if (
            partsOf(type).some(
              (part) => checker.getPropertyOfType(part, 'get') ?? checker.getPropertyOfType(part, 'set'),
            ) &&
            mayStand(name === 'create' ? call : object)
          )
            return at;
        }
      }
  };
  const judge = (
    given: Exclude<Parameters<WrongStore>[0], ts.ParameterDeclaration>,
    key: string | undefined,
    isStatic: boolean,
    /** For a copy, the members and the elements that it reads from the field. Only the types of the stores count then. */
    from?: ReadPath,
    /** A type that is written out in a field of the class, as in `size: { width: number }`. The key is then one of its members. */
    inner?: ts.Type,
    /** The types that the walk through such members has seen. With a path, each step can need the same type again. */
    seen = new Set<ts.Type>(),
    /** Whether a type that only looks like the one of the object is not enough. */
    exact = false,
    /** The member of the class whose check asks. */
    asking?: ts.ClassElement,
    explicitResult = false,
  ): string | undefined => {
    const path = from?.filter((step) => step !== element);
    /** Whether a function asks for the type of an object. */
    const asked = 'getProperties' in given;
    const literal = inner ?? (asked ? given : undefined);
    const [file, name] = asked
      ? []
      : 'file' in given
        ? [given.file, given.name]
        : [given.getSourceFile(), given.name?.text];
    const source = file && program.getSourceFile(resolve(written(resolve(file.fileName))));
    if (!source && !literal) return;
    const cls = literal
      ? undefined
      : source!.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
    // `Box<number>` does not fit the declaration `Box<T>`, so the name of the type counts there too.
    const named = !!literal && ofGeneric(literal) && isDeclared(literal, checker);
    const member = !!literal && key !== undefined && checker.getPropertyOfType(literal, key);
    const generic = !!member && hasTypeParameter(checker.getTypeOfSymbol(member), checker);
    const shape = literal
      ? {
          type: literal,
          fits: (object: FieldChange['object']) =>
            (named && partsOf(typeAt(object, checker)).some(({ symbol }) => symbol === literal.symbol)) ||
            mayFit(object, literal),
        }
      : cls || !name
        ? undefined
        : shapeOf(source!, name);
    if (!cls && !shape) return;
    if (key === undefined) {
      const broken = cls && (outside.breaks(cls) ?? elsewhere?.breaks(cls));
      if (!broken) return;
      const what = broken.key === undefined ? 'an array, a Map or a Set' : 'field ' + broken.key;
      const owner = ts.isClassLike(broken.node) ? broken.node : ts.findAncestor(broken.node, ts.isClassLike);
      const reason = owner && owner !== cls && mayDerive(owner, cls, checker) ? unseenBase(owner, checker) : '';
      return `Cannot use the invariant of ${name}, because ${what} is changed ${at(broken.node)}${reason}. Move the change to a method of a class with contracts`;
    }
    const accessor = shape && accessorIn(key, shape.fits);
    if (accessor) {
      const place = placeOf(accessor.getSourceFile(), accessor.getStart());
      return `Field ${key} can be a getter or a setter, which runs code, because an object that fits the type gets one in line ${place.line} of ${basename(place.file)}. ${accessorAdvice}`;
    }
    // A static field belongs to the constructor. The instance can have an unrelated field with the same name.
    const ctor = isStatic && cls?.name && checker.getSymbolAtLocation(cls.name);
    const owner = shape?.type ?? (ctor ? checker.getTypeOfSymbol(ctor) : typeAt(cls!, checker));
    const property = checker.getPropertyOfType(owner, key);
    const indexType = asked && !property ? owner.getStringIndexType() : undefined;
    const declared = property ? checker.getTypeOfSymbol(property) : indexType;
    // A function knows nothing about a field of its own type `T`, except the constraint.
    const target = declared && asked ? (checker.getBaseConstraintOfType(declared) ?? declared) : declared;
    if (literal && target && !generic)
      for (const { expression, type, actual } of returnedLiterals(key)) {
        if (!checker.isTypeAssignableTo(type, literal)) continue;
        const member = checker.getPropertyOfType(actual, key);
        const problem = mismatchAt(
          member ? checker.getTypeOfSymbol(member) : checker.getUndefinedType(),
          target,
          from ?? [],
        );
        if (problem)
          return `Field ${key} of the object returned through any ${at(expression)} has another type. ${problem.message}`;
      }
    if (literal && target) {
      for (const field of membersNamed(key)) {
        if (!mayMake(field.parent, owner)) continue;
        const problem = literalProblem(field, target, from ?? [], generic);
        if (problem) return `Field ${key} is given a value of another type ${at(field)}: ${problem}`;
      }
      // At a return of a new scalar literal no other code has had
      // the opportunity to change its fields. Lowering checks each value.
      if (explicitResult) return;
    }
    const calculated = shape && target && !generic && calculatedMember(key, target, from ?? [], shape.type);
    if (calculated)
      return `Field ${key} is given a value of another type ${whereOf(calculated.node)}: ${calculated.message}`;
    if (!stores) {
      stores = new Map();
      for (const store of [...files, ...apart].flatMap(fieldChanges)) {
        const same = stores.get(store.key);
        if (same) same.push(store);
        else stores.set(store.key, [store]);
      }
    }
    extending ??= [...files, ...apart].flatMap(derivedClasses);
    const subclasses = cls ? extending.filter((sub) => sub !== cls && mayDerive(sub, cls, checker)) : [];
    const fits = (object: ts.Expression) => (cls ? mayHold(object, cls, subclasses, checker) : shape!.fits(object));
    /** Whether the object has a type parameter such as `T` as its type, without a constraint. */
    const isUnknown = (object: FieldChange['object']) => {
      const from = ts.isClassLike(object) ? object : unwrap(object);
      return isParameter(from) && !typeAt(from, checker).getConstraint();
    };
    /** Whether the type of an object is the one that declares the property, also for a type that extends it. */
    const declares = (object: FieldChange['object']) => {
      const own = typeAt(object, checker).symbol?.declarations;
      return !!property?.declarations?.some(({ parent }) => own?.some((d) => d === parent));
    };
    const mayBe = (object: FieldChange['object'], dynamic = false) => {
      if (
        dynamic &&
        !ts.isClassLike(object) &&
        (genericObject(object) || (freshDictionary(object) && readsAs(object, fits)))
      )
        return true;
      const from = ts.isClassLike(object) ? object : origin(object);
      if (asked) {
        if ([object, from].some((node) => mayFit(node, literal!, !declares(node)))) return true;
        // A wider receiver matters when an object of the checked type reaches it in this program.
        if (ts.isClassLike(from) || !checker.isTypeAssignableTo(owner, typeAt(from, checker))) return false;
        // Copies into a fresh constant can supply its members, but cannot supply the object itself.
        const initial = constantBinding(from, checker)?.declaration.initializer;
        // A caller that uses the result of Object.assign can still get a narrower alias of the target.
        if (
          initial &&
          ts.isObjectLiteralExpression(initial) &&
          othersOf(initial).every((use) => use && ts.isExpressionStatement(outermost(use).parent))
        )
          return false;
        return flows().someOrigin(from, (node) => {
          if (node === from) return false;
          // A fresh literal assigned directly to the wider type has no narrower alias yet.
          const [target] = ts.isCallExpression(node) && reflected(node) === 'assign' ? node.arguments : [node];
          const contextual = target && ts.isObjectLiteralExpression(target) && checker.getContextualType(node);
          return contextual ? mayFitType(contextual, owner, true) : mayFit(node, owner, true);
        });
      }
      const holds = (one: FieldChange['object']) => (cls ? mayHold(one, cls, subclasses, checker) : shape!.fits(one));
      if (holds(object) || (from !== object && holds(from))) return true;
      // A variable or a parameter of type `any` holds what the code gives it.
      return !ts.isClassLike(from) && isAny(from) && flows().someOrigin(from, (one) => !isAny(one) && holds(one));
    };
    /** `Object.create(null) as T` has no members, so it counts as an object with a required one only if code reads it so. */
    const isUnread = (object: FieldChange['object']) => {
      const required = !!cls || (!!property && !(property.flags & ts.SymbolFlags.Optional));
      const fresh = required && (!!cls || isUnknown(object)) && freshDictionary(object);
      return fresh && !readsAs(object as ts.Expression, fits);
    };
    const asks = {
      key,
      scalar: !!target && !!(target.flags & scalars),
      checking: cls?.members.find(
        (m) =>
          asking?.kind === m.kind &&
          !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) ===
            !!(ts.getCombinedModifierFlags(asking as ts.Declaration) & ts.ModifierFlags.Static) &&
          m.name?.getText() === asking.name?.getText() &&
          !!(m as ts.MethodDeclaration).body,
      ),
      mayCall: (object: ts.Expression, owner: ts.ClassDeclaration) =>
        isAny(object) || mayHold(object, owner, extending!, checker),
      // A project without the check for null can give a variable or a parameter null, and no proof covers that. The
      // search without the check, which follows this one, finds the other wrong values on the way to the store.
      direct: !!withoutNullChecks,
    };
    /** Whether the type of an object, or of the one under a cast, says more than that some members have the same names. */
    const isExact = (given: FieldChange['object']) => {
      if (!exact || ts.isClassLike(given)) return true;
      const fits = (type: ts.Type): boolean => {
        if (type.isUnionOrIntersection()) return type.types.some(fits);
        if (!(type.flags & ts.TypeFlags.Object)) return !!(type.flags & ts.TypeFlags.Instantiable);
        if (type === literal || type.symbol?.declarations?.some(ts.isClassLike)) return true;
        const member = checker.getPropertyOfType(type, key);
        // Each object fits a type of which all members are optional.
        if (!member || !target || type.getProperties().every((p) => p.flags & ts.SymbolFlags.Optional)) return false;
        const own = checker.getTypeOfSymbol(member);
        // The type any fits each member, so the others have to be there too.
        if (own.flags & ts.TypeFlags.Any && !checker.isTypeAssignableTo(type, owner)) return false;
        return checker.isTypeAssignableTo(own, target) || checker.isTypeAssignableTo(target, own);
      };
      if (fits(typeAt(origin(given), checker))) return true;
      // The code can have got the object under a type that says less.
      return flows().someOrigin(given, (node) => mayBe(node) && fits(typeAt(node, checker)));
    };
    /** Whether the type of a calculated key is a type parameter, such as `K extends keyof Size`. */
    const isOpen = ({ node }: FieldChange) =>
      ts.isElementAccessExpression(node) && !!openKeyOf(typeAt(node.argumentExpression, checker));
    /** The type T in `Partial<T>`. TypeScript compares `patch[k]` with the member of T, except for an assertion. */
    const partialOf = (type: ts.Type) =>
      type.aliasSymbol?.name === 'Partial' &&
      type.aliasSymbol.declarations?.every((d) => platformFile(d.getSourceFile()))
        ? type.aliasTypeArguments![0]!
        : type;
    /** The problem of `s[k] = v` for `k: K` and `v: Size[K]`. */
    const openStore = (
      store: FieldChange,
      node: ts.ElementAccessExpression,
      wanted: ts.Type,
      mayBe: (type: ts.Type) => boolean,
    ) => {
      const value = assignedTo(node);
      const same = value && sameMember(node.argumentExpression, value, key);
      const object = typeAt(node.expression, checker);
      // Both objects can have the same type parameter as their type, which shows no member.
      if (same && !same.parts && checker.isTypeAssignableTo(partialOf(same.source), object)) return;
      const problem = same?.parts
        ? same.parts.map((type) => mismatch(type, wanted)).find((found) => found)
        : hiddenMismatch(store, wanted);
      const union = problem && keyUnion(node.argumentExpression, object, key, wanted, mayBe);
      return union ? { message: same?.parts ? problem.message : `${problem.message}. ${union}` } : undefined;
    };
    // A store under any text can be to any field of any object, so it says too little about a copy.
    for (const store of [
      ...(stores.get(key) ?? []),
      ...(stores.get(undefined) ?? []).filter((one) => !path || isOpen(one)),
    ]) {
      const source = store.node.getSourceFile();
      const dynamic =
        store.key === undefined &&
        ts.isElementAccessExpression(store.node) &&
        (isCalculated(store.node.argumentExpression, store.node.expression, key) ||
          (!!indexType && canBe(store.node.argumentExpression, key)));
      if (!dynamic && !changes(store, key, checker)) continue;
      if (
        store.key === undefined &&
        ts.isElementAccessExpression(store.node) &&
        filteredKey(store.node, key) &&
        keepsGuards()
      )
        continue;
      if (store.key === undefined && ts.isElementAccessExpression(store.node) && isolatedRecord(store.node)) continue;
      if (dynamic && (isUnread(store.object) || isPrivateTable(store.object) || isolatedCopy(store.object))) continue;
      if (!mayBe(store.object, dynamic)) {
        // A caller can pass a wider interface on to another one that no longer fits the class.
        if (!target || !cls || !widerStore(store, key, target)) continue;
        const through = typeAt(store.object, checker);
        // TypeScript gives this a type parameter constrained to the class. mayHold already checked
        // that class and its relatives. The parameter alone would match every class in maySame.
        const receiver =
          store.object.kind === ts.SyntaxKind.ThisKeyword
            ? (checker.getBaseConstraintOfType(through) ?? through)
            : through;
        if (receiver.isClass() || !maySame(through)(typeAt(cls, checker))) continue;
      }
      if (isApart.has(source) && !elsewhere!.holds(store.object, cls)) continue;
      if (!isExact(store.object)) continue;
      if (asked && isOpen(store) && unrelatedCopy(store, owner, key)) continue;
      // The declared type of the base constructor can hide the actual base from TypeScript.
      // Compare a subclass initializer with the field that the checked method reads.
      const member = store.node;
      const override =
        target &&
        ts.isPropertyDeclaration(member) &&
        member.initializer &&
        !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) &&
        subclasses.includes(member.parent)
          ? mismatch(typeAt(member.initializer, checker), target)
          : undefined;
      const value = placeValue(store);
      // For a function, a value that only other code can make wrong counts under the declaration of the type that it reads.
      const named = !asked || declares(store.object);
      const plain = !named && value && target && !mismatch(typeAt(unwrap(value), checker), target);
      const problem = plain && !isApart.has(source) ? undefined : misfitAt(store, asks);
      // An object of a generic class says which types its parameters stand for.
      const object = generic && !ts.isClassLike(store.object) ? origin(store.object) : store.object;
      const instance = checker.getPropertyOfType(checker.getNonNullableType(typeAt(object, checker)), key);
      const given =
        (cls?.typeParameters || generic) && instance && instance.valueDeclaration === property?.valueDeclaration
          ? checker.getTypeOfSymbol(instance)
          : undefined;
      const wanted = given && !holdsAny(given) ? given : target;
      // A caller can violate an instantiation like Cache<string, number>. Inside Cache<K, V>
      // an insertion into Map<K, V> assumes nothing about either argument if both types are open.
      const openMap =
        problem?.passed &&
        cls?.typeParameters &&
        store.object.kind === ts.SyntaxKind.ThisKeyword &&
        property?.valueDeclaration &&
        ts.getCombinedModifierFlags(property.valueDeclaration) & ts.ModifierFlags.Private &&
        insertionAt(store.node)?.name === 'set' &&
        wanted?.symbol?.name === 'Map' &&
        wanted.symbol.declarations?.some(builtIn) &&
        checker
          .getTypeArguments(wanted as ts.TypeReference)
          .every((t) => t.isTypeParameter() && !checker.getBaseConstraintOfType(t));
      const opaqueSet =
        problem &&
        !problem.invalidated &&
        cls &&
        !path &&
        directCollectionCall(store.node)?.name === 'add' &&
        setObservation(cls, asking, key, () => {
          const base = owner.isClass() && checker.getBaseTypes(owner)[0]?.symbol?.valueDeclaration;
          return base && ts.isClassDeclaration(base) ? base : undefined;
        });
      const wrong: { message: string; start?: number; passed?: boolean } | undefined =
        (openMap || opaqueSet ? undefined : problem) ??
        (target && !generic ? widerStore(store, key, target, !!indexType) : undefined);
      const hidden =
        target &&
        (given || !generic) &&
        !ts.isClassLike(store.object) &&
        ((value && ts.isAssertionExpression(value)) ||
          wrapper(store.object) ||
          wrapper(store.node.parent) ||
          isAny(store.object) ||
          isAny(store.node) ||
          !replaces(store.node) ||
          dynamic)
          ? hiddenMismatch(store, wanted!)
          : undefined;
      const union =
        target && (given || !generic) && !ts.isClassLike(store.object) && ts.isElementAccessExpression(store.node)
          ? openStore(store, store.node, wanted!, (type) =>
              cls ? maySame(type)(typeAt(cls, checker)) : mayFitType(type, literal ?? owner, false),
            )
          : undefined;
      // A constant alias of this may declare the field with optional members that the class requires.
      const aliasLoss =
        value &&
        target &&
        replaces(store.node) &&
        ts.isIdentifier(store.object) &&
        origin(store.object).kind === ts.SyntaxKind.ThisKeyword &&
        lostMember(value, [], checker, target);
      const misfit =
        from?.[0] === element && value && target && isRight(value, target)
          ? undefined
          : (wrong ??
            override ??
            hidden ??
            union ??
            (value && target && replaces(store.node) ? uncheckedMember(value, target) : undefined) ??
            (aliasLoss ? { message: aliasLoss } : undefined) ??
            (hiding(store)
              ? { message: `${placeValue(store)!.getText()} hides that the value is missing` }
              : undefined));
      const elementWrite = () => {
        const { node, keys } = changedElement(store);
        return (
          insertionAt(node)?.values !== undefined ||
          (keys.length === 1 &&
            ts.isElementAccessExpression(node) &&
            !!(typeAt(node.argumentExpression, checker).flags & ts.TypeFlags.NumberLike))
        );
      };
      // `target[key] = options[key]` gives `target.x` what `options.x` holds.
      const observed = !from && cls && asking ? fieldRead(cls, asking, key) : 'all';
      const copy =
        !named ||
        observed === 'cleared' ||
        (!from &&
          cls &&
          asking &&
          target?.symbol?.name === 'Map' &&
          target.symbol.declarations?.some(builtIn) &&
          directCollectionCall(store.node)?.name === 'set' &&
          readsOnly(asking, key, (n) => n === 'size')) ||
        (observed === 'length' && target && checker.isArrayType(target) && elementWrite())
          ? undefined
          : sameKey(store)
            ? (copyIn(store.node, []) ?? copyIn(store.node, [key, ...(from ?? [])], true))
            : copyIn(store.node, from);
      // The error of a value does not say which of its members is wrong. A wrong element can be the one that is copied.
      const read =
        (target && pickedStore(store, wanted!, from)) ??
        (!path || !misfit
          ? misfit
          : target &&
            (storedMismatch(
              store,
              wanted!,
              from!,
              path.every((step) => step !== optional) && isAbout(source, misfit, [key, ...path]) ? misfit : undefined,
            ) ??
              lostIn(value ? [value] : (insertionAt(changedElement(store).node)?.values ?? []), path) ??
              misfitOf(
                store.node,
                misfitsIn(source).filter(
                  (one) => one.start !== store.node.getStart() && path.at(-1) === memberAt(source, one),
                ),
                { direct: asks.direct },
              )));
      if (!read && !copy) {
        const other = !path?.length && value && copiedElement(value);
        if (other) return sharedProblem(key, other);
        // Keep the more specific diagnostics for copies of elements and members of any. In JavaScript an
        // unannotated parameter can have type any, so keep the existing checks there. pickedStore checks casts.
        if (
          cls &&
          value &&
          wanted &&
          !(wanted.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) &&
          replaces(store.node) &&
          !javascriptFile.test(source.fileName) &&
          isAny(value) &&
          isAny(unwrap(value)) &&
          // A chain of constants starting at an object literal cannot name an instance of this class.
          outside.holds(store.object)
        )
          return `Field ${key} is given a value of another type ${whereOf(value)}: ${value.getText()} has type any. Read it once into a constant and check that it has type ${checker.typeToString(wanted)} before storing it`;
        continue;
      }
      const place = placeOf(source, store.node.getStart());
      const call = wrong?.passed ? ` from a call in line ${placeOf(source, wrong.start!).line}` : '';
      const where = `in line ${place.line} of ${basename(place.file)}${call}`;
      return read
        ? `Field ${key} is given a value of another type ${where}: ${read.message}`
        : `Field ${key} is given a value ${where} that can have another type. ${copy}`;
    }
    for (const source of target ? reflecting(key) : [])
      for (const { node, object, message, dynamic } of reflectedStores(source, key, target!, from)) {
        if (dynamic && (path || isUnread(object))) continue;
        if (!mayBe(object, dynamic) || !isExact(object) || (isApart.has(source) && !elsewhere!.holds(object, cls)))
          continue;
        if (
          asked &&
          !indexType &&
          dynamic &&
          ts.isCallExpression(node) &&
          reflected(node) === 'defineProperty' &&
          node.arguments[0] === object &&
          buildsDictionaries(node, owner, checker)
        )
          continue;
        if (
          asked &&
          property &&
          ts.isCallExpression(node) &&
          reflected(node) === 'assign' &&
          node.arguments[0] === object &&
          (localAssignments(node) ||
            (property.flags & ts.SymbolFlags.Optional && dictionaryEntry(node) && entryParameter(owner)))
        )
          continue;
        if (dynamic && cls && ts.isCallExpression(node) && reflected(node) === 'deleteProperty') {
          const receivers = loopReceivers(object, node.arguments[1]!, key, checker);
          if (receivers && receivers.every((receiver) => !isAny(receiver) && !mayBe(receiver))) continue;
        }
        const place = placeOf(source, node.getStart());
        return `Field ${key} is given a value of another type in line ${place.line} of ${basename(place.file)}: ${message}`;
      }
    // A copy of a member, such as a length, has no element in it.
    // A store of { v: 'a', w: 1 } breaks a numeric v but still supplies a numeric w.
    const reads = from?.[0] === element && from.length > 1 ? from.slice(1) : undefined;
    const found =
      property && target && (!from?.length || from[0] === element)
        ? shared(
            property,
            target,
            reads ? (value, item) => !!mismatchAt(typeAt(unwrap(value), checker), item, reads) : undefined,
          )
        : undefined;
    if (found) return sharedProblem(key, found);
    // A function gets a new object also without a store. A method compares it with the field that holds it.
    if (asked && target) {
      const possible = (incomplete ??= [...files, ...apart].flatMap(spreads));
      for (const { node, types, lost } of possible) {
        const loss = lost.get(key);
        if (loss?.unset && checker.isTypeAssignableTo(checker.getUndefinedType(), target)) continue;
        const message = loss?.message;
        if (!message || !types.some((type) => mayFitType(type, literal!, true))) continue;
        const place = placeOf(node.getSourceFile(), node.getStart());
        return `Field ${key} is given a value of another type in line ${place.line} of ${basename(place.file)}: ${message}`;
      }
    }
    if (literal && target && property && !generic) {
      const places = (genericPlaces ??= genericDictionaries());
      const isOptionalField = property.flags & ts.SymbolFlags.Optional;
      for (const { node, from: dictionary, values, to } of isOptionalField
        ? (dictionaryPlaces ??= places.concat(dictionaryUses()))
        : places) {
        if (checker.getPropertyOfType(dictionary, key) || !mayFitType(to, literal, true)) continue;
        const problem =
          mismatchAt(values, target, from ?? []) ??
          (!isOptionalField && !checker.isTypeAssignableTo(checker.getUndefinedType(), target)
            ? { message: 'The dictionary can lack this member' }
            : undefined);
        if (!problem) continue;
        const given = checker.typeToString(dictionary);
        return `Field ${key} can have a value of another type, because a ${given} becomes an object with this field ${whereOf(node)}: ${problem.message}. Check the value of ${key} and put it in a new object`;
      }
    }
    for (const type of target ? literals(target, seen) : [])
      for (const { name: member } of checker.getPropertiesOfType(type)) {
        if (path && member !== path[0]) continue;
        if (!path && cls && asking && readsOnly(asking, key, (name) => name !== member)) continue;
        const found = judge(
          given,
          member,
          false,
          from?.slice(from.indexOf(member) + 1),
          type,
          path ? undefined : seen,
          exact,
        );
        // The name of the member alone does not tell whose field it is.
        if (found) return found.replace(/^Field /, `Field ${key}.`);
      }
    // A number outside the range of its type is no value of another type.
    if (path || exact) return;
    const ignored = (change: FieldChange) =>
      small(change) ||
      (ts.isPropertyDeclaration(change.node) &&
        !!(ts.getCombinedModifierFlags(change.node) & ts.ModifierFlags.Static) !== isStatic);
    const store =
      cls &&
      numeric(property) &&
      (outside.storeFrom(cls, owner, key, ignored) ?? elsewhere?.storeFrom(cls, owner, key, ignored));
    if (store)
      return `Field ${key} is changed ${at(store)}, which can break the range of its type. Move the change to a method with a contract`;
  };
  type Traced = Given & { store: ts.Node; member: string; isElement?: boolean };
  /** Finds the copies, and then the copies of those fields. The result does it for the paths that are asked later. */
  const follow = () => {
    const sources = [...files, ...apart];
    const changes = sources.flatMap((source) => [...fieldChanges(source), ...[...placesOf(source).values()].flat()]);
    const objects = new Map(
      changes.flatMap((store) => {
        const object = sameKey(store);
        return object ? [[store.node, object] as const] : [];
      }),
    );
    const trace = (store: FieldChange | TypedPlace): Traced[] => {
      const { node } = changedElement(store);
      const value = placeValue({ node, object: store.object });
      if (value && objects.has(store.node)) return [{ store: store.node, value, from: [], member: '' }];
      const values = insertionAt(node)?.values?.map((one) => (ts.isSpreadElement(one) ? one.expression : one));
      const given = (values ?? (value ? [value] : [])).flatMap((one): (Given & { member: string })[] => [
        { value: one, from: [], member: '' },
        // The place can show an object of a class under the type of an interface.
        ...[
          ...new Map(
            [typeAt(one, checker), checker.getContextualType(one)].flatMap((type) =>
              (type ? pathsOf(type) : []).map((from) => [from.join('.'), from] as const),
            ),
          ),
        ].map(([member, from]) => ({ value: one, from, member })),
      ]);
      return (given.length ? given : givenTo(node).map((one) => ({ ...one, member: '' }))).map((one) => ({
        store: store.node,
        ...one,
      }));
    };
    const stores = changes.flatMap(trace);
    const { copied, uncheckedElement, hasAnyElements } = flows();
    const fields = new Map<string, ts.Symbol[]>();
    for (const cls of sources.flatMap(({ statements }) => statements.filter(ts.isClassDeclaration))) {
      const ctor = cls.name && checker.getSymbolAtLocation(cls.name);
      for (const type of [typeAt(cls, checker), ...(ctor ? [checker.getTypeOfSymbol(ctor)] : [])])
        for (const field of checker.getPropertiesOfType(type))
          fields.set(field.name, [...(fields.get(field.name) ?? []), field]);
    }
    const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
    /** TypeScript accepts an element of a list of the type any[] in every field, and the list for a list of each type. */
    const fromAny = (store: ts.Node, value: ts.Expression, from: readonly string[], isElement?: boolean) => {
      const place = ts.isObjectLiteralElementLike(store) ? undefined : typeAt(store, checker);
      if (place && place.flags & open) return;
      // Copying into an opaque entry does not replace the Record field
      // with the copied value. Keep checking the source on later typed reads.
      if (
        place &&
        ts.isPropertyAccessExpression(store) &&
        store.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isElementAccessExpression(store.parent) &&
        store.parent.expression === store &&
        checker.getIndexTypeOfType(place, ts.IndexKind.String)?.flags === ts.TypeFlags.Any
      ) {
        const owner = ts.findAncestor(store, ts.isFunctionLike);
        if (
          owner &&
          ts.isMethodDeclaration(owner) &&
          ts.isClassDeclaration(owner.parent) &&
          privateEntries(owner.parent, owner.name.getText(), store.name.text) === ts.SyntaxKind.AnyKeyword
        )
          return;
      }
      const item = place && memberType(checker.getNonNullableType(place), undefined);
      const isList = !from.length && !!item && !(item.flags & open) && hasAnyElements(typeAt(value, checker));
      // In `[p.x] = xs`, the field gets an element of the value.
      const isPart = ts.isArrayLiteralExpression(store.parent) && isPattern(store.parent);
      const read = uncheckedElement(value, from, !!isElement || isList || isPart);
      return read
        ? `The value comes from elements of the type any in ${read.getText()} ${whereOf(read)}. Read each one into a constant and check its type before storing it`
        : undefined;
    };
    return () => {
      let isNew: boolean;
      do {
        isNew = false;
        const known = new Map<string, Map<ts.Node, string | undefined>>();
        const read = new Map<ts.Type, Map<string, string | undefined>>();
        const reason = (member: ts.Symbol, path: ReadPath | undefined, object?: ts.Node, exact = false) => {
          const { name } = member;
          // A member of `Readonly<Box>` has only the declarations of the one in Box.
          const d = member.valueDeclaration ?? member.declarations?.[0];
          if (!d) return;
          // A field of an interface or of a type that is written out can belong to any object of that shape.
          const shape = ts.isPropertySignature(d) && sources.includes(d.getSourceFile()) ? d.parent : undefined;
          const cls = ts.findAncestor(d, ts.isClassLike);
          if (!shape && (!cls || !ts.isClassDeclaration(cls) || !ts.isSourceFile(cls.parent))) return;
          // A field, and not a method or a member of an object in it.
          const field = ts.isPropertyDeclaration(d) ? d.parent === cls : ts.isBinaryExpression(d) || isAccess(d);
          if (!shape && !field) return;
          const at = `${JSON.stringify(path)} ${exact}`;
          const found = known.get(at) ?? new Map<ts.Node, string | undefined>();
          known.set(at, found);
          const isStatic = !!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Static);
          if (!found.has(d))
            found.set(
              d,
              shape
                ? judge(
                    { file: d.getSourceFile(), name: '' },
                    name,
                    false,
                    path,
                    typeAt(shape, checker),
                    undefined,
                    exact,
                  )
                : judge(cls as ts.ClassDeclaration, name, isStatic, path, undefined, undefined, exact),
            );
          const message = found.get(d);
          // The type of the object says what a type parameter stands for, as in `Of<number>`.
          const type = shape && !message && object && checker.getNonNullableType(typeAt(object, checker));
          if (!type || type === typeAt(shape, checker)) return message;
          const key = `${name}.${at}`;
          const judged = read.get(type) ?? new Map<string, string | undefined>();
          read.set(type, judged);
          if (!judged.has(key))
            judged.set(key, judge({ file: d.getSourceFile(), name: '' }, name, false, path, type, undefined, exact));
          return judged.get(key);
        };
        const wrong = (field: ts.Symbol, path?: ReadPath, object?: ts.Node) => reason(field, path, object);
        // The long way of a value through other code needs a store that is surely to the field.
        const exactly = (field: ts.Symbol, path?: readonly string[]) => reason(field, path, undefined, true);
        const context = { checker, unset: () => undefined, wrong };
        const names = unsetNames(sources, checker, context.unset, wrong);
        const named = new Map<string, boolean>();
        const copy = withoutNullChecks
          ? () => undefined
          : copied(exactly, (name) => {
              if (!named.has(name)) named.set(name, !!fields.get(name)?.some((field) => exactly(field)));
              return named.get(name)!;
            });
        for (const { store, value, from, member, isElement } of stores) {
          const all = copies.get(store) ?? [];
          if (all.some((one) => one.member === member)) continue;
          // Where a tested constant comes from does not matter.
          if (!from.length && isTested(value, checker)) continue;
          const direct = from.length
            ? undefined
            : wrongCopy(choosesPart(value) ? unwrap(value) : value, {
                ...context,
                wrong: isElement ? (field, path) => wrong(field, path?.length ? path : [element]) : wrong,
                passed: names,
              });
          const memberErrors =
            direct &&
            insertionAt(store)?.values?.includes(value) &&
            appendedCopies(typeAt(store, checker), value, { ...context, passed: names });
          if (memberErrors) {
            for (const [key, message] of memberErrors) {
              if (all.some((one) => one.member === key)) continue;
              all.push({ member: key, message });
              copies.set(store, all);
              isNew = true;
            }
          }
          const message =
            (memberErrors ? undefined : direct) ??
            (objects.has(store) && !member ? undefined : copy(value, from, isElement)) ??
            fromAny(store, value, from, isElement);
          if (!message) continue;
          copies.set(store, [...all, { member, message }]);
          isNew = true;
        }
        for (const { store, value, from } of stores) {
          if (from.length || !copies.has(store)) continue;
          for (const path of missingCopies(value, wrong, checker)) {
            const paths = missing.get(store) ?? new Set<string>();
            const key = JSON.stringify(path);
            if (paths.has(key)) continue;
            missing.set(store, paths.add(key));
            isNew = true;
          }
        }
        for (const node of untraced.splice(0)) {
          isNew = true;
          stores.push(...trace({ node, object: node.parent as ts.Expression }));
        }
        const added = asked;
        asked = [];
        for (const { store, member, from } of added) {
          const given = stores.filter((one) => one.store === store);
          if (given.some((one) => one.member === member)) continue;
          isNew = true;
          const names = from.filter((step) => step !== element);
          for (const one of given)
            if (!one.member)
              stores.push({
                ...one,
                value: objects.get(store) ?? one.value,
                from: [...one.from, ...names],
                member,
                isElement: from.at(-1) === element,
              });
        }
      } while (isNew);
    };
  };
  let run: (() => void) | undefined;
  let inner: WrongStore | undefined;
  return (given, key, isStatic = false, checking, explicitResult) => {
    if (!run) (run = follow())();
    let subject: Parameters<typeof judge>[0];
    // A method's inline parameter belongs to a second parse. Get its type from the original program.
    if ('kind' in given && ts.isParameter(given)) {
      const path = resolve(given.getSourceFile().fileName);
      const source = program.getSourceFile(written(path));
      if (!source) return;
      const method = given.parent;
      if (!ts.isMethodDeclaration(method) || !ts.isClassDeclaration(method.parent)) return;
      const name = method.parent.name?.text;
      const cls = source.statements.find(
        (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name,
      );
      const isStaticMethod = (m: ts.MethodDeclaration) => !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static);
      const original = cls?.members.find(
        (m): m is ts.MethodDeclaration =>
          ts.isMethodDeclaration(m) &&
          !!m.body &&
          memberKey(m.name) === memberKey(method.name) &&
          isStaticMethod(m) === isStaticMethod(method),
      );
      const parameterName = given.name.getText();
      const parameter = original?.parameters.find((p) => p.name.getText() === parameterName);
      if (!parameter) return;
      subject = typeAt(parameter, checker);
    } else subject = given;
    let found = judge(subject, key, isStatic, undefined, undefined, undefined, false, checking, explicitResult);
    while (asked.length || untraced.length) {
      run();
      found = judge(subject, key, isStatic, undefined, undefined, undefined, false, checking, explicitResult);
    }
    if (found || !withoutNullChecks) return found;
    inner ??= wrongStores(
      withoutNullChecks(),
      files,
      written,
      original,
      generated,
      apart,
      () => undefined,
      undefined,
      assumeNoExternalAliasing,
    );
    return inner(given, key, isStatic, checking, explicitResult);
  };
}

/**
 * Whether a wrong value is that of a property in the object literal of a constant that no code of the file reads. The code
 * uses the constant only for its other properties, each by its name, and gives it to a field at most after a store.
 */
function unread({ start, end }: Pick<Misfit, 'start' | 'end'>, store: ts.Node): boolean {
  const visit = (node: ts.Node): boolean => {
    // The start needs a scan of the text, so the comparisons without one come first.
    if (end > node.end || node.pos > start || node.getStart() > start) return false;
    const constant = ts.isPropertyAssignment(node) && node.parent.parent;
    return (
      (constant && ts.isVariableDeclaration(constant) && neverRead(constant, memberKey(node.name), store)) ||
      !!ts.forEachChild(node, (child) => visit(child) || undefined)
    );
  };
  return visit(store.getSourceFile());
}

const scalars = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike;

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

function neverRead(constant: ts.VariableDeclaration, key: string | undefined, store: ts.Node): boolean {
  const { name, initializer } = constant;
  const stores = ({ parent }: ts.Node) => (isAssignment(parent) ? parent : undefined);
  if (key === undefined || !ts.isIdentifier(name) || !(ts.getCombinedNodeFlags(constant) & ts.NodeFlags.Const))
    return false;
  // A method, or a function that is called as one, can read the other properties of the object, and an assignment in the
  // literal gives the value to something else.
  const plain = (node: ts.Node): boolean =>
    !ts.isFunctionLike(node) && !stores(node) && !ts.forEachChild(node, (child) => !plain(child) || undefined);
  if (!plain(initializer!)) return false;
  const called = (node: ts.Node): boolean =>
    wrapper(node.parent)
      ? called(node.parent)
      : (ts.isCallExpression(node.parent) && node.parent.expression === node) ||
        (ts.isTaggedTemplateExpression(node.parent) && node.parent.tag === node);
  const block = constant.parent.parent.parent;
  // In a loop, code after the store can run before it.
  const once =
    ts.findAncestor(store, (n) => n === block || ts.isFunctionLike(n) || ts.isIterationStatement(n, false)) === block;
  return namesOf(store.getSourceFile())
    .get(name.text)!
    .every((use) => {
      if (use === name || bindingOf(use) !== name) return true;
      const { parent } = use;
      if (!isAccess(parent) || parent.expression !== use) {
        const to = stores(use);
        return to?.right === use && isAccess(to.left) && once && use.pos > store.end;
      }
      const used = keyOf(parent);
      if (used === key) return stores(parent)?.left === parent && ts.isExpressionStatement(parent.parent.parent);
      return used !== undefined && !called(parent);
    });
}

/** Whether a new object gets 0 or 1, which each numeric type has. */
const small = ({ node }: FieldChange) =>
  /^[01]$/.test(
    (ts.isPropertyDeclaration(node)
      ? node.initializer
      : ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? node.parent.right
        : undefined
    )?.getText() ?? '',
  );

/** The other classes whose type the code gives to an object of a class, both by their `classPlace`. */
export type SeenAs = (cls: string) => ReadonlySet<string>;

/** Finds where TypeScript accepts an object of one class as one of another class, because the shape is the same. */
export function seenAs(files: ts.SourceFile[], checker: ts.TypeChecker): SeenAs {
  const related = (a: ts.ClassLikeDeclaration, b: ts.ClassLikeDeclaration) =>
    a === b || mayDerive(a, b, checker) || mayDerive(b, a, checker);
  const find = () => {
    const classes: ts.ClassLikeDeclaration[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isClassLike(node)) classes.push(node);
      ts.forEachChild(node, visit);
    };
    files.forEach(visit);
    const steps = files
      .flatMap((file) => classStandIns(file, checker))
      // An object that the code writes is of no class.
      .filter(({ own }) => !((own.getSymbol()?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral))
      .map(({ own, classes: to }) => ({ from: classesOf(own, checker), to }));
    return { classes, steps };
  };
  let found: ReturnType<typeof find> | undefined;
  const known = new Map<string, Set<string>>();
  return (place) => {
    const before = known.get(place);
    if (before) return before;
    const places = new Set<string>();
    known.set(place, places);
    const { classes, steps } = (found ??= find());
    const seen = classes.filter((c) => classPlace(c) === place);
    const rest = new Set(steps);
    // An object can get a type in more than one step. One of an interface can be of any class.
    for (const cls of seen)
      for (const step of rest)
        if (!step.from.length || step.from.some((from) => related(from, cls))) {
          rest.delete(step);
          seen.push(...step.to);
          for (const c of classes) if (step.to.some((to) => related(c, to))) places.add(classPlace(c));
        }
    return places;
  };
}

/**
 * Whether an object that the code uses as the type `name` can be one of the browser with the attribute `key`. A type
 * that is not found stands for any.
 */
export type BrowserObject = (file: ts.SourceFile | undefined, name: string | undefined, key: string) => boolean;

/**
 * An expression that lets an object of the browser get a type of the project. The types are those of the value, of an
 * object in its fields, as the canvas of a context, or of any other part, as an element or a parameter of a function.
 */
type BrowserUse = {
  node: ts.Expression;
  own: ts.Type[];
  as: ts.Type[];
  /** The way through the fields of a browser object. */
  path: string;
  /** Whether the value is a browser object itself. */
  direct: boolean;
  /** The index of the parameter, if the value is a function that gets the object. */
  param?: number | undefined;
};
type Views = Omit<BrowserUse, 'node'>[];

const partsOf = (given: ts.Type, checker: ts.TypeChecker): ts.Type[] => {
  const type = checker.getBaseConstraintOfType(given) ?? given;
  return type.isUnionOrIntersection() ? type.types.flatMap((part) => partsOf(part, checker)) : [type];
};
const ofBrowser = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  !!type.symbol?.declarations?.some(webType) ||
  (type.isClassOrInterface() &&
    checker.getBaseTypes(type).some((base) => partsOf(base, checker).some((part) => ofBrowser(part, checker))));
const isOpaque = ({ flags }: ts.Type) =>
  !!(flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive));

/** The function that a call or a `new` runs, and the parameter that gets this argument. */
function argumentOf(node: ts.Node, checker: ts.TypeChecker) {
  const call = node.parent;
  if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || call.arguments?.some(ts.isSpreadElement)) return;
  const code = checker.getResolvedSignature(call)?.declaration;
  const param = code?.parameters[call.arguments?.indexOf(node as ts.Expression) ?? -1];
  return code && param && ts.isParameter(param) && !param.dotDotDotToken ? { code, param } : undefined;
}

const typeArguments = (type: ts.Type, checker: ts.TypeChecker) =>
  (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];

/** The type of the element `at` of a tuple, or of any element of a list or another collection. */
function elementTypes(given: ts.Type, checker: ts.TypeChecker, at?: number): ts.Type[] {
  return partsOf(given, checker).flatMap((type) => {
    const own = typeArguments(type, checker);
    if (at !== undefined && checker.isTupleType(type) && own[at]) return [own[at]];
    return checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? own;
  });
}

/** The type that a signature gives its argument `at`. The place of the type can be a rest parameter. */
function parameterType(signature: ts.Signature, at: number, node: ts.Node, checker: ts.TypeChecker): ts.Type[] {
  const params = signature.getParameters();
  const last = params.at(-1);
  const rest = last?.valueDeclaration;
  const variadic = !!rest && ts.isParameter(rest) && !!rest.dotDotDotToken;
  const param = variadic && at >= params.length - 1 ? undefined : params[at];
  if (param) return [checker.getTypeOfSymbolAtLocation(param, node)];
  return variadic ? elementTypes(checker.getTypeOfSymbolAtLocation(last!, node), checker, at - params.length + 1) : [];
}

/**
 * The ways in which code that sees a value of the type `given` as one of the type `wanted` gets a browser object with a
 * type of the project. It compares each part that the two types have.
 */
function viewsOf(given: ts.Type, wanted: ts.Type, opaque: boolean, node: ts.Node, checker: ts.TypeChecker): Views {
  const found: Views = [];
  const seen = new Map<ts.Type, Set<ts.Type>>();
  const queue: (Omit<Views[number], 'own' | 'as'> & { own: ts.Type; as: ts.Type; depth: number })[] = [
    { own: given, as: wanted, path: '', direct: true, depth: 0 },
  ];
  for (const { own, as, path, direct, param, depth } of queue) {
    if (own === as || seen.get(own)?.has(as)) continue;
    seen.set(own, (seen.get(own) ?? new Set()).add(as));
    const isObject = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Object) && !ofBrowser(type, checker);
    const [from, to] = [partsOf(own, checker), partsOf(as, checker).filter(isObject)];
    const web = from.some((type) => ofBrowser(type, checker));
    if (to.length && (web || (opaque && from.some(isOpaque)))) found.push({ own: from, as: to, path, direct, param });
    // A type can contain itself with other type arguments, and so have no end.
    if (depth === 10) continue;
    const next = (a: ts.Type | undefined, b: ts.Type | undefined, more: Partial<(typeof queue)[number]> = {}) => {
      if (a && b) queue.push({ own: a, as: b, path, direct: false, param, ...more, depth: depth + 1 });
    };
    for (const b of to)
      for (const a of from) {
        if (a === b) continue;
        const inBrowser = ofBrowser(a, checker);
        const fields = (each: (field: ts.Symbol) => ts.Type | undefined) => {
          for (const field of b.getProperties())
            next(each(field), checker.getTypeOfSymbol(field), {
              path: `${path}${field.name}.`,
              direct: direct && (inBrowser || isOpaque(a)),
            });
        };
        if (isOpaque(a)) {
          if (opaque && !b.isClass()) fields(() => a);
          continue;
        }
        if (!(a.flags & ts.TypeFlags.Object)) continue;
        const both = [a, b].every((type) => type.symbol?.declarations?.some(builtIn)) && !inBrowser;
        const [mine, theirs] = [typeArguments(a, checker), typeArguments(b, checker)];
        if (both && theirs.length) {
          // Such as an array and an `Iterable`. Each part of the one can be any part of the other.
          const tuples = checker.isTupleType(a) && checker.isTupleType(b);
          mine.forEach((x, i) => theirs.forEach((y, j) => (!tuples || i === j) && next(x, y)));
          continue;
        }
        fields((field) => {
          const from = a.getProperty(field.name);
          return from && checker.getTypeOfSymbol(from);
        });
        for (const kind of [ts.IndexKind.Number, ts.IndexKind.String]) {
          const value = checker.getIndexTypeOfType(b, kind);
          if (!value) continue;
          next(checker.getIndexTypeOfType(a, kind), value);
          for (const field of kind === ts.IndexKind.String ? a.getProperties() : [])
            next(checker.getTypeOfSymbol(field), value);
        }
        // The code that calls the function gives it an object of the type that it knows.
        for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
          for (const called of checker.getSignaturesOfType(b, kind))
            for (const real of checker.getSignaturesOfType(a, kind)) {
              const count = Math.max(called.getParameters().length, real.getParameters().length);
              for (let i = 0; i < count; i++)
                for (const x of parameterType(called, i, node, checker))
                  for (const y of parameterType(real, i, node, checker)) next(x, y, depth ? {} : { param: i });
              next(real.getReturnType(), called.getReturnType());
            }
      }
  }
  return found;
}

/**
 * Finds where TypeScript accepts an object of the browser as one of a type of the project, because the shape is the
 * same or a cast says so. A value of an unknown type that a cast, a field or a call gives another type can be such an object
 * too.
 */
function browserUses(files: readonly ts.SourceFile[], checker: ts.TypeChecker): BrowserUse[] {
  const found: BrowserUse[] = [];
  const known = new Map<ts.Type, Map<ts.Type, Views>>();
  const add = (node: ts.Expression, own: ts.Type | undefined, as: ts.Type | undefined, opaque = false) => {
    if (!own || !as || own === as) return;
    const from = known.get(own) ?? new Map<ts.Type, Views>();
    known.set(own, from);
    // The answer for a value of an unknown type depends on the place.
    const views = (!opaque && from.get(as)) || viewsOf(own, as, opaque, node, checker);
    if (!opaque) from.set(as, views);
    for (const view of views) found.push({ node, ...view });
  };
  const elements = (node: ts.Expression, own: ts.Type, as: ts.Type[], at?: number) => {
    for (const type of elementTypes(own, checker, at)) for (const to of as) add(node, type, to);
  };
  /** The values that a call gives the parameters of a signature. */
  const pass = (signature: ts.Signature, args: readonly ts.Expression[], node: ts.Node) => {
    const count = Math.max(signature.getParameters().length, args.length);
    args.forEach((arg, i) => {
      const own = ts.isSpreadElement(arg) ? typeAt(arg.expression, checker) : typeAt(arg, checker);
      if (!ts.isSpreadElement(arg))
        for (const as of parameterType(signature, i, node, checker))
          add(arg, own, as, partsOf(own, checker).some(isOpaque));
      else
        for (let to = i; to < count; to++)
          elements(
            arg,
            own,
            parameterType(signature, to, node, checker),
            args.findIndex(ts.isSpreadElement) === i ? to - i : undefined,
          );
    });
  };
  /** A pattern that stores in fields, as `({ a: p.line } = o)`. */
  const store = (target: ts.Expression, own: ts.Type | undefined, node: ts.Expression): void => {
    if (!own) return;
    if (ts.isBinaryExpression(target)) return store(target.left, own, node);
    if (ts.isObjectLiteralExpression(target))
      for (const property of target.properties) {
        const name = property.name && ts.isComputedPropertyName(property.name) ? undefined : property.name?.text;
        const parts = name === undefined ? [] : partsOf(own, checker).flatMap((part) => part.getProperty(name) ?? []);
        for (const type of parts.map((part) => checker.getTypeOfSymbol(part)))
          if (ts.isPropertyAssignment(property)) store(property.initializer, type, node);
      }
    else if (ts.isArrayLiteralExpression(target))
      target.elements.forEach((element, i) => {
        if (ts.isSpreadElement(element)) return store(element.expression, own, node);
        for (const type of elementTypes(own, checker, i)) store(element, type, node);
      });
    else if (!ts.isOmittedExpression(target)) add(node, own, typeAt(target, checker));
  };
  const visit = (node: ts.Node): void => {
    // Types and imports hold no values.
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    if (ts.isForOfStatement(node) && ts.isExpression(node.initializer))
      for (const type of elementTypes(typeAt(node.expression, checker), checker))
        store(node.initializer, type, node.expression);
    if (!ts.isExpression(node)) return;
    const own = typeAt(node, checker);
    if (ts.isAssertionExpression(node)) {
      const inner = typeAt(unwrap(node), checker);
      if (!partsOf(inner, checker).some(isOpaque)) add(node, inner, own);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      if (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left))
        store(node.left, typeAt(node.right, checker), node.right);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = node.arguments ?? [];
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
      const name = callee?.name.text ?? '';
      const real =
        callee && ['call', 'bind', 'apply'].includes(name)
          ? checker.getSignaturesOfType(typeAt(callee.expression, checker), ts.SignatureKind.Call)
          : [];
      for (const signature of real) {
        const [list] = name === 'apply' ? args.slice(1) : [];
        if (name !== 'apply') pass(signature, args.slice(1), node);
        else if (list)
          for (let i = 0; i < signature.getParameters().length; i++)
            elements(list, typeAt(list, checker), parameterType(signature, i, node, checker), i);
      }
      const signature = real.length ? undefined : checker.getResolvedSignature(node);
      if (signature) pass(signature, args, node);
      if (name === 'assign' && signature?.declaration && builtIn(signature.declaration))
        for (const from of args.slice(1)) add(from, typeAt(from, checker), typeAt(args[0]!, checker));
    }
    let opaque = false;
    if (partsOf(own, checker).some(isOpaque)) {
      let outer: ts.Node = node;
      while (ts.isParenthesizedExpression(outer.parent) || ts.isNonNullExpression(outer.parent)) outer = outer.parent;
      const { parent } = outer;
      opaque =
        ts.isAssertionExpression(parent) ||
        (ts.isPropertyDeclaration(parent) && parent.initializer === outer) ||
        (ts.isBinaryExpression(parent) && parent.right === outer && isAccess(parent.left)) ||
        !!argumentOf(outer, checker);
    }
    add(node, own, checker.getContextualType(node), opaque);
    // For `<T extends Line>(l: T)` the type above is the one of the argument. The function sees a `Line`.
    const param = argumentOf(node, checker)?.param;
    if (param) add(node, own, typeAt(param, checker), opaque);
  };
  files.forEach(visit);
  // `Object.assign(this, { line: context })` gives the value no type from the field.
  for (const [key, places] of files.flatMap((file) => [...placesOf(file)]))
    for (const place of places) {
      const value = ts.isClassLike(place.object) ? undefined : placeValue(place);
      const field = value && checker.getPropertyOfType(typeAt(place.object as ts.Expression, checker), key);
      if (field) add(value, typeAt(value, checker), checker.getTypeOfSymbol(field), true);
    }
  return found;
}

/** Whether a value can be a browser object with the attribute `key` that other code has as `shape`. */
const reaches = (
  { own, as }: Pick<BrowserUse, 'own' | 'as'>,
  key: string,
  shape: ts.Type | undefined,
  checker: ts.TypeChecker,
) =>
  own.some((type) => isOpaque(type) || type.getProperty(key)?.declarations?.every(webAttribute)) &&
  as.some(
    (type) =>
      type.getProperty(key) &&
      (!shape || checker.isTypeAssignableTo(type, shape) || checker.isTypeAssignableTo(shape, type)),
  );

export function browserObjects(
  files: ts.SourceFile[],
  checker: ts.TypeChecker,
  sourceOf: (file: ts.SourceFile) => ts.SourceFile | undefined,
): BrowserObject {
  let all: BrowserUse[] | undefined;
  const types = new Map<string, ts.Type | undefined>();
  return (file, name, key) => {
    const source = file && sourceOf(file);
    const id = `${source?.fileName} ${name}`;
    if (source && name && !types.has(id)) {
      const symbol = checker
        .getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Alias)
        .find((one) => one.name === name);
      types.set(id, symbol && checker.getDeclaredTypeOfSymbol(checker.getExportSymbolOfSymbol(symbol)));
    }
    all ??= browserUses(files, checker);
    return all.some((use) => reaches(use, key, types.get(id), checker));
  };
}

/** The expression with the casts and parentheses around it. */
const withCasts = (node: ts.Node): ts.Node => (wrapper(node.parent) ? withCasts(node.parent) : node);

/** Whether a call passes a value to a function that only reads fields of the parameter, or passes it on to such ones. */
function onlyRead(
  node: ts.Expression,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  given = argumentOf(withCasts(node), checker),
): boolean {
  const { code, param } = given ?? {};
  // Only the name of a function leads to one body.
  if (!param || !ts.isIdentifier(param.name) || !ts.isFunctionDeclaration(code!) || !code.body) return false;
  if (seen.has(param)) return true;
  seen.add(param);
  const symbol = checker.getSymbolAtLocation(param.name);
  const reads = (at: ts.Node): boolean => {
    if (ts.isIdentifier(at) && at.text === 'arguments') return false;
    if (!ts.isIdentifier(at) || checker.getSymbolAtLocation(at) !== symbol)
      // The value of `{ l }` has a symbol of its own.
      return (
        !(ts.isShorthandPropertyAssignment(at) && at.name.text === symbol?.name) &&
        !ts.forEachChild(at, (child) => !reads(child))
      );
    if (!ts.isPropertyAccessExpression(at.parent) || at.parent.expression !== at) return onlyRead(at, checker, seen);
    let field: ts.Node = at.parent;
    while (ts.isPropertyAccessExpression(field.parent) && field.parent.expression === field) field = field.parent;
    const type = typeAt(field, checker);
    const plain = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike;
    // An object in a field, or a method, could lead further.
    return (
      partsOf(type, checker).every(({ flags }) => flags & plain) &&
      !fieldChanges(at.getSourceFile()).some(({ node: to }) => to === field)
    );
  };
  return (
    reads(code.body) &&
    code.parameters.every((p) => (p === param || reads(p.name)) && (!p.initializer || reads(p.initializer)))
  );
}

/** The parameter `at` of the function that an expression names. */
function parameterOf(node: ts.Expression, at: number, checker: ts.TypeChecker) {
  const code = checker.getSignaturesOfType(typeAt(node, checker), ts.SignatureKind.Call)[0]?.declaration;
  const param = code?.parameters[at];
  return code && param && ts.isParameter(param) && !param.dotDotDotToken ? { code, param } : undefined;
}

/**
 * Where the code gives a browser object the type of an object that one of these functions changes, with the field and the
 * function. The browser can ignore or change the value, but the proof of the function keeps it.
 */
export function browserArguments(
  files: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  changers: ReadonlyMap<ts.Node, string>,
): { node: ts.Expression; key: string; changer: string; kind: 'browser' | 'inside' | 'unknown' }[] {
  const stores = [...new Set([...changers.keys()].map((node) => node.getSourceFile()))].flatMap((file) =>
    fieldChanges(file).flatMap(({ node, object, key }) => {
      if (key === undefined || ts.isClassLike(object) || !browserAttribute(key)) return [];
      const changer = ts.findAncestor(node, (at) => changers.has(at));
      return changer ? [{ key, shape: typeAt(object, checker), changer: changers.get(changer)! }] : [];
    }),
  );
  if (!stores.length) return [];
  const uses = browserUses(files, checker);
  const found = new Map<ts.Node, ReturnType<typeof browserArguments>[number]>();
  for (const { key, shape, changer } of stores)
    for (const use of partsOf(shape, checker).some((part) => ofBrowser(part, checker)) ? [] : uses) {
      const { node, own, path, direct, param } = use;
      if (found.has(node) || !reaches(use, key, shape, checker)) continue;
      if (onlyRead(node, checker, undefined, param === undefined ? undefined : parameterOf(node, param, checker)))
        continue;
      const known = own.some((type) => ofBrowser(type, checker));
      // Most values of an unknown type are no browser objects, so only a direct call of such a function counts.
      if (known || changers.has(argumentOf(withCasts(node), checker)?.code as ts.Node))
        found.set(node, {
          node,
          key: direct ? path + key : key,
          changer,
          kind: !known ? 'unknown' : direct ? 'browser' : 'inside',
        });
    }
  return [...found.values()];
}

/** A write to a member of an object that can be a built-in one, as a store or as a definition. */
export type BuiltinWrite = { key: string; object: ts.Expression; kind: 'foreign' | 'redefined' };

/** What can be in a field for a built-in `Map`, or another collection with this name, although it is not one. */
export type OtherMap = (name: string) => string | undefined;

/**
 * Finds the classes and values that TypeScript accepts as a collection of the platform although they have another type,
 * whose methods can do something else, the classes whose base class is unknown, and the code that replaces a method.
 */
export function otherMaps(
  program: ts.Program,
  files: ts.SourceFile[],
  original: (loc: Location) => Location,
  writes: BuiltinWrite[],
): OtherMap {
  const checker = program.getTypeChecker();
  const library = (type: ts.Type) => !!type.getSymbol()?.declarations?.some(builtIn);
  const namesOf = (type: ts.Type) => type.getProperties().map((p) => p.escapedName);
  const hasAll = (type: ts.Type, members: ts.__String[]) => {
    const own = new Set(namesOf(type));
    return members.every((member) => own.has(member));
  };
  const accepted = (given: ts.Type, members: ts.__String[]): boolean => {
    const type = checker.getBaseConstraintOfType(given) ?? given;
    if (type.isUnion()) return type.types.some((t) => accepted(t, members));
    // `m instanceof Map` gives `T & Map`, which has the methods of a Map unless another part has one too.
    if (type.isIntersection() && type.types.some((t) => library(t) && hasAll(t, members)))
      return type.types.some((t) => !library(t) && namesOf(t).some((member) => members.includes(member)));
    return !library(type) && hasAll(type, members);
  };
  const find = (name: string) => {
    // A file can have its own type of this name.
    const symbol = checker
      .getSymbolsInScope(program.getSourceFiles().find(builtIn)!, ts.SymbolFlags.Interface)
      .find((s) => s.name === name && s.declarations?.some(builtIn));
    const prototype = symbol && checker.getTypeOfSymbol(symbol).getProperty('prototype');
    if (!prototype) return `The type ${name} of TypeScript is not found`;
    const map = checker.getTypeOfSymbol(prototype);
    const members = namesOf(map);
    /** Whether an object of a type can be a map. */
    const holds = (given: ts.Type): boolean => {
      const type = checker.getBaseConstraintOfType(given) ?? given;
      return type.isUnionOrIntersection() ? type.types.some(holds) : checker.isTypeAssignableTo(map, type);
    };
    const replaced = writes.find(
      ({ key, object, kind }) =>
        // The size has no setter, so only a definition changes it.
        (kind === 'redefined' || key !== 'size') &&
        members.includes(ts.escapeLeadingUnderscores(key)) &&
        holds(typeAt(object, checker)),
    );
    const place = (node: ts.Node) => {
      const { file, line } = lineOf(node.getSourceFile(), node.getStart(), original);
      return `line ${line} of ${basename(file)}`;
    };
    if (replaced) return `The code in ${place(replaced.object)} can replace a method of a ${name}`;
    const visit = (node: ts.Node): string | undefined => {
      const base =
        ts.isClassLike(node) &&
        node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      const open = ts.TypeFlags.Any | ts.TypeFlags.TypeParameter;
      const unknown = base && !!(typeAt(base, checker).flags & open);
      const value = ts.isClassLike(node) || ts.isExpression(node);
      if (unknown || (value && accepted(typeAt(node, checker), members))) {
        const what = ts.isClassLike(node) ? 'class' : 'value';
        return `The ${what} in ${place(node)} can ${unknown ? 'extend' : 'stand for'} a ${name}`;
      }
      return ts.forEachChild(node, visit);
    };
    for (const file of files) {
      const found = visit(file);
      if (found) return found;
    }
  };
  const known = new Map<string, string | undefined>();
  return (name) => {
    if (!known.has(name)) known.set(name, find(name));
    return known.get(name);
  };
}
