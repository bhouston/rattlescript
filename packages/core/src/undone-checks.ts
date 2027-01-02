import ts from 'typescript';
import { storedElements } from './write-index.js';
import { typeAt } from './class-types.js';
import { checksOf, passed as passedTests } from './checked-values.js';
import { marker } from './lowering.js';
import { setsField } from './class-fields.js';
import type { UnsetField } from './early-reads.js';
import { builtIn, typescriptFile } from './extensions.js';
import { alwaysLeaves } from './contract-expression.js';
import { argumentsFor, changed, containerWrite, modifies, reassigned } from './field-types.js';
import { platformFile } from './library.js';
import {
  accessKey,
  isAccess,
  isConstant,
  isNewObject,
  memberKey,
  namedWrites,
  reflected,
  storing,
  unwrap,
  wrapper,
} from './module-writes.js';
import { constructorOf, derivedClasses, mayDerive } from './patches.js';
import { bindingOf, isGlobal, namesOf } from './scopes.js';
import { commentReturnType, commentType } from './syntax.js';
import { assigned } from './untrusted.js';
import { anything, givesVoid, readSymbol, runsItself, takesAnything, tested, usesVoid } from './void-results.js';

/** A store that can be wrong without a type error at the store. */
export interface HiddenMisfit {
  /** Members of a fresh record unaffected by the missing value in another member. */
  unaffected?: string[];
  store: ts.Node;
  /** The declared type of a field or the result of a function, which may not fit where the code stores it. */
  message: string;
  /** What can change the field after the code has checked it. */
  by?: ts.Node;
  /** Whether the check only excludes null. */
  nullable: boolean;
  /** Whether the value is an argument of a call. */
  argument?: boolean;
  /** Whether the value is an object that can be missing. */
  missing?: boolean;
}

interface Context {
  checker: ts.TypeChecker;
  /** Why `new` can leave a field without a value. */
  unset: UnsetField;
  /** The parameters and variables that the code gives such a field, each with the reason. */
  passed: ReturnType<typeof unsetNames>;
  /** If this is given, the search is for the copies of values of another type, and not for fields without a value. */
  wrong?: WrongField | undefined;
  self?: { method: ts.FunctionLikeDeclaration; receiver: ts.ClassDeclaration } | undefined;
}
/** The name of any element of an array in a path of members. */
export const element = '[]';
/** The last step when asking only whether an optional chain can stop at a missing object. */
export const optional = Symbol('?.');
export type ReadPath = readonly (string | typeof optional)[];
/** Why a field, or what a path of members reads from the object in it, can have a value of another type. */
type WrongField = (field: ts.Symbol, path: ReadPath, object?: ts.Node) => string | undefined;

/** Whether undefined fits a type, so that a field without a value does no harm. A value of another type can. */
const allowsUnset = (type: ts.Type, { checker, wrong }: Pick<Context, 'checker' | 'wrong'>) =>
  !wrong && checker.isTypeAssignableTo(checker.getUndefinedType(), type);

// Different project options can give the same syntax tree a different checker.
const bindings = new WeakMap<ts.TypeChecker, WeakMap<ts.Identifier, ts.Symbol | null>>();

/** The variable of a name, also in `{ n }`. */
function nameSymbol(name: ts.Identifier, checker: ts.TypeChecker) {
  let names = bindings.get(checker);
  if (!names) bindings.set(checker, (names = new WeakMap()));
  const known = names.get(name);
  if (known !== undefined) return known ?? undefined;
  const symbol =
    ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
  names.set(name, symbol ?? null);
  return symbol;
}

/** A property that a literal supplies, also when a pattern reads it. */
export function literalProperty(value: ts.Expression, checker: ts.TypeChecker) {
  const property = fieldRead(value, checker)?.symbol?.valueDeclaration;
  if (property && ts.isPropertyAssignment(property)) return property.initializer;
  if (property && ts.isShorthandPropertyAssignment(property)) return property.name;
}

/** The stored values of a literal, without the keys or the bodies of methods. */
const contents = (value: ts.ObjectLiteralExpression) =>
  value.properties.flatMap((p) =>
    ts.isPropertyAssignment(p)
      ? p.initializer
      : ts.isShorthandPropertyAssignment(p)
        ? p.name
        : ts.isSpreadAssignment(p)
          ? p.expression
          : [],
  );

/** What to write after a value in an object, or in the arguments of `Object.assign`, so that its member is not `undefined`. */
function wayOut(value: ts.Expression, name: string, before: readonly ts.Node[], checker: ts.TypeChecker) {
  const short = (node: ts.Node): node is ts.Expression =>
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) && (isThis(node.expression) || short(node.expression)));
  const has = (part: ts.Node) => {
    const member = checker.getPropertyOfType(typeAt(part, checker), name);
    return short(part) && !!member && !(member.flags & ts.SymbolFlags.Optional);
  };
  const other = before.findLast(has);
  if (!/^[\w$]+$/.test(name) || !short(value)) return `Write the member ${name} after it, with a default`;
  const type = typeAt(value, checker);
  const given = `${value.getText()}${checker.getNonNullableType(type) === type ? '.' : '?.'}${name}`;
  return other
    ? `Write ${name}: ${given} ?? ${other.getText()}.${name} after it`
    : `Write ${name} after it with a default, as in ${name}: ${given} ?? value`;
}
const isThis = (node: ts.Node) => node.kind === ts.SyntaxKind.ThisKeyword;

/**
 * The members of a new object that a spread or `Object.assign` can give `undefined`, although their type does not say so,
 * each with the reason. For `{ ...options, ...patch }` with `patch: Partial<Options>`, TypeScript takes the type in `options`.
 */
export function lostMembers(
  object: ts.Expression,
  checker: ts.TypeChecker,
  open: readonly ts.Expression[] = [],
  invocation?: { call: ts.CallExpression; parameters: readonly ts.ParameterDeclaration[] },
  variant?: ts.Type,
) {
  const found = new Map<string, Loss>();
  const source = ts.isObjectLiteralExpression(object)
    ? object.properties.map((p) => (ts.isSpreadAssignment(p) ? p.expression : p))
    : reflected(object) === 'assign'
      ? (object as ts.CallExpression).arguments
      : [];
  if (!source.length) return found;
  // A generic merge returns the caller's concrete shape even if its implementation only sees type parameters.
  const parts = invocation
    ? source.map((part) => {
        if (!ts.isIdentifier(part)) return part;
        const parameter = checker.getSymbolAtLocation(part)?.valueDeclaration;
        const index = invocation.parameters.findIndex((p) => p === parameter);
        return invocation.call.arguments[index] ?? part;
      })
    : source;
  const own = typeAt(invocation?.call ?? object, checker);
  const place = variant ?? checker.getContextualType(invocation?.call ?? object) ?? own;
  /** The type that the object says its member has. A pattern such as `const { size } = object` says nothing. */
  const declared = (name: string) => {
    const [first, second] = [place, own].map((type) => {
      const member = checker.getPropertyOfType(checker.getNonNullableType(type), name);
      return member && checker.getTypeOfSymbol(member);
    });
    // A wider target does not change the type of an assignment expression, which can be read again.
    return !first || isAny(first) || (second && canBeUnset(first, checker) && !canBeUnset(second, checker))
      ? second
      : first;
  };
  const replaced = new Set<string>();
  const add = (value: ts.Expression, before: readonly ts.Node[]) => {
    let node = value;
    // A cast is trusted.
    while (wrapper(node) && !ts.isAssertionExpression(node) && !commentType(node)) node = node.expression;
    if (ts.isConditionalExpression(node)) {
      add(node.whenTrue, before);
      add(node.whenFalse, before);
      return;
    }
    // The value can have lost a member itself, as in `{ ...copy }` after `const copy = { ...options, ...patch }`.
    for (const loss of losses(node, [], checker, open)) {
      const to = loss.name !== undefined && !replaced.has(loss.name) && declared(loss.name);
      if (to && !isAny(to) && !(loss.unset && canBeUnset(to, checker))) found.set(loss.name!, loss);
    }
    for (const { name, what, unset } of undefinedMembers(node, own, declared, checker)) {
      if (replaced.has(name) || found.has(name)) continue;
      const way = what === 'undefined' ? wayOut(node, name, before, checker) : `Write the member ${name} after it`;
      found.set(name, { name, unset, message: `${node.getText()} can have ${what} in its member ${name}. ${way}` });
    }
  };
  for (const [i, part] of [...parts.entries()].reverse()) {
    if (ts.isExpression(part)) add(part, parts.slice(0, i));
    // A later member replaces one before it. That of `test ? { size: 1 } : {}` does not, and its type has `undefined`.
    const names = ts.isExpression(part)
      ? checker
          .getPropertiesOfType(typeAt(part, checker))
          .filter((m) => !(m.flags & ts.SymbolFlags.Optional) && !canBeUnset(checker.getTypeOfSymbol(m), checker))
          .map(({ name }) => name)
      : [memberKey(part.name!) ?? []].flat();
    for (const name of names) replaced.add(name);
  }
  return found;
}

const isAny = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Any);
const canBeUnset = (type: ts.Type, checker: ts.TypeChecker) =>
  !isAny(type) && checker.isTypeAssignableTo(checker.getUndefinedType(), type);

/** The object literals that the calls give a parameter, if nothing else can give it an object or change one. */
function writtenArguments(use: ts.Identifier, checker: ts.TypeChecker): ts.Expression[] | undefined {
  const name = bindingOf(use);
  const given = name && ts.isParameter(name.parent) ? argumentsFor(name) : undefined;
  if (!name || !given?.length) return;
  // A cast or the type any can hide an undefined in the literal.
  const hides = (node: ts.Node): boolean =>
    ts.isNonNullExpression(node) ||
    ts.isAssertionExpression(node) ||
    (ts.isParenthesizedExpression(node) && !!commentType(node)) ||
    !!ts.forEachChild(node, hides);
  const isWritten = (node: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(node)) return isWritten(node.expression);
    if (ts.isConditionalExpression(node)) return isWritten(node.whenTrue) && isWritten(node.whenFalse);
    const members = ts.isObjectLiteralExpression(node) && typeAt(node, checker).getProperties();
    return !!members && !members.some((member) => isAny(checker.getTypeOfSymbol(member))) && !hides(node);
  };
  const isRead = (one: ts.Identifier) =>
    one === name ||
    bindingOf(one) !== name ||
    ts.isSpreadAssignment(one.parent) ||
    (ts.isPropertyAccessExpression(one.parent) &&
      !changed(one.parent) &&
      !(ts.isCallExpression(one.parent.parent) && one.parent.parent.expression === one.parent));
  return given.every(isWritten) && namesOf(name.getSourceFile()).get(name.text)!.every(isRead) ? given : undefined;
}

/** The members of a value of which a copy can hold something else than their declared type in an object `own`. */
export function undefinedMembers(
  value: ts.Expression,
  own: ts.Type,
  declared: (name: string) => ts.Type | undefined,
  checker: ts.TypeChecker,
): { name: string; what: string; node: ts.Expression; unset: boolean }[] {
  let node = value;
  while (wrapper(node) && !ts.isAssertionExpression(node) && !commentType(node)) node = node.expression;
  if (ts.isConditionalExpression(node))
    return [node.whenTrue, node.whenFalse].flatMap((one) => undefinedMembers(one, own, declared, checker));
  // A function that only this file calls, each time with a new object, gets no other members than those written there.
  const written = ts.isIdentifier(node) ? writtenArguments(node, checker) : undefined;
  if (written) return written.flatMap((one) => undefinedMembers(one, own, declared, checker));
  const found: { name: string; what: string; node: ts.Expression; unset: boolean }[] = [];
  const lose = (name: string, what = 'undefined', unset = true) => {
    const to = declared(name);
    if (to && !isAny(to) && !(what === 'undefined' && canBeUnset(to, checker))) found.push({ name, what, node, unset });
  };
  // In the type of `test ? { size: 1 } : {}`, TypeScript adds `size?: undefined` to the second literal.
  const isAdded = (member: ts.Symbol) =>
    checker.getTypeOfSymbol(member) === checker.getUndefinedType() &&
    !!member.declarations?.some((d) => ts.isObjectLiteralElementLike(d));
  const given = typeAt(node, checker);
  for (const part of given.isUnion() ? given.types : [given]) {
    for (const member of checker.getPropertiesOfType(part)) {
      if (isAdded(member)) continue;
      const values = checker.getTypeOfSymbol(member);
      // With `exactOptionalPropertyTypes`, a member that can be left out has no `undefined` in its type.
      const unset = (values.isUnion() ? values.types : [values]).includes(checker.getUndefinedType());
      if (unset || (member.flags & ts.SymbolFlags.Optional && isAny(values))) lose(member.name);
    }
    // An unconstrained object can supply any key, while a template index covers only matching names.
    const indices = checker.getIndexInfosOfType(part);
    if (!indices.length && !(part.flags & ts.TypeFlags.NonPrimitive)) continue;
    for (const { name } of checker.getPropertiesOfType(own)) {
      const to = !checker.getPropertyOfType(part, name) && declared(name);
      if (!to) continue;
      if (part.flags & ts.TypeFlags.NonPrimitive) lose(name, 'undefined or a value of another type', false);
      for (const { keyType, type: values } of indices)
        if (
          !isAny(values) &&
          checker.isTypeAssignableTo(checker.getStringLiteralType(name), keyType) &&
          !checker.isTypeAssignableTo(values, to)
        )
          lose(
            name,
            canBeUnset(values, checker) ? 'undefined' : `a value of type ${checker.typeToString(values)}`,
            checker.isTypeAssignableTo(checker.getNonNullableType(values), to),
          );
    }
  }
  return found;
}

