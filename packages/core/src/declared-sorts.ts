import { builtIn } from './extensions.js';
import ts from 'typescript';
import type {
  Expr,
  Fn,
  ArraySort,
  CollectionSort,
  Kind,
  Location,
  Nullable,
  Param,
  Scalar,
  Shape,
  Sort,
} from '@verifyscript/ir';
import { arrayOf, isNullable, nullable, sortParts, numericRefinement, numericSort } from '@verifyscript/ir';
import { generatedType, knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import { resolveSymbol, type CheckedFunction } from './module-scope.js';
import { memberKey, returnsOnly } from './module-writes.js';
import { packFile, platformFile } from './library.js';
import { parameterType, resultType } from './signature-types.js';
import { refinement, commentReturnType, commentType } from './syntax.js';
import { dateHint, fail, location } from './unsupported.js';
import { isVoidZero } from './scopes.js';

const written = (node: ts.Node) =>
  (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
    ? (node.type ?? commentReturnType(node))
    : ts.isParameter(node) || ts.isVariableDeclaration(node)
      ? (node.type ?? commentType(node))
      : undefined) ?? node;

/** Which of null and undefined a type admits. A type that says nothing admits both. */
export function nilOf(type: ts.Type) {
  const admits = (t: ts.Type, flags: ts.TypeFlags): boolean => {
    if (t.isUnion()) return t.types.some((part) => admits(part, flags));
    if (t.isIntersection()) return t.types.every((part) => admits(part, flags));
    if (t.flags & ts.TypeFlags.InstantiableNonPrimitive) {
      const constraint = t.getConstraint();
      return !constraint || constraint === t || admits(constraint, flags);
    }
    return !!(t.flags & (flags | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  };
  const has = (flags: ts.TypeFlags) => admits(type, flags);
  // A value of type void is undefined, and TypeScript accepts undefined for one.
  return { null: has(ts.TypeFlags.Null), undefined: has(ts.TypeFlags.Undefined | ts.TypeFlags.Void) };
}

// TypeScript accepts any number for a numeric enum, and an enum for a union of its values.
export const numericEnum = ({ flags }: ts.Type) => {
  const { Enum, EnumLiteral, NumberLiteral } = ts.TypeFlags;
  return !!(flags & Enum || (flags & EnumLiteral && flags & NumberLiteral));
};
export function refuseEnum(type: ts.Type, node: ts.Node, before = '') {
  const members = (type.isUnion() ? type.types : [type]).filter((t) => t.flags & ts.TypeFlags.EnumLike);
  if (!members.some(numericEnum)) return;
  const values = members.map((t) => (t.isNumberLiteral() || t.isStringLiteral() ? t.value : NaN));
  // The value of a member can be computed, so that TypeScript does not know it.
  const known = values.every((v) => typeof v === 'string' || Number.isFinite(v));
  const shown = known ? values.slice(0, 8).map((v) => JSON.stringify(v)) : ['0', '1'];
  if (values.length > shown.length) shown.push('...');
  fail(
    written(node),
    `${before}Numeric enums are unsupported, because TypeScript accepts any number for one. Declare a union of the values, such as ${shown.join(' | ')}`,
  );
}

/** Which of null and undefined the type of a field or an element names beside a value. A numeric enum is rejected. */
export function nilIn(type: ts.TypeNode, checker: ts.TypeChecker, given = checker.getTypeFromTypeNode(type)) {
  refuseEnum(given, type);
  return given.isUnion() ? nilOf(given) : { null: false, undefined: false };
}

/** Whether null and undefined are the only values of a type. The type `never` of an optional field has none. */
export const onlyNil = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).every(
    ({ flags }) => flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never),
  );

/** Reject a type that can be null or undefined. */
function refuseNil(type: ts.TypeNode, checker: ts.TypeChecker, what: string) {
  const nil = nilIn(type, checker);
  if (nil.null || nil.undefined) fail(type, `${what} cannot be ${nil.null ? 'null' : 'undefined'}`);
}

/**
 * The sort of a type that TypeScript has found for a value of type unknown or any. There is none if the type is not one
 * kind of scalar beside null and undefined.
 */
export function knownSort(type: ts.Type): Exclude<Sort, 'object' | 'unknown'> | undefined {
  const kinds = kindsIn(type);
  if (kinds && kinds.length < 2) return nullable(kinds[0], nilOf(type)) as Exclude<Sort, 'object' | 'unknown'>;
}

/** The kinds of scalars in a type beside null and undefined, or undefined if it has other values too. */
function kindsIn(type: ts.Type): Scalar[] | undefined {
  const { Null, Undefined, Void, BigIntLike, NumberLike, BooleanLike, StringLike } = ts.TypeFlags;
  const kinds = new Set<Scalar>();
  for (const { flags } of type.isUnion() ? type.types : [type]) {
    if (flags & (Null | Undefined | Void)) continue;
    if (flags & BigIntLike) kinds.add('bigint');
    else if (flags & NumberLike) kinds.add('float64');
    else if (flags & BooleanLike) kinds.add('boolean');
    else if (flags & StringLike) kinds.add('string');
    else return;
  }
  return [...kinds];
}

/** The same with null and undefined. */
export function allKinds(type: ts.Type): Kind[] | undefined {
  const nil = nilOf(type);
  const kinds = kindsIn(type);
  return kinds && [...kinds, ...(['null', 'undefined'] as const).filter((value) => nil[value])];
}

/** Whether a type is unknown or any. A type that TypeScript cannot find has the flag of any too, but another name. */
export const anything = (type: ts.Type) =>
  ['any', 'unknown'].includes((type as { intrinsicName?: string }).intrinsicName ?? '');
export const isAny = (type: ts.Type) => anything(type) && !!(type.flags & ts.TypeFlags.Any);

/** Whether a type, or the type of an element or a field in it, passes a test. */
export function holds(
  type: ts.Type,
  checker: ts.TypeChecker,
  test: (type: ts.Type) => boolean,
  seen = new Set<ts.Type>(),
): boolean {
  if (test(type)) return true;
  if (seen.has(type)) return false;
  seen.add(type);
  const inner = (types: readonly ts.Type[]) => types.some((t) => holds(t, checker, test, seen));
  if (type.isUnionOrIntersection()) return inner(type.types);
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  if ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference)
    if (inner(checker.getTypeArguments(type as ts.TypeReference))) return true;
  const own = type.getProperties().filter((p) => !p.declarations?.some(builtIn));
  return inner(own.map((p) => checker.getTypeOfSymbol(p)));
}

/**
 * Whether TypeScript would let a value of this type, or an element or a field of it, stand for one of any type. Such a
 * value could reach a parameter of type 0 | 1 without a check, because only TypeScript knows that type.
 */
export const holdsAny = (type: ts.Type, checker: ts.TypeChecker) => holds(type, checker, isAny);

/** Reject an array whose elements have the type any, unless the checker knows no more of them either. */
export function refuseAny(node: ts.Node, checker: ts.TypeChecker, sort?: ArraySort) {
  if (sort !== 'unknown[]' && holdsAny(checker.getTypeAtLocation(node), checker))
    fail(
      node,
      'The type of this array contains any, which TypeScript accepts for every other type. Write the type of its elements',
    );
}

/** Reject a union of object types at a place that has no input for its fields. See `taggedShape`. */
export function refuseObjects(type: ts.Type, node: ts.Node) {
  const object = (t: ts.Type) =>
    t.flags & ts.TypeFlags.Object && !/^(?:Readonly)?Array$/.test(t.getSymbol()?.name ?? 'Array');
  if (type.isUnion() && type.types.every(object))
    fail(
      node,
      'A union of object types is supported only as the whole type of a named parameter of a checked function, as in s: Circle | Square, of the elements of an array, as in xs: readonly Shape[], or of a field that is always there in one of these objects, as in { id: int; shape: Circle | Square }. For a generic alias, write each member as an object literal type',
    );
}

const platformDate = (type: ts.Type) => {
  const { name, declarations } = type.getSymbol() ?? {};
  return name === 'Date' && declarations?.every((d) => platformFile(d.getSourceFile()) || packFile(d.getSourceFile()));
};

/**
 * Whether a type beside Date adds nothing that a value could answer in another way than a Date: it has no signature, and
 * only symbols of the project as keys, such as `[constructFromSymbol]` of date-fns.
 */
function harmless(type: ts.Type, own = type.getProperties()): boolean {
  if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive))) return false;
  // Only the checker gives every index signature.
  const { checker } = type as ts.Type & { checker: ts.TypeChecker };
  if (type.getCallSignatures().length || type.getConstructSignatures().length) return false;
  if (checker.getIndexInfosOfType(type).length) return false;
  return own.every(({ escapedName }) => {
    // The key of a unique symbol, as in `__@toPrimitive@12`. Date has only symbols of the platform.
    const symbol = /^__@(.*)@\d+$/.exec(String(escapedName))?.[1];
    return symbol !== undefined && typeof Reflect.get(Symbol, symbol) !== 'symbol';
  });
}

/**
 * Whether a type is the Date of the platform, a union of dates, a type parameter with such a constraint, or an
 * intersection or interface that puts only harmless parts beside dates. Nothing but the Date is known of the value.
 * A subclass or another type of the same name is none.
 */
export function isDate(type: ts.Type): boolean {
  const dates = (parts: readonly ts.Type[]) =>
    parts.some(isDate) && parts.every((part) => isDate(part) || harmless(part));
  if (type.isUnion()) return type.types.every(isDate);
  // Each part counts by itself: the whole can show the member of Date alone. `D & {}` leaves out null and undefined.
  if (type.isIntersection()) return dates(type.types);
  const constraint = type.flags & ts.TypeFlags.TypeParameter && type.getConstraint();
  if (constraint) return isDate(constraint);
  if (platformDate(type)) return true;
  const { flags = 0, declarations } = type.getSymbol() ?? {};
  if ((flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) !== ts.SymbolFlags.Interface) return false;
  const own = type
    .getProperties()
    .filter((p) => p.declarations?.some((d) => declarations?.some((i) => i === d.parent)));
  return dates(((type as ts.TypeReference).target ?? type).getBaseTypes() ?? []) && harmless(type, own);
}

/** Whether a type is a Date or a union with one. */
export const hasDate = (type: ts.Type) => (type.isUnion() ? type.types : [type]).some(isDate);