/** Why a value, or the member `name` of the new object that it is, can have another type than TypeScript says. */
interface Loss {
  name: string | undefined;
  message: string;
  /** Whether it can only be `undefined` instead, so that a check for that is enough. */
  unset: boolean;
}

/** The types without members of their own that a union can have next to an object. */
const plain = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never;

type Members = ReturnType<typeof lostMembers>;
/**
 * What {@link lostMembers} finds, because a chain of copies can name each object many times. What it finds inside a
 * cycle holds as long as the search is still at the values where the cycle ended.
 */
const known = new WeakMap<ts.TypeChecker, Map<ts.Expression, { members: Members; within: ts.Expression[] }>>();
/** The values at which a cycle ended {@link losses}. */
let ends = new Set<ts.Expression>();
export function membersOf(object: ts.Expression, checker: ts.TypeChecker, open: readonly ts.Expression[]): Members {
  const all = known.get(checker) ?? new Map<ts.Expression, { members: Members; within: ts.Expression[] }>();
  known.set(checker, all);
  let found = all.get(object);
  if (!found?.within.every((value) => open.includes(value))) {
    const outer = ends;
    ends = new Set();
    const members = lostMembers(object, checker, open);
    found = { members, within: [...ends] };
    all.set(object, found);
    ends = outer;
  }
  for (const value of found.within) ends.add(value);
  return found.members;
}

/** Each {@link Loss} of what a path of members reads from a value, without those that the code has checked. */
function losses(
  value: ts.Expression,
  path: readonly string[],
  checker: ts.TypeChecker,
  /** The values on the way here. In a cycle, no value has a source. */
  open: readonly ts.Expression[] = [],
): Loss[] {
  if (open.includes(value)) {
    ends.add(value);
    return [];
  }
  const [name, ...rest] = path;
  const inner = (next: ts.Expression, names: readonly string[]) => losses(next, names, checker, [...open, value]);
  const all = sources(value, checker, undefined, undefined, undefined, (read) => !!checksOf(read)).flatMap((read) => {
    const checks = ts.isIdentifier(read) ? checksOf(read) : undefined;
    const holder = checks && nameSymbol(read as ts.Identifier, checker)?.valueDeclaration;
    const start = holder && ts.isVariableDeclaration(holder) && !commentType(holder) ? holder.initializer : undefined;
    const members = rest.length ? undefined : membersOf(read, checker, [...open, value]);
    const { symbol, object: from } = fieldRead(read, checker) ?? {};
    const object = from && ts.isParameter(from) ? from.initializer : from;
    const property =
      rest.length && ts.isObjectLiteralExpression(read)
        ? read.properties.find((p) => p.name && memberKey(p.name) === name)
        : undefined;
    const found = [
      ...(start ? inner(start, path) : []),
      ...(name === undefined ? (members?.values() ?? []) : [members?.get(name) ?? []].flat()),
      ...(property && ts.isPropertyAssignment(property)
        ? inner(property.initializer, rest)
        : symbol && object && ts.isExpression(object)
          ? inner(object, [symbol.name, ...path]).map((loss) => ({ ...loss, name: undefined }))
          : []),
    ];
    return checks && !rest.length ? found.filter((loss) => !loss.unset || !checks(name ?? loss.name)) : found;
  });
  ends.delete(value);
  return all;
}

/**
 * Why what a path of members reads from a value can be `undefined`, or have a member that is, because of a spread. Only
 * a member that `target` has, the type of the place that gets the value, counts.
 */
export function lostMember(
  value: ts.Expression,
  path: readonly string[],
  checker: ts.TypeChecker,
  target?: ts.Type,
): string | undefined {
  /** Whether the value of a loss does not fit the member of a type. */
  const counts = (type: ts.Type, { name, unset }: Loss): boolean => {
    if (type.isUnion()) return type.types.some((part) => counts(part, { name, unset, message: '' }));
    const values = checker.getIndexTypeOfType(type, ts.IndexKind.String);
    // Such a type, as `any`, `object` or `T`, says nothing about the members.
    const says = !!(type.flags & plain) || !!values || checker.getPropertiesOfType(type).length > 0;
    if (name === undefined || !says || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.TypeParameter)) return true;
    const member = checker.getPropertyOfType(type, name);
    const wanted = member ? checker.getTypeOfSymbol(member) : values;
    // A variable that a pattern sets, as in `let size; ({ size } = object)`, has the type `any` there.
    const isAny = !!wanted && !!(wanted.flags & ts.TypeFlags.Any);
    return !!wanted && (isAny || !unset || !checker.isTypeAssignableTo(checker.getUndefinedType(), wanted));
  };
  return losses(value, path, checker).find((loss) => !target || counts(target, loss))?.message;
}

/** Whether a value is surely a text, so that a sum with it is one too, whatever the other value is. */
function isText(given: ts.Expression, checker: ts.TypeChecker): boolean {
  const value = ts.isParenthesizedExpression(given) && !commentType(given) ? given.expression : given;
  if (value !== given) return isText(value, checker);
  if (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value)) return true;
  if (ts.isBinaryExpression(value))
    return (
      value.operatorToken.kind === ts.SyntaxKind.PlusToken && [value.left, value.right].some((x) => isText(x, checker))
    );
  if (ts.isCallExpression(value)) {
    const method = checker.getResolvedSignature(value)?.declaration;
    // `JSON.stringify` has the result string too, but can give undefined.
    const owner = method && ts.isInterfaceDeclaration(method.parent) && method.parent.name.text;
    return (
      !ts.isOptionalChain(value) &&
      !!(typeAt(value, checker).flags & ts.TypeFlags.String) &&
      builtIn(method) &&
      !!owner &&
      ['String', 'Number', 'Array', 'ReadonlyArray'].includes(owner)
    );
  }
  const variable = ts.isIdentifier(value) ? nameSymbol(value, checker)?.valueDeclaration : undefined;
  return (
    !!variable &&
    ts.isVariableDeclaration(variable) &&
    isConstant(variable) &&
    variable.end <= value.pos &&
    !!variable.initializer &&
    isText(variable.initializer, checker)
  );
}

/** The expressions that can give a value its result, also through a variable without a type. */
function sources(
  value: ts.Expression,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  /** Whether to follow the left side of `??` and `||` too, which gives no null but can have another type. */
  left = false,
  /** Gets the sources that are an array, of which the value is an element. */
  arrays = new Set<ts.Expression>(),
  /** Whether not to follow a variable any further. */
  stops: (variable: ts.Identifier) => boolean = () => false,
): ts.Expression[] {
  if (seen.has(value)) return [];
  seen.add(value);
  const inner = (...values: ts.Expression[]) => values.flatMap((x) => sources(x, checker, seen, left, arrays, stops));
  // A cast is trusted.
  if (ts.isSatisfiesExpression(value) || (ts.isParenthesizedExpression(value) && !commentType(value)))
    return inner(value.expression);
  if (ts.isConditionalExpression(value)) return inner(value.whenTrue, value.whenFalse);
  const same = ts.isCallExpression(value) && returnedArgument(value, checker);
  if (same) return [value, ...inner(same)];
  // The left side of these gives no null.
  if (ts.isBinaryExpression(value) && ['??', '||', '??=', '||='].includes(value.operatorToken.getText()))
    return left ? inner(value.left, value.right) : inner(value.right);
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.getText();
    if (operator === '+' && isText(value, checker)) return [];
    if (['&&', '&&=', '+'].includes(operator)) return inner(value.left, value.right);
    // Any other operator gives a new number, string or boolean.
    return [',', '='].includes(operator) ? inner(value.right) : [];
  }
  const variable = ts.isIdentifier(value) && nameSymbol(value, checker)?.valueDeclaration;
  // The initializer of a parameter or in a pattern is a default.
  const holds =
    variable && (ts.isVariableDeclaration(variable) || ts.isParameter(variable) || ts.isBindingElement(variable));
  if (holds && variable.initializer && !(ts.isVariableDeclaration(variable) && commentType(variable)))
    return ts.isVariableDeclaration(variable) && stops(value as ts.Identifier)
      ? [value]
      : [value, ...inner(variable.initializer)];
  // `const [n] = [q.n]`
  if (variable && ts.isBindingElement(variable) && ts.isArrayBindingPattern(variable.parent)) {
    const { initializer: list } = variable.parent.parent;
    const item = list && ts.isArrayLiteralExpression(list) && list.elements[variable.parent.elements.indexOf(variable)];
    if (item) return [value, ...inner(item)];
  }
  const array = heldArray(value, checker);
  if (array) {
    const found = inner(array);
    for (const list of found) arrays.add(list);
    return [value, ...found];
  }
  // `const o = { n: q.n }; o.n`
  const property = literalProperty(value, checker);
  return property ? [value, ...inner(property)] : [value];
}

/** The argument that a function without a body here returns, as its type says: `Object.freeze<T>(o: T): Readonly<T>`. */
function returnedArgument(call: ts.CallExpression, checker: ts.TypeChecker) {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (!declaration || ts.isJSDocSignature(declaration) || ('body' in declaration && declaration.body)) return;
  const result = declaration.type?.getText().replace(/^Readonly<(\w+)>$/, '$1');
  if (!declaration.typeParameters?.some(({ name }) => name.text === result)) return;
  return call.arguments[declaration.parameters.findIndex(({ type }) => type?.getText() === result)];
}

/** The array of which an expression reads an element: `xs[i]`, or `n` after `const [n] = xs` or in `for (const n of xs)`. */
export function heldArray(value: ts.Expression, checker: ts.TypeChecker) {
  const access = ts.isNonNullExpression(value) ? value.expression : value;
  if (ts.isElementAccessExpression(access)) {
    const { expression: list, argumentExpression: index } = access;
    if (ts.isNumericLiteral(index) && items(list, checker)) return;
    return typeAt(list, checker).getNumberIndexType() ? list : undefined;
  }
  const d = ts.isIdentifier(access) && nameSymbol(access, checker)?.valueDeclaration;
  if (!d || !(ts.isVariableDeclaration(d) || ts.isBindingElement(d)) || d.initializer) return;
  if (ts.isBindingElement(d) && !ts.isArrayBindingPattern(d.parent)) return;
  const variable = ts.isBindingElement(d) ? d.parent.parent : d;
  if (!ts.isVariableDeclaration(variable)) return;
  const loop = variable.parent.parent;
  return ts.isBindingElement(d) ? variable.initializer : ts.isForOfStatement(loop) ? loop.expression : undefined;
}

// Operators that can give one of their values, or a text that contains it.
const passing = new Set(['+', '&&', '||', '??', ',', '=']);

/** A call or a getter, and whether an operator such as `??` replaces its result if that is missing. */
interface Result {
  value: ts.Expression;
  defined: boolean;
  /** Whether the code uses what a promise gives, and not the promise. */
  awaited: boolean;
}

/** The calls and getters that can give a value its result, also through a variable. */
function results(
  value: ts.Expression,
  checker: ts.TypeChecker,
  { defined, awaited } = { defined: false, awaited: false },
  seen: (readonly [ts.Node, boolean, boolean])[] = [],
): Result[] {
  if (seen.some(([v, d, a]) => v === value && d === defined && a === awaited)) return [];
  seen.push([value, defined, awaited]);
  const as = (how: Omit<Result, 'value'>, ...values: ts.Expression[]) =>
    values.flatMap((x) => results(x, checker, how, seen));
  const inner = (...values: ts.Expression[]) => as({ defined, awaited }, ...values);
  // `??` replaces an object that is missing, but nothing in it.
  const within = (...values: ts.Expression[]) => as({ defined: false, awaited: false }, ...values);
  // A cast is trusted.
  if (ts.isAssertionExpression(value) || (ts.isParenthesizedExpression(value) && commentType(value))) return [];
  if (wrapper(value)) return inner(value.expression);
  if (ts.isAwaitExpression(value)) return as({ defined, awaited: true }, value.expression);
  if (ts.isConditionalExpression(value)) return inner(value.whenTrue, value.whenFalse);
  if (ts.isArrayLiteralExpression(value)) return within(...value.elements);
  if (ts.isObjectLiteralExpression(value)) return within(...contents(value));
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.getText();
    if (!passing.has(operator) || (operator === '+' && isText(value, checker))) return [];
    if (operator === ',') return inner(value.right);
    // In `await (p() ?? 2)`, a promise is there, so `??` does not replace what it gives.
    const left =
      ['??', '||'].includes(operator) && !awaited ? as({ defined: true, awaited }, value.left) : inner(value.left);
    return [...left, ...inner(value.right)];
  }
  const variable = ts.isIdentifier(value) && readSymbol(value, checker)?.valueDeclaration;
  if (variable && ts.isVariableDeclaration(variable) && !ts.isForOfStatement(variable.parent.parent))
    return [
      { value, defined, awaited },
      ...(variable.initializer && !tested(value, checker) ? inner(variable.initializer) : []),
    ];
  const property = literalProperty(value, checker);
  if (property) return [{ value, defined, awaited }, ...inner(property)];
  const field = fieldRead(value, checker)?.symbol?.valueDeclaration;
  if (field && ts.isPropertyDeclaration(field) && field.initializer)
    return [{ value, defined, awaited }, ...inner(field.initializer)];
  // A declared result type hides the initializer of a property in `make().n`.
  const object = fieldRead(value, checker)?.object;
  if (object && ts.isCallExpression(object)) return [{ value, defined, awaited }, ...within(object)];
  // `for (const s of [f()])` and `const [s] = [f()]`
  const array = heldArray(value, checker);
  if (array) return [{ value, defined, awaited }, ...within(array)];
  return [{ value, defined, awaited }];
}

/** The function that a call or a getter runs, with the declaration that says what it returns. */
function called(value: ts.Expression, checker: ts.TypeChecker) {
  const own = ts.isCallExpression(value) ? checker.getResolvedSignature(value)?.declaration : undefined;
  const name = ts.isCallExpression(value)
    ? value.expression
    : ts.isPropertyAccessExpression(value)
      ? value.name
      : undefined;
  const at = name && (ts.isPropertyAccessExpression(name) ? name.name : name);
  const found = at && checker.getSymbolAtLocation(at);
  const symbol = found && found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
  for (const node of [own, ...(symbol?.declarations ?? [])]) {
    if (!node || (!own && !ts.isGetAccessor(node))) continue;
    // TypeScript does not compare the body with the result of the overload that the call uses.
    if (ts.isFunctionLike(node) && 'body' in node && node.body)
      return { fn: node, declared: (own && !ts.isVariableDeclaration(own) ? own : node) as ts.SignatureDeclaration };
    // The type of the variable or the field says what such a function returns.
    const holds = own && (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.initializer;
    if (holds && (ts.isArrowFunction(holds) || ts.isFunctionExpression(holds)))
      return { fn: holds, declared: own as ts.SignatureDeclaration };
  }
}

const primitive =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike;

/**
 * Whether a type has a primitive in it that TypeScript accepts for an object of a class. It does so if the primitive has
 * every member of the class, as a number has those of `class Box {}` and of `Object`.
 */
function standsForObject(value: ts.Type, target: ts.Type, checker: ts.TypeChecker) {
  const parts = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  const isObject = ({ symbol }: ts.Type) => symbol?.name === 'Object' || !!symbol?.declarations?.some(ts.isClassLike);
  return (
    parts(target).some(isObject) &&
    parts(value).some(
      (part) =>
        part.flags & primitive &&
        parts(target).every((type) => isObject(type) || !checker.isTypeAssignableTo(part, type)),
    )
  );
}

/** The type of a value with such a primitive, among an expression and the values that can give it its result. */
function plainValue(
  value: ts.Expression,
  target: ts.Type,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): ts.Type | undefined {
  if (seen.has(value)) return;
  seen.add(value);
  const type = typeAt(value, checker);
  if (standsForObject(type, target, checker)) return type;
  const among = (...values: ts.Expression[]) => {
    for (const inner of values) {
      const found = plainValue(inner, target, checker, seen);
      if (found) return found;
    }
  };
  // A cast is trusted.
  if (ts.isParenthesizedExpression(value) && !commentType(value)) return among(value.expression);
  // The type of `test ? NaN : new Box()` is only Box.
  if (ts.isConditionalExpression(value)) return among(value.whenTrue, value.whenFalse);
  if (ts.isBinaryExpression(value) && passing.has(value.operatorToken.getText()))
    return value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? among(value.left, value.right)
      : among(value.right);
  const variable = ts.isIdentifier(value) && nameSymbol(value, checker)?.valueDeclaration;
  if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer) return;
  // A check can exclude some of the values that the variable gets, and the type any is trusted.
  if (!(type.flags & ts.TypeFlags.Any) && typeAt(variable, checker) === type) return among(variable.initializer);
}

/** The field that an expression reads, also as `o['x']` and through a pattern such as `{ x }`. */
function fieldRead(read: ts.Expression, checker: ts.TypeChecker) {
  if (ts.isPropertyAccessExpression(read))
    return { symbol: checker.getSymbolAtLocation(read.name), object: read.expression };
  const property = (type: ts.Type, key: string | undefined) =>
    key === undefined ? undefined : checker.getPropertyOfType(type, key);
  if (ts.isElementAccessExpression(read) && ts.isStringLiteralLike(read.argumentExpression))
    return {
      symbol: property(typeAt(read.expression, checker), read.argumentExpression.text),
      object: read.expression,
    };
  const at = ts.isIdentifier(read) ? nameSymbol(read, checker)?.valueDeclaration : undefined;
  if (!at || !ts.isBindingElement(at) || at.initializer || at.dotDotDotToken || !ts.isObjectBindingPattern(at.parent))
    return;
  const { parent: holder } = at.parent;
  const root = ts.findAncestor(at, (n) => ts.isVariableDeclaration(n) || ts.isParameter(n));
  return {
    symbol: property(typeAt(at.parent, checker), memberKey((at.propertyName ?? read) as ts.PropertyName)),
    object: ts.isVariableDeclaration(holder) ? holder.initializer : root && ts.isParameter(root) ? root : undefined,
  };
}

/** Each place that an assignment such as `({ n: this.n } = q)` stores to, with the property or the value that it gets. */
function stored(
  target: ts.Expression,
  type: ts.Type,
  value: ts.Expression | undefined,
  checker: ts.TypeChecker,
  symbol?: ts.Symbol,
): { target: ts.Expression; value: ts.Expression | undefined; symbol: ts.Symbol | undefined }[] {
  if (wrapper(target)) return stored(target.expression, type, value, checker, symbol);
  const literal = value && wrapper(value) ? value.expression : value;
  if (ts.isArrayLiteralExpression(target)) {
    const items = literal && ts.isArrayLiteralExpression(literal) ? literal.elements : undefined;
    return target.elements.flatMap((to, i) => {
      const item = items?.[i];
      const given = item ? typeAt(item, checker) : type.getNumberIndexType();
      return given ? stored(to, given, item, checker) : [];
    });
  }
  if (ts.isObjectLiteralExpression(target))
    return target.properties.flatMap((p) => {
      // A default replaces undefined.
      const to = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
      const key = p.name && memberKey(p.name);
      const property = key === undefined ? undefined : checker.getPropertyOfType(type, key);
      if (!to || !property || (ts.isShorthandPropertyAssignment(p) && p.objectAssignmentInitializer)) return [];
      const d = property.valueDeclaration;
      const inner = d && literal && d.parent === literal && ts.isPropertyAssignment(d) ? d.initializer : undefined;
      return stored(to, checker.getTypeOfSymbol(property), inner, checker, property);
    });
  return ts.isBinaryExpression(target) ? [] : [{ target, value, symbol }];
}

/** Why a field that gives a value can be undefined, as with `size!: number` that nothing sets. TypeScript reports nothing. */
export function unsetField(
  { symbol, object }: { symbol: ts.Symbol | undefined; object: ts.Node | undefined },
  /** Where the code reads it. */
  read: ts.Node,
  { checker, unset, self, passed }: Context,
): string | undefined {
  const field = symbol?.valueDeclaration;
  // A class can contain other objects with fields.
  if (!field || ts.isPropertySignature(field) || ts.isObjectLiteralElementLike(field)) return;
  const cls = ts.findAncestor(field, ts.isClassDeclaration);
  if (!cls?.name) return;
  if (checker.isTypeAssignableTo(checker.getUndefinedType(), checker.getTypeOfSymbol(symbol!))) return;
  // `earlyReads` follows the order in which `new` sets the fields of its object, which no parameter or copy holds.
  const holder = object && ts.isIdentifier(object) ? checker.getSymbolAtLocation(object)?.valueDeclaration : object;
  const other =
    holder &&
    (ts.isParameter(holder) ||
      (ts.isVariableDeclaration(holder) && holder.initializer && ts.isObjectLiteralExpression(holder.initializer)));
  const making = ts.findAncestor(read, (n) => ts.isConstructorDeclaration(n) || ts.isPropertyDeclaration(n))?.parent;
  const own = making && ts.isClassLike(making) && (making === cls || mayDerive(making, cls, checker));
  if (own && !other) {
    // Code that the constructor does not follow can run a function there at any time.
    const direct = ts.findAncestor(read, ts.isFunctionLike)?.parent === making;
    return direct ? undefined : unset(cls.getSourceFile().fileName, cls.name.text, symbol!.name, 'making');
  }
  const code =
    object?.kind === ts.SyntaxKind.ThisKeyword &&
    ts.findAncestor(read, (n) => ts.isFunctionLike(n) && !ts.isArrowFunction(n));
  if (code && 'body' in code && setsField(code.body as ts.Block | undefined, symbol!.name, read)) return;
  const problem = unset(cls.getSourceFile().fileName, cls.name.text, symbol!.name, 'copy');
  if (!problem || !self || code !== self.method || !self.receiver.name || !ts.isSourceFile(self.receiver.parent))
    return problem;
  // A structurally compatible base or sibling can reach the same call.
  // Use the receiver only if those objects cannot stand in for it.
  const type = checker.getTypeAtLocation(self.receiver);
  if (
    checker.isTypeAssignableTo(checker.getTypeAtLocation(cls), type) ||
    passed.derived.some(
      (sibling) =>
        sibling !== self.receiver &&
        mayDerive(sibling, cls, checker) &&
        !mayDerive(sibling, self.receiver, checker) &&
        checker.isTypeAssignableTo(checker.getTypeAtLocation(sibling), type),
    )
  )
    return problem;
  return unset(self.receiver.parent.fileName, self.receiver.name.text, symbol!.name, 'copy');
}

// Elements of a fixed argument list, including a tuple written as `[x] as const`.
function items(value: ts.Expression, checker: ts.TypeChecker) {
  const node = unwrap(value);
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  const variable = ts.isIdentifier(node) && nameSymbol(node, checker)?.valueDeclaration;
  const list = variable && ts.isVariableDeclaration(variable) && variable.initializer && unwrap(variable.initializer);
  return list && ts.isArrayLiteralExpression(list) ? list.elements : undefined;
}