const arrayNames = new Set(['Array', 'ReadonlyArray', 'Readonly']);

/**
 * Whether a type is that of functions without properties of their own, so that typeof gives 'function' for each value.
 * That says nothing about a call of one. The callback types of a proof are for calls, not for values.
 */
const isFunction = (type: ts.Type) =>
  !['IncreasingBigInt', 'GrowingStep'].includes(type.aliasSymbol?.name ?? '') &&
  !!(type.flags & ts.TypeFlags.Object) &&
  type.getCallSignatures().length > 0 &&
  !type.getProperties().length;

const named = (type: ts.Type, names: string[]) => {
  const { name = '', declarations } = type.getSymbol() ?? {};
  return (
    names.includes(name) &&
    !!(type.flags & ts.TypeFlags.Object) &&
    !!declarations?.every((d) => builtIn(d) || packFile(d.getSourceFile()))
  );
};

/** Whether a type is an array, also `[]` and that of a global match, whose interface TypeScript does not count as one. */
export function isList(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isUnion()) return type.types.every((part) => isList(part, checker));
  if (checker.isTupleType(type)) return !checker.getTypeArguments(type as ts.TypeReference).length;
  const symbol = type.getSymbol();
  return checker.isArrayType(type) || (symbol?.name === 'RegExpMatchArray' && !!symbol.declarations?.every(builtIn));
}

/** Whether a type is the RegExp of the platform. A subclass can have an `exec` of its own. */
export const isRegExp = (type: ts.Type) => named(type, ['RegExp']);
/** Whether a type is the Error of the platform. TypeScript also accepts a plain object with a name and a message. */
export const isError = (type: ts.Type) => named(type, ['Error']);

/** Whether a type is an Error or a union with one. */
export const hasError = (type: ts.Type) => (type.isUnion() ? type.types : [type]).some(isError);

const matchTypes = ['RegExpExecArray', 'RegExpMatchArray'];
const scalarKinds = ['number', 'string', 'bigint', 'symbol', 'boolean'];
/**
 * The kinds and values of a union of different scalar types as a refinement, as in `number|"auto"|null`. A value of it
 * has the sort 'unknown'. There is none for a type with one kind of scalar or with anything else than scalars. Where
 * `dates` are allowed, `Date`, `RegExp`, `Error`, `Function` and `object` are kinds, also alone. The result of `exec`
 * beside null is an `object`. With `arrays`, the type needs an array beside a
 * scalar, which has the kind `Array`. The member `held` is a plain object. It has the kind `object`, because a function
 * can also have the fields.
 */
export function scalarUnion(
  type: ts.Type,
  nil = nilOf(type),
  dates = false,
  arrays = false,
  held?: ts.Type[],
  templateInput = false,
): string | undefined {
  const { Null, Undefined, Void, BigIntLike, NumberLike, BooleanLike, StringLike } = ts.TypeFlags;
  const { Number, String, BigInt, ESSymbol } = ts.TypeFlags;
  const found = new Set<string>();
  const kinds = new Set<number>();
  const dated = dates && hasDate(type);
  const isArray = (t: ts.Type) => {
    const { name = '', declarations } = t.getSymbol() ?? {};
    // An ambient augmentation does not change the runtime Array.isArray tag.
    return /^(?:Readonly)?Array$/.test(name) && !!declarations?.some(builtIn);
  };
  const array = arrays && type.isUnion() && type.types.some(isArray);
  const called = dates && (type.isUnion() ? type.types : [type]).some(isFunction);
  let object = false;
  let regex = false;
  let error = false;
  let bytes = false;
  for (const t of type.isUnion() ? type.types : [type]) {
    if (t.flags & (Null | Undefined | Void) || (dated && isDate(t)) || (array && isArray(t))) continue;
    if (called && isFunction(t)) continue;
    if (held?.includes(t)) continue;
    if (dates && (t.flags & ts.TypeFlags.NonPrimitive || (nil.null && named(t, matchTypes)))) {
      object = true;
      continue;
    }
    if (
      dates &&
      type.isUnion() &&
      type.types.length === 2 &&
      type.types.some((x) => x.flags & ts.TypeFlags.String) &&
      t.getSymbol()?.name === 'Uint8Array' &&
      t.getSymbol()?.declarations?.every((d) => platformFile(d.getSourceFile()) || packFile(d.getSourceFile()))
    ) {
      bytes = true;
      continue;
    }
    if (dates && isRegExp(t)) {
      regex = true;
      continue;
    }
    if (dates && isError(t)) {
      error = true;
      continue;
    }
    // Only a whole symbol type admits every symbol. A unique symbol names one identity.
    const kind = [NumberLike, StringLike, BigIntLike, BooleanLike, ESSymbol].find((flags) => t.flags & flags);
    // A template in a readonly input can safely admit every string. Do not
    // weaken an obligation on a result or a stored value this way.
    const whole = [Number, String | (templateInput ? ts.TypeFlags.TemplateLiteral : 0), BigInt, ESSymbol].findIndex(
      (flag) => t.flags & flag,
    );
    const text = whole < 0 ? literalText(t) : scalarKinds[whole];
    if (!kind || !text) return;
    kinds.add(kind);
    found.add(text);
  }
  if (
    held
      ? !kinds.size
      : arrays
        ? !array || !kinds.size
        : kinds.size < 2 && !dated && !called && !object && !regex && !error && !bytes
  )
    return;
  if (found.has('true') && found.has('false')) for (const value of ['true', 'false']) found.delete(value);
  // TypeScript has no type for all booleans, only the union of both values.
  if (kinds.has(BooleanLike) && !found.has('true') && !found.has('false')) found.add('boolean');
  const values = [...found].filter((text) => !scalarKinds.includes(text)).toSorted();
  return [
    ...scalarKinds.filter((kind) => found.has(kind)),
    ...(dated ? ['Date'] : []),
    ...(array ? ['Array'] : []),
    ...(called ? ['Function'] : []),
    ...(object || held ? ['object'] : []),
    ...(regex ? ['RegExp'] : []),
    ...(error ? ['Error'] : []),
    ...(bytes ? ['Uint8Array'] : []),
    ...values,
    ...(nil.null ? ['null'] : []),
    ...(nil.undefined ? ['undefined'] : []),
  ].join('|');
}

/** Whether an alias stands for a type of the project with type arguments, such as `List<number>`. */
function namesGeneric(alias: ts.Declaration): boolean {
  let type = ts.isTypeAliasDeclaration(alias) ? alias.type : undefined;
  if (ts.isJSDocTypedefTag(alias) && alias.typeExpression && ts.isJSDocTypeExpression(alias.typeExpression))
    type = alias.typeExpression.type;
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  return !!type && ts.isTypeReferenceNode(type) && !!type.typeArguments && !arrayNames.has(type.typeName.getText());
}

/** Intersecting string with an empty record leaves all strings admissible. */
function openString(type: ts.Type) {
  return (
    type.isIntersection() &&
    type.types.some((t) => t.flags & ts.TypeFlags.String) &&
    type.types.every(
      (t) =>
        t.flags & ts.TypeFlags.String || (t.flags & ts.TypeFlags.Object && !t.getProperties().length && harmless(t)),
    )
  );
}

/** The sort of a scalar type. `nil` names the null or undefined beside it, which the caller has removed. */
export function primitive(type: ts.Type, node: ts.Node, nil?: string): Sort {
  refuseEnum(type, node);
  if (anything(type))
    fail(
      written(node),
      `A value of type ${type.flags & ts.TypeFlags.Any ? 'any' : 'unknown'} is unsupported here. Only the parameters, results and locals of top-level functions, and the elements of arrays there, can have this type. Give a scalar type, such as number | null`,
    );
  refuseObjects(type, written(node));
  if (type.isUnion()) {
    const nothing = type.types.find((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void));
    if (nothing)
      fail(
        written(node),
        `A type with ${nothing.flags & ts.TypeFlags.Null ? 'null' : 'undefined'} is unsupported here. Only the parameters, results and locals of top-level functions can have one`,
      );
    if (ts.isParameter(node) && type.types.some((t) => t.flags & ts.TypeFlags.String)) {
      const mixedRows = type.types.some((t) => {
        const element = t.getNumberIndexType();
        return (
          element?.isUnion() && element.types.some((row) => /^(?:Readonly)?Array$/.test(row.getSymbol()?.name ?? ''))
        );
      });
      if (mixedRows)
        fail(
          written(node),
          'Only length reads are supported for a string or a list with nested arrays. Normalize the input first and handle empty rows before reading their first element',
        );
    }
    const sorts = new Set(type.types.map((t) => primitive(t, node, nil)));
    if (sorts.size === 1) return [...sorts][0]!;
    fail(
      written(node),
      'A union of different scalar types, such as string | number, is unsupported here. Only the parameters, results and locals of top-level functions and the fields of record parameters can have one',
    );
  }
  if (type.flags & ts.TypeFlags.BigIntLike) return 'bigint';
  if (type.flags & ts.TypeFlags.NumberLike) return 'number';
  if (type.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  if (type.flags & ts.TypeFlags.StringLike || openString(type)) return 'string';
  if (
    type.isIntersection() &&
    (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) &&
    type.types.every((part) => part.flags & ts.TypeFlags.Object)
  )
    fail(
      written(node),
      'An intersection return type is unsupported here. Combine the fields in a single readonly record, such as { readonly x: number, readonly y: number }',
    );
  const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
  if (name === 'Date') fail(node, dateHint);
  let found = name && !name.startsWith('__') ? ', found ' + name : '';
  if (name === 'Map' || name === 'Set' || name === 'ReadonlyMap' || name === 'ReadonlySet')
    found = ts.isParameter(node)
      ? ', found ' +
        name +
        '. Write ReadonlyMap<K, V> or ReadonlySet<K> directly, without an alias that has type parameters'
      : ', found ' + name + '. Map and Set results are unsupported';
  const symbol = type.getSymbol();
  const iterable = /^(?:Iterable|Iterator|IterableIterator|Generator)$/.exec(symbol?.name ?? '');
  if (iterable && builtIn(symbol?.declarations?.[0]) && ts.isParameter(node))
    found = `, found ${iterable[0]}. It can be endless, and one pass can use it up. Take an array, such as readonly number[], and let callers write [...items]`;
  const elements = /\b(?:unknown|any)\b/.exec(written(node).getText());
  if (/^(?:Readonly)?Array$/.test(type.getSymbol()?.name ?? '')) {
    const { aliasSymbol: alias, aliasTypeArguments } = type;
    const own = alias && !builtIn(alias.declarations?.[0]);
    const given = aliasTypeArguments ?? (own && namesGeneric(alias.declarations![0]!));
    const array = own ? `${alias.name}, which is an array` : 'an array';
    found =
      own && given
        ? `, found ${array}. An alias with type parameters is unsupported here. Write the array type itself, such as readonly number[]`
        : ts.isFunctionDeclaration(node)
          ? `, found ${array}. Declare array results as readonly number[]`
          : ts.isParameter(node)
            ? `, found ${array}${elements ? ' of ' + elements[0] : ''}. Array parameters need elements that are scalars, or objects of an interface or object type, in a type such as number[]`
            : `, found ${array}`;
  }
  if (!found && type.getCallSignatures().length)
    found =
      ', found a function. A function can be a parameter that the contract names with @pure, but no result, local or field';
  return fail(written(node), 'Expected bigint, number, boolean or string' + (nil ? ' beside ' + nil : '') + found);
}

/** Whether a declaration is an alias of a scalar or array type, such as `type Kind = 'a' | 'b'`. It runs no code. */
export function plainAlias(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isTypeAliasDeclaration(node)) return false;
  if (arrayType(node.type, checker)) return true;
  const type = checker.getTypeAtLocation(node);
  try {
    return !!scalarUnion(type, undefined, true) || !!primitive(checker.getNonNullableType(type), node);
  } catch {
    return false;
  }
}