/** The part of a test that shows that an array has an element where the test gave `outcome`. */
function showsElement(given: ts.Expression, outcome: boolean, list: string): ts.Expression | undefined {
  const test = unwrap(given);
  const isLength = (node: ts.Expression) =>
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    node.name.text === 'length' &&
    node.expression.getText() === list;
  if (isLength(test)) return outcome ? test : undefined;
  if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken)
    return showsElement(test.operand, !outcome, list);
  if (!ts.isBinaryExpression(test)) return;
  const { left, right } = test;
  const operator = test.operatorToken.getText();
  if (operator === (outcome ? '&&' : '||'))
    return showsElement(right, outcome, list) ?? showsElement(left, outcome, list);
  if (!isLength(unwrap(left)) || !ts.isNumericLiteral(right)) return;
  const [length, bound] = [operator, Number(right.text)];
  const shows = outcome
    ? length === '>' ||
      (length === '>=' && bound > 0) ||
      (/^===?$/.test(length) && bound > 0) ||
      (/^!==?$/.test(length) && !bound)
    : (length === '<' && bound > 0) || length === '<=' || (/^===?$/.test(length) && !bound);
  return shows ? test : undefined;
}

/**
 * Whether a test shows that the array of a call such as `xs.pop()` has an element, with no other code between the test and
 * the call: `while (xs.length > 0) ys.push(xs.pop()!)`.
 */
function takesElement(call: ts.CallExpression, checker: ts.TypeChecker, target: ts.Type | undefined): boolean {
  const { expression: callee } = call;
  const method = checker.getResolvedSignature(call)?.declaration;
  if (!method || !builtIn(method) || !ts.isPropertyAccessExpression(callee) || call.questionDotToken) return false;
  if (!['pop', 'shift'].includes(callee.name.text) || callee.questionDotToken) return false;
  const list = typeAt(callee.expression, checker);
  // The element itself can be undefined, as in an array of `number | undefined`.
  const item = checker.isArrayType(list) ? list.getNumberIndexType() : undefined;
  if (!item || !target || !checker.isTypeAssignableTo(item, target)) return false;
  let root: ts.Expression = callee.expression;
  for (; ts.isPropertyAccessExpression(root); root = root.expression)
    if ((checker.getSymbolAtLocation(root.name)?.flags ?? ts.SymbolFlags.Accessor) & ts.SymbolFlags.Accessor)
      return false;
  if (!ts.isIdentifier(root) && !isThis(root)) return false;
  return passedTests(call).some(([given, outcome]) => {
    const test = showsElement(given, outcome, callee.expression.getText());
    if (!test) return false;
    // The next round of a loop between the two takes another element.
    const around = ts.findAncestor(given.parent, (n) => n.pos <= call.pos && call.end <= n.end)!;
    for (let at: ts.Node = call.parent; at !== around; at = at.parent)
      if (ts.isIterationStatement(at, false)) return false;
    const runs = (node: ts.Node): boolean => {
      if (node.end <= test.end || node.pos >= call.pos) return false;
      if (ts.isVariableDeclaration(node) && node.name.getText() === root.getText()) return true;
      const ends = node.pos >= test.end && node.end <= call.pos;
      const acts =
        ts.isCallOrNewExpression(node) ||
        ts.isTaggedTemplateExpression(node) ||
        ts.isAwaitExpression(node) ||
        ts.isYieldExpression(node) ||
        ts.isDeleteExpression(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isPostfixUnaryExpression(node) ||
        (ts.isPrefixUnaryExpression(node) && assigned(node.operand)) ||
        (ts.isPropertyAccessExpression(node) &&
          !!((checker.getSymbolAtLocation(node.name)?.flags ?? 0) & ts.SymbolFlags.Accessor)) ||
        modifies(node) ||
        runsHidden(node, checker);
      return (ends && acts) || !!ts.forEachChild(node, runs);
    };
    return !runs(around);
  });
}

/**
 * Whether a constant surely has a value because a test shows that another variable has none. After
 * `let own = old ? undefined : []`, a missing `own` shows that `old` is there, if the code only gives `own` new objects.
 */
function hasAlternative(read: ts.Identifier, checker: ts.TypeChecker): boolean {
  const old = bindingOf(read);
  if (!old || !ts.isVariableDeclaration(old.parent) || !isConstant(old.parent)) return false;
  // The type does not count, because an assertion or a cast can hide a missing value.
  const isObject = (node: ts.Expression) => {
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isNewExpression(node))
      return true;
    if (!ts.isCallExpression(node) || ts.isOptionalChain(node)) return false;
    const method = checker.getResolvedSignature(node)?.declaration;
    return !!method?.type && builtIn(method) && ts.isMethodSignature(method) && ts.isArrayTypeNode(method.type);
  };
  return passedTests(read).some(([test, outcome]) => {
    let [node, isSet] = [unwrap(test), outcome];
    for (; ts.isPrefixUnaryExpression(node); node = unwrap(node.operand)) {
      if (node.operator !== ts.SyntaxKind.ExclamationToken) return false;
      isSet = !isSet;
    }
    const own = ts.isIdentifier(node) && !isSet ? bindingOf(node) : undefined;
    const d = own?.parent;
    // A `var` has no value before its declaration runs.
    if (!own || !d || !ts.isVariableDeclaration(d) || !(d.parent.flags & ts.NodeFlags.Let) || !d.initializer)
      return false;
    const first = unwrap(d.initializer);
    if (!ts.isConditionalExpression(first)) return false;
    const [condition, nothing] = [unwrap(first.condition), unwrap(first.whenTrue)];
    return (
      ts.isIdentifier(condition) &&
      bindingOf(condition) === old &&
      (nothing.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(nothing) && nothing.text === 'undefined' && isGlobal(nothing))) &&
      isObject(first.whenFalse) &&
      namesOf(own.getSourceFile())
        .get(own.text)!
        .filter((use) => bindingOf(use) === own && assigned(use))
        .every(
          ({ parent }) =>
            ts.isBinaryExpression(parent) &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            isObject(parent.right),
        )
    );
  });
}

/** Whether a non-null assertion hides a missing value on its way to a field. */
function assertedMissing(
  read: ts.NonNullExpression,
  value: ts.Expression,
  checker: ts.TypeChecker,
  target?: ts.Type,
): string | undefined {
  let source = read.expression;
  while (ts.isParenthesizedExpression(source) || ts.isNonNullExpression(source)) source = source.expression;
  // Early-read checks already cover the initial placeholder before a constructor replaces it.
  const field = value.parent;
  if (
    ts.isIdentifier(source) &&
    source.text === 'undefined' &&
    ts.isPropertyDeclaration(field) &&
    field.initializer === value &&
    !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Static) &&
    ts.isIdentifier(field.name) &&
    setsField(constructorOf(field.parent)?.body, field.name.text)
  )
    return;
  // Trust indexed elements and the standard Map.get. Other methods named get still need a check.
  if (ts.isElementAccessExpression(source) && !ts.isStringLiteralLike(source.argumentExpression)) return;
  if (ts.isCallExpression(source)) {
    const declaration = checker.getResolvedSignature(source)?.declaration;
    if (
      declaration &&
      ts.isMethodSignature(declaration) &&
      memberKey(declaration.name) === 'get' &&
      ts.isInterfaceDeclaration(declaration.parent) &&
      ['Map', 'ReadonlyMap', 'WeakMap'].includes(declaration.parent.name.text) &&
      builtIn(declaration)
    )
      return;
  } else if (
    !ts.isIdentifier(source) &&
    !ts.isPropertyAccessExpression(source) &&
    !ts.isElementAccessExpression(source)
  )
    return;
  const to = target ?? checker.getContextualType(value);
  if (ts.isIdentifier(source) && hasAlternative(source, checker)) return;
  if (ts.isCallExpression(source) && takesElement(source, checker, checker.getContextualType(read) ?? to)) return;
  // TypeScript has already narrowed the operand if a test before the assertion ruled out null or undefined.
  const type = typeAt(source, checker);
  const parts = type.isUnion() ? type.types : [type];
  for (const part of parts) {
    if (!(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) || (to && checker.isTypeAssignableTo(part, to)))
      continue;
    // Follow the value without the left side of a default, or the initializer of a checked local.
    const stops = (name: ts.Identifier) =>
      part.flags & ts.TypeFlags.Undefined ? !!checksOf(name)?.(undefined) : tested(name, checker);
    if (sources(value, checker, undefined, false, undefined, stops).includes(read))
      return `The assertion ${read.getText()} hides a possible ${checker.typeToString(part)}. Check the value or give a default`;
  }
}

/** Why a value can be undefined because it comes from a field without a value. */
function unsetSource(
  value: ts.Expression,
  context: Context,
  /** The type of the place that gets the value. */
  target?: ts.Type,
  seen = new Set<ts.Node>(),
  mayBeUnset = false,
): string | undefined {
  const { checker, passed } = context;
  // For `{ ...copy, size: 1 }`, the members of the whole object count, and not those of the copy.
  const isPart = ts.isSpreadAssignment(value.parent);
  const lost = context.wrong || isPart ? undefined : lostMember(value, [], checker, target);
  if (lost) return lost;
  const arrays = new Set<ts.Expression>();
  for (const read of sources(value, checker, seen, !!context.wrong, arrays)) {
    // A missing object stops the whole chain. A default replaces that result, but cannot repair a wrong member.
    if (context.wrong && ts.isOptionalChain(read)) {
      const to = target ?? checker.getContextualType(value);
      if (
        (!to || !checker.isTypeAssignableTo(checker.getUndefinedType(), to)) &&
        sources(value, checker).includes(read)
      )
        for (let access: ts.Expression = read; ts.isOptionalChain(access); access = access.expression) {
          if (ts.isNonNullExpression(access) || !access.questionDotToken) continue;
          const missing = wrongRead(access.expression, [optional], context.wrong, checker);
          if (missing) return `${access.getText()} can give undefined. ${missing}`;
        }
    }
    if (ts.isObjectLiteralExpression(read) || ts.isArrayLiteralExpression(read))
      for (const item of ts.isObjectLiteralExpression(read) ? contents(read) : read.elements) {
        const inside = ts.isSpreadElement(item) ? item.expression : item;
        const member = checker.getContextualType(inside);
        // An optional slot can be absent. Its own required children cannot.
        // Check a shared initializer again when another slot requires a value.
        const key = ts.isPropertyAssignment(inside.parent) && memberKey(inside.parent.name);
        const to = target && checker.getNonNullableType(target);
        const slot = key && to && !to.isUnion() && to.getProperty(key);
        const mayOmit =
          !!slot &&
          !!member &&
          !(member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) &&
          allowsUnset(member, context) &&
          allowsUnset(checker.getTypeOfSymbol(slot), context);
        const nested = unsetSource(inside, context, member, mayOmit ? new Set(seen) : seen, mayOmit);
        if (nested) return nested;
      }
    if (context.wrong && ts.isNonNullExpression(read)) {
      const message = assertedMissing(read, value, checker, target);
      if (message) return message;
    }
    const access = ts.isNonNullExpression(read) ? read.expression : read;
    if (ts.isElementAccessExpression(access) && ts.isNumericLiteral(access.argumentExpression)) {
      const index = Number(access.argumentExpression.text);
      const item = items(access.expression, checker)?.[index];
      const rest = ts.isIdentifier(access.expression) && nameSymbol(access.expression, checker);
      const message = item
        ? unsetSource(item, context, undefined, seen)
        : rest && passed.members.get(rest)?.get(String(index));
      if (message) return message;
    }
    const name = ts.isIdentifier(read) && nameSymbol(read, checker);
    const field = fieldRead(read, checker);
    if (field?.object && field.symbol) {
      const object = ts.isIdentifier(field.object) ? nameSymbol(field.object, checker) : field.object;
      const member = object && passed.members.get(object)?.get(field.symbol.name);
      if (member) return member;
    }
    const found =
      (name && passed.values.get(name)) ||
      (field &&
        (context.wrong
          ? wrongRead(read, arrays.has(read) ? [element] : [], context.wrong, checker)
          : !mayBeUnset && unsetField(field, read, context)));
    if (found) return found;
  }
}