/** Whether every value of its sort has the type. `opaque` also admits the types that a value without a sort can have. */
export function plain(type: ts.Type, opaque = false) {
  const { Number, String, BigInt, BooleanLiteral, Null, Undefined } = ts.TypeFlags;
  const { Any, Unknown, Object, NonPrimitive, ESSymbol } = ts.TypeFlags;
  const allowed =
    Number | String | BigInt | Null | Undefined | (opaque ? Any | Unknown | Object | NonPrimitive | ESSymbol : 0);
  const types = type.isUnion() ? type.types : [type];
  const booleans = types.filter((t) => t.flags & BooleanLiteral);
  return booleans.length !== 1 && types.every((t) => t.flags & allowed || booleans.includes(t));
}

/** The one value of a literal type as JavaScript writes it. */
export function literalText(t: ts.Type): string | undefined {
  if (t.flags & ts.TypeFlags.EnumLiteral) return;
  if (t.flags & ts.TypeFlags.BooleanLiteral) return (t as { intrinsicName?: string }).intrinsicName;
  if (t.isStringLiteral()) return JSON.stringify(t.value);
  if (t.isNumberLiteral()) return Number.isFinite(t.value) ? String(t.value) : undefined;
  if (!(t.flags & ts.TypeFlags.BigIntLiteral)) return;
  const { negative, base10Value } = (t as ts.BigIntLiteralType).value;
  return `${negative ? '-' : ''}${base10Value}n`;
}

/**
 * A type that lists its values, such as 'a' | 'b' or 0 | 1, as a refinement: the values as JavaScript writes them, as in
 * `"a"|"b"`. The caller has removed null and undefined. There is none for a type that admits other values.
 */
export function literalValues(type: ts.Type): string | undefined {
  if (plain(type)) return;
  const values = (type.isUnion() ? type.types : [type]).map(literalText);
  if (values.every((value) => value !== undefined)) return [...new Set(values)].toSorted().join('|');
}

const logical = ['&&', '||', '??'];
const calculation = /^(?:[-+*%&|^<>/]|\*\*|<<|>>>?|[<>]=)$/;
/**
 * Whether TypeScript can rely on more than the sort of a value, such as that it is 0 or 1. It does not where only a
 * number, string or boolean is wanted, and not in calculations and conditions. `proved` says whether the solver has to
 * prove the type of a value at a place.
 */
export function reliedOn(node: ts.Expression, checker: ts.TypeChecker, proved: (at: ts.Node) => boolean): boolean {
  let at: ts.Node = node;
  for (; ; at = at.parent) {
    const { parent } = at;
    if (ts.isConditionalExpression(parent)) {
      if (parent.condition === at) return false;
    } else if (
      !(ts.isBinaryExpression(parent) && logical.includes(parent.operatorToken.getText())) &&
      !(ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) &&
      !ts.isParenthesizedExpression(parent)
    )
      break;
  }
  if (proved(at)) return false;
  const { parent } = at;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.getText();
    if (calculation.test(operator)) return false;
    // A comparison with another variable can narrow the type of that one.
    const literal = (side: ts.Expression) =>
      ts.isLiteralExpression(side) ||
      side.kind === ts.SyntaxKind.NullKeyword ||
      isVoidZero(side) ||
      (ts.isIdentifier(side) && checker.isUndefinedSymbol(checker.getSymbolAtLocation(side)!));
    if (/^[!=]==?$/.test(operator)) return !(literal(parent.left) || literal(parent.right));
  }
  // `typeof x` has an answer for every value.
  if (ts.isTypeOfExpression(parent)) return false;
  if (ts.isPrefixUnaryExpression(parent) || ts.isIfStatement(parent)) return false;
  if (ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return false;
  const stored = ts.isVariableDeclaration(parent) || ts.isBinaryExpression(parent);
  const context = checker.getContextualType(at as ts.Expression);
  // After an assignment, TypeScript narrows a boolean variable to true or false.
  if (context)
    return (
      !plain(context) || (stored && context.isUnion() && context.types.some((t) => t.flags & ts.TypeFlags.BooleanLike))
    );
  if (!ts.isVariableDeclaration(parent) || !(ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const)) return true;
  // A constant has the type of the value, so its uses count.
  const symbol = checker.getSymbolAtLocation(parent.name);
  const used = (child: ts.Node): boolean =>
    ts.isIdentifier(child) &&
    child !== parent.name &&
    (ts.isShorthandPropertyAssignment(child.parent)
      ? checker.getShorthandAssignmentValueSymbol(child.parent)
      : checker.getSymbolAtLocation(child)) === symbol
      ? reliedOn(child, checker, proved)
      : !!ts.forEachChild(child, used);
  return used(ts.findAncestor(parent, ts.isFunctionLike) ?? parent.getSourceFile());
}

/**
 * Reject `n && 1` where TypeScript relies on its type, 0 | 1. For TypeScript, the only false number is 0, and a value
 * of a type parameter or of a type such as Uppercase<string> is never false. `isTrue` knows the operands that are always
 * true, such as an array.
 */
export function refuseFalsy(
  node: ts.Expression,
  checker: ts.TypeChecker,
  integer: boolean,
  proved: (at: ts.Node) => boolean,
  isTrue: (left: ts.Expression) => boolean,
) {
  const { Literal, String, BigInt, Boolean, Null, Undefined, Void, Any, Unknown, Never, Number } = ts.TypeFlags;
  const known = Literal | String | BigInt | Boolean | Null | Undefined | Void | Any | Unknown | Never;
  const incomplete = (child: ts.Node): boolean => {
    if (!ts.isBinaryExpression(child) || child.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
      return false;
    if (isTrue(child.left)) return false;
    const left = checker.getTypeAtLocation(child.left);
    return (left.isUnion() ? left.types : [left]).some(
      (t) =>
        !(t.flags & (integer ? known | Number : known)) &&
        !checker.isTypeAssignableTo(t, checker.getTypeAtLocation(child)),
    );
  };
  const within = (child: ts.Node): boolean => incomplete(child) || !!ts.forEachChild(child, within);
  // TypeScript gives !(t && 1) the type false if it takes the operand for 1.
  const folded =
    ts.isPrefixUnaryExpression(node) && checker.getTypeAtLocation(node).flags & ts.TypeFlags.BooleanLiteral;
  if ((folded ? within(node) : incomplete(node)) && reliedOn(node, checker, proved))
    fail(
      node,
      'TypeScript leaves false values such as NaN out of the type of this value. Declare the variable or parameter that takes it as number or string, or write a condition with ? and :',
    );
}

/**
 * Whether TypeScript accepts a value such as '' or 0 for an object type, as for `{ length: number }`. A type without
 * required fields gets one by way of `{}`.
 */
export function canBeFalse(type: ts.Type, checker: ts.TypeChecker): boolean {
  const object = checker.getNonNullableType(type);
  const values = [checker.getStringType(), checker.getNumberType(), checker.getBigIntType(), checker.getFalseType()];
  return (
    object.getProperties().every((field) => field.flags & ts.SymbolFlags.Optional) ||
    values.some((value) => checker.isTypeAssignableTo(value, object))
  );
}

const scalarTypes = (checker: ts.TypeChecker) => [
  checker.getNumberType(),
  checker.getStringType(),
  checker.getBigIntType(),
  checker.getFalseType(),
  checker.getTrueType(),
  checker.getESSymbolType(),
];

/** Whether TypeScript accepts a scalar for an object type, as a string for `{ length: number }`. */
export const takesScalar = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  scalarTypes(checker).some((value) => checker.isTypeAssignableTo(value, type));

/**
 * Whether TypeScript lets a scalar have an object type, and whether that can be a number. Such a value can be false, and
 * NaN does not equal itself. A type without required fields gets any scalar by way of `{}`.
 * At a call, leave out scalars that the parameter accepts in their own right.
 */
export function scalarIn(type: ts.Type, checker: ts.TypeChecker, accepted?: ts.Type): 'number' | 'other' | undefined {
  const objects = (type.isUnion() ? type.types : [type]).filter(
    (member) =>
      member.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) &&
      !member.getCallSignatures().length &&
      !member.getConstructSignatures().length,
  );
  if (!objects.length) return;
  const open = objects.some((member) => member.getProperties().every((field) => field.flags & ts.SymbolFlags.Optional));
  for (const scalar of scalarTypes(checker)) {
    if (accepted && checker.isTypeAssignableTo(scalar, accepted)) continue;
    if (open || objects.some((member) => checker.isTypeAssignableTo(scalar, member)))
      return scalar === checker.getNumberType() ? 'number' : 'other';
  }
}

export const generic = (type: ts.Type): boolean =>
  type.isUnionOrIntersection() ? type.types.some(generic) : !!(type.flags & ts.TypeFlags.Instantiable);

/**
 * Whether a type predicate says more of a value of the type `given` than the solver knows. `x is T` claims no more than
 * that x is not null or undefined if x has the type T beside them. Each place that needs the value proves that.
 */
function claimsMore(claimed: ts.Type, given: ts.Type | undefined): boolean {
  const { Null, Undefined, Never, TypeParameter, Object } = ts.TypeFlags;
  const members = (type: ts.Type | undefined) =>
    (type?.isUnion() ? type.types : [type]).filter((t) => t && !(t.flags & (Null | Undefined)));
  const [own, values] = [members(claimed), members(given)];
  const same =
    own.length === values.length && own.every((t) => values.includes(t) && t!.flags & (TypeParameter | Object));
  // An unknown value stays unknown where a caller sees an object type, so nothing relies on that claim.
  // A value whose type becomes never is an error where something relies on it.
  return !(claimed.flags & Never) && !plain(claimed, given && anything(given)) && !same;
}

/**
 * Reject a cast in a comment or a type predicate that claims more than the solver checks, such as `n is 0 | 1`.
 * A package function could rely on it. The solver proves the claim that a value is not null or undefined.
 * `proves` says whether `predicateClaims` states the predicate of this function, which the solver then proves.
 */
export function checkClaims(
  node: ts.FunctionLikeDeclaration,
  checker: ts.TypeChecker,
  proves = false,
  filled?: ts.ParenthesizedExpression,
) {
  const unproved = 'The checker cannot prove that the value has this type';
  const visit = (child: ts.Node) => {
    if (ts.isFunctionLike(child)) {
      // TypeScript infers a predicate only from a body that proves it.
      const result = child.type ?? commentReturnType(child) ?? commentType(child);
      const signature = result && checker.getSignatureFromDeclaration(child);
      const predicate = signature && checker.getTypePredicateOfSignature(signature);
      const parameter = signature?.parameters[predicate?.parameterIndex ?? -1];
      const given = parameter && checker.getTypeOfSymbolAtLocation(parameter, child);
      if (predicate?.type && claimsMore(predicate.type, given) && !(proves && child === node))
        fail(result!, unproved + '. Return a boolean instead');
    }
    // `x++` gives a variable of type T a value that no T may be.
    const changed =
      ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)
        ? /\+\+|--/.test(ts.tokenToString(child.operator)!) && child.operand
        : ts.isBinaryExpression(child) &&
          child.operatorToken.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
          child.operatorToken.kind <= ts.SyntaxKind.LastCompoundAssignment &&
          child.left;
    if (changed && generic(checker.getTypeAtLocation(changed)))
      fail(
        child,
        'A variable whose type is a type parameter cannot be changed in place. Declare it as number or bigint',
      );
    if (ts.isParenthesizedExpression(child) && ts.getJSDocTypeTag(child)) {
      const type = checker.getTypeAtLocation(child);
      const given = checker.getTypeAtLocation(child.expression);
      // TypeScript accepts any for every type, so then it knows nothing.
      const known =
        !(type.flags & ts.TypeFlags.Any) &&
        (given === type || !holdsAny(given, checker)) &&
        checker.isTypeAssignableTo(given, type);
      if (!known && !plain(type, anything(given)) && filled !== child)
        fail(child, unproved + '. Test the value instead, as in n === 0 || n === 1');
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
}

/** String transformations and a conditional that widens one to string. */
function stringMapping(type: ts.Type, checker: ts.TypeChecker) {
  if (type.flags & ts.TypeFlags.StringMapping) return true;
  if (!(type.flags & ts.TypeFlags.Conditional)) return false;
  const { trueType, falseType } = (type as ts.ConditionalType).root.node;
  return (
    trueType.kind === ts.SyntaxKind.StringKeyword &&
    !!(checker.getTypeFromTypeNode(falseType).flags & ts.TypeFlags.StringMapping) &&
    checker.isTypeAssignableTo(type, checker.getStringType())
  );
}

/** A string constraint can also carry a phantom brand. A cast proves only the string. */
function brandedString(type: ts.Type) {
  return (
    type.isIntersection() &&
    type.types.some((t) => t.flags & ts.TypeFlags.String) &&
    type.types.every(
      (t) =>
        t.flags & ts.TypeFlags.String ||
        (t.flags & ts.TypeFlags.Object &&
          t
            .getSymbol()
            ?.declarations?.every(
              (d) =>
                ts.isTypeLiteralNode(d) &&
                d.members.every(
                  (m) =>
                    ts.isPropertySignature(m) &&
                    m.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword),
                ),
            )),
    )
  );
}

/**
 * Whether `x as T` is a result of a function `f<T extends string>(...): T`. It claims only that the result is a string,
 * and `refuseCastResult` keeps callers from a claim about T.
 */
export function castResult(node: ts.AssertionExpression, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(node);
  const mapping = stringMapping(type, checker);
  if (!mapping && !(type.flags & ts.TypeFlags.TypeParameter)) return false;
  let at: ts.Node = node;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    (ts.isConditionalExpression(at.parent) && at.parent.condition !== at)
  )
    at = at.parent;
  let code = at.parent;
  if (ts.isReturnStatement(code)) while (!ts.isFunctionLike(code)) code = code.parent;
  else if (!ts.isArrowFunction(code) || code.body !== at) return false;
  // A call of a method or of a local function does not get to `refuseCastResult`.
  const declared = ts.isArrowFunction(code) && ts.isVariableDeclaration(code.parent) ? code.parent.parent.parent : code;
  if (!(ts.isFunctionDeclaration(code) || ts.isArrowFunction(code)) || !ts.isSourceFile(declared.parent)) return false;
  const own = code.typeParameters?.find((p) => checker.getTypeAtLocation(p) === type)?.constraint;
  const signature = checker.getSignatureFromDeclaration(code);
  // A string mapping proves the string value, never a narrower literal to callers.
  if (mapping && signature && code.typeParameters?.length) {
    const result = checker.getReturnTypeOfSignature(signature);
    return stringMapping(result, checker);
  }
  // Not the constraint 'a' | 'b', and no name of a type, which could be a numeric one.
  return (
    (own?.kind === ts.SyntaxKind.StringKeyword ||
      (!!own && ts.isIntersectionTypeNode(own) && brandedString(checker.getTypeFromTypeNode(own)))) &&
    !!signature &&
    checker.getReturnTypeOfSignature(signature) === type
  );
}

const casting = new WeakMap<ts.Node, boolean>();
/**
 * Refuse a use of a function with a `castResult` that gives its result another type than string. For
 * `f<T extends string>(x: string): T`, TypeScript takes `f<'a'>(x)` for 'a', but no proof says so.
 */
export function refuseCastResult(name: ts.Node, code: ts.Node, checker: ts.TypeChecker) {
  let casts = casting.get(code);
  if (casts === undefined) {
    const visit = (node: ts.Node): boolean =>
      (ts.isAssertionExpression(node) && castResult(node, checker)) || !!ts.forEachChild(node, visit);
    casting.set(code, (casts = ts.isFunctionLike(code) && !!code.typeParameters && visit(code)));
  }
  if (!casts) return;
  const { parent } = name;
  if (
    ts.isCallExpression(parent) &&
    parent.expression === name &&
    checker.getTypeAtLocation(parent).flags & ts.TypeFlags.String
  )
    return;
  fail(
    name,
    `${name.getText()} casts its result to a type parameter, which proves nothing about that type. Call it directly with string as the type argument, as in ${name.getText()}<string>(...)`,
  );
}

type Numeric = 'number' | 'float64' | 'float32';

export interface Policy {
  mixed: boolean;
  floating: boolean;
  defaultSort: Numeric;
  /** Set for a method, where no element, key or value can be null or undefined. */
  method?: boolean;
  /** The caller checks each field of a class itself, because no program is known. See `plainFields` in method-lowering.ts. */
  instances?: boolean;
  /** The function changes an object. See `partPair`. */
  changes?: boolean;
}

function annotationSort(type: ts.TypeNode | undefined, checker: ts.TypeChecker): Numeric | undefined {
  return numericSort(numericAnnotationName(type, checker));
}

/** The annotation of the value in a type such as `int | null`, `?int` or `int=`, so that its numeric name is found. */
export function scalarAnnotation(type: ts.TypeNode | undefined): ts.TypeNode | undefined {
  if (!type) return;
  if (ts.isParenthesizedTypeNode(type) || ts.isJSDocNullableType(type) || ts.isJSDocOptionalType(type))
    return scalarAnnotation(type.type);
  if (!ts.isUnionTypeNode(type)) return type;
  const values = type.types.filter(
    (t) =>
      t.kind !== ts.SyntaxKind.UndefinedKeyword &&
      t.kind !== ts.SyntaxKind.VoidKeyword &&
      !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
  );
  return values.length === 1 ? scalarAnnotation(values[0]) : type;
}

export const nullableElements = 'An array cannot combine a type parameter with null or undefined';

/** Whether some number can have a type, such as one with a brand, or an object type without a required property. */
function admitsNumber(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isUnion() || type.isIntersection()) return type.types.some((t) => admitsNumber(t, checker));
  return (
    !!(type.flags & ts.TypeFlags.NumberLike) ||
    checker.isTypeAssignableTo(checker.getNumberType(), type) ||
    (!!(type.flags & ts.TypeFlags.Object) &&
      !type.getCallSignatures().length &&
      !type.getConstructSignatures().length &&
      type.getProperties().every((p) => p.flags & ts.SymbolFlags.Optional))
  );
}

/**
 * The sort of a type parameter with the null or undefined beside it. A constraint that is one scalar type stands for the
 * parameter. Otherwise the value is opaque, and the sort says which values the constraint leaves out.
 */