/** Why a read can give a value of another type: `this.options.size` does if the code stores an object without `size`. */
function wrongRead(
  value: ts.Expression,
  path: ReadPath,
  wrong: WrongField,
  checker: ts.TypeChecker,
  open: readonly ts.Expression[] = [],
): string | undefined {
  // A parameter default can read another parameter whose default reads the first.
  if (open.includes(value)) return;
  const arrays = new Set<ts.Expression>();
  for (const read of sources(value, checker, new Set(), path[0] !== optional, arrays)) {
    const { symbol, object } = fieldRead(read, checker) ?? {};
    if (symbol?.declarations?.some((d) => platformFile(d.getSourceFile()))) continue;
    const from = arrays.has(read) ? [element, ...path] : path;
    const found =
      symbol &&
      (wrong(symbol, from, object) ??
        (object &&
          ts.isExpression(object) &&
          wrongRead(object, [symbol.name, ...from], wrong, checker, [...open, value])));
    if (found) return found;
  }
}

/** Which parts of a stored literal can pass a hidden null or undefined on to a later optional read. */
export function missingCopies(value: ts.Expression, wrong: WrongField, checker: ts.TypeChecker): ReadPath[] {
  const paths: ReadPath[] = [];
  const visit = (part: ts.Expression, path: string[]) => {
    if (wrongRead(part, [optional], wrong, checker)) paths.push([...path, optional]);
    if (ts.isObjectLiteralExpression(part)) {
      for (const property of part.properties) {
        const key = property.name && memberKey(property.name);
        if (key === undefined) continue;
        if (ts.isPropertyAssignment(property)) visit(property.initializer, [...path, key]);
        if (ts.isShorthandPropertyAssignment(property)) visit(property.name, [...path, key]);
      }
    }
  };
  visit(value, []);
  return paths;
}

/** Why a value can be a copy of one in a field that some code gives a value of another type. */
export function wrongCopy(value: ts.Expression, context: Context): string | undefined {
  const message = unsetSource(value, context);
  if (message) return message;
  const from = results(value, context.checker).find((result) => wrongResult(result, context));
  return from && `${from.value.getText()} can return the value of a field that holds one`;
}

/** Copies in a new array element, by member. A copied field can have the wrong type while its siblings still fit. */
export function appendedCopies(type: ts.Type, value: ts.Expression, context: Context) {
  const { checker, passed } = context;
  const item = checker.isArrayType(type) && type.getNumberIndexType();
  if (!item || !item.isClassOrInterface() || !(item.symbol.flags & ts.SymbolFlags.Interface)) return;
  const symbol = ts.isIdentifier(value) && checker.getSymbolAtLocation(value);
  const d = symbol && symbol.valueDeclaration;
  const values =
    d &&
    ts.isParameter(d) &&
    ts.isMethodDeclaration(d.parent) &&
    ts.isIdentifier(d.name) &&
    !d.initializer &&
    !d.dotDotDotToken &&
    !reassigned(d.name) &&
    checker.getTypeOfSymbol(symbol) === item
      ? passed.argumentsWithProblems.get(symbol)
      : [value];
  if (!values) return;
  const fields = new Map<string, string>();
  for (const literal of values) {
    if (!ts.isObjectLiteralExpression(literal) || checker.getContextualType(literal) !== item) return;
    let found = false;
    for (const field of literal.properties) {
      if (!ts.isPropertyAssignment(field) && !ts.isShorthandPropertyAssignment(field)) return;
      const key = memberKey(field.name);
      if (!key || !item.getProperty(key)) return;
      const problem = wrongCopy(ts.isPropertyAssignment(field) ? field.initializer : field.name, context);
      if (problem) {
        fields.set(key, problem);
        found = true;
      }
    }
    if (!found) return;
  }
  return fields.size ? fields : undefined;
}

const isRest = ({ valueDeclaration: d }: ts.Symbol) => !!d && ts.isParameter(d) && !!d.dotDotDotToken;

/** The variables and the parameters that the code of the files gives a field without a value, as in `this.set(q.n)`. */
export function unsetNames(
  files: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  unset: UnsetField,
  wrong?: WrongField,
) {
  const passed = new Map<ts.Symbol, string>();
  // Keep every offending argument. A second call can pass a bad object as a whole.
  const argumentsWithProblems = new Map<ts.Symbol, Set<ts.Expression>>();
  const members = new Map<ts.Symbol | ts.Node, Map<string, string>>();
  const callbacks = new Map<ts.Symbol, Set<ts.FunctionLikeDeclaration>>();
  const overrides = new Map<string, ts.MethodDeclaration[]>();
  const derived = files.flatMap(derivedClasses);
  for (const cls of derived)
    for (const method of cls.members) {
      if (!ts.isMethodDeclaration(method) || !method.body) continue;
      const name = memberKey(method.name);
      if (name) overrides.set(name, [...(overrides.get(name) ?? []), method]);
    }
  /** The declarations of what the code gives a value of the type `void`, which can be anything. */
  const voids = new Set<ts.Node>();
  const known = { values: passed, members, callbacks, overrides, voids, derived, argumentsWithProblems };
  const context: Context = { checker, unset, passed: known, wrong };
  let memberCount = 0;
  const remember = (object: ts.Symbol | ts.Node, key: string, message: string) => {
    const fields = members.get(object) ?? new Map<string, string>();
    if (fields.has(key)) return;
    members.set(object, fields.set(key, message));
    memberCount++;
  };
  let before: number;
  /** The name of a parameter. One in the JSDoc type `function(number): void` has none. */
  const nameOf = (d: ts.Declaration | undefined) =>
    d && ts.isParameter(d) ? (d.name as ts.BindingName | undefined) : undefined;
  /** The parameter in the code. A call of a generic function has one of its own, with the types of the call. */
  const written = (parameter: ts.Symbol | undefined) => {
    const name = nameOf(parameter?.valueDeclaration);
    return (name && ts.isIdentifier(name) && checker.getSymbolAtLocation(name)) || parameter;
  };
  const add = (symbol: ts.Symbol | undefined, message: string | undefined) => {
    if (!symbol || !message || passed.has(symbol)) return;
    // TypeScript checks a store of a variable that can be undefined. It finds the type of `let n;` from its stores.
    const d = symbol.valueDeclaration;
    const open = d && ts.isVariableDeclaration(d) && !d.type && !d.initializer;
    if (open || !allowsUnset(checker.getTypeOfSymbol(symbol), context)) passed.set(symbol, message);
  };
  // Preserve the postorder of stores and calls on every pass. Only the syntax
  // is stable. Each pass can find new messages for previously visited inputs.
  const sites: ts.Node[] = [];
  const collect = (node: ts.Node): void => {
    ts.forEachChild(node, collect);
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isForOfStatement(node) ||
      (ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText()))
    )
      sites.push(node);
  };
  files.forEach(collect);
  const visit = (node: ts.Node): void => {
    for (const { target, message } of unsetStores(node, context))
      if (ts.isIdentifier(target)) add(nameSymbol(target, checker), message);
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const call = node.expression;
    if (ts.isPropertyAccessExpression(call) && call.name.text === 'forEach') {
      const fn = node.arguments?.[0];
      const first = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters[0];
      if (first && !first.initializer && ts.isIdentifier(first.name))
        for (const item of items(call.expression, checker) ?? [call.expression])
          add(checker.getSymbolAtLocation(first.name), unsetSource(item, context));
    }
    const args = node.arguments?.flatMap((arg) =>
      ts.isSpreadElement(arg) ? (items(arg.expression, checker) ?? [arg]) : [arg],
    );
    for (const [i, arg] of (args ?? []).entries()) {
      const at = ts.isIdentifier(arg) ? nameSymbol(arg, checker)?.valueDeclaration : arg;
      const fn = at && ts.isVariableDeclaration(at) ? at.initializer : at;
      if (fn && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const param = checker.getResolvedSignature(node)?.parameters[i];
        if (param) callbacks.set(param, (callbacks.get(param) ?? new Set()).add(fn));
      }
      const own = checker.getResolvedSignature(node)?.parameters[i];
      const target = own && !isRest(own) ? checker.getTypeOfSymbol(own) : undefined;
      const message = unsetSource(arg, context, target);
      const taker = context.wrong ? undefined : written(own);
      const pattern = nameOf(taker?.valueDeclaration);
      const holder = pattern && !ts.isIdentifier(pattern) ? pattern.parent : taker;
      for (const { name, message: lost } of holder ? losses(arg, [], checker) : [])
        if (name !== undefined) remember(holder!, name, lost);
      // Passing a class instance to a structural parameter can hide a field declared with !.
      if (
        !message &&
        (ts.isIdentifier(arg) || ts.isObjectLiteralExpression(arg)) &&
        typescriptFile.test(arg.getSourceFile().fileName)
      ) {
        const type = typeAt(arg, checker);
        const cls = type.symbol?.valueDeclaration;
        // A diagnostic on put(box, { n: 'a' }) can be outside the code that stores o.n.
        if (cls && ts.isObjectLiteralExpression(cls)) {
          const parameter = checker.getResolvedSignature(node)?.parameters[i];
          const declaration = parameter?.valueDeclaration;
          if (parameter && declaration && ts.isParameter(declaration) && !declaration.dotDotDotToken) {
            const expected = checker.getTypeOfSymbol(parameter);
            if (!checker.isTypeAssignableTo(type, expected)) {
              for (const property of expected.getProperties()) {
                const source = type.getProperty(property.name);
                if (!source) continue;
                const actual = checker.getTypeOfSymbol(source);
                const wanted = checker.getTypeOfSymbol(property);
                if (!checker.isTypeAssignableTo(actual, wanted))
                  remember(
                    parameter,
                    property.name,
                    `Argument field ${property.name} has type ${checker.typeToString(actual)}, expected ${checker.typeToString(wanted)}`,
                  );
              }
            }
          }
        }
        if (cls && ts.isClassDeclaration(cls))
          for (const member of cls.members) {
            if (!ts.isPropertyDeclaration(member) || !member.exclamationToken || !ts.isIdentifier(member.name))
              continue;
            const symbol = type.getProperty(member.name.text);
            const problem = unsetField({ symbol, object: arg }, arg, context);
            const param = problem && checker.getResolvedSignature(node)?.parameters[i];
            if (problem && param) remember(param, member.name.text, problem);
          }
      }
      if (!message) continue;
      const params = checker.getResolvedSignature(node)?.parameters;
      const taken = params?.[i] ?? params?.at(-1);
      // A generic class such as a pool gets objects of many classes, so a field without a value is not followed into it.
      const parameter = !context.wrong && lostMember(arg, [], checker, target) ? written(taken) : taken;
      const d = parameter?.valueDeclaration;
      // A default replaces undefined.
      if (!parameter || !d || !ts.isParameter(d) || d.initializer) continue;
      if (!d.dotDotDotToken) {
        if (!params?.[i]) continue;
        add(parameter, message);
        if (wrong) argumentsWithProblems.set(parameter, (argumentsWithProblems.get(parameter) ?? new Set()).add(arg));
        // Only this instance gets the argument, as in new Y(q.n).y.
        if (ts.isNewExpression(node) && ts.isConstructorDeclaration(d.parent))
          for (const statement of d.parent.body?.statements ?? []) {
            const store = ts.isExpressionStatement(statement) && statement.expression;
            if (!store || !ts.isBinaryExpression(store) || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
              continue;
            const target = store.left;
            if (
              ts.isPropertyAccessExpression(target) &&
              target.expression.kind === ts.SyntaxKind.ThisKeyword &&
              ts.isIdentifier(store.right) &&
              checker.getSymbolAtLocation(store.right) === parameter
            )
              remember(node, target.name.text, message);
          }
        continue;
      }
      remember(parameter, String(i - params!.length + 1), message);
    }
  };
  // A function can pass its parameter to another one.
  do {
    before = passed.size + memberCount;
    sites.forEach(visit);
  } while (passed.size + memberCount > before);
  if (!wrong && files.some((file) => usesVoid(file, checker))) {
    const give = (to: ts.Symbol | undefined, value: ts.Expression) => {
      const d = to?.declarations?.find(ts.isSetAccessor)?.parameters[0] ?? to?.valueDeclaration;
      // All code shares the declaration of a library, such as that of the values of a `Map`.
      if (!d || voids.has(d) || d.getSourceFile().isDeclarationFile || takesAnything(checker.getTypeOfSymbol(to!)))
        return;
      if (voidSource(value, context)) voids.add(d);
    };
    // `xs` in `xs[0] = f()`
    const place = (node: ts.Expression): ts.Symbol | undefined => {
      const to = unwrap(node);
      return ts.isElementAccessExpression(to) ? place(to.expression) : readSymbol(to, checker);
    };
    const follow = (node: ts.Node): void => {
      ts.forEachChild(node, follow);
      if (ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText())) give(place(node.left), node.right);
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
      const write = ts.isCallExpression(node) && containerWrite(node);
      if (write) for (const value of write.values) give(place(write.receiver), value);
      const parameters = checker.getResolvedSignature(node)?.parameters;
      for (const [i, arg] of (node.arguments ?? []).entries())
        give(parameters?.[i] ?? parameters?.at(-1), ts.isSpreadElement(arg) ? arg.expression : arg);
    };
    do {
      before = voids.size;
      files.forEach(follow);
    } while (voids.size > before);
  }
  return known;
}