function parameterizedSort(
  type: ts.Type,
  node: ts.Node,
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Sort | undefined {
  const members = type.isUnion() ? type.types : [type];
  const parameter = members.find((t) => t.flags & ts.TypeFlags.TypeParameter);
  if (!parameter) return;
  const beside = members.filter((t) => t !== parameter);
  const absent = ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  const present = beside.filter((t) => !(t.flags & (ts.TypeFlags.Null | absent)));
  if (
    present.length &&
    ts.isFunctionLike(node) &&
    present.every((t) => t.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.StringLike))
  ) {
    refuseRestricted(annotation, checker, policy);
    return 'unknown';
  }
  if (present.length)
    fail(
      written(node),
      `A type parameter can only be joined with null or undefined, found ${checker.typeToString(type)}. Give each type a parameter of its own`,
    );
  // A numeric annotation in the constraint would be lost.
  if (annotation) declared('number', scalarAnnotation(annotation), checker, policy);
  const nil = {
    null: beside.some((t) => t.flags & ts.TypeFlags.Null),
    undefined: beside.some((t) => t.flags & absent),
  };
  const constraint = parameter.getConstraint();
  const own = constraint ? nilOf(constraint) : { null: true, undefined: true };
  const value = constraint && checker.getNonNullableType(constraint);
  if (value && brandedString(value))
    return nullable('string', { null: nil.null || own.null, undefined: nil.undefined || own.undefined });
  const scalars = (value?.isUnion() ? value.types : [value]).map((t) =>
    [ts.TypeFlags.BigIntLike, ts.TypeFlags.NumberLike, ts.TypeFlags.BooleanLike, ts.TypeFlags.StringLike].find(
      (flags) => t && t.flags & flags,
    ),
  );
  if (value && scalars[0] && scalars.every((flags) => flags === scalars[0]))
    return nullable(declared(primitive(value, node), scalarAnnotation(annotation), checker, policy), {
      null: nil.null || own.null,
      undefined: nil.undefined || own.undefined,
    });
  const without = [
    !own.null && 'null',
    !own.undefined && 'undefined',
    constraint && !admitsNumber(constraint, checker) && 'number',
  ].filter(Boolean);
  const name = parameter.symbol.name + (without.length ? ' without ' + without.join(', ') : '');
  return nullable(`<${name}>`, nil);
}

/** Reject a name such as uint8 or a refinement in a union of scalar types, which has only the kinds and values. */
export function refuseRestricted(annotation: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) {
  declared('number', annotation, checker, policy);
  // A type alias can refer to itself.
  const visited = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (visited.has(node)) return;
    visited.add(node);
    if (ts.isTypeReferenceNode(node))
      for (const alias of resolveSymbol(node.typeName, checker)?.declarations ?? [])
        if (ts.isTypeAliasDeclaration(alias)) {
          if (refinement(alias.getSourceFile(), alias.name.text))
            fail(node, 'Use a refinement directly on a parameter, return or local');
          visit(alias.type);
        }
    ts.forEachChild(node, visit);
  };
  if (annotation) visit(annotation);
}

/** A distributive conditional that only widens a primitive parameter to its own kind.
 * A value of T is a valid result on either branch. */
export function widenedParameter(type: ts.Type): ts.Type | undefined {
  if (!(type.flags & ts.TypeFlags.Conditional)) return;
  const { root, checkType } = type as ts.ConditionalType;
  if (!root.isDistributive || !(checkType.flags & ts.TypeFlags.TypeParameter)) return;
  const { trueType, falseType, extendsType } = root.node;
  if (extendsType.kind !== trueType.kind) return;
  const kinds = [ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword];
  if (trueType.kind === falseType.kind || !kinds.includes(trueType.kind) || !kinds.includes(falseType.kind)) return;
  const constraint = checkType.getConstraint();
  if (constraint?.isUnion() && constraint.types.every((t) => t.flags & (ts.TypeFlags.String | ts.TypeFlags.Number)))
    return checkType;
}

/** The sort of a scalar type or a type parameter that can also admit null or undefined. */
export function scalarSort(
  type: ts.Type,
  node: ts.Node,
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  dates = false,
): Sort {
  if (anything(type)) return 'unknown';
  if (stringMapping(type, checker)) return 'string';
  if (type.flags & ts.TypeFlags.Conditional) {
    const bound = checker.getBaseConstraintOfType(type);
    if (ts.isParameter(node) && annotation && bound && scalarUnion(bound)) {
      refuseRestricted(annotation, checker, policy);
      return 'unknown';
    }
    const parameter = widenedParameter(type);
    if (parameter) return scalarSort(parameter, node, annotation, checker, policy);
  }
  const parameterized = !(dates && hasDate(type)) && parameterizedSort(type, node, annotation, checker, policy);
  if (parameterized) return parameterized;
  if (scalarUnion(type, undefined, dates)) {
    refuseRestricted(annotation, checker, policy);
    return 'unknown';
  }
  const value = checker.getNonNullableType(type);
  if (value === type) return declared(primitive(type, node), annotation, checker, policy);
  const nil = nilOf(type);
  // Void can conceal other return values. Only explicit missing values have no scalar part.
  if (
    dates &&
    (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || (ts.isParameter(node) && !node.initializer)) &&
    // An optional never parameter also looks like undefined inside the body.
    !(annotation && checker.getTypeFromTypeNode(annotation).flags & ts.TypeFlags.Never) &&
    (type.isUnion() ? type.types : [type]).every((part) => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))
  )
    return nullable(undefined, nil);
  const names = [nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join(' and ');
  return nullable(declared(primitive(value, node, names), scalarAnnotation(annotation), checker, policy), nil);
}

export function numericDefaults(
  node: CheckedFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration,
  checker: ts.TypeChecker,
  legacyFloat: boolean,
  forceMixed: boolean,
): Policy {
  const tags = ts.getJSDocTags(node).filter((t) => t.tagName.text === 'numeric');
  const mode = tags[0]?.comment;
  if (tags.length && (tags.length !== 1 || (mode !== 'int' && mode !== 'float64')))
    fail(tags[0], 'Expected @numeric int or @numeric float64');
  const seen = new Set<ts.Node>();
  function annotated(n: ts.Node): boolean {
    // An alias of an array is the same as the array type that it names.
    const element = ts.isTypeReferenceNode(n) || ts.isImportTypeNode(n) ? arrayType(n, checker)?.element : undefined;
    const inner = element && !seen.has(element) && !!seen.add(element) && annotated(element);
    return (
      inner ||
      ((ts.isTypeReferenceNode(n) || ts.isImportTypeNode(n)) && !!annotationSort(n, checker)) ||
      (ts.isVariableDeclaration(n) && !!annotationSort(scalarAnnotation(commentType(n)), checker)) ||
      !!ts.forEachChild(n, annotated)
    );
  }
  const mixed =
    forceMixed ||
    !!tags.length ||
    annotated(node) ||
    node.parameters.some((param) => {
      const t = parameterType(param, checker);
      return t && annotated(t);
    }) ||
    !!annotationSort(scalarAnnotation(resultType(node, checker)), checker);
  const floating = mixed || legacyFloat;
  return { mixed, floating, defaultSort: floating && mode !== 'int' ? 'float64' : 'number' };
}

export function declared(base: Sort, type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Sort {
  if (base !== 'number') return base;
  if (!type) return policy.defaultSort;
  const sort = annotationSort(type, checker);
  if (sort) return sort;
  // TS erases aliases and can collapse unions of numeric types to number.
  // Do not silently drop a proof obligation in these unsupported forms.
  const visited = new Set<ts.Node>();
  let constraints = 0;
  function checkNested(node: ts.Node): void {
    if (visited.has(node)) return;
    visited.add(node);
    // A field of the constraint of a type parameter is only read as that field, with its own type (generic-fields.ts).
    if (constraints && ts.isPropertySignature(node) && node.type && annotationSort(node.type, checker)) return;
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
      if (annotationSort(node, checker)) fail(node, 'Use a numeric annotation directly, without aliases or unions');
      const type = ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier;
      // A constant or function can share the name of the alias.
      for (const binding of (type && resolveSymbol(type, checker)?.declarations) ?? []) {
        if (ts.isImportTypeNode(node) && node.isTypeOf) checkDeclaration(binding);
        if (generatedType(binding))
          fail(node, 'The module does not export this type. Import numeric types from @verifyscript/core');
        if (ts.isJSDocTypedefTag(binding) && binding.typeExpression) checkNested(binding.typeExpression);
        if (ts.isTypeParameterDeclaration(binding)) {
          const constraint = ts.getEffectiveConstraintOfTypeParameter(binding);
          constraints++;
          if (constraint) checkNested(constraint);
          constraints--;
          if (binding.default) checkNested(binding.default);
        }
        if (!ts.isTypeAliasDeclaration(binding)) continue;
        // A numeric type that another module passes on, as in `m.int`.
        if (
          knownNumericType(binding.name.text) &&
          /[\\/]annotations(?:\.d)?\.ts$/.test(binding.getSourceFile().fileName)
        )
          fail(node, 'Use a numeric annotation directly, without aliases or unions');
        checkNested(binding.type);
      }
    }
    // `Pixel['alpha']` and `typeof limit` have the type that a declaration elsewhere gives them.
    if (ts.isIndexedAccessTypeNode(node)) {
      const object = checker.getTypeFromTypeNode(node.objectType);
      const index = checker.getTypeFromTypeNode(node.indexType);
      for (const key of index.isUnion() ? index.types : [index]) {
        const member =
          key.isStringLiteral() || key.isNumberLiteral() ? object.getProperty(String(key.value)) : undefined;
        // A key that names no member reads an index signature or an element, which any member could stand for.
        const members = member ? [member] : object.getProperties();
        members.flatMap((m) => m.declarations ?? []).forEach(checkDeclaration);
        if (!member)
          checker.getIndexInfosOfType(object).forEach((i) => i.declaration && checkDeclaration(i.declaration));
      }
    }
    if (ts.isTypeQueryNode(node)) resolveSymbol(node.exprName, checker)?.declarations?.forEach(checkDeclaration);
    ts.forEachChild(node, checkNested);
  }
  // Follow only expressions that supply the inferred value. A condition, another field
  // of the same object or an argument to a call need not have the result's type.
  const inferred = new Set<ts.Node>();
  function checkMember(object: ts.Node, key: string | undefined) {
    const type = checker.getTypeAtLocation(object);
    const member = key === undefined ? undefined : type.getProperty(key);
    if (member) member.declarations?.forEach(checkDeclaration);
    else if (checker.isArrayType(type) && ts.isIdentifier(object)) {
      for (const declaration of resolveSymbol(object, checker)?.declarations ?? []) {
        const array = arrayType((declaration as ts.VariableDeclaration).type, checker);
        if (array) checkNested(array.element);
      }
    } else {
      checker.getIndexInfosOfType(type).forEach((i) => i.declaration && checkDeclaration(i.declaration));
    }
  }
  function checkValue(value: ts.Expression): void {
    if (inferred.has(value)) return;
    inferred.add(value);
    if (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value) || ts.isSatisfiesExpression(value))
      return checkValue(value.expression);
    if (ts.isAssertionExpression(value)) return checkNested(value.type);
    if (ts.isConditionalExpression(value)) {
      checkValue(value.whenTrue);
      checkValue(value.whenFalse);
    } else if (ts.isCallExpression(value)) {
      const fn = checker.getResolvedSignature(value)?.declaration;
      if (!fn || builtIn(fn) || !ts.isFunctionLike(fn)) return;
      const result = fn.type ?? commentReturnType(fn);
      if (result) checkNested(result);
      else if ('body' in fn && fn.body) {
        if (!ts.isBlock(fn.body)) return checkValue(fn.body);
        returnsOnly(fn.body, (expression) => {
          checkValue(expression);
          return true;
        });
      }
    } else if (ts.isElementAccessExpression(value)) {
      const index = checker.getTypeAtLocation(value.argumentExpression);
      for (const key of index.isUnion() ? index.types : [index])
        checkMember(value.expression, key.isStringLiteral() || key.isNumberLiteral() ? String(key.value) : undefined);
    } else if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
      resolveSymbol(ts.isIdentifier(value) ? value : value.name, checker)?.declarations?.forEach(checkDeclaration);
    }
  }
  function checkDeclaration(node: ts.Declaration) {
    if (builtIn(node) || inferred.has(node)) return;
    inferred.add(node);
    if (ts.isShorthandPropertyAssignment(node)) return checkValue(node.name);
    if (ts.isBindingElement(node)) {
      const key = node.propertyName ?? node.name;
      if (ts.isArrayBindingPattern(node.parent)) {
        const owner = node.parent.parent;
        if (ts.isVariableDeclaration(owner) && owner.initializer)
          checkMember(owner.initializer, String(node.parent.elements.indexOf(node)));
      } else if (!ts.isArrayBindingPattern(key) && !ts.isObjectBindingPattern(key))
        checkMember(node.parent, memberKey(key));
    }
    if (ts.isJSDocPropertyLikeTag(node)) return node.typeExpression && checkNested(node.typeExpression);
    const { type, initializer } = node as ts.VariableDeclaration;
    for (const given of [type, commentType(node), commentReturnType(node)]) if (given) checkNested(given);
    if (ts.isFunctionLike(node)) node.parameters.forEach(checkDeclaration);
    // Without a type, the declaration has that of its value, such as `5 as uint8`.
    else if (!type && initializer) {
      checkNested(initializer);
      checkValue(initializer);
    }
  }
  checkNested(type);
  return policy.defaultSort;
}

/**
 * Whether a type argument in a type, a base type of it or a default of a type parameter can be a numeric type such as
 * uint8. TypeScript only finds number in a field that gets its type from one.
 */
export function hidesNumeric(type: ts.TypeNode, checker: ts.TypeChecker): boolean {
  const seen = new Set<ts.Node>();
  const numeric = (node: ts.Node) =>
    ((ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) && !!annotationSort(node, checker)) ||
    generatedType(node as ts.Declaration) ||
    (ts.isTypeAliasDeclaration(node) && knownNumericType(node.name.text));
  const declarationsOf = (name: ts.Node) =>
    resolveSymbol(name, checker)?.declarations?.filter((d) => !builtIn(d) && !ts.isSourceFile(d)) ?? [];
  // Everything that a type argument leads to, because a type such as `T['alpha']` takes a part of it.
  const anywhere = (node: ts.Node): boolean => {
    if (seen.has(node) || ts.isBlock(node)) return false;
    seen.add(node);
    if (numeric(node)) return true;
    if (ts.isIdentifier(node) && declarationsOf(node).some(anywhere)) return true;
    const comment = commentType(node);
    return (!!comment && anywhere(comment)) || !!ts.forEachChild(node, anywhere);
  };
  const visited = new Set<ts.Node>();
  const visit = (node: ts.Node): boolean => {
    // The fields of an object type say what they are.
    if (visited.has(node) || ts.isTypeLiteralNode(node)) return false;
    visited.add(node);
    if (numeric(node)) return true;
    const named = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isExpressionWithTypeArguments(node)
        ? node.expression
        : ts.isImportTypeNode(node)
          ? node.qualifier
          : undefined;
    if (!named) return !!ts.forEachChild(node, visit);
    return (
      !!(node as ts.NodeWithTypeArguments).typeArguments?.some(anywhere) ||
      declarationsOf(named).some((d) => {
        if (numeric(d)) return true;
        if (!ts.isTypeAliasDeclaration(d) && !ts.isInterfaceDeclaration(d)) return anywhere(d);
        if (d.typeParameters?.some((p) => p.default && anywhere(p.default))) return true;
        return ts.isTypeAliasDeclaration(d) ? visit(d.type) : !!d.heritageClauses?.some((c) => c.types.some(visit));
      })
    );
  };
  return visit(type);
}

/** The type that an alias without type parameters stands for. */
export function aliased(type: ts.TypeNode, checker: ts.TypeChecker): ts.TypeNode | undefined {
  // `typeof import('./b.js').x` names a value, which can share the name of an alias.
  const named = ts.isImportTypeNode(type) && !type.isTypeOf ? type.qualifier : undefined;
  const name = ts.isTypeReferenceNode(type) ? type.typeName : named;
  // An alias that only leads back to itself has the flag of any.
  if (!name || checker.getTypeFromTypeNode(type).flags & ts.TypeFlags.Any) return;
  const alias = resolveSymbol(name, checker)?.declarations?.find(
    (d) => ts.isTypeAliasDeclaration(d) || ts.isJSDocTypedefTag(d),
  );
  if (!alias || ts.getEffectiveTypeParameterDeclarations(alias).length) return;
  if (ts.isTypeAliasDeclaration(alias)) return alias.type;
  return alias.typeExpression && ts.isJSDocTypeExpression(alias.typeExpression) ? alias.typeExpression.type : undefined;
}

// Substitute only the whole element parameter. Data<uint8> must keep the written
// range, and Data<T> = (T | null)[] must not lose null.
function directArray(body: ts.TypeNode, checker: ts.TypeChecker) {
  const inner = ts.isTypeOperatorNode(body) && body.operator === ts.SyntaxKind.ReadonlyKeyword ? body.type : body;
  if (ts.isArrayTypeNode(inner) && ts.isTypeReferenceNode(inner.elementType))
    return { element: inner.elementType, readonly: inner !== body };
  if (!ts.isTypeReferenceNode(inner) || !builtIn(checker.getSymbolAtLocation(inner.typeName)?.declarations?.[0]))
    return;
  const name = inner.typeName.getText();
  const element = inner.typeArguments?.[0];
  if ((name === 'ReadonlyArray' || name === 'Array') && element && ts.isTypeReferenceNode(element))
    return { element, readonly: name === 'ReadonlyArray' };
}

/**
 * The type of the elements that an array type names, and whether the array is readonly. The TypeScript type does not say
 * that an element is a `uint8`, so this follows parentheses, `Readonly` and aliases to the place that names it. `type`
 * is what is written there, such as `uint8[]` or `Array<uint8>`.
 */
export function arrayType(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
): { type: ts.TypeNode; element: ts.TypeNode; readonly: boolean } | undefined {
  if (!type) return;
  const elementNode = (node: ts.TypeNode): ts.TypeNode => {
    if (ts.isParenthesizedTypeNode(node)) return elementNode(node.type);
    // Keep the written scalar annotation (including numeric ranges) beside null or undefined.
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
      const given = checker.getTypeFromTypeNode(node);
      if (
        given.isUnion() &&
        checker.getNonNullableType(given).flags &
          (ts.TypeFlags.Number | ts.TypeFlags.BigInt | ts.TypeFlags.Boolean | ts.TypeFlags.String)
      ) {
        const nil = nilOf(given);
        const alias = (nil.null || nil.undefined) && aliased(node, checker);
        if (alias) return elementNode(alias);
      }
    }
    return node;
  };
  if (ts.isParenthesizedTypeNode(type)) return arrayType(type.type, checker);
  const frozen = (inner: ts.TypeNode) => {
    const array = arrayType(inner, checker);
    return array && { ...array, readonly: true };
  };
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return frozen(type.type);
  if (ts.isArrayTypeNode(type)) return { type, element: elementNode(type.elementType), readonly: false };
  const name = ts.isTypeReferenceNode(type) ? type.typeName.getText() : '';
  const argument = ts.isTypeReferenceNode(type) && type.typeArguments?.[0];
  // The project can declare a type of the same name.
  if (
    argument &&
    arrayNames.has(name) &&
    builtIn(checker.getSymbolAtLocation((type as ts.TypeReferenceNode).typeName)?.declarations?.[0])
  )
    return name === 'Readonly'
      ? frozen(argument)
      : { type, element: elementNode(argument), readonly: name === 'ReadonlyArray' };
  if (name === 'TemplateStringsArray') {
    // The texts of a tagged template: an interface that extends ReadonlyArray<string>.
    const own = checker.getSymbolAtLocation((type as ts.TypeReferenceNode).typeName)?.declarations?.find(builtIn);
    const base = own && ts.isInterfaceDeclaration(own) && own.heritageClauses?.[0]?.types[0]?.typeArguments?.[0];
    if (base) return { type, element: base, readonly: true };
  }
  // In a comment of a .js file, `Array` alone is an array of any.
  if (
    name === 'Array' &&
    !(type as ts.TypeReferenceNode).typeArguments &&
    checker.isArrayType(checker.getTypeFromTypeNode(type))
  )
    return { type, element: type, readonly: false };
  if (ts.isUnionTypeNode(type))
    return (
      arrayKinds(type, checker) && {
        type,
        element: type,
        readonly: arraysIn(type, checker).every((array) => array?.readonly),
      }
    );
  if (ts.isTypeReferenceNode(type) && checker.isArrayType(checker.getTypeFromTypeNode(type))) {
    const alias = resolveSymbol(type.typeName, checker)?.declarations?.find(ts.isTypeAliasDeclaration);
    const parameter = alias?.typeParameters?.[0];
    const value = type.typeArguments?.[0] ?? parameter?.default;
    if (alias && parameter && alias.typeParameters?.length === 1 && value) {
      const direct = directArray(alias.type, checker);
      const given = checker.getTypeFromTypeNode(value);
      if (
        direct &&
        checker.getSymbolAtLocation(direct.element.typeName) === checker.getSymbolAtLocation(parameter.name) &&
        (anything(given) || knownSort(given))
      )
        return { type, element: elementNode(value), readonly: direct.readonly };
    }
  }
  return arrayType(aliased(type, checker), checker);
}