/** Why a value can be anything: the result of a function with the type `void` can be. */
function voidSource(value: ts.Expression, context: Context) {
  const from = results(value, context.checker).find((result) => wrongResult(result, context) === anything);
  return from && voidMessage(from.value);
}
const voidMessage = (value: ts.Expression) =>
  `${value.getText()} can give a value of any type, because it comes from a function with the result void. TypeScript lets such a function return anything`;

/** The stores of a field without a value by an assignment or a loop, each with the reason. */
function unsetStores(node: ts.Node, context: Context) {
  const { checker } = context;
  const loop = ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer) && node;
  const assignment = ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText()) && node;
  const target = loop ? (loop.initializer as ts.Expression) : assignment ? assignment.left : undefined;
  if (!target) return [];
  const value = assignment ? assignment.right : undefined;
  const type = typeAt(value ?? (loop as ts.ForOfStatement).expression, checker);
  const given = value ? type : type.getNumberIndexType();
  return (given ? stored(target, given, value, checker) : []).flatMap((place) => {
    const message = place.value
      ? (unsetSource(place.value, context, typeAt(place.target, checker)) ??
        (place.target.parent === node || context.wrong ? undefined : voidSource(place.value, context)))
      : unsetField({ symbol: place.symbol, object: value }, place.target, context);
    return message ? [{ target: place.target, message }] : [];
  });
}

/** A direct identity call returns its own literal, even if another call passes a partial object. */
function returnsLiteralArgument(value: ts.Expression, fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  if (
    !ts.isCallExpression(value) ||
    !ts.isIdentifier(value.expression) ||
    !ts.isFunctionDeclaration(fn) ||
    !fn.typeParameters?.length ||
    !fn.body ||
    fn.body.statements.length !== 1 ||
    fn.parameters.length !== 1 ||
    checker.getSymbolAtLocation(value.expression)?.valueDeclaration !== fn
  )
    return false;
  const [param] = fn.parameters;
  const [line] = fn.body.statements;
  const [arg] = value.arguments;
  return (
    !!param &&
    ts.isIdentifier(param.name) &&
    !param.initializer &&
    !param.dotDotDotToken &&
    !!line &&
    ts.isReturnStatement(line) &&
    !!line.expression &&
    ts.isIdentifier(line.expression) &&
    checker.getSymbolAtLocation(line.expression)?.valueDeclaration === param &&
    !!arg &&
    (ts.isNumericLiteral(arg) ||
      ts.isStringLiteralLike(arg) ||
      ts.isBigIntLiteral(arg) ||
      arg.kind === ts.SyntaxKind.TrueKeyword ||
      arg.kind === ts.SyntaxKind.FalseKeyword)
  );
}

/** A nonempty string literal takes an immediate `if (key) return ...` before the method can change its argument. */
function guardedReturn(value: ts.Expression, fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  if (
    !ts.isMethodDeclaration(fn) ||
    !ts.isClassLike(fn.parent) ||
    !ts.isCallExpression(value) ||
    !ts.isPropertyAccessExpression(value.expression) ||
    fn.parameters.length !== 1
  )
    return;
  const [key] = fn.parameters;
  const arg = value.arguments.at(0);
  const first = fn.body?.statements[0];
  if (
    !arg ||
    !ts.isStringLiteralLike(arg) ||
    !arg.text ||
    !ts.isIdentifier(key.name) ||
    key.initializer ||
    key.dotDotDotToken ||
    !first ||
    !ts.isIfStatement(first) ||
    !ts.isIdentifier(first.expression)
  )
    return;
  const symbol = checker.getSymbolAtLocation(first.expression);
  if (symbol?.valueDeclaration !== key || symbol.declarations?.length !== 1) return;
  const branch = first.thenStatement;
  const line = ts.isBlock(branch) ? branch.statements.at(0) : branch;
  return line && ts.isReturnStatement(line) ? line : undefined;
}

/** The type of a value that a function returns although its declared type says something else. */
function wrongResult(
  result: Result,
  context: Context,
  /** The functions on the way here, each with the overload of the call. */
  seen: (Omit<Result, 'value'> & {
    fn: ts.Node;
    declared: ts.Node | undefined;
    branch?: ts.ReturnStatement;
    receiver?: ts.ClassDeclaration | undefined;
  })[] = [],
  dereferenced = false,
): string | undefined {
  const { value, defined: replaced, awaited } = result;
  const { checker, passed } = context;
  const direct = called(value, checker);
  if (!context.wrong && givesVoid(value, awaited, passed.voids, checker))
    if (!direct || direct.declared !== direct.fn || !runsItself(value, direct.fn, checker)) return anything;
  if (ts.isCallExpression(value)) {
    const call = value.expression;
    if (ts.isIdentifier(call)) {
      const symbol = checker.getSymbolAtLocation(call);
      const callbacks = symbol && passed.callbacks.get(symbol);
      const declared = callbacks && checker.getResolvedSignature(value)?.declaration;
      if (declared && !ts.isJSDocSignature(declared))
        for (const fn of callbacks) {
          const problem = wrongBody({ fn, declared });
          if (problem) return problem;
        }
    }
    if (
      ts.isPropertyAccessExpression(call) &&
      !ts.isNewExpression(call.expression) &&
      direct &&
      ts.isMethodDeclaration(direct.fn) &&
      ts.isClassLike(direct.fn.parent)
    ) {
      for (const fn of passed.overrides.get(call.name.text) ?? []) {
        if (!ts.isClassLike(fn.parent) || !mayDerive(fn.parent, direct.fn.parent, checker)) continue;
        const problem = wrongBody({ fn, declared: direct.declared });
        if (problem) return problem;
      }
    }
  }
  if (!direct || context.wrong || !ts.isMethodDeclaration(direct.fn)) return direct && wrongBody(direct);
  const access = ts.isCallExpression(value) ? value.expression : value;
  const object = ts.isPropertyAccessExpression(access) && access.expression;
  const cls =
    object &&
    (object.kind === ts.SyntaxKind.ThisKeyword || object.kind === ts.SyntaxKind.SuperKeyword
      ? context.self?.receiver
      : checker.getTypeAtLocation(object).symbol?.valueDeclaration);
  return wrongBody(direct, cls && ts.isClassDeclaration(cls) ? cls : undefined);

  function wrongBody(
    {
      fn,
      declared,
    }: {
      fn: ts.FunctionLikeDeclaration;
      declared: ts.SignatureDeclaration;
    },
    cls?: ts.ClassDeclaration,
  ): string | undefined {
    if (!fn?.body || ('asteriskToken' in fn && fn.asteriskToken)) return;
    const signature = checker.getSignatureFromDeclaration(declared as ts.SignatureDeclaration);
    if (!signature) return;
    const awaits = !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async);
    // `??` replaces no promise of an async function, whatever is in it.
    const defined = replaced && (!awaits || awaited);
    const receiver =
      cls && ts.isClassDeclaration(fn.parent) && cls !== fn.parent && mayDerive(cls, fn.parent, checker)
        ? cls
        : undefined;
    // A call with an empty or unknown key must still inspect the fallback, even after a literal call.
    const branch = declared !== fn && direct?.fn === fn ? guardedReturn(value, fn, checker) : undefined;
    if (
      seen.some(
        (s) =>
          s.fn === fn &&
          s.declared === declared &&
          s.defined === defined &&
          s.awaited === awaited &&
          s.branch === branch &&
          s.receiver === receiver,
      )
    )
      return;
    seen.push({ fn, declared, defined, awaited, branch, receiver });
    const inside = { ...context, self: receiver ? { method: fn, receiver } : undefined };
    const typeOf = (type: ts.Type) => (awaits && checker.getAwaitedType(type)) || type;
    const target = typeOf(checker.getReturnTypeOfSignature(signature));
    // The type `() => void` takes any function, but the body of `function f(): void` cannot return a value.
    if (target.flags & ts.TypeFlags.Void && (context.wrong || declared !== fn)) return;
    const fits = (type: ts.Type) => checker.isTypeAssignableTo(type, target);
    const wrong = (result: ts.Expression | undefined): string | undefined => {
      if (!result && defined) return;
      const given = result ? typeOf(typeAt(result, checker)) : checker.getUndefinedType();
      // Reading the call result rules out a missing object, not missing members or a promise's fulfillment.
      const type = defined || (dereferenced && !awaits) ? checker.getNonNullableType(given) : given;
      if (!fits(type) || standsForObject(type, target, checker)) return checker.typeToString(type);
      const plain = result && plainValue(result, target, checker);
      if (plain) return checker.typeToString(plain);
      if (result && (!defined || context.wrong) && !allowsUnset(target, context))
        if (unsetSource(result, inside, target) && !(declared === fn && returnsLiteralArgument(value, fn, checker)))
          return 'undefined';
      for (const inner of result ? results(result, checker, { defined, awaited: awaits || awaited }) : []) {
        const found = wrongResult(inner, inside, seen);
        if (found) return found;
      }
    };
    const visit = (node: ts.Node): string | undefined =>
      ts.isReturnStatement(node)
        ? wrong(node.expression)
        : ts.isFunctionLike(node)
          ? undefined
          : ts.forEachChild(node, visit);
    if (!ts.isBlock(fn.body)) return wrong(fn.body);
    // TypeScript also asks for a `return` if the declared result includes undefined.
    const allows = (type: ts.Type) => !awaits && checker.isTypeAssignableTo(checker.getUndefinedType(), type);
    // It does not ask if only the function itself allows undefined, and not its overload or the type of its variable.
    const own = declared !== fn && checker.getSignatureFromDeclaration(fn as ts.SignatureDeclaration);
    const empty = (type: ts.Type) => checker.isTypeAssignableTo(checker.getUndefinedType(), typeOf(type));
    const silent =
      own &&
      fn.flags & ts.NodeFlags.HasImplicitReturn &&
      empty(checker.getReturnTypeOfSignature(own)) &&
      !empty(target);
    const ends = !defined && (silent || (!allows(target) && endsWithout(fn, checker)));
    return visit(branch ?? fn.body) ?? (ends ? 'undefined' : undefined);
  }
}

/** The type errors of a file, also those that a comment such as `@ts-ignore` hides. */
export function typeErrors(source: ts.SourceFile, checker: ts.TypeChecker) {
  const file = source as ts.SourceFile & { checkJsDirective?: object };
  const { checkJsDirective } = file;
  file.checkJsDirective = undefined;
  try {
    return (checker as ts.TypeChecker & { getDiagnostics(file: ts.SourceFile): ts.Diagnostic[] }).getDiagnostics(file);
  } finally {
    file.checkJsDirective = checkJsDirective;
  }
}

/** Whether TypeScript reports that a function with a declared result can end without a `return`. */
function endsWithout(fn: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  const type = fn.type ?? commentReturnType(fn);
  if (!type || !(fn.flags & ts.NodeFlags.HasImplicitReturn)) return false;
  return typeErrors(fn.getSourceFile(), checker).some(
    ({ code, start }) => (code === 2355 || code === 2366) && type.pos <= start! && start! <= type.end,
  );
}

const missing = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never;

/** Whether a conversion of a value to a text or a number can run a method of an object, such as `valueOf`. */
function convertsObject(value: ts.Expression, checker: ts.TypeChecker): boolean {
  const object = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(object);
    if (type.isIntersection()) return type.types.every(object);
    if (type.flags & (primitive | missing)) return false;
    if (type.flags & ts.TypeFlags.Instantiable) {
      const constraint = checker.getBaseConstraintOfType(type);
      return !constraint || constraint === type || object(constraint);
    }
    return !(type.symbol?.name === 'Date' && type.symbol.declarations?.every(builtIn));
  };
  return object(typeAt(value, checker));
}