const arraysIn = (type: ts.UnionTypeNode, checker: ts.TypeChecker) =>
  type.types.map((member) => arrayType(member, checker));

/**
 * What the elements of a union of arrays are in each of its types, such as number or Array for `number[] | number[][]`.
 * Undefined for any other type. The elements have the sort of a value of any type.
 */
export function arrayKinds(type: ts.TypeNode | undefined, checker: ts.TypeChecker): string[] | undefined {
  if (!type) return;
  if (
    ts.isParenthesizedTypeNode(type) ||
    (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword)
  )
    return arrayKinds(type.type, checker);
  if (!ts.isUnionTypeNode(type)) return arrayKinds(aliased(type, checker), checker);
  const kinds = arraysIn(type, checker).map((array) => {
    const element = array && checker.getTypeFromTypeNode(array.element);
    // A range such as int needs a check of its own.
    if (!element || array.element === array.type || numericAnnotationName(array.element, checker)) return;
    if (checker.isArrayType(element)) return 'Array';
    return [
      checker.getNumberType(),
      checker.getStringType(),
      checker.getBooleanType(),
      checker.getBigIntType(),
    ].includes(element)
      ? checker.typeToString(element)
      : undefined;
  });
  return kinds.every((kind) => kind !== undefined) && new Set(kinds).size === kinds.length ? kinds : undefined;
}

/** Whether all elements of an array of any values are of one of these kinds. */
export const allOfOneKind = (kinds: string[], name: string, loc: Location): Expr =>
  kinds
    .map((kind) => numericRefinement(kind, name, loc, true, 'unknown')!)
    .reduce((left, right) => ({ kind: 'binary', op: '||', left, right, loc }));

/**
 * The parameter of a type predicate such as `rows is number[]` for the type `number[] | number[][]`, with the kinds of
 * its elements where the result is true and where it is false.
 */
export function arrayPredicate(node: ts.SignatureDeclaration, checker: ts.TypeChecker) {
  const signature = checker.getSignatureFromDeclaration(node);
  const { kind, type, parameterIndex = -1 } = (signature && checker.getTypePredicateOfSignature(signature)) ?? {};
  const parameter = node.parameters[parameterIndex];
  if (kind !== ts.TypePredicateKind.Identifier || !type || !parameter || !ts.isIdentifier(parameter.name)) return;
  const given = parameterType(parameter, checker);
  const kinds = arrayKinds(given, checker);
  if (!kinds || nilOf(checker.getTypeAtLocation(parameter)).undefined) return;
  const members = (checker.getTypeFromTypeNode(given!) as ts.UnionType).types;
  const claimed = type.isUnion() ? type.types : [type];
  if (members.length !== kinds.length || claimed.length === kinds.length || !claimed.every((t) => members.includes(t)))
    return;
  const kindOf = (t: ts.Type) => {
    const element = checker.getTypeArguments(t as ts.TypeReference)[0]!;
    return checker.isArrayType(element) ? 'Array' : checker.typeToString(element);
  };
  const yes = claimed.map(kindOf);
  return { name: parameter.name.text, yes, no: kinds.filter((one) => !yes.includes(one)) };
}

// `plain` also admits a type without readonly, for a local that the body can
// change or a parameter that checkArrayReads limits to reads.
export function arraySort(
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  plain?: 'local' | 'parameter',
): ArraySort | undefined {
  const array = arrayType(annotation, checker);
  if (array && (array.readonly || plain)) {
    const { element } = array;
    if (!policy.method && (element === array.type || anything(checker.getTypeFromTypeNode(element))))
      return 'unknown[]';
    const item = checker.getTypeFromTypeNode(element);
    if (!policy.method && !policy.changes && plain !== 'local' && isDate(item)) return 'unknown[]';
    if (
      !policy.method &&
      plain !== 'local' &&
      item.isUnion() &&
      item.types.every((member) => member.flags & ts.TypeFlags.TypeParameter)
    ) {
      refuseRestricted(element, checker, policy);
      return 'unknown[]';
    }
    if (policy.method) refuseNil(element, checker, 'Array elements in a method');
    const nil = nilIn(element, checker);
    const sort = parameterizedSort(checker.getTypeFromTypeNode(element), element, element, checker, policy);
    if (sort) {
      if (plain === 'local' && isNullable(sort)) fail(element, nullableElements);
      return arrayOf(sort as Exclude<Sort, 'object' | 'unknown'>);
    }
    const missing = nil.null || nil.undefined;
    const value = missing ? scalarAnnotation(element)! : element;
    const of = (base: Scalar) => arrayOf(nullable(base, nil) as Scalar | Nullable);
    // An alias such as `type Num = number` has the flags of the type that it names.
    const { flags } = checker.getTypeFromTypeNode(value);
    if (flags & ts.TypeFlags.BigInt) return of('bigint');
    if (flags & ts.TypeFlags.String) return of('string');
    if (flags & ts.TypeFlags.Boolean) return of('boolean');
    if (flags & ts.TypeFlags.Number || annotationSort(value, checker))
      return of(declared('number', value, checker, policy) as Scalar);
    // The refinement of the parameter says what each element is.
    if (plain === 'parameter' && !policy.method && isRegExp(checker.getTypeFromTypeNode(element))) return 'unknown[]';
    const type = checker.getNonNullableType(checker.getTypeFromTypeNode(element));
    if (plain !== 'local' && !policy.method && literalValues(type))
      return of(declared(primitive(type, element), value, checker, policy) as Scalar);
    // Nullable rows are handled by rowShape with a separate presence tag.
    if (missing && plain === 'parameter' && checker.isArrayType(type)) return;
    // `elementShape` takes objects.
    if (missing && (!(type.flags & ts.TypeFlags.Object) || checker.isArrayLikeType(type)))
      fail(
        element,
        plain === 'local'
          ? 'A local array that changes needs elements of a numeric, bigint or string type, which null or undefined can join'
          : 'Array elements that can be null or undefined need the type directly, as in (number | null)[]',
      );
  }
}

// `Map<K, V>`, `Set<K>` and their readonly forms with scalar type arguments.
// Scalar collections compare keys by SameValueZero. See identityMaps for object references.
export function collectionSort(
  name: ts.Node,
  args: readonly ts.TypeNode[] | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  local = false,
): { sort: CollectionSort; readonly: boolean; ranges: (string | undefined)[] } | undefined {
  const text = ts.isIdentifier(name) ? name.text : '';
  const map = text === 'Map' || text === 'ReadonlyMap';
  const binding = checker.getSymbolAtLocation(name)?.declarations?.[0];
  if ((!map && text !== 'Set' && text !== 'ReadonlySet') || !builtIn(binding)) return;
  if (args?.length !== (map ? 2 : 1))
    fail(
      name,
      `Annotate the ${map ? 'key and value types' : 'element type'}, for example ${map ? 'Map<string, number>' : 'Set<string>'}`,
    );
  const [key, value] = args.map((a, i) => {
    const type = checker.getTypeFromTypeNode(a);
    if (!i && local && !policy.method && type.flags & ts.TypeFlags.TypeParameter && !type.getConstraint())
      return parameterizedSort(type, a, a, checker, policy)!;
    return collectionPart(a, i, checker, policy, local);
  });
  return {
    ranges: args.map((a) => numericAnnotationName(scalarAnnotation(a), checker)),
    sort: (map ? `Map<${key!},${value as string}>` : `Set<${key!}>`) as CollectionSort,
    readonly: text.startsWith('Readonly'),
  };
}

export const symbolOrText = '<#symbolOrText>';

/** The sort of the keys, or of the values if `i` is 1. */
function collectionPart(a: ts.TypeNode, i: number, checker: ts.TypeChecker, policy: Policy, checked = false): Sort {
  if (policy.method) refuseNil(a, checker, i ? 'Map values in a method' : 'Map and Set keys in a method');
  const type = checker.getTypeFromTypeNode(a);
  if (
    i === 1 &&
    !policy.method &&
    type.isUnion() &&
    type.types.some((t) => t.flags & ts.TypeFlags.ESSymbolLike) &&
    type.types.some((t) => t.flags & ts.TypeFlags.String) &&
    type.types.every((t) => t.flags & (ts.TypeFlags.String | ts.TypeFlags.ESSymbolLike))
  )
    return symbolOrText;
  const nil = nilIn(a, checker);
  let base: Sort;
  try {
    base = primitive(checker.getNonNullableType(type), a);
  } catch {
    if (anything(type))
      fail(a, `Map and Set keys and values of type ${a.getText()} are unsupported. Declare a scalar type`);
    return fail(
      a,
      i
        ? 'Map values must be bigint, number, boolean or string, or objects of one plain type in a parameter that nothing changes'
        : 'Map and Set keys must be bigint, number, boolean or string. Object keys are unsupported',
    );
  }
  const sort = declared(base, scalarAnnotation(a), checker, policy);
  const range = numericAnnotationName(scalarAnnotation(a), checker);
  if (!checked && range && numericRefinement(range, '', location(a), false))
    fail(
      a,
      `The keys and values of a Map or Set cannot have the range of ${range}. Declare ${sort === 'number' ? 'int' : 'number'} and test the value where the range matters`,
    );
  return nullable(sort, nil);
}

export function annotatedCollection(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  local = false,
) {
  const node = collectionNode(type, checker);
  return node && collectionSort(node.typeName, node.typeArguments, checker, policy, local);
}

/** The `Map<K, V>`, `Set<T>` or readonly form that a type names, also through parentheses and aliases. */
function collectionNode(type: ts.TypeNode | undefined, checker: ts.TypeChecker): ts.TypeReferenceNode | undefined {
  if (!type) return;
  if (ts.isParenthesizedTypeNode(type)) return collectionNode(type.type, checker);
  if (
    ts.isTypeReferenceNode(type) &&
    /^(?:Readonly)?(?:Map|Set)$/.test(type.typeName.getText()) &&
    builtIn(checker.getSymbolAtLocation(type.typeName)?.declarations?.[0])
  )
    return type;
  return collectionNode(aliased(type, checker), checker);
}