/** Whether an iteration over a value can run an iterator that is not built in. */
function iteratesObject(value: ts.Node, checker: ts.TypeChecker): boolean {
  const known = (type: ts.Type): boolean =>
    type.isUnion()
      ? type.types.every(known)
      : !!(type.flags & ts.TypeFlags.StringLike) ||
        checker.isArrayType(type) ||
        checker.isTupleType(type) ||
        (/^(?:Readonly)?(?:Map|Set)$/.test(type.symbol?.name ?? '') && !!type.symbol.declarations?.every(builtIn));
  return !known(typeAt(value, checker));
}

/** Whether an operator or a statement without a call runs code of an object: a conversion, an iterator or `hasInstance`. */
function runsHidden(node: ts.Node, checker: ts.TypeChecker): boolean {
  const converts = (value: ts.Expression) => convertsObject(value, checker);
  if (ts.isTemplateExpression(node))
    return !ts.isTaggedTemplateExpression(node.parent) && node.templateSpans.some((span) => converts(span.expression));
  if (ts.isPrefixUnaryExpression(node))
    return node.operator !== ts.SyntaxKind.ExclamationToken && converts(node.operand);
  if (ts.isPostfixUnaryExpression(node)) return converts(node.operand);
  if (ts.isElementAccessExpression(node)) return converts(node.argumentExpression);
  if (ts.isComputedPropertyName(node)) return converts(node.expression);
  if (ts.isForOfStatement(node)) return iteratesObject(node.expression, checker);
  if (ts.isSpreadElement(node)) return iteratesObject(node.expression, checker);
  if (ts.isArrayBindingPattern(node)) {
    const { parent } = node;
    return iteratesObject((ts.isVariableDeclaration(parent) && parent.initializer) || node, checker);
  }
  if (!ts.isBinaryExpression(node)) return false;
  const { left, right } = node;
  const operator = node.operatorToken.getText();
  if (operator === '=') return ts.isArrayLiteralExpression(unwrap(left)) && iteratesObject(right, checker);
  if (operator === 'in') return converts(left);
  if (operator === 'instanceof')
    return checker
      .getTypeAtLocation(right)
      .getProperties()
      .some((p) => p.name.startsWith('__@hasInstance') && !p.declarations?.every(builtIn));
  if (/^(?:[!=]==|&&=?|\|\|=?|\?\?=?|,)$/.test(operator)) return false;
  const isMissing = (value: ts.Expression) =>
    !(typeAt(value, checker).flags & ~(ts.TypeFlags.Null | ts.TypeFlags.Undefined));
  if (/^[!=]=$/.test(operator) && (isMissing(left) || isMissing(right))) return false;
  return converts(left) || converts(right);
}

/** Whether a node runs code that is not written in it, other than a built-in function. */
function runsCode(node: ts.Node, checker: ts.TypeChecker) {
  if (runsHidden(node, checker)) return true;
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isTaggedTemplateExpression(node)) return true;
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  if (ts.isCallExpression(node) && marker(checker, node)) return false;
  const passesCode = node.arguments?.some(
    (arg) => !ts.isFunctionLike(arg) && typeAt(arg, checker).getCallSignatures().length,
  );
  const declared = checker.getResolvedSignature(node)?.declaration;
  // The types of Node.js declare this one, too. Others there, such as `emit`, can run any code.
  const clones =
    !!declared &&
    ts.isFunctionDeclaration(declared) &&
    declared.name?.text === 'structuredClone' &&
    platformFile(declared.getSourceFile());
  return passesCode || !(clones || builtIn(declared));
}

/** Whether the code in a branch always leaves the function, so that nothing in it runs before the code after the branch. */
function leavesFunction(branch: ts.Statement): boolean {
  const jumps = (node: ts.Node): boolean =>
    ts.isBreakOrContinueStatement(node) || (!ts.isFunctionLike(node) && !!ts.forEachChild(node, jumps));
  // A `catch` or a `finally` around the branch can go on after it.
  const inTry = ts.findAncestor(branch, (n) => (ts.isFunctionLike(n) ? 'quit' : ts.isTryStatement(n)));
  return alwaysLeaves(branch) && !jumps(branch) && !inTry;
}

/** The function that a call runs, if no other code can take its place. */
function fixedFunction(call: ts.Node, checker: ts.TypeChecker): ts.FunctionLikeDeclaration | undefined {
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return;
  const fn = called(call, checker)?.fn;
  const holder = fn && ts.isFunctionDeclaration(fn) ? fn : fn?.parent;
  if (!holder || !(ts.isFunctionDeclaration(holder) || (ts.isVariableDeclaration(holder) && isConstant(holder))))
    return;
  return holder.name && ts.isIdentifier(holder.name) && !reassigned(holder.name) ? fn : undefined;
}

/**
 * Whether a call can change a field with one of the names in an object that was there before it. Only functions with a
 * known body are followed, and a store under a calculated key counts, except in an object that the function has made.
 */
function mayChange(
  call: ts.Node,
  names: ReadonlySet<string>,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  const fn = fixedFunction(call, checker);
  if (!fn) return true;
  if (seen.has(fn)) return false;
  seen.add(fn);
  const isOwn = (object: ts.Expression) => {
    const node = unwrap(object);
    const made = ts.isIdentifier(node) ? bindingOf(node) : node;
    return isNewObject(node) && !!made && !!ts.findAncestor(made, (n) => n === fn);
  };
  const visit = (node: ts.Node): boolean => {
    if (isAccess(node)) {
      const key = accessKey(node)?.text;
      const stores = changed(node) || assigned(node);
      if (stores && (key === undefined || names.has(key)) && !isOwn(node.expression)) return true;
      const name = ts.isPropertyAccessExpression(node) && checker.getSymbolAtLocation(node.name);
      if (
        (name && name.flags & ts.SymbolFlags.Accessor && !name.declarations?.every(builtIn)) ||
        mayRunGetter(node, checker)
      )
        return true;
    }
    const [target] = ts.isCallExpression(node) && reflected(node) ? node.arguments : [];
    if (target && !/^(?:is|keys|values|entries|fromEntries|freeze)$/.test(reflected(node)!) && !isOwn(target))
      return true;
    if (runsCode(node, checker) && mayChange(node, names, checker, seen)) return true;
    return !!ts.forEachChild(node, visit);
  };
  return visit(fn);
}

/** The names of the fields on the way to a field, unless code can replace the object at the start or an element. */
function fieldsOnPath(read: ts.PropertyAccessExpression): Set<string> | undefined {
  const names = new Set<string>();
  let node: ts.Expression = read;
  for (; ts.isPropertyAccessExpression(node); node = unwrap(node.expression)) names.add(node.name.text);
  if (node.kind === ts.SyntaxKind.ThisKeyword) return names;
  const root = ts.isIdentifier(node) ? bindingOf(node) : undefined;
  // Another module can give the name of an import a new value.
  const isLocal = root && (ts.isParameter(root.parent) || ts.isVariableDeclaration(root.parent));
  return isLocal && !reassigned(root) ? names : undefined;
}

/** A property signature can stand for a getter, even when it is not written as one. */
function mayRunGetter(node: ts.Node, checker: ts.TypeChecker, before?: ts.Node): boolean {
  if (!isAccess(node)) return false;
  // Evaluating the destination of a simple assignment reads no getter. The setter runs after the right side.
  const { parent } = node;
  if (
    before &&
    parent.end >= before.end &&
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return false;
  const key = accessKey(node)?.text;
  if (key === undefined) return false;
  const field = checker.getPropertyOfType(checker.getTypeAtLocation(node.expression), key);
  return !!field?.declarations?.some((d) => !builtIn(d) && (ts.isGetAccessor(d) || ts.isPropertySignature(d)));
}

/** The first node after a check of `read` and before `read` that can change the value. */
function undoing(read: ts.PropertyAccessExpression | ts.Identifier, checker: ts.TypeChecker): ts.Node | undefined {
  const body = ts.findAncestor(read, ts.isFunctionLike);
  if (!body) return;
  const variable = ts.isIdentifier(read) ? bindingOf(read) : undefined;
  // TypeScript knows about writes within this function. Another function may run between the test and the store.
  if (
    ts.isIdentifier(read) &&
    (!variable ||
      !namesOf(variable.getSourceFile())
        .get(variable.text)
        ?.some(
          (use) => assigned(use) && bindingOf(use) === variable && ts.findAncestor(use, ts.isFunctionLike) !== body,
        ))
  )
    return;
  const name = read.getText();
  // ponytail: any use counts as a check, also if a real check follows the call. Few functions use the field, run other
  // code and then store the field, and a constant avoids it. Follow the control flow if that rejects too much.
  let used = false;
  let loop = read.pos;
  const names = ts.isPropertyAccessExpression(read) ? fieldsOnPath(read) : undefined;
  const visit = (node: ts.Node): ts.Node | undefined => {
    if (node.pos >= Math.max(loop, read.end)) return;
    if (ts.isIfStatement(node.parent) && node !== node.parent.expression && node.end <= read.pos)
      if (leavesFunction(node as ts.Statement)) return;
    // What a loop runs after the store comes before it in the next round.
    if (used && ts.isIterationStatement(node, false) && node.end >= read.end) loop = Math.max(loop, node.end);
    const inner = ts.forEachChild(node, visit);
    if (inner) return inner;
    const field =
      ts.isPropertyAccessExpression(read) && ts.isPropertyAccessExpression(node) && node.name.text === read.name.text
        ? node
        : undefined;
    const same = variable ? ts.isIdentifier(node) && bindingOf(node) === variable : field && field.getText() === name;
    if (same && node !== read) used = true;
    else if (used && node.end <= loop) {
      if (field && field !== read && changed(field)) return field;
      if (mayRunGetter(node, checker, read)) return node;
      if (runsCode(node, checker) && (!names || mayChange(node, names, checker))) return node;
    }
  };
  const changedBy = visit(body);
  return changedBy ?? (used && mayRunGetter(read, checker) ? read : undefined);
}

/** The type that the base class gives a field. `this.x = 1` in the constructor of a JavaScript class declares it again. */
function inherited(target: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
  const cls = ts.findAncestor(target, ts.isClassLike);
  const own = cls && typeAt(cls, checker);
  const base = own?.isClassOrInterface() ? checker.getBaseTypes(own)[0] : undefined;
  const field = base && checker.getPropertyOfType(base, target.name.text);
  return field && checker.getTypeOfSymbolAtLocation(field, target);
}

const textual = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).some(({ flags }) => flags & ts.TypeFlags.StringLike);

/** The declared type of what an assignment writes. The type at the place itself is wider or narrower. */
function targetType(node: ts.Expression, checker: ts.TypeChecker): ts.Type | undefined {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return targetType(node.expression, checker);
  const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  if (symbol) return checker.getTypeOfSymbol(symbol);
  if (!ts.isElementAccessExpression(node)) return;
  const object = typeAt(node.expression, checker);
  const key = typeAt(node.argumentExpression, checker);
  const property = key.isStringLiteral() && checker.getPropertyOfType(object, key.value);
  return property ? checker.getTypeOfSymbol(property) : checker.getIndexTypeOfType(object, ts.IndexKind.Number);
}

/** A prior unconditional member read would have thrown before a missing call result could reach this store or argument. */
function dereferencedValue(value: ts.Expression, call: ts.CallExpression, checker: ts.TypeChecker): boolean {
  if (!ts.isIdentifier(value)) return false;
  const symbol = checker.getSymbolAtLocation(value);
  const d = symbol?.valueDeclaration;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableDeclarationList(d.parent) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    d.initializer !== call
  )
    return false;
  const member = (test: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(test) &&
    !test.questionDotToken &&
    ts.isIdentifier(test.expression) &&
    checker.getSymbolAtLocation(test.expression) === symbol;
  const reads = (test: ts.Expression): boolean => {
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return reads(test.left);
    // A call like intersects(line.extent(), bounds) must evaluate the argument.
    if (ts.isCallExpression(test) && ts.isIdentifier(test.expression) && !test.questionDotToken)
      return test.arguments.some((arg) => ts.isCallExpression(arg) && member(arg.expression));
    return member(test);
  };
  // Do not cross a function declaration. Its body can run before a preceding statement.
  for (let at: ts.Node = value; !ts.isSourceFile(at) && !ts.isFunctionLike(at); at = at.parent) {
    const parent = at.parent;
    if (ts.isIfStatement(parent) && parent.expression !== at && reads(parent.expression)) return true;
    // Property initializers run in source order. A non-optional call must evaluate its arguments.
    if (
      ts.isObjectLiteralExpression(parent) &&
      ts.isPropertyAssignment(at) &&
      parent.properties.some(
        (prop) =>
          ts.isPropertyAssignment(prop) &&
          prop.end <= at.pos &&
          ts.isCallExpression(prop.initializer) &&
          !ts.isOptionalChain(prop.initializer) &&
          prop.initializer.arguments.some(member),
      )
    )
      return true;
    if (
      ts.isBlock(parent) &&
      parent.statements.some((s) => s.end <= at.pos && ts.isIfStatement(s) && reads(s.expression))
    )
      return true;
  }
  return false;
}