/** Whether a type names a `ReadonlyMap` or a `ReadonlySet`. */
export const readonlyCollection = (type: ts.TypeNode | undefined, checker: ts.TypeChecker) =>
  !!collectionNode(type, checker)?.typeName.getText().startsWith('Readonly');

/** The type arguments of a type that is a Map or a Set, as in `Set<T>` or `ReadonlyMap<string, number>`. */
function collectionTypes(type: ts.TypeNode | undefined, checker: ts.TypeChecker, name: 'Map' | 'Set') {
  const node = collectionNode(type, checker);
  return node?.typeName.getText().endsWith(name) ? node.typeArguments : undefined;
}

/** A collection parameter with a presence flag uses arrays of entries. */
export function collectionParameter(type: ts.TypeNode | undefined, checker: ts.TypeChecker) {
  return !!(collectionTypes(type, checker, 'Map') ?? collectionTypes(type, checker, 'Set'));
}

// Only checked inputs can use these ranges. They become quantified requirements
// over the entries, which every caller must prove, including callers with wider types.
function entryRange(element: ts.TypeNode, checker: ts.TypeChecker) {
  const range = numericAnnotationName(scalarAnnotation(element), checker);
  return range && numericRefinement(range, '', location(element), false) ? range : undefined;
}

export function rangedSet(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) {
  if (policy.method || (policy.floating && !policy.mixed)) return;
  const element = collectionTypes(type, checker, 'Set')?.[0];
  if (!element || !readonlyCollection(type, checker)) return;
  const range = entryRange(element, checker);
  if (!range) return;
  return {
    sort: arrayOf(collectionPart(element, 0, checker, policy, true) as Scalar),
    refinement: range + '[]',
  };
}

/** The array that stands for a parameter that is a Set. Without arrays it stays a collection. */
export function setSort(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): ArraySort | undefined {
  const element =
    policy.method || (policy.floating && !policy.mixed) ? undefined : collectionTypes(type, checker, 'Set')?.[0];
  if (!element) return;
  // Opaque values retain identity and SameValueZero, including NaN and
  // signed zeros. An unknown scalar has no collection key encoding.
  if (element.kind === ts.SyntaxKind.UnknownKeyword) return arrayOf('<#unknown>');
  const generic = parameterizedSort(checker.getTypeFromTypeNode(element), element, element, checker, policy);
  if (generic && isNullable(generic)) fail(element, nullableElements);
  return arrayOf((generic ?? collectionPart(element, 0, checker, policy)) as Exclude<Sort, 'object' | 'unknown'>);
}

/** The `Map` or `Set` that the type of a parameter lets a function whose body is not read change. */
export function changedCollection(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const type = parameterType(param, checker);
  return (['Map', 'Set'] as const).find(
    (name) => collectionTypes(type, checker, name) && !readonlyCollection(type, checker),
  );
}

/** Object identities share one opaque domain. Its name cannot occur as a TypeScript type parameter. */
export const identitySort = '<#identity without null, undefined, number>';

export function hasIdentityMap(fn: Fn) {
  return fn.params.some((p) => p.sort === arrayOf(identitySort));
}

/** Object keys in a first-order function. All object identities share one domain.
 * Plain scalar values keep their own sort, regardless of the key type. */
export function identityMaps(node: CheckedFunction, checker: ts.TypeChecker) {
  const maps = new Map<ts.ParameterDeclaration, Sort>();
  const identities = new Set<ts.Type>();
  for (const param of node.parameters) {
    const type = parameterType(param, checker);
    if (
      !type ||
      !ts.isTypeReferenceNode(type) ||
      !['Map', 'ReadonlyMap', 'WeakMap'].includes(type.typeName.getText()) ||
      !builtIn(checker.getSymbolAtLocation(type.typeName)?.declarations?.[0]) ||
      type.typeArguments?.length !== 2
    )
      continue;
    const parts = type.typeArguments.map((t) => checker.getTypeFromTypeNode(t));
    const object = (t: ts.Type) =>
      t.flags & ts.TypeFlags.NonPrimitive ||
      (t.flags & ts.TypeFlags.Object &&
        !admitsNumber(t, checker) &&
        !checker.isArrayType(t) &&
        t.getProperties().every((p) => p.declarations?.every(ts.isPropertySignature)));
    const [key, value] = parts;
    if (!object(key!)) continue;
    const scalar = [
      ts.SyntaxKind.StringKeyword,
      ts.SyntaxKind.NumberKeyword,
      ts.SyntaxKind.BooleanKeyword,
      ts.SyntaxKind.BigIntKeyword,
    ].includes(type.typeArguments[1]!.kind);
    if (!scalar && !object(value!)) continue;
    if (param.initializer || checker.isOptionalParameter(param) || node.typeParameters || !node.body)
      fail(param, 'An object map needs a required parameter in a non-generic function');
    const binding = checker.getSymbolAtLocation(param.name);
    function check(use: ts.Node) {
      if (ts.isIdentifier(use) && checker.getSymbolAtLocation(use) === binding) {
        const member = use.parent;
        if (
          !ts.isPropertyAccessExpression(member) ||
          member.expression !== use ||
          !['has', 'get'].includes(member.name.text) ||
          !ts.isCallExpression(member.parent) ||
          member.parent.expression !== member
        )
          fail(use, 'Use only has and get on an object map parameter');
      }
      ts.forEachChild(use, check);
    }
    check(node.body);
    maps.set(param, scalar ? primitive(value!, param) : identitySort);
    identities.add(key!);
    if (!scalar) identities.add(value!);
  }
  return maps.size ? { maps, identities } : undefined;
}

export const stringSetIdentity = '<#stringSet without null, undefined, number>';

/** The entries of a parameter that is a Map. Without arrays it stays a collection. */
export function mapShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  checked = false,
  /** The fields of values that are objects. Without it, they are refused. */
  objects?: (value: ts.TypeNode) => Shape | undefined,
): Shape | undefined {
  if (policy.method || (policy.floating && !policy.mixed)) return;
  const types = collectionTypes(type, checker, 'Map');
  if (types?.length !== 2) return;
  const ranges = checked && readonlyCollection(type, checker);
  if (ranges && types.every((t) => isAny(checker.getTypeFromTypeNode(t))))
    return [
      { name: 'key', sort: '<#unknown>' },
      { name: 'value', sort: '<#unknown>' },
    ];
  return types.map((type, i) => {
    if (
      i &&
      ranges &&
      readonlyCollection(type, checker) &&
      collectionTypes(type, checker, 'Set')?.[0]?.kind === ts.SyntaxKind.StringKeyword
    )
      return { name: 'value', sort: stringSetIdentity };
    const sort = i ? objects?.(type) : undefined;
    if (sort) return { name: 'value', sort };
    const generic = parameterizedSort(checker.getTypeFromTypeNode(type), type, type, checker, policy);
    if (generic && isNullable(generic)) fail(type, nullableElements);
    // A checked function only reads its Map, even when the parameter is
    // mutable in TypeScript. A caller has to establish every listed value.
    const value = checker.getTypeFromTypeNode(type);
    const texts = checked && i === 1 && (value.isUnion() ? value.types : [value]).every((t) => t.isStringLiteral());
    const refinement = texts ? literalValues(value) : ranges && entryRange(type, checker);
    return {
      name: ['key', 'value'][i]!,
      sort: generic ?? collectionPart(type, i, checker, policy, !!refinement),
      ...(refinement && { refinement }),
    };
  });
}

/** Unions checked as arbitrary values, without exposing a call signature or tuple elements. */
export function opaqueUnion(type: ts.Type, checker: ts.TypeChecker) {
  if (!type.isUnion()) return false;
  const has = (flags: ts.TypeFlags) => type.types.some((t) => t.flags & flags);
  // A type parameter in T | Box<T> can stand for anything.
  if (has(ts.TypeFlags.TypeParameter) && has(ts.TypeFlags.Object)) return true;
  // A key of a generic type is an Index type. Both it and a tuple can be
  // alternatives to a callback, as in an optional sorting argument.
  return type.types.some(isFunction) && (has(ts.TypeFlags.Index) || type.types.some((t) => checker.isTupleType(t)));
}

export function parameterSort(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
  /** Whether the parameter can be null or undefined. */
  nil = false,
): Param['sort'] {
  const annotation = parameterType(param, checker);
  const set = setSort(annotation, checker, policy);
  if (set) return set;
  const collection = annotatedCollection(annotation, checker, policy);
  if (collection) {
    if (!collection.readonly)
      fail(
        param,
        'Declare Map and Set parameters as ReadonlyMap or ReadonlySet. The caller may hold another reference',
      );
    return collection.sort;
  }
  if (hasError(checker.getTypeAtLocation(param)))
    fail(
      param,
      'A parameter cannot have the type Error, because TypeScript also accepts a plain object with a name and a message. Declare it as unknown and test it with instanceof Error',
    );
  const array = arraySort(annotation, checker, policy, 'parameter');
  // A structural record may itself be an array. Leave both alternatives
  // unrestricted and require a runtime guard before reading a length.
  const given = checker.getTypeAtLocation(param);
  const recordOrArray =
    given.isUnion() &&
    given.types.every((t) => t.flags & ts.TypeFlags.Object) &&
    given.types.some((t) => checker.isArrayType(t)) &&
    given.types.some((t) => !checker.isArrayLikeType(t));
  if (nil && !array && !param.initializer && (opaqueUnion(given, checker) || recordOrArray)) {
    refuseRestricted(annotation, checker, policy);
    return 'unknown';
  }
  if (nil && !array) {
    const sort = scalarSort(checker.getTypeAtLocation(param), param, annotation, checker, policy, true);
    if (!param.initializer) return sort;
    // The default replaces undefined.
    const parts = sortParts(sort);
    return nullable(parts.base, { ...parts, undefined: false });
  }
  return (
    array ??
    declared(
      primitive(
        // A JSDoc optional parameter with a default is never undefined in the body.
        param.initializer
          ? checker.getNonNullableType(checker.getTypeAtLocation(param))
          : checker.getTypeAtLocation(param),
        param,
      ),
      annotation,
      checker,
      policy,
    )
  );
}