/** For a plain literal, a missing value in one member leaves the others intact. */
function unaffected(value: ts.Expression, context: Context): string[] {
  const { checker } = context;
  let literal = value;
  if (ts.isCallExpression(value) && ts.isIdentifier(value.expression)) {
    const direct = called(value, checker);
    if (!direct || direct.fn !== direct.declared || !ts.isFunctionDeclaration(direct.fn) || !direct.fn.body) return [];
    const [line, ...rest] = direct.fn.body.statements;
    if (rest.length || !line || !ts.isReturnStatement(line) || !line.expression) return [];
    literal = line.expression;
  }
  if (!ts.isObjectLiteralExpression(literal)) return [];
  const keys = new Set<string>();
  const safe: string[] = [];
  for (const member of literal.properties) {
    if (!(ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)) || !ts.isIdentifier(member.name))
      return [];
    const key = member.name.text;
    if (key === '__proto__' || keys.has(key)) return [];
    keys.add(key);
    const item = ts.isPropertyAssignment(member) ? member.initializer : member.name;
    if (
      !unsetSource(item, context, checker.getContextualType(item)) &&
      !results(item, checker).some((result) => wrongResult(result, context))
    )
      safe.push(key);
  }
  return safe.length < keys.size ? safe : [];
}

/** The calls behind a value that can return another type than the declared one. */
const wrongResults = (
  store: ts.Node,
  value: ts.Expression,
  context: Context,
  added = false,
  target?: ts.Type,
): HiddenMisfit[] =>
  results(value, context.checker, { defined: added, awaited: false }).flatMap((result) => {
    const call = result.value;
    const read =
      ts.isCallExpression(call) &&
      (ts.isObjectLiteralExpression(value)
        ? value.properties.some(
            (prop) => ts.isPropertyAssignment(prop) && dereferencedValue(prop.initializer, call, context.checker),
          )
        : dereferencedValue(value, call, context.checker));
    const type = wrongResult(result, context, [], read);
    if (!type) return [];
    if (type === anything)
      return target && !takesAnything(target) ? [{ store, message: voidMessage(result.value), nullable: false }] : [];
    const wanted = context.checker.getTypeAtLocation(result.value);
    const declared = context.checker.typeToString(wanted);
    const message = `${result.value.getText()} has the type ${declared}, but the function can return a value of type ${type}`;
    const missing =
      !!(wanted.flags & ts.TypeFlags.Object) &&
      type.split(' | ').every((part) => ['undefined', 'null', declared].includes(part));
    const siblings = type === 'undefined' && value === result.value && !added ? unaffected(value, context) : [];
    return [{ store, message, nullable: false, missing, ...(siblings.length && { unaffected: siblings }) }];
  });

/** How a value that TypeScript accepts for a type can be wrong. */
export function hiddenIn(
  node: ts.Node,
  value: ts.Expression,
  target: ts.Type,
  context: Context,
  /** Whether `+=` adds the value, so that a missing one gives a number or a string. */
  added = false,
) {
  const { checker } = context;
  const found: HiddenMisfit[] = [];
  const plain = plainValue(value, target, checker);
  if (plain)
    found.push({
      store: node,
      message: `a value of type ${checker.typeToString(plain)} is no object of type ${checker.typeToString(target)}`,
      nullable: false,
    });
  found.push(...wrongResults(node, value, context, added, target));
  const unset =
    !added && !checker.isTypeAssignableTo(checker.getUndefinedType(), target) && unsetSource(value, context, target);
  if (unset) {
    const siblings = ts.isObjectLiteralExpression(value) ? unaffected(value, context) : [];
    found.push({ store: node, message: unset, nullable: false, ...(siblings.length && { unaffected: siblings }) });
  }
  found.push(...undoneChecks(node, value, target, checker));
  return found;
}

/** A test of a previous value cannot justify a store or an argument that supplies a store. */
function undoneChecks(node: ts.Node, value: ts.Expression, target: ts.Type, checker: ts.TypeChecker): HiddenMisfit[] {
  const found: HiddenMisfit[] = [];
  for (const read of sources(value, checker)) {
    if (!ts.isPropertyAccessExpression(read) && !ts.isIdentifier(read)) continue;
    const symbol = ts.isIdentifier(read) ? nameSymbol(read, checker) : checker.getSymbolAtLocation(read.name);
    if (!symbol) continue;
    const declared = checker.getTypeOfSymbol(symbol);
    if (checker.isTypeAssignableTo(declared, target)) continue;
    if (!checker.isTypeAssignableTo(typeAt(read, checker), target)) continue;
    const by = undoing(read, checker);
    if (!by) continue;
    const rest = (declared.isUnion() ? declared.types : [declared]).filter(({ flags }) => !(flags & ts.TypeFlags.Null));
    found.push({
      store: node,
      message: `${read.getText()} has the type ${checker.typeToString(declared)}`,
      by,
      nullable: rest.every((type) => checker.isTypeAssignableTo(type, target)),
    });
  }
  return found;
}

/** A key in a local Map cannot supply a stored value when the only reads are Map.get. */
function privateMapKeys(receiver: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(receiver)) return false;
  const name = bindingOf(receiver);
  const declaration = name?.parent;
  if (
    !name ||
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !isConstant(declaration) ||
    !ts.findAncestor(declaration, ts.isFunctionLike)
  )
    return false;
  const made = declaration.initializer;
  if (
    !made ||
    !ts.isNewExpression(made) ||
    !ts.isIdentifier(made.expression) ||
    made.expression.text !== 'Map' ||
    !builtIn(checker.getSymbolAtLocation(made.expression)?.valueDeclaration)
  )
    return false;
  const writes = namedWrites(receiver.getSourceFile());
  if (
    writes.text ||
    writes.changesPrototype ||
    writes.unnamed.length ||
    writes.properties.has('get') ||
    writes.properties.has('set')
  )
    return false;
  return namesOf(receiver.getSourceFile())
    .get(receiver.text)
    ?.every((use) => {
      if (use === name || bindingOf(use) !== name) return true;
      const method = use.parent;
      if (!ts.isPropertyAccessExpression(method) || method.expression !== use) return false;
      const call = method.parent;
      return (
        ts.isCallExpression(call) &&
        call.expression === method &&
        builtIn(checker.getResolvedSignature(call)?.declaration) &&
        (method.name.text === 'get' || (method.name.text === 'set' && ts.isExpressionStatement(call.parent)))
      );
    });
}

/**
 * The stores that can be wrong without a type error there. TypeScript keeps what a check says about a field, although
 * a call that follows can change the field, and it takes the declared result of a function for the one that it returns.
 */
export function hiddenMisfits(file: ts.SourceFile, context: Context) {
  const { checker } = context;
  const found: HiddenMisfit[] = [];
  const store = (node: ts.Node, value: ts.Expression, target: ts.Type, added = false) =>
    found.push(...hiddenIn(node, value, target, context, added));
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    // TypeScript accepts `mode += 'x'` for any type of strings, also for `'on' | 'off'`.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) {
      const type = targetType(node.left, checker);
      if (type && !checker.isTypeAssignableTo(checker.getBaseTypeOfLiteralType(type), type) && textual(type))
        found.push({
          store: node.left,
          message: `the result has the type string, not ${checker.typeToString(type)}`,
          nullable: false,
        });
    }
    for (const { target, message } of unsetStores(node, context))
      if (target.parent !== node && changed(target)) found.push({ store: target, message, nullable: false });
    if ((ts.isPropertyDeclaration(node) || ts.isParameter(node)) && node.initializer)
      store(node, node.initializer, typeAt(node, checker));
    if (ts.isBinaryExpression(node) && changed(node.left)) {
      // The other operators give a number for any operand, or a type error.
      const operator = node.operatorToken.getText();
      if (storing.has(operator) || operator === '+=')
        store(node.left, node.right, typeAt(node.left, checker), operator === '+=');
      const type = inherited(node.left, checker);
      const value = typeAt(node.right, checker);
      if (type && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && !checker.isTypeAssignableTo(value, type)) {
        const message = `the base class gives it the type ${checker.typeToString(type)}, not ${checker.typeToString(value)}`;
        found.push({ store: node.left, message, nullable: false });
      }
    }
    // `passed` follows a field without a value through a parameter.
    const argument = (value: ts.Expression) => {
      for (const misfit of wrongResults(value, value, context)) found.push({ ...misfit, argument: true });
    };
    if (ts.isArrayLiteralExpression(node))
      for (const item of node.elements) if (!ts.isSpreadElement(item)) argument(item);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const code = checker.getResolvedSignature(node)?.declaration;
      const params = !code || builtIn(code) ? [] : code.parameters.filter(ts.isParameter);
      for (const arg of node.arguments ?? []) {
        if (!params.length || ts.isSpreadElement(arg)) continue;
        argument(arg);
        if (!ts.isPropertyAccessExpression(arg) && !ts.isIdentifier(arg)) continue;
        const target = checker.getContextualType(arg);
        if (target)
          for (const misfit of undoneChecks(arg, arg, target, checker)) found.push({ ...misfit, argument: true });
      }
      const missing = params[node.arguments?.length ?? 0];
      if (
        missing?.name &&
        !missing.dotDotDotToken &&
        !checker.isOptionalParameter(missing) &&
        missing.name.getText() !== 'this' &&
        !node.arguments?.some(ts.isSpreadElement)
      ) {
        const message = `the call gives no value for ${missing.name.getText()}`;
        found.push({ store: node, message, nullable: false, argument: true });
      }
    }
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const write = ts.isCallExpression(node) ? containerWrite(node) : undefined;
    if (!write && !ts.isNewExpression(node)) return;
    const type = checker.getNonNullableType(typeAt(write?.receiver ?? node, checker));
    const name = type.symbol?.name;
    const map = name === 'Map' || name === 'WeakMap';
    const set = name === 'Set' || name === 'WeakSet';
    const types =
      (map || set) && type.symbol?.declarations?.some(builtIn)
        ? checker.getTypeArguments(type as ts.TypeReference)
        : [];
    const item = (value: ts.Expression | undefined, target: ts.Type | undefined) => {
      if (!value || ts.isSpreadElement(value)) return;
      const wanted = target ?? checker.getContextualType(value);
      if (!wanted) return;
      const raw = unwrap(value);
      const given = typeAt(raw, checker);
      if (raw !== value && !checker.isTypeAssignableTo(given, wanted) && !checker.isTypeAssignableTo(wanted, given))
        found.push({
          store: node,
          message: `Type ${checker.typeToString(given)} is not assignable to type ${checker.typeToString(wanted)}`,
          nullable: false,
        });
      store(node, value, wanted);
    };
    if (write) {
      if (map) {
        const start = found.length;
        item(write.key, types[0]);
        // Keep direct type errors and every value check. A stale key can only turn a
        // lookup into a miss, already covered by the undefined alternative of Map.get.
        if (
          found.length > start &&
          found.slice(start).every((problem) => problem.by) &&
          privateMapKeys(write.receiver, checker)
        )
          found.length = start;
      }
      if (map && types.length && write.unknownResult)
        found.push({
          store: node,
          message: 'Cannot check what getOrInsertComputed stores. Use a callback with a single return expression',
          nullable: false,
        });
      const target = map ? types[1] : set ? types[0] : type.getNumberIndexType();
      for (const value of write.values) item(value, target);
    } else if (types.length && node.arguments?.[0]) {
      for (const entry of storedElements(node.arguments[0]) ?? []) {
        if (set) item(entry, types[0]);
        else {
          const pair = storedElements(entry);
          item(pair?.[0], types[0]);
          item(pair?.[1], types[1]);
        }
      }
    }
  };
  visit(file);
  return found;
}
