import { isArrayTest, written as writtenUse } from './array-reads.js';
import ts from 'typescript';
import {
  allKinds,
  anything,
  canBeFalse,
  isAny,
  nilOf,
  onlyNil,
  scalarIn,
  scalarUnion,
  takesScalar,
} from './declared-sorts.js';
import {
  arrayOf,
  collectionParts,
  elementSort,
  excluded,
  arrayName,
  identities,
  isArray,
  isCollection,
  isGeneric,
  isNullable,
  nullable,
  sortParts,
  type ArraySort,
  type Expr,
  type Fn,
  type Location,
  type Nullable,
  type Presence,
  type Scalar,
  type Shape,
  type Sort,
  type Stmt,
  type When,
  arraysOf,
  fieldArrays,
  inputsOf,
  isPair,
  isPairs,
  leaves,
  objectLeaves,
  whenObject,
  whenThere,
  numericRefinement,
  predicate,
} from '@verifyscript/ir';
import { bindDefault, isObject, scalarDefault } from './generic-fields.js';
import type { Scope } from './loop-inference.js';
import {
  contract,
  convert,
  executable,
  isUndefined,
  narrowTo,
  plainName,
  type Lowering,
  type Mode,
  type RecordPath,
  once,
} from './lowering.js';
import { isFunctionValue, strip } from './inner-functions.js';
import { search } from './value-search.js';
import {
  dataName,
  extraCast,
  objectLiteralDefault,
  missingField,
  mixedElement,
  maybeOf,
  padding,
  propertyKey,
  refuseKey,
} from './records.js';
import { canBe, checked, onlyIf, present, tagValues } from './tagged-unions.js';
import { builtIn } from './extensions.js';
import { platformFile, platformGlobal } from './library.js';
import { asDeclared } from './property-origin.js';
import { builtinAlias, namedConstant, valueSymbol, symbolField } from './module-scope.js';
import { arrayKeys, literalKey, readKeys } from './read-keys.js';
import { either, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

export function bindRecord(lowering: Lowering, id: ts.Identifier, fields: NonNullable<Fn['fields']>) {
  const { checker, records } = lowering;
  const binding = checker.getSymbolAtLocation(id);
  if (!binding) fail(id, 'Unbound record');
  records.set(binding, fields);
}

const missing = (node: ts.Node, field: ts.Symbol | undefined, checker: ts.TypeChecker, other?: string) =>
  missingField(
    node,
    field?.declarations?.[0],
    checker,
    field && {
      optional: !!(field.flags & ts.SymbolFlags.Optional),
      type: checker.getTypeOfSymbol(field),
      changed: !asDeclared(field, checker),
    },
    other,
  );

/** What a Map parameter allows. */
export const mapUses =
  'A Map parameter supports only size, has, get, for (const [key, value] of map), [...map], keys() and values() in a loop or a spread, and calls that take it by its name. It cannot be changed or aliased';

const mapEntries =
  'Name the key and the value of an entry, as in for (const [key, value] of map) or [...map].every(([key, value]) => …)';

/** The index in `entry[0]`. */
const literalIndex = (node: ts.AccessExpression) =>
  ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression)
    ? node.argumentExpression.text
    : undefined;

const isLength = (node: ts.Expression) => ts.isPropertyAccessExpression(node) && node.name.text === 'length';

const otherLength = 'This array needs the length that its type has here';

export const pairUses =
  'An array with a fixed length supports only a read by a literal index, as in p[0], a pattern such as const [a, b] = p, length, and calls that take a value of the same type';

export const unsupportedCall = (method: string) =>
  `Array method ${method} is unsupported on an array of objects. Use every, some, find, findIndex, findLast, findLastIndex, map, reduce or a loop, which can read the fields, at with an index, or includes or indexOf with an element. The result of filter, slice or toSorted needs a name, as in const ys = xs.filter(...), if you read more than its length`;

export const unbound = 'Bind a call that returns objects of an array directly to a const, or return it';

const unboundObject = 'Bind a call that returns an object directly to a const, or return it';

const unboundResult = ({ object, recordResult }: Fn) =>
  object || (recordResult && !recordResult.array && !recordResult.optional) ? unboundObject : unbound;

const optionalScalar =
  'The object behind ?. has no name here. Test the object before it first, or read a scalar field, as in item?.price';

/** The call in `xs.filter(...).length` or `xs.slice(...).length`, where the new array has no name. */
export function counted(node: ts.Expression) {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'length') return;
  let call: ts.Expression = node.expression;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return;
  return ['filter', 'slice'].includes(call.expression.name.text)
    ? (call as ts.CallExpression & { expression: ts.PropertyAccessExpression })
    : undefined;
}

/** The index that `xs.at(i)` reads. A negative `i` counts from the end. */
export function relativePosition(
  lowering: Lowering,
  node: ts.CallExpression,
  name: string,
  scope: Scope,
  mode: Mode,
): Typed {
  const [position] = node.arguments;
  if (node.arguments.length !== 1 || ts.isSpreadElement(position!)) fail(node, 'Expected at(i) with one position');
  const loc = location(node);
  const given = lowering.expected(position!, scope, mode, 'number');
  return once(lowering, { sort: 'number', expr: given }, ({ expr: at }) => {
    const length: Expr = { kind: 'length', name, loc };
    const test: Expr = { kind: 'binary', op: '<', left: at, right: { kind: 'literal', value: 0, loc }, loc };
    const yes: Expr = { kind: 'binary', op: '+', left: length, right: at, loc };
    return { sort: 'number', expr: { kind: 'conditional', test, yes, else: at, loc } };
  });
}

export function recordPath(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): RecordPath | undefined {
  const path = optionalPath(lowering, node, scope, mode);
  return path?.optional ? fail(node, optionalScalar) : path;
}

export function optionalPath(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  /** The path of an array gets a name, with a check of its tag. */
  stored = false,
): RecordPath | undefined {
  const { checker, recordParams } = lowering;
  const part = lowering.parts.get(node);
  if (part) return part.records;
  // Nothing takes a Map as an array of its entries, whatever methods a program declares. `[...map]` gives them.
  // A test for null gives the name a value, and reads nothing.
  if (!lowering.updates.has(node) && lowering.mapOf(node)) return fail(node, mapUses);
  // Neither changes the value. A read of a field still has to prove that the index is inside.
  if (ts.isParenthesizedExpression(node)) return recordPath(lowering, node.expression, scope, mode);
  if (ts.isNonNullExpression(node))
    return (ts.isOptionalChain(node) ? optionalPath : recordPath)(lowering, node.expression, scope, mode);
  if (ts.isIdentifier(node)) {
    const binding = valueSymbol(node, checker);
    const path = binding && recordParams.get(binding);
    if (path?.array) lowering.reads(path.name);
    return path;
  }
  // An element chosen from one array can keep that array and a single selected position.
  if (
    stored &&
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    ts.isCallExpression(node.left) &&
    ts.isPropertyAccessExpression(node.left.expression) &&
    node.left.expression.name.text === 'find' &&
    ts.isElementAccessExpression(node.right)
  ) {
    const a = optionalPath(lowering, node.left, scope, mode);
    const b = a?.index && optionalPath(lowering, node.right, scope, mode);
    if (a?.index && b?.index && isElement(a) && isElement(b) && a.name === b.name && !a.optional && !b.optional) {
      const loc = location(node);
      const chosen = withIndex(lowering, a, (index) => ({
        sort: 'number',
        expr: { kind: 'conditional', test: there(lowering, { ...a, index }, loc), yes: index, else: b.index!, loc },
      }));
      return { ...a, index: chosen.expr };
    }
  }
  const map = lowering.entriesOf(node);
  if (map) return map;
  // `xs?.[i]` and `xs?.find(f)`. An array that is missing has no element at -1.
  const skipped = lowering.skipping(node);
  if (skipped && (skipped.link === node || (ts.isCallExpression(node) && skipped.link === node.expression))) {
    const { name, link } = skipped;
    const path = lowering.chain(name, link, () => optionalPath(lowering, node, scope, mode));
    if (!path?.index) return path;
    const loc = location(node);
    const none: Expr = { kind: 'literal', value: -1, loc };
    const test = lowering.isThere(name, loc);
    return { ...path, index: { kind: 'conditional', test, yes: path.index, else: none, loc } };
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression: object, name } = node.expression;
    const map = lowering.mapOf(object);
    if (map) return mapValue(lowering, node, map, scope, mode);
    const records = lowering.isName(object) && recordPath(lowering, object, scope, mode);
    if (
      !records ||
      !records.array ||
      ['every', 'some', 'findIndex', 'findLastIndex', 'map', 'reduce', 'includes', 'indexOf', 'lastIndexOf'].includes(
        name.text,
      )
    )
      return;
    if (!['find', 'findLast', 'at'].includes(name.text) || lowering.chains(node))
      return fail(node, unsupportedCall(name.text));
    // Without a match, the index is -1, where the array has no element.
    const { expr } =
      name.text === 'at'
        ? relativePosition(lowering, node, firstField(records).name, scope, mode)
        : lowering.expression(node, scope, mode, { position: true });
    return elementPath(records, expr);
  }
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  if (counted(node)) return;
  // No property of a Map is an object. See `mapRead`.
  if (ts.isPropertyAccessExpression(node) && lowering.mapOf(node.expression)) return;
  const parent = optionalPath(lowering, node.expression, scope, mode);
  if (!parent) {
    const object = ts.isNonNullExpression(node.expression) ? node.expression.expression : node.expression;
    const made = ts.isCallExpression(object) ? lowering.signatureOf(object.expression)?.fn : undefined;
    if (made?.recordResult || made?.object) fail(object, unboundResult(made));
    return;
  }
  const { name, array } = parent;
  if (array) {
    // The length is a number, which recordValue reads.
    if (ts.isPropertyAccessExpression(node) && !lowering.skips(node) && node.name.text === 'length') return;
    if (lowering.skips(node) || !ts.isElementAccessExpression(node))
      return fail(node, `Read an array of objects by index, as in ${name}[i]. This form is unsupported`);
    const { checker } = lowering;
    if (
      typeof parent.sort !== 'string' &&
      maybeOf(parent.sort) &&
      checker.isArrayType(checker.getNonNullableType(checker.getTypeAtLocation(node)))
    ) {
      // Only integral keys can name a row of a dense array. Represent a
      // non-index by the same absent element as an out-of-bounds read.
      const index = lowering.expression(node.argumentExpression, scope, mode);
      const loc = location(node);
      const yes = convert(index, 'number', node.argumentExpression);
      if (index.sort === 'float64')
        return elementPath(parent, {
          kind: 'conditional',
          test: { kind: 'math', method: 'isSafeInteger', args: [index.expr], loc },
          yes,
          else: { kind: 'literal', value: -1, loc },
          loc,
        });
      return elementPath(parent, yes);
    }
    const at = lowering.expected(node.argumentExpression, scope, mode, 'number');
    return elementPath(parent, at);
  }
  if (ts.isElementAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && !node.questionDotToken) {
    const of = nestedCellSort(lowering, parent, node.expression);
    if (of)
      return {
        ...cellOf(parent, of, lowering.expected(node.argumentExpression, scope, mode, 'number')),
        cellField: node.expression.name.text,
      };
  }
  const row = rowSort(parent.sort);
  if (row && ts.isElementAccessExpression(node)) {
    const cell = cellOf(parent, row, lowering.expected(node.argumentExpression, scope, mode, 'number'));
    return { ...cell, ...(node.questionDotToken && { optional: parent }) };
  }
  if (row && !(ts.isPropertyAccessExpression(node) && node.name.text === 'length')) return fail(node, rowUses);
  const pair = isPair(parent.sort) || (isPairs(parent.sort) && !isLength(node));
  // The length is a number, which recordValue reads.
  if (pair && ts.isPropertyAccessExpression(node) && node.name.text === 'length') return;
  const missable = node.questionDotToken && (parent.nil || (parent.index && isElement(parent)));
  // A string leaf is read by text().
  // A canonical decimal string names the same element as the numeric index.
  const index =
    pair &&
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteral(node.argumentExpression) &&
    /^(0|[1-9]\d*)$/.test(node.argumentExpression.text)
      ? node.argumentExpression.text
      : literalIndex(node);
  const symbolic =
    typeof parent.sort !== 'string' &&
    parent.sort[0]?.name.startsWith('#symbol:') &&
    ts.isElementAccessExpression(node);
  const key = symbolic
    ? symbolField(node.argumentExpression, checker, lowering.constants)
    : lowering.isMap(parent)
      ? ['key', 'value'][Number(index)]
      : pair
        ? index
        : literalKey(node);
  if (pair && key === undefined) return fail(node, pairUses);
  if (key === undefined && checker.isArrayType(checker.getTypeAtLocation(node.expression)))
    return fail(node, innerArray);
  if (key === undefined || typeof parent.sort === 'string') return fail(node, 'Read record fields by name, as in p.x');
  const matching = parent.sort.filter((f) => f.name === key);
  const field = matching.length > 1 && isObject(checker.getTypeAtLocation(node)) ? matching[1] : matching[0];
  if (field?.callback) fail(node, 'A function in a tuple result cannot be read or called');
  // An array of scalars has a name like any other. See `Lowering.irName`.
  if (field?.array && !(stored && (field.when ?? field.nil ?? whenOf(parent)))) {
    if (typeof field.sort === 'string') return;
    lowering.guard(fieldOf(parent, field));
    lowering.reads(name + '.' + key);
  }
  if (field) return { ...fieldOf(parent, field), ...(missable && { optional: parent }) };
  refuseKey(node, parent.sort, key);
  const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
  const type = symbol && checker.getTypeOfSymbol(symbol);
  if (parent.index && type && (scalarUnion(type) || onlyNil(type) || anything(type))) return fail(node, mixedElement);
  const unread = type && resultArray(parent, key, type, checker);
  if (unread) return fail(node, unread);
  const tagged = parent.sort.some((f) => f.tag);
  if (parent.index && type && !tagged && checker.isArrayType(checker.getNonNullableType(type)))
    return fail(node, innerArray);
  const other =
    type && isObject(checker.getNonNullableType(type))
      ? 'An object in a field of a tagged union needs the same type in each member that has the field. Give the function the object as a parameter of its own'
      : 'In a union, give this field the same scalar type in each member that has it, or another name in each';
  return missing(node, symbol, checker, tagged ? other : undefined);
}

/** `m.get(k)` where the values are objects. Without the key there is no entry, and so no value. */
function mapValue(
  lowering: Lowering,
  node: ts.CallExpression,
  map: RecordPath,
  scope: Scope,
  mode: Mode,
): RecordPath | undefined {
  const [key, value] = map.sort as Shape;
  const callee = node.expression as ts.PropertyAccessExpression;
  if (callee.name.text !== 'get' || typeof value!.sort === 'string') return;
  if (lowering.chains(node)) return fail(node, `Expected ${map.name}.get(key)`);
  const keys = arrayOf(key!.sort as Scalar);
  const { expr } = search(lowering, node, scope, mode, `${map.name}[].key`, keys, 'position', true);
  let { parent } = node as ts.Node;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  if (!ts.isNonNullExpression(parent)) {
    const entry = elementPath(map, expr);
    return { ...fieldOf(entry, value!), optional: entry };
  }
  // `m.get(k)!` has to find the key, also where nothing reads a field.
  const loc = location(node);
  const name = lowering.freshCallbackBinding();
  const at: Expr = { kind: 'var', name, loc };
  const found: Expr = { kind: 'binary', op: '>=', left: at, right: { kind: 'literal', value: 0, loc }, loc };
  const check = { expr: found, message: 'Map key may be missing' };
  return fieldOf(elementPath(map, { kind: 'binding', name, value: expr, check, body: at, loc }), value!);
}

/** A claim that reads the first array in a value of this type, for which `read` stands. */
export function claimAbout(read: string, type: ts.Type, checker: ts.TypeChecker): string | undefined {
  if (checker.isArrayType(checker.getNonNullableType(type))) {
    const nil = nilOf(type);
    return `${nil.null || nil.undefined ? `${read} == null || ` : ''}${read}.length >= 0`;
  }
  const [key] = arrayKeys(type, checker).keys();
  return key && claimAbout(`${read}.${key}`, checker.getTypeOfSymbol(type.getProperty(key)!), checker);
}

/**
 * Why an array in the result of a function cannot be read, or one in an object there. Undefined for any other value.
 * Without a type, the field is known to have an array.
 */
function resultArray({ name, claimable }: RecordPath, key: string, type?: ts.Type, checker?: ts.TypeChecker) {
  if (!claimable) return;
  const read = `result${name.slice(name.lastIndexOf('[]') + 2)}.${key}`;
  const claim = type ? claimAbout(read, type, checker!) : `${read}.length >= 0`;
  if (!claim) return;
  return claimable()
    ? `The arrays in this result can be read only if the contract of the function reads one of them. Add a claim to it, such as @ensures ${claim}`
    : 'The arrays in this result cannot be read. That needs a checked function that always returns one object, whose type has no type parameter, and that gives a new object or an object parameter, and not an element of an array';
}

/** Refuse a use of an array in the result of a function whose contract reads none. */
export function refuseUnclaimed(lowering: Lowering, given: ts.Expression, scope: Scope, mode: Mode) {
  const node = plainName(given);
  if (ts.isPropertyAccessExpression(node) && optionalPath(lowering, node.expression, scope, mode)?.claimable)
    optionalPath(lowering, node, scope, mode);
}

const innerArray =
  'Of an array inside an element, only the length can be read in this context, and only if the outer array is a parameter of a function, a filter or slice of one, or a new array with a spread of one. For an indexed read, use a record array parameter with a required scalar list and check both lengths';

/** The way to the element of an array of records at an index. */
export function elementPath({ name, sort, map }: RecordPath, index: Expr): RecordPath {
  return { name: name + '[]', sort, ...maybeOf(sort as Shape), ...(map && { map }), index };
}

/** The same for the element that a loop or a callback visits, whose fields a pattern reads. */
export function visitedPath(records: RecordPath, index: Expr, name: ts.BindingName): RecordPath {
  const path = elementPath(records, index);
  if (path.nil && !ts.isIdentifier(name))
    fail(name, `${canBe('An element', path.nil)}. Give it a name and test it first`);
  return path;
}

const rowUses =
  'An element that is an array itself supports only a read of its length or by index, as in xs[i].length and xs[i][j], and a pattern such as const [a, b] = xs[i]';

/** The sort of the elements of an element that is an array itself. */
export const rowSort = (sort: RecordPath['sort']) => (typeof sort === 'string' ? undefined : sort[0]?.row);

/** A required scalar list of a record in a read-only traversal. The
 * existing length column bounds the read. Missing elements, tags and
 * optional fields need presence checks that an ordinary row does not have. */
function nestedCellSort(lowering: Lowering, path: RecordPath, field: ts.PropertyAccessExpression): Sort | undefined {
  const { checker, fn, policy } = lowering;
  if (
    !path.index ||
    path.nil ||
    path.optional ||
    path.when ||
    path.array ||
    lowering.methods ||
    fn.promise ||
    policy.changes ||
    typeof path.sort === 'string' ||
    !lengthOnly(path.sort) ||
    path.sort[0]?.refinement !== 'uint32' ||
    !fn.records?.some((r) => r.array && !r.map && !r.nil && path.name === r.name + '[].' + field.name.text)
  )
    return;
  const type = checker.getTypeAtLocation(field);
  if (!checker.isArrayType(type)) return;
  const flags = checker.getIndexTypeOfType(type, ts.IndexKind.Number)?.flags ?? 0;
  if (flags & ts.TypeFlags.String) return 'string';
  if (flags & ts.TypeFlags.Boolean) return 'boolean';
  if (flags & ts.TypeFlags.BigInt) return 'bigint';
  if (flags & ts.TypeFlags.Number && policy.defaultSort !== 'float32') return policy.defaultSort;
}

/** The way to an element of a row. See `readField`. */
const cellOf = ({ name, ...row }: RecordPath, of: Sort, cell: Expr): RecordPath => ({
  ...row,
  name: name + '.#cell',
  sort: of,
  cell,
});

/**
 * An element of a row, `xs[i][j]`. No checked function changes a row, so its elements depend only on which array it is
 * and on the position. Two places that hold one array have the same elements.
 */
const readCell = (lowering: Lowering, path: RecordPath, cell: Expr, loc: Location): Expr => {
  const name = arrayName(path.name);
  // A nested list is determined by the enclosing record and the field.
  // Distinct records can share a list, but they need not.
  const field = path.cellField ? '.' + path.cellField : '';
  return withIndex(lowering, path, (index) =>
    once(lowering, { sort: 'number', expr: cell }, ({ expr: at }) => {
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const args = [read(identities(name), index, loc), at];
      const value: Expr = { kind: 'apply', name: '#cell' + field, sort: path.sort as Sort, args, loc };
      const test: Expr = {
        kind: 'binary',
        op: '&&',
        left: { kind: 'binary', op: '<=', left: zero, right: at, loc },
        right: { kind: 'binary', op: '<', left: at, right: read(name + '[]' + field + '.length', index, loc), loc },
        loc,
      };
      return {
        sort: 'number',
        expr: checked(lowering.freshCallbackBinding(), value, test, 'Array index out of bounds', loc),
      };
    }),
  ).expr;
};

/** When a path to an object leads to one, and so to its fields. */
const whenOf = ({ name, state = name, nil, when, kinds }: RecordPath): When | undefined =>
  nil ? whenObject(state, nil, kinds) : when;

export function fieldOf(object: RecordPath, field: Shape[number]): RecordPath {
  const { name, index, optional, claimable } = object;
  const when = field.when ? { ...field.when, tag: name + '.' + field.when.tag } : whenOf(object);
  return {
    name: name + '.' + field.name,
    sort: field.sort,
    ...(index && { index }),
    ...(optional && { optional }),
    ...(claimable && { claimable }),
    ...(when && { when }),
    ...(field.array ? { array: field.array } : field.nil && { nil: field.nil }),
    ...(field.indexed && { indexed: field.indexed }),
  };
}

export const read = (name: string, index: Expr | undefined, loc: Location): Expr =>
  index ? { kind: 'index', name, index, loc } : { kind: 'var', name, loc };

/**
 * An expression that proves that the object which a path leads to is there. Without one, a read of a field would throw.
 * With `outer`, it proves only that the path can be read.
 */
export function reached(
  lowering: Lowering,
  path: RecordPath,
  loc: Location,
  outer = false,
  made: Expr = { kind: 'literal', value: true, loc },
): Expr[] {
  const when = outer ? path.when : whenOf(path);
  if (!when) return [];
  const test = present(when, tagOf(when, path.index, loc));
  return [checked(lowering.freshCallbackBinding(), made, test, onlyIf(path.name, when), loc)];
}

/**
 * How the code around an object that can be null or undefined asks whether there is one: in a comparison with one of
 * them, or by whether the value is true. The object has no value for any other use.
 */
function asked(lowering: Lowering, node: ts.Expression, scope: Scope): 'missing' | 'true' | undefined {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return asked(lowering, parent, scope);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.getText();
    if (/^[!=]==?$/.test(op)) {
      const other = parent.left === node ? parent.right : parent.left;
      return other.kind === ts.SyntaxKind.NullKeyword || isUndefined(lowering, other, scope) ? 'missing' : undefined;
    }
    // Where the object is there, the result is the right operand.
    if (op === '&&' && parent.left === node) return 'true';
    return /^(?:&&|\|\|)$/.test(op) && asked(lowering, parent, scope) ? 'true' : undefined;
  }
  if (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === 'Boolean' &&
    builtIn(lowering.checker.getSymbolAtLocation(parent.expression)?.valueDeclaration)
  )
    return 'true';
  const tests =
    (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isConditionalExpression(parent) && parent.condition === node) ||
    ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
      parent.expression === node) ||
    (ts.isForStatement(parent) && parent.condition === node);
  return tests ? 'true' : undefined;
}

/** The input that says whether there is an object. The object around it has to be there. */
const stateOf = (lowering: Lowering, { name, state, index, when }: RecordPath, loc: Location) =>
  state
    ? read(state, undefined, loc)
    : readField(lowering, { name, sort: 'boolean', ...(index && { index }), ...(when && { when }) }, loc);

/** Whether an object that can be missing is there, and each one before it in a chain such as `a?.b?.c`. */
export function there(lowering: Lowering, path: RecordPath, loc: Location): Expr {
  const { nil, optional, index } = path;
  const state = nil && present(whenOf(path)!, stateOf(lowering, path, loc));
  const own: Expr = !state
    ? inside(path, loc)
    : index && isElement(path)
      ? { kind: 'binary', op: '&&', left: inside(path, loc), right: state, loc }
      : state;
  if (!optional) return own;
  const before = there(lowering, { ...optional, ...(index && { index }) }, loc);
  return { kind: 'binary', op: '&&', left: before, right: own, loc };
}

/** A boolean if a path leads to an object, and otherwise null or undefined, as the path would give. */
export function whether(lowering: Lowering, path: RecordPath, node: ts.Node): { sort: Presence; expr: Expr } {
  const { nil, optional, index } = path;
  const loc = location(node);
  // It has the value itself.
  if (nil === 'unknown') return { sort: nil, expr: stateOf(lowering, path, loc) };
  const parts = nil ? sortParts(nil) : { null: false, undefined: false };
  // An index without an element gives undefined.
  const outside = !!nil && !!index && isElement(path);
  const sort = nullable('boolean', {
    null: parts.null,
    undefined: parts.undefined || !!optional || outside,
  }) as Nullable;
  const own: Typed = nil
    ? { sort: nil, expr: stateOf(lowering, path, loc) }
    : { sort: 'boolean', expr: { kind: 'literal', value: true, loc } };
  const undef: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  const held = convert(own, sort, node);
  const yes: Expr = outside
    ? { kind: 'conditional', test: inside(path, loc), yes: held, else: convert(undef, sort, node), loc }
    : held;
  if (!optional) return { sort, expr: yes };
  const test = there(lowering, { ...optional, ...(index && { index }) }, loc);
  return { sort, expr: { kind: 'conditional', test, yes, else: convert(undef, sort, node), loc } };
}

/** Array.isArray of an optional list field in an array callback tests
 * its presence tag. Require an array declaration before reading the tag. */
export function arrayFieldTest(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker } = lowering;
  if (!mode.inCallback || !isArrayTest(node, checker) || node.arguments.length !== 1) return;
  let name = node.arguments[0]!;
  while (ts.isParenthesizedExpression(name)) name = name.expression;
  if (!ts.isPropertyAccessExpression(name) || ts.isOptionalChain(name)) return;
  const field = checker.getSymbolAtLocation(name.name);
  if (!field || !checker.isArrayType(checker.getNonNullableType(checker.getTypeOfSymbol(field)))) return;
  const path = recordPath(lowering, name, scope, mode);
  if (path?.index && path.nil && path.nil !== 'unknown')
    return { sort: 'boolean', expr: there(lowering, path, location(name)) };
}

/** `p && p.x` for an object that can be missing, which gives the null or undefined. */
export function objectAnd(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return;
  if (allKinds(lowering.checker.getTypeAtLocation(node.left))) return;
  const path = optionalPath(lowering, node.left, scope, mode);
  if (!path || typeof path.sort === 'string' || !(path.nil ?? path.optional) || path.nil === 'unknown') return;
  const left = recordValue(lowering, node.left, scope, mode)!;
  const right = lowering.expression(node.right, scope, mode);
  if (!/^(bigint|number|float64|float32|boolean|string)\b/.test(right.sort)) return;
  const loc = location(node);
  const [a, b] = [left, right].map(({ sort }) => sortParts(sort));
  const sort = nullable(b!.base, { null: a!.null || b!.null, undefined: a!.undefined || b!.undefined });
  const none = (value: null | undefined) =>
    convert({ sort: value === null ? 'null' : 'undefined', expr: { kind: 'literal', value, loc } }, sort, node);
  return {
    sort,
    expr: {
      kind: 'conditional',
      test: present(whenThere('', left.sort as Nullable), left.expr),
      yes: convert(right, sort, node),
      else:
        a!.null && a!.undefined
          ? {
              kind: 'conditional',
              test: { kind: 'binary', op: '===', left: left.expr, right: { kind: 'literal', value: null, loc }, loc },
              yes: none(null),
              else: none(undefined),
              loc,
            }
          : none(a!.null ? null : undefined),
      loc,
    },
  };
}

/** Whether there is an object, for one that can be null or undefined. */
function presence(lowering: Lowering, node: ts.Expression, path: RecordPath, scope: Scope): Typed | undefined {
  const test = asked(lowering, node, scope);
  const { name, nil, optional } = path;
  if (!test) return;
  let id = node;
  while (ts.isParenthesizedExpression(id) || ts.isNonNullExpression(id)) id = id.expression;
  const { checker } = lowering;
  const symbol = ts.isIdentifier(id)
    ? valueSymbol(id, checker)
    : ts.isPropertyAccessExpression(id) && checker.getSymbolAtLocation(id.name);
  const type = symbol ? checker.getTypeOfSymbol(symbol) : checker.getTypeAtLocation(id);
  if (test === 'true' && canBeFalse(type, checker))
    fail(
      node,
      `TypeScript accepts values such as '' and 0 for the type of ${name}, which are false here. Compare it with null or undefined instead`,
    );
  if (!(nil ?? optional)) return;
  const loc = location(node);
  const value = (at: RecordPath): Typed => {
    const { sort, expr } = whether(lowering, at, node);
    if (test === 'missing') return { sort, expr };
    const yes = convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, sort, node);
    return { sort, expr: { kind: 'conditional', test: present(whenThere(name, sort), expr), yes, else: expr, loc } };
  };
  return path.index ? withIndex(lowering, path, (index) => value({ ...path, index })) : value(path);
}

/** The tag that says whether an object has a field. In an array, each element has its own. */
const tagOf = (when: When, index: Expr | undefined, loc: Location) =>
  read(when.tag, when.tag.includes('[]') ? index : undefined, loc);

/** A read of a scalar field. The tag has to say that the object has it. */
export function readField(lowering: Lowering, path: RecordPath, loc: Location): Expr {
  const { name, when, cell } = path;
  if (cell) return readCell(lowering, path, cell, loc);
  if (!when) return read(name, path.index, loc);
  const guarded = (index?: Expr) =>
    checked(
      lowering.freshCallbackBinding(),
      read(name, index, loc),
      present(when, tagOf(when, index, loc)),
      onlyIf(name, when),
      loc,
    );
  // The tag and the field are read at one index, which is evaluated once.
  return path.index ? withIndex(lowering, path, (index) => ({ sort: 'number', expr: guarded(index) })).expr : guarded();
}

/** Whether an object stands for an array of which only the length is known, as in an element. See `lengthsRead`. */
const lengthOnly = (shape: Shape) =>
  shape.length === 1 && !shape[0]!.row && shape[0]!.name === 'length' && shape[0]!.sort === 'number';
const lengthOf = (array: RecordPath, loc: Location): Expr => ({ kind: 'length', name: firstField(array).name, loc });

/** Why an object has no length of an array that the elements of another array need. */
const unreadLength = (arg: ts.Expression, name: string, { index }: RecordPath) =>
  index || !ts.isIdentifier(arg)
    ? innerArray
    : `The code reads the length of ${name} in an element, but nothing reads it in ${arg.text}. Read it first, as in const size = ${arg.text}.${name}.length`;

/** The length of `[]`, or of an array with a name that this code does not change. */
function sizeOf(lowering: Lowering, arg: ts.Expression, source: RecordPath | undefined, scope: Scope) {
  const loc = location(arg);
  if (ts.isArrayLiteralExpression(arg) && !arg.elements.length) return { kind: 'literal', value: 0, loc } as const;
  if (lowering.missing(arg)) return;
  const name = source?.array ? source.name : !source && lowering.isName(arg) ? lowering.irName(arg) : '';
  if (!name || !(source || isArray(scope.get(name)))) return;
  if (lowering.mutable.has(name))
    return fail(arg, 'An object in an array cannot hold a mutable local array. Pass a copy made with map');
  return source ? lengthOf(source, loc) : ({ kind: 'length', name, loc } as const);
}

/** The first field of an array of records. It stands for the array where only the length matters. */
export function firstField({ name, sort }: RecordPath) {
  // An array of scalars that a parse gives.
  if (typeof sort === 'string') return { name, sort: arrayOf(sort as Exclude<Sort, 'object' | 'unknown'>) };
  return fieldArrays(name, sort as Shape)[0]!;
}

/**
 * `p[key]` with a string that names one of several scalar fields: those that the type of the key lists, or else all. The
 * key has to name one of them, so the read finds a field of the object itself. Undefined for any other read.
 */
function chosenField(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
): (Typed & Pick<RecordPath, 'indexed'>) | undefined {
  const { checker } = lowering;
  if (!ts.isElementAccessExpression(node) || literalKey(node) !== undefined) return;
  const optional = lowering.skips(node);
  if (optional && !ts.isIdentifier(node.expression)) return;
  const { argumentExpression: at } = node;
  const given = checker.getTypeAtLocation(at);
  const type = checker.getBaseConstraintOfType(given) ?? given;
  const members = type.isUnion() ? type.types : [type];
  if (!members.every((t) => t.flags & ts.TypeFlags.StringLike)) return;
  const owner = recordPath(lowering, node.expression, scope, mode);
  if (!owner || owner.array || typeof owner.sort === 'string' || owner.sort[0]?.name === '0' || lowering.isMap(owner))
    return;
  if (optional && owner.index) return;
  const names = members.every((t) => t.isStringLiteral()) && new Set(members.map((t) => t.value));
  const known = owner.sort;
  const inherited =
    optional &&
    names &&
    [...names].find((key) => key in Object.prototype && !known.some((field) => field.name === key));
  if (inherited)
    fail(at, `Every object has a member ${inherited}. Declare it explicitly or exclude it from the key type`);
  if (
    optional &&
    !names &&
    !owner.sort.length &&
    checker.getIndexTypeOfType(
      checker.getNonNullableType(checker.getTypeAtLocation(node.expression)),
      ts.IndexKind.String,
    )
  )
    fail(
      at,
      'An unrestricted dictionary key can read an inherited property such as toString or __proto__. Narrow the key to a union of string literals or store the read in a const of type unknown and check its type',
    );
  const fields = owner.sort.filter(({ name }) => !names || names.has(name));
  const sorts = fields.map(({ sort, array }) => (typeof sort === 'string' && !array ? sort : undefined));
  // A field that an index signature gives is known only if code reads it by name.
  if (!sorts.length || (names && sorts.length < names.size) || !sorts.every((sort) => sort !== undefined)) return;
  const sort = sorts.reduce((all, one) => either(all, one, node, fail));
  const loc = location(node);
  const read = (key: Expr, { index }: { index?: Expr }): Expr => {
    const tests = fields.map(({ name }): Expr => ({
      kind: 'binary',
      op: '===',
      left: key,
      right: { kind: 'literal', value: name, loc },
      loc,
    }));
    const values = fields.map((field, i) =>
      convert(
        { sort: sorts[i]!, expr: readField(lowering, fieldOf({ ...owner, ...(index && { index }) }, field), loc) },
        sort,
        node,
      ),
    );
    return checked(
      lowering.freshCallbackBinding(),
      values.reduce((rest, yes, i): Expr => ({ kind: 'conditional', test: tests[i]!, yes, else: rest, loc })),
      tests.reduce((left, right): Expr => ({ kind: 'binary', op: '||', left, right, loc })),
      'The key must name a field of the object',
      loc,
    );
  };
  const chosen = (path: { index?: Expr }) =>
    once(lowering, lowering.expression(at, scope, mode), ({ expr }) => ({ sort, expr: read(expr, path) }));
  const value = owner.index ? withIndex(lowering, owner, (index) => chosen({ index })) : chosen({});
  if (optional && owner.nil) {
    const { base, ...nil } = sortParts(sort);
    const wanted = nullable(base, { ...nil, undefined: true });
    const missing: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
    // Evaluating the key and checking its membership both depend on the receiver being present.
    return {
      sort: wanted,
      expr: {
        kind: 'conditional',
        test: there(lowering, owner, loc),
        yes: convert(value, wanted, node),
        else: convert(missing, wanted, node),
        loc,
      },
      ...(fields.some((f) => f.indexed) && { indexed: true as const }),
    };
  }
  return fields.some((f) => f.indexed) ? { ...value, indexed: true } : value;
}

/**
 * A field that a record parameter leads to, or the length of an array of records. With `whole`, the value only says
 * whether an object is there, so the type of the object says nothing about it.
 */
export function recordValue(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
): (Typed & Pick<RecordPath, 'indexed'> & { whole?: true }) | undefined {
  const loc = location(node);
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') {
    const skips = lowering.skips(node);
    const object = (skips ? optionalPath : recordPath)(lowering, node.expression, scope, mode);
    if (object?.array && !skips)
      return { sort: 'number', expr: { kind: 'length', name: firstField(object).name, loc } };
    if (object && !object.array && isPair(object.sort)) {
      const length: Expr = { kind: 'literal', value: object.sort.length, loc };
      if (skips && object.nil) {
        const sort = nullable('number', { null: false, undefined: true });
        const none: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
        const [yes, other] = [{ sort: 'number' as const, expr: length }, none].map((v) => convert(v, sort, node));
        return {
          sort,
          expr: { kind: 'conditional', test: there(lowering, object, loc), yes: yes!, else: other!, loc },
        };
      }
      return { sort: 'number', expr: reached(lowering, object, loc, false, length)[0] ?? length };
    }
  }
  const chosen = chosenField(lowering, node, scope, mode);
  if (chosen) return chosen;
  const path = optionalPath(lowering, node, scope, mode);
  if (!path) return;
  const { sort, index, optional, indexed } = path;
  if (typeof sort === 'string' && optional) {
    const { base, ...nil } = sortParts(sort);
    const wanted = nullable(base, { ...nil, undefined: true });
    const undef: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
    const given = (at: { index?: Expr }): Typed => ({
      sort: wanted,
      expr: {
        kind: 'conditional',
        test: there(lowering, { ...optional, ...at }, loc),
        yes: convert({ sort, expr: readField(lowering, { ...path, ...at }, loc) }, wanted, node),
        else: convert(undef, wanted, node),
        loc,
      },
    });
    // The index is evaluated once, whether the element exists or not.
    const value = index ? withIndex(lowering, path, (at) => given({ index: at })) : given({});
    // TypeScript leaves undefined out of the type of `r.a?.x`, where only an index signature declares a.
    return { ...value, ...(fromIndex(optional) && { indexed: true as const }) };
  }
  if (typeof sort === 'string') return { sort, expr: readField(lowering, path, loc), ...(indexed && { indexed }) };
  // The value can be a scalar instead of the object, so it has every use of a value of the type unknown.
  if (path.nil === 'unknown' && !optional) return { sort: 'unknown', expr: stateOf(lowering, path, loc) };
  const asks = presence(lowering, node, path, scope);
  if (asks) return { ...asks, whole: true };
  if (optional) return fail(node, optionalScalar);
  if (isPair(sort)) return fail(node, pairUses);
  const choice = node.parent;
  if (
    ts.isBinaryExpression(choice) &&
    choice.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    choice.left === node &&
    ts.isVariableDeclaration(choice.parent)
  ) {
    const { checker } = lowering;
    const keys = readKeys(choice.parent.name, checker);
    const member = checker
      .getNonNullableType(checker.getTypeAtLocation(node))
      .getProperties()
      .find((prop) => keys.has(prop.name) && checker.getTypeOfSymbol(prop).getCallSignatures().length);
    if (member)
      return fail(
        node,
        `A fallback object does not show that ${member.name} always returns the same value for the same arguments without changing anything. Pass it as a separate function parameter with @pure ${member.name} if callers guarantee this`,
      );
  }
  return fail(
    node,
    index || path.array
      ? 'Objects in an array are compared by identity, so they have no value here. Compare an element only with another element, read a field by name, as in xs[i].id, or pass the object or the array directly to a checked function'
      : 'Pass a record directly to a verified function or read its fields by name' +
          (path.nil ? '. The object itself can only be compared with null or undefined, or be a condition' : ''),
  );
}

const fromIndex = (path: RecordPath): boolean =>
  !!path.indexed || (!!path.index && isElement(path)) || (!!path.optional && fromIndex(path.optional));

/** Whether a path is an element itself, not an object that the element holds. */
export const isElement = ({ name }: RecordPath) => name.endsWith('[]');

/** Use the index of an element several times, but evaluate it once. */
export const withIndex = (lowering: Lowering, { index }: RecordPath, body: (index: Expr) => Typed) =>
  once(lowering, { sort: 'number', expr: index! }, ({ expr }) => body(expr));

/** The array of the first field of an element. An element without fields has only its number. */
const firstCell = (name: string, fields: { name: string }[]) => fields[0]?.name ?? identities(arrayName(name));

/** Whether an array has an element at the index of a path. */
export function inside({ name, sort, index }: RecordPath, loc: Location): Expr {
  // The first array of elements that can be missing says which ones are there.
  const array = firstCell(name, leaves(name, sort as Shape));
  const zero: Expr = { kind: 'literal', value: 0, loc };
  return {
    kind: 'binary',
    op: '&&',
    left: { kind: 'binary', op: '<=', left: zero, right: index!, loc },
    right: { kind: 'binary', op: '<', left: index!, right: { kind: 'length', name: array, loc }, loc },
    loc,
  };
}

/**
 * Whether an expression that names an element, such as `xs[i]` or `xs.find(...)`, has a value and is not undefined.
 * Undefined for any other expression. As a condition, the element must have a type that no false value has.
 */
export function hasElement(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, condition = false) {
  const path = optionalPath(lowering, node, scope, mode);
  if (!path?.index || !isElement(path) || path.nil) return;
  const { checker } = lowering;
  if (condition && canBeFalse(checker.getTypeAtLocation(node), checker))
    fail(node, "TypeScript accepts '' or 0 for the type of this object. Compare it with undefined instead");
  return withIndex(lowering, path, (at) => ({ sort: 'boolean', expr: inside({ ...path, index: at }, location(node)) }));
}

/** Whether the left operand of `??` is an object. */
export function hasObject(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr {
  const element = hasElement(lowering, node, scope, mode);
  if (element) return element.expr;
  const path = recordPath(lowering, node, scope, mode);
  if (!path) return fail(node, 'Expected the name of an object or an element of an array to the left of ??');
  const loc = location(node);
  // A scalar is no missing object.
  if (path.nil === 'unknown') {
    const operand = predicate('null|undefined', stateOf(lowering, path, loc), 'unknown')!;
    return { kind: 'unary', op: '!', operand, loc };
  }
  return path.nil ? there(lowering, path, loc) : { kind: 'literal', value: true, loc };
}

/** Whether there is an object, for an element or a path that can be null or undefined. Undefined for the others. */
export function hasAny(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr | undefined {
  const element = hasElement(lowering, node, scope, mode);
  if (element) return element.expr;
  const path = optionalPath(lowering, node, scope, mode);
  if (!path?.nil || path.array || path.nil === 'unknown') return;
  const loc = location(node);
  if (!path.index) return there(lowering, path, loc);
  return withIndex(lowering, path, (index) => ({ sort: 'boolean', expr: there(lowering, { ...path, index }, loc) }))
    .expr;
}

/** A read that obliges the element around an object to exist. */
export const existing = ({ name, sort, nil, index }: RecordPath, loc: Location) =>
  read(firstCell(name, objectLeaves(name, { sort: sort as Shape, ...(nil && { nil }) })), index, loc);

// An entry is a fresh pair. A callback may name it if it observes
// only the key and value, never the identity of the pair itself.
function entryProjections(name: ts.Identifier, checker: ts.TypeChecker) {
  const parameter = name.parent;
  if (!ts.isParameter(parameter) || !ts.isArrowFunction(parameter.parent)) return false;
  const symbol = checker.getSymbolAtLocation(name);
  const escapes = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && valueSymbol(node, checker) === symbol) {
      const access = node.parent;
      return (
        !ts.isElementAccessExpression(access) ||
        access.expression !== node ||
        !['0', '1'].includes(literalIndex(access) ?? '')
      );
    }
    return !!ts.forEachChild(node, escapes);
  };
  return !!symbol && !escapes(parameter.parent.body);
}

/**
 * Let a name, or the names in an object pattern, stand for a record or parts of it. No checked function changes a
 * record, so a read through the name later gives the same value. The index must keep its value too.
 */
export function bindPath(
  lowering: Lowering,
  name: ts.BindingName,
  path: RecordPath,
  scope: Scope,
  defaults?: Stmt[],
): void {
  const { checker, recordParams } = lowering;
  if (ts.isIdentifier(name)) {
    lowering.guard(path);
    // Each read of an entry gives a new array, so a name for one could be compared with another.
    if (typeof path.sort !== 'string' && lowering.isMap(path) && !entryProjections(name, checker))
      fail(name, mapEntries);
    const values = path.array && typeof path.sort === 'string';
    lowering.introduce(name, scope, false, values ? path.name : undefined);
    if (!values) recordParams.set(checker.getSymbolAtLocation(name)!, path);
    return;
  }
  const row = !path.array && rowSort(path.sort);
  if (row) {
    if (!ts.isArrayBindingPattern(name)) return fail(name, rowUses);
    for (const [i, element] of name.elements.entries()) {
      if (ts.isOmittedExpression(element)) continue;
      if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name))
        return fail(element, rowUses);
      const at: Expr = { kind: 'literal', value: i, loc: location(element) };
      bindPath(lowering, element.name, cellOf(path, row, at), scope);
    }
    return;
  }
  const pair = isPair(path.sort) || isPairs(path.sort);
  if (!path.array && (pair || lowering.isMap(path))) {
    const uses = pair ? pairUses : mapEntries;
    if (!ts.isArrayBindingPattern(name) || name.elements.length > path.sort.length) return fail(name, uses);
    for (const [i, element] of name.elements.entries()) {
      if (ts.isOmittedExpression(element)) continue;
      if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) return fail(element, uses);
      const field = isPairs(path.sort)
        ? (path.sort as Shape).find((f) => f.name === String(i))
        : (path.sort as Shape)[i];
      if (field?.callback) fail(element, 'Skip the function in the tuple pattern');
      bindPath(lowering, element.name, fieldOf(path, field ?? fail(element, uses)), scope);
    }
    return;
  }
  if (ts.isArrayBindingPattern(name) || typeof path.sort === 'string' || path.array)
    return fail(name, 'Expected an object pattern for an object with fields');
  for (const element of name.elements) {
    if (element.dotDotDotToken && defaults && ts.isIdentifier(element.name)) {
      const source = ts.isVariableDeclaration(name.parent) && name.parent.initializer;
      const binding = source && ts.isIdentifier(source) && checker.getSymbolAtLocation(source)?.valueDeclaration;
      if (
        !binding ||
        !ts.isParameter(binding) ||
        binding.parent !== lowering.declaration ||
        lowering.methods ||
        path.index ||
        path.when ||
        path.nil ||
        path.optional ||
        checker.getTypeAtLocation(source).isTypeParameter() ||
        checker.getTypeAtLocation(source).isClass()
      )
        return fail(element, 'Use rest on a plain object parameter with required scalar fields');
      const loc = location(element);
      lowering.fn.spread = loc;
      const omitted = new Set(name.elements.filter((part) => !part.dotDotDotToken).map(propertyKey));
      const sort = path.sort.filter((field) => !omitted.has(field.name));
      const copy = lowering.freshCallbackBinding();
      for (const field of sort) {
        if (
          typeof field.sort !== 'string' ||
          field.array ||
          field.optional ||
          field.when ||
          field.indexed ||
          field.collection
        )
          return fail(element, 'Use rest on a plain object parameter with required scalar fields');
        const key = copy + '.' + field.name;
        scope.set(key, field.sort);
        defaults.push({
          kind: 'const',
          name: key,
          expr: readField(lowering, fieldOf(path, field), loc),
          loc,
          calls: true,
        });
      }
      bindPath(lowering, element.name, { name: copy, sort }, scope);
      continue;
    }
    if (
      element.dotDotDotToken ||
      (element.initializer && !defaults) ||
      (element.propertyName && !ts.isIdentifier(element.propertyName))
    )
      fail(element, 'Name each field in this pattern, without rest elements, defaults or computed keys');
    const field = boundField(path, path.sort, element, checker);
    if (field.nil && !ts.isIdentifier(element.name))
      fail(element, `${field.name} can be null or undefined. Give it a name and test it first`);
    const part = fieldOf(path, field);
    if (!element.initializer || !defaults) {
      bindPath(lowering, element.name, part, scope, defaults);
      continue;
    }
    if (typeof part.sort !== 'string' || part.array) return fail(element, scalarDefault);
    const value = { sort: part.sort, expr: readField(lowering, part, location(element)) };
    defaults.push(bindDefault(lowering, element, value, scope));
  }
}

/** The field of a record that an element of a pattern reads, whether the function uses the name or not. */
export function boundField(path: RecordPath, shape: Shape, element: ts.BindingElement, checker: ts.TypeChecker) {
  const key = propertyKey(element);
  const field = shape.find((f) => f.name === key);
  if (field) return field;
  refuseKey(element, shape, key);
  const symbol = checker.getTypeAtLocation(element.parent).getProperty(key);
  const type = symbol && checker.getTypeOfSymbol(symbol);
  if (path.index && type && (scalarUnion(type) || anything(type))) return fail(element, mixedElement);
  const unread = type && resultArray(path, key, type, checker);
  if (unread) return fail(element, unread);
  return missing(element, symbol, checker);
}

export function onlyReadsLength(name: ts.Identifier, root: ts.Node, checker: ts.TypeChecker) {
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol) return false;
  let seen = false;
  const other = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node !== name && valueSymbol(node, checker) === symbol) {
      const access = node.parent;
      seen = true;
      return (
        !ts.isPropertyAccessExpression(access) ||
        access.expression !== node ||
        access.name.text !== 'length' ||
        writtenUse(access)
      );
    }
    return !!ts.forEachChild(node, other);
  };
  return !other(root) && seen;
}

/** Project a conditional array to its length only if every use reads that field.
 * The singleton arm still evaluates its element under the original guard.
 */
function chosenLength(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const { checker } = lowering;
  const choice = d.initializer;
  if (
    !choice ||
    !ts.isConditionalExpression(choice) ||
    !ts.isIdentifier(d.name) ||
    d.type ||
    !(d.parent.flags & ts.NodeFlags.Const)
  )
    return;
  const { whenTrue: single, whenFalse: field } = choice;
  if (
    !ts.isArrayLiteralExpression(single) ||
    single.elements.length !== 1 ||
    !ts.isPropertyAccessExpression(single.elements[0]!) ||
    !ts.isPropertyAccessExpression(field) ||
    !checker.isArrayType(checker.getTypeAtLocation(field))
  )
    return;
  if (!onlyReadsLength(d.name, d.parent.parent.parent, checker)) return;
  const value = recordValue(lowering, field, scope, executable);
  if (value?.sort !== 'unknown') return;
  const test = lowering.condition(choice.condition, scope, executable);
  const item = lowering.expression(single.elements[0]!, scope, executable);
  const loc = location(choice);
  const yes: Expr = {
    kind: 'binding',
    name: lowering.freshCallbackBinding(),
    value: item.expr,
    body: { kind: 'literal', value: 1, floating: true, loc },
    loc,
  };
  const no: Expr = {
    kind: 'convert',
    target: 'float64',
    operand: { kind: 'lengthOf', operand: value.expr, array: true, loc },
    loc,
  };
  const name = lowering.freshCallbackBinding();
  bindPath(lowering, d.name, { name, sort: [{ name: 'length', sort: 'float64' }] }, scope);
  scope.set(name + '.length', 'float64');
  return [{ kind: 'const', name: name + '.length', expr: { kind: 'conditional', test, yes, else: no, loc }, loc }];
}

/** `const item = xs[i]`, `const { price } = xs[i]` or `const margin = view.margin`. Undefined if the value is no record. */
export function recordLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const init = d.initializer!;
  if (
    ts.isConditionalExpression(init) &&
    ts.isIdentifier(d.name) &&
    ts.isIdentifier(init.whenTrue) &&
    isUndefined(lowering, init.whenFalse, scope) &&
    (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
  ) {
    const path = recordPath(lowering, init.whenTrue, scope, executable);
    if (
      path &&
      typeof path.sort !== 'string' &&
      !path.index &&
      !path.array &&
      !path.when &&
      path.nil &&
      path.nil !== 'unknown' &&
      sortParts(path.nil).undefined
    ) {
      checkFields(lowering.checker, init, lowering.checker.getTypeAtLocation(d.name));
      const loc = location(d);
      const state = '#' + d.pos + d.name.text;
      const test = lowering.condition(init.condition, scope, executable);
      const yes = stateOf(lowering, path, loc);
      const absent = convert({ sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } }, path.nil, init);
      bindPath(lowering, d.name, { ...path, state }, scope);
      scope.set(state, path.nil);
      return [{ kind: 'const', name: state, expr: { kind: 'conditional', test, yes, else: absent, loc }, loc }];
    }
  }
  const cast = extraCast(d, lowering.checker);
  if (cast) {
    const root = recordPath(lowering, cast.source, scope, executable);
    if (root && !root.index && !root.nil && !root.array && typeof root.sort !== 'string') {
      const shape = root.sort;
      if (cast.names.every((name) => shape.some((f) => f.name === name && f.sort === 'unknown'))) {
        bindPath(lowering, d.name, root, scope);
        return [];
      }
    }
  }
  // Do not use the index signature for a key that could name an inherited property.
  if (
    ts.isIdentifier(d.name) &&
    d.type?.kind === ts.SyntaxKind.UnknownKeyword &&
    d.parent.flags & ts.NodeFlags.Const &&
    ts.isElementAccessExpression(init) &&
    init.questionDotToken &&
    ts.isIdentifier(init.expression) &&
    ts.isIdentifier(init.argumentExpression)
  ) {
    const { checker } = lowering;
    const owner = recordPath(lowering, init.expression, scope, executable);
    if (
      owner &&
      !owner.array &&
      !owner.index &&
      typeof owner.sort !== 'string' &&
      !lowering.isMap(owner) &&
      checker.getIndexTypeOfType(
        checker.getNonNullableType(checker.getTypeAtLocation(init.expression)),
        ts.IndexKind.String,
      )
    ) {
      const loc = location(init);
      const read: Expr = {
        kind: 'external',
        receiver: '',
        loc,
        args: [lowering.expected(init.argumentExpression, scope, executable, 'string')],
        spec: {
          name: '',
          params: [{ name: 'key', sort: 'string' }],
          fields: new Set(),
          float64: true,
          sort: 'unknown',
          requires: [],
          ensures: [],
        },
      };
      const missing = convert({ sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } }, 'unknown', init);
      const name = lowering.introduce(d.name, scope, true);
      scope.set(name, 'unknown');
      return [
        {
          kind: 'const',
          name,
          loc,
          expr: owner.nil
            ? { kind: 'conditional', test: there(lowering, owner, loc), yes: read, else: missing, loc }
            : read,
        },
      ];
    }
  }
  const length = chosenLength(lowering, d, scope);
  if (length) return length;
  const path = optionalPath(lowering, d.initializer!, scope, executable, true);
  const pattern = !ts.isIdentifier(d.name);
  if (!path || (typeof path.sort === 'string' && !path.array)) return;
  // The data of a parse result, which is there only if its tag says so.
  const { when, ...data } = path;
  const parsed = when && !isNullable(when.sort);
  if (path.array && !(parsed || ts.isPropertyAccessExpression(d.initializer!))) return;
  // Uses of the name take its fields from its type. An annotation or a cast could say that a getter is a field.
  if (!path.array) checkFields(lowering.checker, d.initializer!, lowering.checker.getTypeAtLocation(d.name));
  else if (path.optional) fail(d.initializer!, optionalScalar);
  const fixed = (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  // A let holds the position of an element, which an assignment replaces. See `elementAssign`.
  const stored = !fixed && !pattern && !!path.index && isElement(path);
  // A let pattern takes copies. Changes to the locals must never write through to the tuple.
  if (
    d.parent.flags & ts.NodeFlags.Let &&
    ts.isArrayBindingPattern(d.name) &&
    !d.type &&
    !ts.getJSDocType(d) &&
    !path.index &&
    !path.nil &&
    !path.when &&
    !path.optional &&
    !path.array &&
    isPair(path.sort)
  ) {
    const made: Stmt[] = [];
    for (const [i, item] of d.name.elements.entries()) {
      if (ts.isOmittedExpression(item)) continue;
      const field = path.sort.at(i);
      if (
        !field ||
        field.array ||
        typeof field.sort !== 'string' ||
        field.refinement ||
        !ts.isIdentifier(item.name) ||
        item.initializer ||
        item.dotDotDotToken
      )
        return fail(item, 'Use plain names for the scalar elements of a tuple in a let pattern');
      const name = lowering.introduce(item.name, scope, true);
      const loc = location(item);
      scope.set(name, field.sort);
      made.push({ kind: 'let', name, expr: readField(lowering, fieldOf(path, field), loc), loc, calls: true });
    }
    return made;
  }
  if (!fixed && !stored)
    fail(
      d,
      pattern
        ? 'Names for the fields of an object must be const'
        : `A name for an object${path.index ? ' in an array' : ''} must be const`,
    );
  const { optional, ...known } = path;
  if (optional) return behindOptional(lowering, d, known, optional, scope);
  // Each use of a name reads the field, and proves that the tag allows it.
  if (!path.index) {
    const at = location(d);
    // The tag has to allow all reads here, because a read of an array has no check of it.
    if (parsed) {
      bindPath(lowering, d.name, data, scope);
      const made: Expr = { kind: 'literal', value: true, loc: at };
      const test = present(when, read(when.tag, undefined, at));
      const expr = checked(lowering.freshCallbackBinding(), made, test, onlyIf(path.name, when), at);
      return [{ kind: 'const', name: '#checked', expr, loc: at }];
    }
    const defaults: Stmt[] = [];
    bindPath(lowering, d.name, path, scope, defaults);
    const checks = reached(lowering, path, at, !pattern).map((expr) => ({
      kind: 'const' as const,
      name: '#checked',
      expr,
      loc: at,
    }));
    return [...checks, ...defaults];
  }
  const { index: expr } = path;
  // The variables in the index can change while the name is in use.
  const loc = location(d);
  // A counterexample shows the position that a let holds, under the name of the local.
  const index: Expr = { kind: 'var', name: stored ? `#${d.pos}${d.name.getText()}#index` : '#index' + d.pos, loc };
  const made: Stmt[] = [{ kind: stored ? 'let' : 'const', name: index.name, expr, loc }];
  const found = kept(lowering, { ...path, index }, d, scope, made);
  bindPath(lowering, d.name, found, scope);
  if (stored) {
    scope.set(index.name, 'number');
    reassigned.add(lowering.checker.getSymbolAtLocation(d.name)!);
  }
  // The element can be missing until a field of it is read.
  if (ts.isIdentifier(d.name) && isElement(path)) return made;
  for (const own of reached(lowering, found, loc, !pattern))
    made.push({ kind: 'const', name: '#checked', expr: own, loc });
  return [...made, { kind: 'const', name: '#checked', expr: existing(found, loc), loc }];
}

/**
 * The way to the object of a path that a new name gets. If its array changes later, the object at that place, or none,
 * is kept in an array of its own, for which `made` gets the statements.
 */
function kept(lowering: Lowering, path: RecordPath, node: ts.Node, scope: Scope, made: Stmt[]): RecordPath {
  const base = path.name.slice(0, path.name.indexOf('[]'));
  if (!lowering.mutable.has(base)) return path;
  const loc = location(node);
  const { nil, when } = path;
  const own = '#kept' + lowering.freshCallbackBinding();
  const renamed = (name: string) => own + name.slice(base.length);
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const next: Expr = { kind: 'binary', op: '+', left: path.index!, right: { kind: 'literal', value: 1, loc }, loc };
  const id = { name: identities(base), sort: 'bigint' as const };
  const there: Expr = {
    kind: 'binary',
    op: '&&',
    left: { kind: 'binary', op: '<=', left: zero, right: path.index!, loc },
    right: { kind: 'binary', op: '<', left: path.index!, right: { kind: 'length', name: id.name, loc }, loc },
    loc,
  };
  const bound = (yes: Expr): Expr => ({ kind: 'conditional', test: there, yes, else: zero, loc });
  const fields = objectLeaves(path.name, { sort: path.sort as Shape, ...(nil && { nil }) });
  // The field that says whether the object is there can be one of an object around it.
  const tag = when ? [{ name: when.tag, sort: when.sort }] : [];
  for (const { name, sort } of [...fields, ...tag, id]) {
    scope.set(renamed(name), arrayOf(sort as Exclude<Sort, 'object' | 'unknown'>));
    const expr: Expr = { kind: 'slice', name, from: bound(path.index!), to: bound(next), loc };
    made.push({ kind: 'const', name: renamed(name), expr, loc });
  }
  return {
    ...path,
    name: renamed(path.name),
    index: zero,
    ...(when && { when: { ...when, tag: renamed(when.tag) } }),
  };
}

/** `const b = a?.b`. The object is there if each one before it is, which another local remembers. */
export function behindOptional(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  path: RecordPath,
  optional: RecordPath,
  scope: Scope,
): Stmt[] {
  if (!ts.isIdentifier(d.name)) return fail(d.initializer!, optionalScalar);
  const loc = location(d);
  const made: Stmt[] = [];
  const at: { index?: Expr } = {};
  if (path.index) {
    at.index = { kind: 'var', name: '#index' + d.pos, loc };
    made.push({ kind: 'const', name: at.index.name, expr: path.index, loc });
  }
  const { sort, expr } = whether(lowering, { ...path, ...at, optional }, d.initializer!);
  const state = `#${d.pos}${d.name.text}`;
  const found = path.index ? kept(lowering, { ...path, ...at }, d, scope, made) : path;
  bindPath(lowering, d.name, { ...found, nil: sort, state }, scope);
  scope.set(state, sort);
  return [...made, { kind: 'const', name: state, expr, loc }];
}

/** The names that `let` gives to an element of an array of records. */
const reassigned = new WeakSet<ts.Symbol>();

/**
 * `best = xs[i]` for a name that `let best = xs[0]` declares. The name stands for a position in that one array, so the
 * new object has to be an element of it. A position outside the array stands for undefined. Undefined for any other
 * assignment.
 */
export function elementAssign(lowering: Lowering, node: ts.BinaryExpression, scope: Scope): Stmt[] | undefined {
  const { checker, recordParams } = lowering;
  const { left, right } = node;
  const symbol = ts.isIdentifier(left) ? checker.getSymbolAtLocation(left) : undefined;
  const path = symbol && reassigned.has(symbol) ? recordParams.get(symbol) : undefined;
  if (!path || path.index?.kind !== 'var') return;
  const loc = location(node);
  if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) fail(node, 'Only = can give an object a new name');
  let value = right;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (isUndefined(lowering, value, scope))
    return [{ kind: 'assign', name: path.index.name, expr: { kind: 'literal', value: -1, loc }, loc }];
  const given = optionalPath(lowering, value, scope, executable);
  if (
    !given?.index ||
    given.optional ||
    !isElement(given) ||
    given.name !== path.name ||
    given.nil ||
    JSON.stringify(given.sort) !== JSON.stringify(path.sort)
  )
    return fail(
      right,
      'Expected an object of the same array, such as xs[i] or the result of xs.find(...), or undefined',
    );
  return [{ kind: 'assign', name: path.index.name, expr: given.index, loc }];
}

/** The name that a chain of reads starts from. */
function rootOf(node: ts.Expression): ts.Expression {
  let root = node;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isNonNullExpression(root) ||
    ts.isParenthesizedExpression(root)
  )
    root = root.expression;
  return root;
}

/** Whether an expression is a record parameter or is read from one. Nothing is reported. */
export function ofRecord(lowering: Lowering, node: ts.Expression): boolean {
  const root = rootOf(node);
  return ts.isIdentifier(root) && !!recordPath(lowering, root, new Map(), executable);
}

/** Reject a write to a record parameter, which the caller would see, or to an object or an array of objects in a local. */
export const changedRecord = (node: ts.Expression, checker: ts.TypeChecker): never => {
  const parameter = isStored(rootOf(node), checker);
  return fail(
    node,
    `${parameter ? 'Object parameter ' : ''}${node.getText()} is changed here, but a checked function can only read it. ${parameter ? 'Return the new value' : 'Make a new object, or build a new array with push'} instead`,
  );
};

/** Say why a name that a destructured parameter binds has no value here. */
export function missingBinding(lowering: Lowering, id: ts.Identifier) {
  const { checker } = lowering;
  const element = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (!element || !ts.isBindingElement(element)) return;
  const field = checker.getTypeAtLocation(element.parent).getProperty(propertyKey(element));
  missing(id, field, checker);
}

/**
 * `const merged = { min: 0, ...options }`: the scalar fields of a new object that copies named objects. The type of a
 * copied object can leave out a field that it has, so an earlier field stays known only if that type declares it too. An
 * optional field that reads as undefined can be absent, which keeps the earlier value, or be there and replace it.
 */
export function mergedLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const literal = d.initializer && strip(d.initializer);
  if (!literal || !ts.isObjectLiteralExpression(literal) || lowering.methods) return;
  if (!literal.properties.some(ts.isSpreadAssignment)) return;
  if (!ts.isIdentifier(d.name) || (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    return fail(d, 'An object with a spread needs a const with a name');
  const made: Stmt[] = [];
  let fields = new Map<string, Typed & { optional?: true }>();
  const name = `#merged${d.pos}`;
  const keep = ({ sort, expr }: Typed): Typed => {
    const own = `${name}part${made.length}`;
    made.push({ kind: 'const', name: own, expr, loc: expr.loc });
    return { sort, expr: { kind: 'var', name: own, loc: expr.loc } };
  };
  for (const p of literal.properties) {
    const loc = location(p);
    if (!ts.isSpreadAssignment(p)) {
      const [key, value] = namedField(p);
      fields.delete(key);
      if (isObject(lowering.checker.getTypeAtLocation(value)) || isFunctionValue(strip(value)))
        for (const expr of effects(lowering, value, scope, executable)) keep({ sort: 'number', expr });
      else fields.set(key, keep(lowering.expression(value, scope, executable)));
      continue;
    }
    const source = strip(p.expression);
    if (lowering.checker.getTypeAtLocation(source).flags & ts.TypeFlags.TypeParameter)
      return fail(
        p,
        'A type parameter can have inherited or non-enumerable fields that a spread omits. Copy the required fields explicitly and return their declared type',
      );
    const path = ts.isIdentifier(source) ? recordPath(lowering, source, scope, executable) : undefined;
    if (!path || typeof path.sort === 'string' || path.array || path.index || path.optional || path.when)
      return fail(p, 'Spread an object parameter or a const with an object by its name, as in { min: 0, ...options }');
    if ([isPair, isPairs].some((is) => is(path.sort)) || lowering.isMap(path))
      return fail(p, 'Spread an object with declared fields. This one has any number of keys');
    lowering.fn.spread = loc;
    const undefinedValue: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
    const object = path.nil ? there(lowering, path, loc) : undefined;
    const next: typeof fields = new Map();
    for (const field of path.sort) {
      const { sort } = field;
      if (typeof sort !== 'string' || sort === 'object') continue;
      if (field.array || field.collection || field.nil || field.when) continue;
      // Used only where the object is there.
      const own = keep({ sort, expr: read(fieldOf(path, field).name, undefined, loc) });
      const prior = fields.get(field.name);
      const missable = field.optional ?? field.indexed;
      const absent = object ?? missable;
      if (!absent) {
        next.set(field.name, own);
        continue;
      }
      const other = prior ?? undefinedValue;
      const wide = either(sort, other.sort, p, fail);
      const tests: Expr[] = object ? [object] : [];
      // Nothing says whether a field is there that reads as undefined.
      if (missable && prior)
        tests.push({
          kind: 'binary',
          op: '||',
          left: { kind: 'binary', op: '!==', left: own.expr, right: undefinedValue.expr, loc },
          right: { kind: 'apply', name: '#present', sort: 'boolean', args: [], fresh: true, loc },
          loc,
        });
      const value: Expr = tests.reduceRight(
        (yes, test): Expr => ({ kind: 'conditional', test, yes, else: convert(other, wide, p), loc }),
        convert(own, wide, p),
      );
      const optional = !prior || prior.optional;
      next.set(field.name, { ...keep({ sort: wide, expr: value }), ...(optional && { optional }) });
    }
    fields = next;
  }
  const sort: Shape = [...fields].map(([key, field]) => ({
    name: key,
    sort: field.sort,
    ...(field.optional && { optional: true as const }),
    // TypeScript leaves the undefined of a field that replaces a default out of its type.
    ...(sortParts(field.sort).undefined && { indexed: true as const }),
  }));
  for (const [key, field] of fields) {
    scope.set(`${name}.${key}`, field.sort);
    made.push({ kind: 'const', name: `${name}.${key}`, expr: field.expr, loc: location(d) });
  }
  bindPath(lowering, d.name, { name, sort }, scope);
  return made;
}

/** A map callback can copy its element or a field of that element before replacing fields. */
function mappedSpread(node: ts.ObjectLiteralExpression) {
  const spread = node.properties[0];
  if (!spread || !ts.isSpreadAssignment(spread)) return;
  let body: ts.Node = node;
  while (ts.isPropertyAssignment(body.parent)) body = body.parent.parent;
  while (ts.isParenthesizedExpression(body.parent)) body = body.parent;
  const arrow = body.parent;
  if (!ts.isArrowFunction(arrow) || arrow.body !== body || !ts.isCallExpression(arrow.parent)) return;
  const call = arrow.parent.expression;
  if (!ts.isPropertyAccessExpression(call) || call.name.text !== 'map') return;
  let root = spread.expression;
  while (ts.isPropertyAccessExpression(root) && !root.questionDotToken) root = root.expression;
  if (!arrow.parameters.length) return;
  const parameter = arrow.parameters[0]!.name;
  if (ts.isIdentifier(parameter) && ts.isIdentifier(root) && root.text === parameter.text) return spread;
}

const returnedSpread = (node: ts.ObjectLiteralExpression) =>
  ts.isReturnStatement(node.parent) && node.properties.some(ts.isSpreadAssignment);
const namedField = (p: ts.ObjectLiteralElementLike): [name: string, value: ts.Expression] => {
  if ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || !dataName(p.name))
    return fail(p, 'Expected a named data field, as in { x: p.x }. Spread, methods and computed names are unsupported');
  return [p.name.text, ts.isPropertyAssignment(p) ? p.initializer : p.name];
};
export const dataFields = (literal: ts.ObjectLiteralExpression) => literal.properties.map(namedField);

/** A nested literal may add one optional field on the true arm of a conditional. */
function conditionalField(node: ts.ObjectLiteralExpression) {
  if (!ts.isPropertyAssignment(node.parent)) return;
  const spreads = node.properties.filter(ts.isSpreadAssignment);
  if (spreads.length !== 1) return;
  const choice = strip(spreads[0]!.expression);
  if (!ts.isConditionalExpression(choice)) return;
  const yes = strip(choice.whenTrue);
  const no = strip(choice.whenFalse);
  if (
    !ts.isObjectLiteralExpression(yes) ||
    yes.properties.length !== 1 ||
    !ts.isObjectLiteralExpression(no) ||
    no.properties.length
  )
    return;
  const added = namedField(yes.properties[0]!);
  const fields = node.properties.map((p) => (ts.isSpreadAssignment(p) ? added : namedField(p)));
  if (fields.some((field) => field !== added && field[0] === added[0])) return;
  return { value: added[1], test: choice.condition, fields };
}

/** The values in a new array with a fixed length, by index. */
export const pairValues = (literal: ts.ArrayLiteralExpression) =>
  literal.elements.map((value, i): [name: string, value: ts.Expression] =>
    ts.isSpreadElement(value) || ts.isOmittedExpression(value)
      ? fail(value, 'Write each element of an array with a fixed length, as in [a, b]')
      : [String(i), value],
  );

/** Whether an expression is a parameter, or a property that the type of one declares as data. Reading it has no effect. */
function isStored(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isPropertyAccessExpression(node))
    return (
      !node.questionDotToken &&
      !!checker
        .getSymbolAtLocation(node.name)
        ?.declarations?.every(
          (d) => (ts.isPropertySignature(d) || ts.isMethodSignature(d)) && !platformFile(d.getSourceFile()),
        ) &&
      isStored(node.expression, checker)
    );
  if (!ts.isIdentifier(node)) return false;
  let from = valueSymbol(node, checker)?.valueDeclaration;
  while (from && ts.isBindingElement(from)) from = from.parent.parent;
  return !!from && ts.isParameter(from);
}

/** The deepest object in a chain of properties that has inputs. Nothing is reported for a part without one. */
function objectOf(lowering: Lowering, node: ts.Expression): RecordPath | undefined {
  if (!ts.isPropertyAccessExpression(node)) return recordPath(lowering, node, new Map(), executable);
  const object = objectOf(lowering, node.expression);
  const field = typeof object?.sort === 'string' ? undefined : object?.sort.find((f) => f.name === node.name.text);
  return object && field && typeof field.sort !== 'string' ? fieldOf(object, field) : object;
}

/** The names in a chain of properties, from the parameter on. */
function steps(node: ts.Expression, checker: ts.TypeChecker): NonNullable<Fn['copied']>[number] {
  if (!ts.isPropertyAccessExpression(node)) return [{ name: node.getText() }];
  const symbol = ts.isIdentifier(node.expression) && valueSymbol(node.expression, checker);
  // The other members of a union can lack the field.
  const union = symbol && checker.getTypeOfSymbol(symbol).isUnion();
  const field = checker.getSymbolAtLocation(node.name)!;
  const optional = union || !!(field.flags & ts.SymbolFlags.Optional);
  const nil = nullable(undefined, nilOf(checker.getTypeOfSymbol(field))) as Nullable;
  return [...steps(node.expression, checker), { name: node.name.text, optional, ...(nil && { nil }) }];
}

const computed = (d: ts.Declaration) => ts.isAccessor(d) || ts.isAutoAccessorPropertyDeclaration(d);
const plain = (field: ts.Symbol) =>
  !(field.flags & ts.SymbolFlags.Accessor) &&
  !field.declarations?.some((d) => computed(d) || platformFile(d.getSourceFile()));

/**
 * Check that each field that a parameter declares as data is data in the type of the argument. TypeScript accepts a
 * getter there, which would run in the called function, and hides one behind a type that leaves out an optional field.
 * With `elements`, both are arrays of such objects. With 'each', only the argument is one.
 */
export function checkFields(
  checker: ts.TypeChecker,
  arg: ts.Expression,
  wanted: ts.Type,
  elements: boolean | 'each' = false,
) {
  const seen = new Map<ts.Type, Set<ts.Type>>();
  let left = 1000;
  // The object types that a value can have.
  const objects = (type: ts.Type) =>
    (type.isUnion() ? type.types : [type])
      .map((t) => checker.getBaseConstraintOfType(t) ?? t)
      .flatMap((t) => (t.isUnion() ? t.types : [t]))
      .filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)));
  const fields = (type: ts.Type) =>
    type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)
      ? checker.getPropertiesOfType(type).filter(plain)
      : [];
  const refuse = (name: string) =>
    fail(
      arg,
      `The type of this object does not declare ${name} as a plain field, so reading it could run a getter. Pass a new object with the values`,
    );
  function compare(given: ts.Type, want: ts.Type, path: string) {
    if (isAny(given) && !isAny(want))
      fail(
        arg,
        `The type of ${path.slice(0, -1) || 'this argument'} is any, which TypeScript accepts for every other type. Write the type of the value`,
      );
    if (given === want || seen.get(want)?.has(given)) return;
    seen.set(want, (seen.get(want) ?? new Set()).add(given));
    for (const to of objects(want))
      for (const field of fields(to))
        for (const from of objects(given)) {
          // A value of a union has the fields of the member that it fits.
          if (want.isUnion() && !checker.isTypeAssignableTo(from, to)) continue;
          const found = checker.getPropertyOfType(from, field.name);
          if (!found || !plain(found)) return refuse(path + field.name);
          if (--left < 0)
            fail(arg, 'The types of the argument and the parameter have too many nested fields to compare');
          compare(checker.getTypeOfSymbol(found), checker.getTypeOfSymbol(field), path + field.name + '.');
        }
  }
  function visit(node: ts.Expression, want: ts.Type, path: string): void {
    // A cast in a comment does not change the object.
    if (ts.isParenthesizedExpression(node)) {
      compare(checker.getTypeAtLocation(node), want, path);
      return visit(node.expression, want, path);
    }
    // The type of a choice can leave out what only one of the values has.
    const either = choiceOf(node);
    if (either) return [either.yes, either.no].forEach((value) => visit(value, want, path));
    const given = checker.getTypeAtLocation(node);
    if (!ts.isObjectLiteralExpression(node)) {
      compare(given, want, path);
      // The objects before it in the chain can have a cast too.
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isNonNullExpression(node))
        visit(node.expression, checker.getTypeAtLocation(node.expression), '');
      return;
    }
    // An object that fits some members of a union has the tag of one of them, so the others are never read.
    const members = objects(want);
    const fitting = members.filter((to) => checker.isTypeAssignableTo(given, to));
    const explicit =
      returnedSpread(node) || mappedSpread(node)
        ? node.properties.filter((p) => !ts.isSpreadAssignment(p)).map(namedField)
        : (conditionalField(node)?.fields ?? dataFields(node));
    for (const [name, value] of explicit)
      for (const to of fitting.length ? fitting : members) {
        const field = checker.getPropertyOfType(to, name);
        if (field) visit(value, checker.getTypeOfSymbol(field), path + name + '.');
      }
  }
  if (!elements) return visit(arg, wanted, '');
  // An array of records can only be passed by name.
  const element = (type: ts.Type) =>
    checker.getIndexTypeOfType(checker.getNonNullableType(type), ts.IndexKind.Number) ??
    fail(arg, 'The type of the elements of this array is not known here. Declare the type of the array');
  compare(element(checker.getTypeAtLocation(arg)), elements === 'each' ? wanted : element(wanted), '');
}

/** The expressions that can fail or call a function in the value of a field that the callee does not read. */
function effects(lowering: Lowering, value: ts.Expression, scope: Scope, mode: Mode): Expr[] {
  if (ts.isParenthesizedExpression(value)) return effects(lowering, value.expression, scope, mode);
  if (ts.isObjectLiteralExpression(value))
    return dataFields(value).flatMap(([, inner]) => effects(lowering, inner, scope, mode));
  if (ts.isArrayLiteralExpression(value)) {
    // Copying one ordinary array preserves its length. Other iterables can run user code.
    const [first] = value.elements;
    if (value.elements.length === 1 && ts.isSpreadElement(first!)) {
      const array = first.expression;
      if (ts.isIdentifier(array) && isArray(scope.get(lowering.irName(array))))
        return effects(lowering, array, scope, mode);
    }
    return value.elements.flatMap((inner) => effects(lowering, inner, scope, mode));
  }
  if (
    ts.isNewExpression(value) &&
    !value.arguments?.length &&
    ts.isIdentifier(value.expression) &&
    (value.expression.text === 'Map' || value.expression.text === 'Set') &&
    platformGlobal(value.expression, lowering.checker)
  )
    return [];
  // Nothing can call the function, because no checked function reads the field.
  if (ts.isArrowFunction(value)) return [];
  if (isStored(value, lowering.checker)) {
    if (!ts.isPropertyAccessExpression(value)) return [];
    (lowering.fn.copied ??= []).push(steps(value, lowering.checker));
    const object = objectOf(lowering, value.expression);
    return object ? reached(lowering, object, location(value)) : [];
  }
  const binding = ts.isIdentifier(value) && valueSymbol(value, lowering.checker);
  if (binding && lowering.ghosts.has(binding) && !lowering.proofContext(mode))
    fail(value, 'Ghost values cannot affect executable code');
  // A local function declaration is already initialized. Imports could still be in a cycle.
  const fn = binding && binding.valueDeclaration;
  if (fn && ts.isFunctionDeclaration(fn) && fn.body && fn.parent === value.getSourceFile()) return [];
  const path = recordPath(lowering, value, scope, mode);
  // The index can fail, and so can a read of a field where the array has no such element.
  if (path?.index && typeof path.sort !== 'string')
    return [isElement(path) ? path.index : existing(path, location(value))];
  if (path && !path.index) return reached(lowering, path, location(value), true);
  if (ts.isIdentifier(value) && scope.has(lowering.irName(value))) return [];
  return [lowering.expression(value, scope, mode).expr];
}

/** An entry count can include keys absent from the declared fields. Use a fresh array length even after a truthiness filter. */
export function countedEntries(node: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'length' || ts.isOptionalChain(node)) return;
  let entries = node.expression;
  const call = counted(node);
  if (call && call.expression.name.text === 'filter') {
    const [callback] = call.arguments;
    if (
      !callback ||
      call.arguments.length !== 1 ||
      !ts.isArrowFunction(callback) ||
      callback.modifiers?.length ||
      callback.parameters.length !== 1 ||
      !ts.isIdentifier(callback.body)
    )
      return;
    const param = callback.parameters[0]!;
    if (
      param.initializer ||
      param.dotDotDotToken ||
      !ts.isArrayBindingPattern(param.name) ||
      param.name.elements.length !== 2 ||
      !ts.isOmittedExpression(param.name.elements[0]!)
    )
      return;
    const item = param.name.elements[1]!;
    if (
      !ts.isBindingElement(item) ||
      item.initializer ||
      item.dotDotDotToken ||
      !ts.isIdentifier(item.name) ||
      callback.body.text !== item.name.text
    )
      return;
    entries = call.expression.expression;
  }
  if (
    !ts.isCallExpression(entries) ||
    !ts.isPropertyAccessExpression(entries.expression) ||
    entries.expression.name.text !== 'entries' ||
    !platformGlobal(entries.expression.expression, checker) ||
    entries.expression.expression.text !== 'Object'
  )
    return;
  return entries;
}
export function entryCount(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const entries = countedEntries(node, lowering.checker);
  if (!entries) return;
  const keys = objectKeys(lowering, entries, scope, mode, true);
  if (keys) return { sort: 'number', expr: { kind: 'count', array: keys.expr, loc: location(node) } };
}

/** Whether the call makes an array of keys. A for-of loop can also bind the corresponding unknown values. */
export function isObjectKeys(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const { expression: object, name } = node.expression;
  if (
    !['keys', 'getOwnPropertyNames', 'values', 'entries'].includes(name.text) ||
    !ts.isIdentifier(object) ||
    object.text !== 'Object'
  )
    return false;
  if (!platformGlobal(object, checker)) return false;
  if (
    name.text !== 'keys' &&
    name.text !== 'getOwnPropertyNames' &&
    !(ts.isForOfStatement(node.parent) && node.parent.expression === node)
  )
    fail(
      node,
      `Object.${name.text} is unsupported here. Iterate over it directly with for...of, and check the type of each value`,
    );
  return true;
}

export function keysAlias(lowering: Lowering, node: ts.CallExpression) {
  const value =
    ts.isIdentifier(node.expression) &&
    namedConstant(node.expression, lowering.checker, lowering.constants)?.initializer;
  return !!value && builtinAlias(value, lowering.checker)?.getText() === 'Object.keys';
}

/** The array of `Object.keys(o)` for an object that a parameter leads to. */
export function objectKeys(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode, countEntries = false) {
  if (!ts.isCallExpression(node)) return;
  const alias = keysAlias(lowering, node);
  if (!countEntries && !alias && !isObjectKeys(node, lowering.checker)) return;
  if (lowering.proofContext(mode) || mode.loopTest || mode.inCallback)
    fail(
      node,
      'Object.keys is unsupported in a contract, a loop condition or a callback. Store the keys in a const first',
    );
  const loc = location(node);
  const object = node.arguments.length === 1 && !ts.isOptionalChain(node) && node.arguments[0];
  const keys = (checks: Expr[]) => ({ sort: 'string[]' as const, expr: { kind: 'keys', checks, loc } satisfies Expr });
  const sort = object && ts.isIdentifier(object) ? scope.get(lowering.irName(object)) : undefined;
  const keysOnly =
    alias ||
    (ts.isPropertyAccessExpression(node.expression) &&
      ['keys', 'getOwnPropertyNames'].includes(node.expression.name.text));
  if (isArray(sort) && keysOnly)
    fail(
      node,
      'Object.keys on an array needs every index to be an enumerable own property and no extra enumerable string keys. The array type alone does not guarantee this. Use length to count elements',
    );
  if (sort === 'unknown' && object && ts.isIdentifier(object) && !lowering.methods && keysOnly) {
    const value = lowering.expression(object, scope, mode);
    if (value.sort === 'unknown') {
      const name = lowering.freshCallbackBinding();
      const test = predicate('object', { kind: 'var', name, loc }, 'unknown')!;
      return keys([
        {
          kind: 'binding',
          name,
          value: value.expr,
          check: { expr: test, message: 'The value may not be an object' },
          body: { kind: 'literal', value: true, loc },
          loc,
        },
      ]);
    }
  }
  // Every value but null and undefined has an array of keys.
  if (keysOnly && isGeneric(sort) && ['null', 'undefined'].every((nil) => excluded(sort).includes(nil)))
    return keys([]);
  const path = object && recordPath(lowering, object, scope, mode);
  if (!path || path.array || typeof path.sort === 'string')
    return fail(
      node,
      'Object.keys needs an object whose type lists its fields or has an index signature: a parameter, a field of one, an element of an array or a value of a type parameter that extends object. The keys of an array and of a value of any other type are unsupported',
    );
  if (!keysOnly) {
    const type = lowering.checker.getNonNullableType(lowering.checker.getTypeAtLocation(object));
    for (const arm of type.isUnion() ? type.types : [type])
      if (arm.getProperties().some((field) => !plain(field)))
        fail(object, 'Enumerating values can run a getter. Use Object.keys and read plain fields by name');
  }
  return keys(path.index ? [existing(path, loc)] : reached(lowering, path, loc));
}

/**
 * `'k' in p` or `p.hasOwnProperty('k')`. A type leaves out members that an object can have, and an optional field can be
 * there with the value undefined. So all that is known is that a field with another value is there.
 */
export function memberTest(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker } = lowering;
  let object: ts.Expression | undefined;
  let key: ts.Expression | undefined;
  const own =
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'hasOwn' &&
    platformGlobal(node.expression.expression, checker) &&
    node.expression.expression.text === 'Object' &&
    node.arguments.length === 2 &&
    !ts.isOptionalChain(node);
  if (own) [object, key] = [strip(node.arguments[0]!), strip(node.arguments[1]!)];
  else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword)
    [key, object] = [strip(node.left), strip(node.right)];
  else if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'hasOwnProperty' &&
    node.arguments.length === 1 &&
    !ts.isOptionalChain(node) &&
    builtIn(checker.getSymbolAtLocation(node.expression.name)?.valueDeclaration)
  )
    [object, key] = [strip(node.expression.expression), strip(node.arguments[0]!)];
  const path = object && recordPath(lowering, object, scope, mode);
  if (!path || path.array || path.map || typeof path.sort === 'string') return;
  if (path.literalKeys && ts.isBinaryExpression(node) && key && ts.isStringLiteral(key) && mode.inContract) {
    const index = path.literalKeys.indexOf(key.text);
    if (index >= 0)
      return { sort: 'boolean', expr: { kind: 'var', name: path.name + '.@has' + index, loc: location(node) } };
  }
  // A field may exist even if it reads as undefined. Keep that choice for this parameter and call.
  const { fn } = lowering;
  const choice =
    ts.isBinaryExpression(node) &&
    key &&
    ts.isStringLiteralLike(key) &&
    object &&
    ts.isIdentifier(object) &&
    !fn.heap &&
    !fn.promise &&
    !fn.spec &&
    !fn.trusted &&
    !path.index &&
    !path.nil &&
    !path.when &&
    fn.records?.some((r) => r.name === path.name) &&
    path.sort.some((f) => f.name === key!.text && f.optional && !f.array && typeof f.sort === 'string')
      ? '#has:' + path.name + '.' + key.text
      : undefined;
  if (choice && mode.inContract && !mode.inCallback) {
    const choices = (fn.presenceChoices ??= []);
    if (!choices.includes(choice)) choices.push(choice);
  }
  const stable = choice && fn.presenceChoices?.includes(choice);
  if ((!stable && lowering.proofContext(mode)) || mode.loopTest || mode.inCallback)
    fail(
      node,
      'A test whether an object has a member is unsupported in a contract, a loop condition or a callback. Compare the field with undefined',
    );
  if (
    ts.isBinaryExpression(node) &&
    takesScalar(checker.getNonNullableType(checker.getTypeAtLocation(object!)), checker)
  )
    fail(
      object!,
      'TypeScript accepts a scalar such as a string for this type, so a member of an object cannot be tested',
    );
  const variable =
    (own || ts.isBinaryExpression(node)) && ts.isIdentifier(key!)
      ? lowering.expected(key!, scope, mode, 'string')
      : undefined;
  if (!variable && !ts.isStringLiteralLike(key!))
    return fail(key!, 'Name the member with a text, as in "min" in options');
  const text = ts.isStringLiteralLike(key!) ? key.text : undefined;
  const loc = location(node);
  const literal = (value: boolean | undefined): Expr => ({ kind: 'literal', value, loc });
  const either: Expr = stable
    ? { kind: 'var', name: choice, loc }
    : {
        kind: 'external',
        receiver: '',
        spec: { name: '', params: [], fields: new Set(), float64: true, sort: 'boolean', requires: [], ensures: [] },
        args: [],
        loc,
      };
  const field = path.sort.find(({ name }) => name === text);
  let expr: Expr = either;
  // The object can inherit the field, for example a class from another one.
  if (field && ts.isBinaryExpression(node) && !field.array && !field.when && !field.nil) {
    const { sort } = field;
    const value = readField(lowering, fieldOf(path, field), loc);
    const missing =
      sort === 'unknown'
        ? predicate('undefined', value, 'unknown')!
        : typeof sort === 'string' && sortParts(sort).undefined
          ? ({ kind: 'binary', op: '===', left: value, right: literal(undefined), loc } satisfies Expr)
          : literal(false);
    expr = { kind: 'conditional', test: missing, yes: either, else: literal(true), loc };
  }
  // A static method evaluates its receiver argument before the key.
  if (own && variable)
    expr = { kind: 'binding', name: lowering.freshCallbackBinding(), value: variable, body: expr, loc };
  // Both throw without an object.
  for (const value of path.index ? [existing(path, loc)] : reached(lowering, path, loc))
    expr = { kind: 'binding', name: lowering.freshCallbackBinding(), value, body: expr, loc };
  // Evaluate a variable key before the receiver. It can name an inherited or undeclared field.
  if (!own && variable)
    expr = { kind: 'binding', name: lowering.freshCallbackBinding(), value: variable, body: expr, loc };
  return { sort: 'boolean', expr };
}

/** The arm that a call now passes, if the argument is one such as `c ? a : b`. */
export const armOf = (lowering: Lowering, node: ts.Expression) => lowering.arms.get(node) ?? node;

/** The fields with an input. An object in which the called function can read nothing has none. */
const withInput = (shape: Shape) =>
  shape.filter(({ sort, nil }) => typeof sort === 'string' || !!nil || inputsOf('', sort).length > 0);

// A record argument is a record parameter (or nested field) with at least the
// expected fields, or a fresh literal. Literal values are lowered in source
// order, then arranged in parameter order. The defaults are in the pattern of
// a destructured parameter. An optional field that a literal leaves out is
// undefined. `unread` gets the values that have no input, which the caller
// still evaluates.
export function recordArgument(
  lowering: Lowering,
  arg: ts.Expression,
  all: Shape,
  scope: Scope,
  mode: Mode,
  pattern?: ts.BindingName,
  unread: Expr[] = [],
  from?: RecordPath,
): Expr[] {
  const loc = location(arg);
  const shape = withInput(all);
  const element = (name: string) =>
    pattern && ts.isObjectBindingPattern(pattern) ? pattern.elements.find((e) => propertyKey(e) === name) : undefined;
  const absent: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  const not = (operand: Expr): Expr => ({ kind: 'unary', op: '!', operand, loc });
  const guarded = (value: Expr, test: Expr, message: string) =>
    checked(lowering.freshCallbackBinding(), value, test, message, loc);
  // The called function cannot read a field that its tag excludes, so any value stands for it.
  const unused = (name: string, sort: Sort | Shape, when: When, tag: Expr, nil?: Nullable): Expr[] =>
    (typeof sort === 'string' ? [{ sort }] : objectLeaves(name, { sort, ...(nil && { nil }) })).map((input) =>
      guarded(
        padding(input.sort, loc),
        not(present(when, tag)),
        `The argument needs the field ${name}, with the type of the parameter, if ${when.tag} is ${tagValues(when)}`,
      ),
    );
  // TypeScript has checked the shape, but int, float64 and float32 are all number there.
  const scalar = (source: RecordPath, name: string, sort: Sort, when?: When): Expr => {
    const field = typeof source.sort === 'string' ? undefined : source.sort.find((f) => f.name === name);
    const tag = when && scalar(source, when.tag, when.sort);
    if (name === 'length' && sort === 'number' && isPair(source.sort))
      return { kind: 'literal', value: source.sort.length, loc };
    // A field that takes several kinds of values has the requirement that this is one of them. A field that has several
    // is proved to have the kind of the parameter.
    const { base } = sortParts(sort);
    const same = (own: Sort) =>
      sort === 'unknown' ||
      sortParts(own).base === base ||
      (own === 'unknown' && ['bigint', 'boolean', 'float64', 'string'].includes(base!));
    if (!field || typeof field.sort !== 'string' || !same(field.sort)) {
      if (tag) return unused(name, sort, when, tag)[0]!;
      // Its type can leave out an optional field that the object has.
      if (!field) return fail(arg, `The type of the argument needs a field ${name} of a supported type`);
      return fail(arg, 'Record argument needs field ' + name + ' of type ' + sort);
    }
    const path = fieldOf(source, field);
    // A test before the call can exclude a missing value, which the type of the record does not show.
    const given = { sort: field.sort, expr: read(path.name, path.index, loc) };
    const own = sort === 'unknown' ? convert(given, sort, arg) : narrowTo(given, sort).expr;
    // The called function only reads it where its own tag allows that.
    const value: Expr =
      tag && sort !== field.sort
        ? { kind: 'conditional', test: present(when, tag), yes: own, else: padding(sort, loc), loc }
        : own;
    if (!path.when) return value;
    const test = present(path.when, tagOf(path.when, path.index, loc));
    const needed: Expr = tag ? { kind: 'binary', op: '||', left: not(present(when, tag)), right: test, loc } : test;
    return guarded(value, needed, onlyIf(path.name, path.when));
  };
  const project = (source: RecordPath, want: Shape): Expr[] =>
    withInput(want).flatMap(({ name, sort, nil, when, array, optional, refinement, cases, absentInMember }) => {
      // A union member need not declare the other members' fields. Structural
      // typing still allows the object to have an arbitrary value there.
      if (
        absentInMember &&
        optional &&
        sort === 'unknown' &&
        !array &&
        !when &&
        !refinement &&
        !cases &&
        typeof source.sort !== 'string' &&
        !source.sort.some((field) => field.name === name) &&
        !lowering.proofContext(mode) &&
        !mode.inCallback &&
        !mode.quantified &&
        !mode.loopTest
      ) {
        return [
          {
            kind: 'external',
            receiver: '',
            spec: {
              name: '',
              params: [],
              fields: new Set<string>(),
              float64: true,
              sort: 'unknown',
              requires: [],
              ensures: [],
            },
            args: [],
            loc,
          } satisfies Expr,
        ];
      }
      if (typeof sort === 'string' && !array) return [scalar(source, name, sort, when)];
      const field =
        typeof source.sort === 'string'
          ? undefined
          : (source.sort.find((f) => f.name === name && typeof f.sort === 'object') ??
            source.sort.find((f) => f.name === name));
      const tag = when && scalar(source, when.tag, when.sort);
      if (tag && typeof field?.sort !== 'object') return unused(name, sort, when, tag, nil);
      if (array) {
        if (!field?.array || whenOf(source))
          return fail(
            arg,
            resultArray(source, name) ??
              `The type of the argument needs an array ${name} of a supported type in an object that is always there. Give a parameter, the result of a function or an object literal in this place`,
          );
        const from = fieldOf(source, field);
        const values = () => {
          lowering.reads(from.name);
          return arraysArgument(lowering, from, sort, arg);
        };
        return nil ? missableArray(lowering, from.name, nil, values, arg) : values();
      }
      const shape = sort as Shape;
      const ofLength = lengthOnly(shape);
      if (!field)
        return fail(
          arg,
          (ofLength && (resultArray(source, name) ?? unreadLength(arg, name, source))) ||
            `The type of the argument needs a field ${name} of a supported type`,
        );
      const object = fieldOf(source, field);
      if (field.array && ofLength) {
        if (field.nil || whenOf(source))
          return fail(arg, `The code reads the length of ${name} in an element, so ${name} cannot be missing here`);
        const there: Typed = { sort: 'boolean', expr: { kind: 'literal', value: true, loc } };
        return [...(nil ? [convert(there, nil, arg)] : []), lengthOf(object, loc)];
      }
      const values = nil
        ? pathInputs(lowering, arg, object, { sort: shape, nil }, scope, mode)
        : project(object, shape);
      if (!tag) return values;
      const inputs = objectLeaves(name, { sort: shape, ...(nil && { nil }) });
      return values.map((yes, i): Expr => ({
        kind: 'conditional',
        test: present(when, tag),
        yes,
        else: padding(inputs[i]!.sort, loc),
        loc,
      }));
    });
  const source = from ?? recordPath(lowering, arg, scope, mode);
  const size = lengthOnly(shape) && sizeOf(lowering, arg, source, scope);
  if (size) return [size];
  if (source?.array) return fail(arg, 'Expected an object, not an array');
  if (source) {
    unread.push(...reached(lowering, source, loc));
    if (isPair(all) && isPairs(source.sort)) {
      const left = readField(lowering, fieldOf(source, (source.sort as Shape)[0]!), loc);
      const right: Expr = { kind: 'literal', value: all.length, loc };
      const fits: Expr = { kind: 'binary', op: '===', left, right, loc };
      unread.push(guarded({ kind: 'literal', value: true, loc }, fits, otherLength));
    } else if (isPair(all) && source.sort.length !== all.length) fail(arg, otherLength);
    // No input proves that the element is there if the called function reads none of its keys.
    if (source.index && !shape.length) unread.push(existing(source, loc));
    return project(source, shape);
  }
  const arms = eitherObject(lowering, arg, scope, mode, unread, (value, own) =>
    recordArgument(lowering, value, all, scope, mode, pattern, own),
  );
  if (arms) return arms;
  const made = ts.isCallExpression(arg) && lowering.signatureOf(arg.expression)?.fn;
  if (made && (made.object || made.recordResult)) fail(arg, unboundResult(made));
  const local = isPair(all) && lowering.isName(arg) && !lowering.isSet(arg) ? lowering.irName(arg) : '';
  const elements = scope.get(local);
  if (isArray(elements)) {
    // Only a direct return outside finally can expose the final values without
    // a later write. A callee could keep the array or return an alias.
    const final =
      ts.isReturnStatement(arg.parent) &&
      ts.findAncestor(arg, ts.isFunctionLike) === lowering.declaration &&
      !ts.findAncestor(arg, (node) => ts.isTryStatement(node) && !!node.finallyBlock);
    if (lowering.mutable.has(local) && !final)
      fail(
        arg,
        'A mutable local array needs a direct return outside try/finally for a fixed length. Use a new one, as in [p[0], p[1]]',
      );
    const size = (value: number): Expr => ({ kind: 'literal', value, loc });
    // A cast can give the array this type.
    const fits: Expr = {
      kind: 'binary',
      op: '===',
      left: { kind: 'length', name: local, loc },
      right: size(all.length),
      loc,
    };
    unread.push(
      checked(lowering.freshCallbackBinding(), { kind: 'literal', value: true, loc }, fits, otherLength, loc),
    );
    return shape.map(({ sort }, i) => {
      const expr: Expr = { kind: 'index', name: local, index: size(i), loc };
      return convert({ sort: elementSort(elements), expr }, sort as Sort, arg);
    });
  }
  const scalars = shape.every((f) => typeof f.sort === 'string' && !f.array && !f.optional && !f.when && !f.nil);
  const names = shape.map(({ name }) => name);
  const held =
    scalars && !mode.inContract ? lowering.methods?.returnedFields?.(lowering, arg, names, scope) : undefined;
  if (held) return held.map((value, i) => convert(value, shape[i]!.sort as Sort, arg));
  const pairs = isPairs(all);
  const pair = (isPair(all) || pairs) && ts.isArrayLiteralExpression(arg);
  if (!pair && !ts.isObjectLiteralExpression(arg))
    return fail(
      arg,
      isPair(all) || pairs
        ? 'Expected a new array such as [a, b], or the name of a parameter or a result with a fixed length'
        : 'Expected a record parameter or a fresh record literal',
    );
  if (ts.isObjectLiteralExpression(arg) && returnedSpread(arg)) {
    // The parameter must declare every result field that survives projection.
    // An optional field may be absent and leave a previous value in place.
    const values = new Map<string, Expr>();
    const flat = (fields: Shape) => fields.every((f) => typeof f.sort === 'string' && !f.when && !f.array && !f.nil);
    for (const p of arg.properties) {
      if (ts.isSpreadAssignment(p)) {
        const id = p.expression;
        const symbol = ts.isIdentifier(id) && lowering.checker.getSymbolAtLocation(id);
        const source = symbol && lowering.recordParams.get(symbol);
        const fields = source && source.sort;
        if (
          !source ||
          !fields ||
          !symbol.valueDeclaration ||
          !ts.isParameter(symbol.valueDeclaration) ||
          source.array ||
          source.nil ||
          source.index ||
          typeof fields === 'string' ||
          !flat(fields) ||
          !flat(all) ||
          !all.every((f) => fields.some((g) => g.name === f.name))
        )
          fail(p, 'Spread a record parameter with all the required scalar result fields');
        lowering.fn.spread = location(p);
        for (const field of shape) {
          const prior = values.get(field.name);
          if (prior && fields.some((f) => f.name === field.name && f.optional))
            fail(p, 'An optional spread field can leave an earlier value in place');
          if (prior) unread.push(prior);
          values.set(field.name, scalar(source, field.name, field.sort as Sort));
        }
      } else {
        const [name, value] = namedField(p);
        const field = shape.find((f) => f.name === name);
        if (!field && shape.some((f) => f.optional) && ts.isSpreadAssignment(arg.properties.at(-1)!)) {
          unread.push(lowering.expression(value, scope, mode).expr);
          continue;
        }
        if (!field || typeof field.sort !== 'string' || field.array) fail(p, 'Expected a scalar result field');
        const prior = values.get(name);
        if (prior) unread.push(prior);
        values.set(name, convert(lowering.expression(value, scope, mode), field.sort, value));
      }
    }
    return shape.map((f) => values.get(f.name)!);
  }
  const conditional = ts.isObjectLiteralExpression(arg) ? conditionalField(arg) : undefined;
  const spread = ts.isObjectLiteralExpression(arg) && mappedSpread(arg);
  const given = pair
    ? pairValues(arg)
    : spread
      ? (arg as ts.ObjectLiteralExpression).properties.slice(1).map(namedField)
      : (conditional?.fields ?? dataFields(arg as ts.ObjectLiteralExpression));
  if (pair && !pairs && given.length !== all.length) fail(arg, otherLength);
  const values = new Map<string, Expr[]>();
  if (spread) {
    const copied = recordPath(lowering, spread.expression, scope, mode);
    if (!copied || !copied.index || copied.array || copied.nil || copied.when || typeof copied.sort === 'string')
      fail(spread, 'Spread a required object of the mapped element');
    lowering.fn.spread = location(spread);
    for (const field of shape) {
      if (given.some(([key]) => key === field.name)) continue;
      const original = copied.sort.find((f) => f.name === field.name);
      if (
        !original ||
        original.optional ||
        original.when ||
        original.array ||
        original.indexed ||
        original.nil ||
        field.optional ||
        field.when ||
        field.array ||
        field.nil ||
        typeof field.sort !== 'string'
      )
        fail(spread, 'Only required scalar fields can be copied from a mapped element');
      values.set(field.name, [scalar(copied, field.name, field.sort)]);
    }
  }
  const selected = new Map<string, Shape[number]>();
  if (pairs) values.set('length', [{ kind: 'literal', value: given.length, loc }]);
  for (const [name, part] of given) {
    const value = armOf(lowering, part);
    const matching = shape.filter((f) => f.name === name);
    const field =
      matching.length > 1 && isObject(lowering.checker.getTypeAtLocation(value)) ? matching[1] : matching[0];
    if (field?.callback) {
      if (!ts.isArrowFunction(value)) fail(value, 'Return an inline function at this tuple index');
      values.set(name, []);
      continue;
    }
    if (field && matching.length > 1) selected.set(name, field);
    if (conditional && part === conditional.value) {
      if (!field?.optional || typeof field.sort !== 'string' || field.array || field.when || element(name)?.initializer)
        fail(part, 'A conditional spread needs an optional scalar field');
      values.set(name, [
        {
          kind: 'conditional',
          test: lowering.condition(conditional.test, scope, mode),
          yes: convert(lowering.expression(part, scope, mode), field.sort, part),
          else: convert(absent, field.sort, part),
          loc: location(part),
        },
      ]);
      continue;
    }
    // The default also replaces undefined.
    if (element(name)?.initializer && isUndefined(lowering, value, scope)) continue;
    if (!field) {
      unread.push(...effects(lowering, value, scope, mode));
      continue;
    }
    values.set(
      name,
      field.array
        ? arrayArgument(lowering, value, field, scope, mode)
        : typeof field.sort === 'string'
          ? [convert(lowering.expression(value, scope, mode), field.sort, value)]
          : field.nil
            ? nullableArgument(lowering, value, { name, sort: field.sort, nil: field.nil }, scope, mode, unread, loc)
            : recordArgument(lowering, value, field.sort, scope, mode, element(name)?.name, unread),
    );
  }
  return shape.flatMap((field) => {
    const { name, sort, nil, optional, when, array } = field;
    const given = selected.has(name) && selected.get(name) !== field ? undefined : values.get(name);
    if (given) return given;
    if (optional && array)
      return noArray(
        lowering,
        undefined,
        nil!,
        arraysOf('', sort).map((own) => own.sort),
        scope,
        arg,
      )!;
    if (optional && nil)
      return nullableArgument(lowering, undefined, { name, sort: sort as Shape, nil }, scope, mode, unread, loc);
    if (optional) return [convert(absent, sort as Sort, arg)];
    if (when) return unused(name, sort, when, values.get(when.tag)![0]!, nil);
    const initial = element(name)?.initializer;
    if (!initial)
      return fail(
        arg,
        `The declaration does not show whether the field ${name} has a default. Pass a value that is not undefined`,
      );
    if (array && ts.isArrayLiteralExpression(initial))
      return [
        {
          kind: 'elements',
          values: initial.elements.map((value) => lowering.expected(value, new Map(), mode, 'string')),
          sort: 'string[]',
          loc: location(initial),
        } as Expr,
      ];
    return [lowering.expected(initial, new Map(), mode, sort as Sort)];
  });
}

/** `test ? a : b`, or the choice that `a ?? b` or `a && b` makes by whether there is an `a`, its test. */
export function choiceOf(
  given: ts.Expression,
): { test: ts.Expression; yes: ts.Expression; no: ts.Expression; op?: '??' | '&&' } | undefined {
  let node = given;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isConditionalExpression(node)) return { test: node.condition, yes: node.whenTrue, no: node.whenFalse };
  if (!ts.isBinaryExpression(node)) return;
  const { left, right } = node;
  const { kind } = node.operatorToken;
  if (kind === ts.SyntaxKind.QuestionQuestionToken) return { test: left, yes: left, no: right, op: '??' };
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return { test: left, yes: right, no: left, op: '&&' };
  return;
}

/** The inputs for a choice between two objects, where only the values of one arm are evaluated. */
function eitherObject(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  mode: Mode,
  unread: Expr[],
  lower: (value: ts.Expression, unread: Expr[]) => Expr[],
): Expr[] | undefined {
  const choice = choiceOf(given);
  if (!choice) return;
  const loc = location(given);
  const test =
    choice.op === '??' ? hasAny(lowering, choice.test, scope, mode) : lowering.condition(choice.test, scope, mode);
  if (!test) return;
  const either = (yes: Expr, no: Expr): Expr => ({ kind: 'conditional', test, yes, else: no, loc });
  const nothing: Expr = { kind: 'literal', value: true, loc };
  const [a, b]: [Expr[], Expr[]] = [[], []];
  const [yes, no] = [lower(choice.yes, a), lower(choice.no, b)];
  const asked = (value: Expr): Expr => ({
    kind: 'binding',
    name: lowering.freshCallbackBinding(),
    value,
    body: nothing,
    loc,
  });
  unread.push(...a.map((value) => either(asked(value), nothing)), ...b.map((value) => either(nothing, asked(value))));
  return yes.map((value, i) => either(value, no[i]!));
}

/** What says that there is an object. If the value can be a scalar instead, it is one of which nothing else is known. */
function someObject(nil: Presence, node: ts.Node): Expr {
  const loc = location(node);
  if (nil !== 'unknown') return convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, nil, node);
  const result: Expr = { kind: 'var', name: 'result', loc };
  const ensures = [predicate('object', result, nil)!];
  // Any other expression with such a type can give a function that has the fields.
  if (ts.isObjectLiteralExpression(node))
    ensures.push({ kind: 'test', test: 'typeof', of: 'object', operand: result, loc });
  const spec = { name: '', params: [], fields: new Set<string>(), float64: true, sort: nil, requires: [], ensures };
  return { kind: 'external', receiver: '', spec, args: [], loc };
}

/**
 * The inputs of a parameter that can be null or undefined: whether there is an object, and its fields. The called
 * function reads no field without one, so any value stands for it.
 */
export function nullableArgument(
  lowering: Lowering,
  arg: ts.Expression | undefined,
  { name, sort, nil }: { name: string; sort: Shape; nil?: Presence },
  scope: Scope,
  mode: Mode,
  unread: Expr[],
  at: Location,
  from?: RecordPath,
): Expr[] {
  const inputs = leaves(name, sort);
  let value = arg;
  while (value && ts.isParenthesizedExpression(value)) value = value.expression;
  const none = value?.kind === ts.SyntaxKind.NullKeyword;
  if (!value || none || isUndefined(lowering, value, scope)) {
    const loc = value ? location(value) : at;
    const given: Typed = {
      sort: none ? 'null' : 'undefined',
      expr: { kind: 'literal', value: none ? null : undefined, loc },
    };
    return [convert(given, nil!, value ?? lowering.declaration), ...inputs.map((input) => padding(input.sort, loc))];
  }
  const source = from ?? recordPath(lowering, value, scope, mode);
  if (source) return pathInputs(lowering, value, source, { sort, nil: nil! }, scope, mode, unread);
  const arms = eitherObject(lowering, value, scope, mode, unread, (chosen, own) =>
    nullableArgument(lowering, chosen, { name, sort, nil }, scope, mode, own, at),
  );
  if (arms) return arms;
  if (nil === 'unknown' && !ts.isObjectLiteralExpression(value)) {
    const { sort: own, expr } = lowering.expression(value, scope, mode);
    return [convert({ sort: own, expr }, nil, value), ...inputs.map((input) => padding(input.sort, expr.loc))];
  }
  return [someObject(nil!, value), ...recordArgument(lowering, value, sort, scope, mode, undefined, unread)];
}

/** As `nullableArgument`, for the object that a path leads to. */
function pathInputs(
  lowering: Lowering,
  value: ts.Expression,
  source: RecordPath,
  { sort, nil }: { sort: Shape; nil: Presence },
  scope: Scope,
  mode: Mode,
  unread: Expr[] = [],
): Expr[] {
  const loc = location(value);
  const object = someObject(nil, value);
  const absent: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  // An index without an element gives undefined.
  const missable = source.index && isElement(source) && sortParts(nil).undefined;
  if (!(source.nil || missable))
    return [object, ...recordArgument(lowering, value, sort, scope, mode, undefined, unread, source)];
  const fields = recordArgument(lowering, value, sort, scope, mode, undefined, [], source);
  const inputs = leaves('', sort);
  const test = there(lowering, source, loc);
  const state = source.nil && whether(lowering, source, value);
  const whole = state?.sort === 'unknown';
  const given: Expr =
    whole && nil === 'unknown'
      ? state.expr
      : whole
        ? // The parameter takes no scalar.
          checked(lowering.freshCallbackBinding(), object, test, onlyIf(source.name, whenOf(source)!), loc)
        : state && nil !== 'unknown'
          ? narrowTo(state, nil, canBe(source.name, state.sort)).expr
          : { kind: 'conditional', test, yes: object, else: convert(state ?? absent, nil, value), loc };
  return [
    given,
    ...fields.map((yes, i): Expr => ({ kind: 'conditional', test, yes, else: padding(inputs[i]!.sort, loc), loc })),
  ];
}

/** The sorts of the keys and of the values of a Map that a call passes by its name. */
export function mapSorts(lowering: Lowering, arg: ts.Expression, scope: Scope): Sort[] {
  const local = ts.isIdentifier(arg) ? scope.get(lowering.nameOf(arg)) : undefined;
  const map = lowering.mapNamed(arg);
  if (map) return (map.sort as Shape).map(({ sort }) => (typeof sort === 'string' ? sort : 'object'));
  if (!isCollection(local)) return fail(arg, 'Expected the name of a Map');
  const { key, value } = collectionParts(local);
  return [key, value!];
}

/** The arrays of keys and values that a call passes for a Map. The engine gives each one what a local Map has now. */
export function mapArgument(
  lowering: Lowering,
  arg: ts.Expression,
  shape: Shape,
  sortOf: (sort: Sort) => Sort,
  scope: Scope,
): Expr[] {
  if (shape.some(({ sort }) => typeof sort !== 'string')) {
    const map = lowering.mapOf(arg);
    const other = () =>
      fail(
        arg,
        'Expected a parameter that is a Map with the same types of keys and values. For numbers, use int or number in both places',
      );
    if (!map) return other();
    return arraysFor(lowering, arg, map, shape, other).map((array) =>
      array.kind === 'array' ? { ...array, kind: 'var' } : array,
    );
  }
  const given = mapSorts(lowering, arg, scope);
  if (shape.some(({ sort }, i) => sortOf(sort as Sort) !== given[i]))
    fail(arg, 'Expected a Map with the same types of keys and values. For numbers, use int or number in both places');
  const map = lowering.mapOf(arg);
  const names = map && fieldArrays(map.name, shape).map(({ name }) => name);
  return fieldArrays('', shape).map((_, i): Expr => ({
    kind: 'var',
    name: names?.[i] ?? lowering.irName(arg),
    loc: location(arg),
  }));
}

/** The elements of an array under a name, each as a value of another sort. */
export function convertedArray(
  lowering: Lowering,
  node: ts.Expression,
  name: string,
  given: ArraySort,
  wanted: ArraySort,
): Expr {
  const loc = location(node);
  const element = lowering.freshCallbackBinding();
  const value: Typed = { sort: elementSort(given), expr: { kind: 'var', name: element, loc } };
  const body = convert(value, elementSort(wanted), node);
  return { kind: 'iterate', method: 'map', name, element, body, same: true, sort: wanted, loc };
}

/**
 * The arrays of an array of records, in the order of the shape that a place wants. Elements that are always there also
 * fit where they can be null or undefined, and integers fit where any number does. `missing` reports a field that no
 * element has with that type.
 */
export function arraysFor(
  lowering: Lowering,
  node: ts.Expression,
  { name, sort }: RecordPath,
  wanted: Shape,
  /** Gives the array for a field that has none of this sort, or fails. */
  missing: (field: string, sort: ArraySort) => Expr,
): Expr[] {
  const loc = location(node);
  const given = fieldArrays(name, sort as Shape);
  const [own, other] = [maybeOf(sort as Shape)?.nil, maybeOf(wanted)?.nil];
  if (own && !other)
    fail(node, `${canBe('An element of this array', own)}, but not one of the array that this place needs`);
  return fieldArrays('', wanted).map((want, i) => {
    if (!i && other && own !== other) {
      const element = lowering.freshCallbackBinding();
      const value: Typed = own
        ? { sort: own, expr: { kind: 'var', name: element, loc } }
        : { sort: 'boolean', expr: { kind: 'literal', value: true, loc } };
      const body = convert(value, other, node);
      return { kind: 'iterate', method: 'map', name: given[0]!.name, element, body, same: true, sort: want.sort, loc };
    }
    const field = given.find((f) => f.name === name + want.name);
    if (field?.sort === 'number[]' && want.sort === 'float64[]' && !lowering.mapOf(node))
      return convertedArray(lowering, node, field.name, field.sort, want.sort);
    return field?.sort === want.sort
      ? { kind: 'array', name: field.name, loc }
      : missing(want.name.slice(3), want.sort);
  });
}

/**
 * Whether a value is certainly an object. TypeScript lets a string have a type such as `{ length: number }`, and then
 * the type `object` too. For a constant, the value that it gets can show more than its own type.
 */
function excludesScalars(given: ts.Expression, checker: ts.TypeChecker): boolean {
  let node = strip(given);
  while (ts.isNonNullExpression(node) || ts.isAssertionExpression(node) || ts.isSatisfiesExpression(node))
    node = strip(node.expression);
  if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node) || ts.isNewExpression(node)) return true;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
  const held = checker.getBaseConstraintOfType(type) ?? type;
  if (!(held.flags & ts.TypeFlags.NonPrimitive) && !scalarIn(held, checker)) return true;
  const d = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
  return (
    !!d &&
    ts.isVariableDeclaration(d) &&
    ts.isIdentifier(d.name) &&
    !!d.initializer &&
    !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) &&
    excludesScalars(d.initializer, checker)
  );
}

/**
 * What a call passes for a parameter that can be any value if the argument is a new object or array, or the name of one.
 * The value is only known to be an object. It gets no fact that another object could contradict, so nothing says that a
 * new object differs from the others, or that a name stands for the same object in two calls.
 */
export function objectValue(lowering: Lowering, arg: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker, fn } = lowering;
  if (mode.inContract || mode.inCallback || mode.quantified || mode.inAssertion || fn.spec || fn.lemma) return;
  let node = strip(arg);
  // None of these changes the value.
  while (ts.isNonNullExpression(node) || ts.isAssertionExpression(node) || ts.isSatisfiesExpression(node))
    node = strip(node.expression);
  const loc = location(node);
  const result: Expr = { kind: 'var', name: 'result', loc };
  const object = (ensures: Expr[]): Expr => ({
    kind: 'external',
    receiver: '',
    spec: { name: '', params: [], fields: new Set(), float64: true, sort: 'unknown', requires: [], ensures },
    args: [],
    loc,
  });
  const some = predicate('object', result, 'unknown')!;
  if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)) {
    const members = ts.isArrayLiteralExpression(node)
      ? [...node.elements]
      : node.properties.map((p) =>
          ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && p.name.text !== '__proto__'
            ? p.initializer
            : ts.isShorthandPropertyAssignment(p)
              ? p.name
              : fail(p, 'A new object for a parameter that can be any value needs members such as x: 1'),
        );
    const parts = members.map((part): Expr => {
      if (ts.isSpreadElement(part) || ts.isOmittedExpression(part) || isFunctionValue(strip(part)))
        return fail(
          part,
          'A new object or array for a parameter that can be any value cannot have a spread, a hole or a function in it',
        );
      return (objectValue(lowering, part, scope, mode) ?? lowering.expression(part, scope, mode)).expr;
    });
    const plain: Expr = { kind: 'test', test: 'typeof', of: 'object', operand: result, loc };
    // Nothing reads the parts, but evaluating them can need a proof.
    const expr = parts.reduceRight<Expr>(
      (body, value) => ({ kind: 'binding', name: lowering.freshCallbackBinding(), value, body, loc: value.loc }),
      object([some, plain]),
    );
    return { sort: 'unknown', expr };
  }
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
  const made = !!symbol && lowering.records.has(symbol);
  const list = ts.isIdentifier(node) && isArray(scope.get(lowering.nameOf(node)));
  const path = made || list ? undefined : recordPath(lowering, node, scope, mode);
  // Any other value, such as a function or one that is already unknown, has an expression.
  const nil = nilOf(checker.getTypeAtLocation(node));
  if (!path && !list && (!made || nil.null || nil.undefined)) return;
  const from = list || path?.array ? lowering.missing(node) : undefined;
  const there = from
    ? lowering.isThere(from, loc)
    : path && !path.array
      ? hasObject(lowering, node, scope, mode)
      : undefined;
  const yes = object(list || excludesScalars(node, checker) ? [some] : []);
  // Nothing is known of the value if there is no object, so the call proves that there is one or takes any value.
  return { sort: 'unknown', expr: there ? { kind: 'conditional', test: there, yes, else: object([]), loc } : yes };
}

/** The arrays of fields that a call passes for an array of records. */
export function elementsArgument(lowering: Lowering, arg: ts.Expression, shape: Shape, scope: Scope, mode: Mode) {
  const source = recordPath(lowering, arg, scope, mode);
  if (!source?.array)
    return fail(arg, 'Expected the name of an array of objects. Give a new one a name, as in const kept = [...xs, x]');
  return arraysArgument(lowering, source, shape, arg);
}

/**
 * What a call passes for an array that can be null or undefined: whether it is there, and its `values`. `from` is the
 * name of an array of the caller, if that one can be missing too. Null and undefined give no elements.
 */
export function missableArray(
  lowering: Lowering,
  from: string | undefined,
  nil: Nullable,
  values: () => Expr[],
  arg: ts.Expression,
): Expr[] {
  const loc = location(arg);
  const missing = !!from && lowering.optionalArrays.has(from);
  const there: Typed = missing
    ? lowering.presence(from, loc)
    : { sort: 'boolean', expr: { kind: 'literal', value: true, loc } };
  const { expr } = narrowTo(there, nil, `${from ?? arg.getText()} can be null or undefined`);
  return [expr, ...(missing ? lowering.where(from, values) : values())];
}

/** The same for an argument that is `null` or `undefined`, or that a call leaves out. Nothing for any other one. */
export function noArray(
  lowering: Lowering,
  arg: ts.Expression | undefined,
  nil: Nullable,
  sorts: ArraySort[],
  scope: Scope,
  node: ts.Expression,
): Expr[] | undefined {
  const loc = location(node);
  const none = arg?.kind === ts.SyntaxKind.NullKeyword;
  if (arg && !none && !isUndefined(lowering, arg, scope)) return;
  const value: Typed = {
    sort: none ? 'null' : 'undefined',
    expr: { kind: 'literal', value: none ? null : undefined, loc },
  };
  // An array that is missing has no elements that the called function reads.
  return [
    convert(value, nil, arg ?? node),
    ...sorts.map((sort): Expr => ({ kind: 'elements', values: [], sort, loc })),
  ];
}

/** The arrays that a field of a record argument passes. */
function arrayArgument(
  lowering: Lowering,
  arg: ts.Expression,
  { sort, nil }: Pick<Shape[number], 'sort' | 'nil'>,
  scope: Scope,
  mode: Mode,
): Expr[] {
  if (nil) {
    const values = () => arrayArgument(lowering, arg, { sort }, scope, mode);
    const sorts = arraysOf('', sort).map((array) => array.sort);
    return (
      noArray(lowering, arg, nil, sorts, scope, arg) ?? missableArray(lowering, lowering.missing(arg), nil, values, arg)
    );
  }
  if (typeof sort !== 'string') return elementsArgument(lowering, arg, sort, scope, mode);
  const name = lowering.isName(arg) ? lowering.irName(arg) : '';
  const [wanted] = arraysOf('', sort);
  if (scope.get(name) !== wanted!.sort) fail(arg, `Expected the name of a ${wanted!.sort} array`);
  // The called function can return the array, and this one could change it after.
  if (lowering.mutable.has(name))
    fail(arg, 'A mutable local array cannot be passed in an object. Pass a copy made with map');
  return [{ kind: 'var', name, loc: location(arg) }];
}

function arraysArgument(lowering: Lowering, source: RecordPath, wanted: Sort | Shape, arg: ts.Expression): Expr[] {
  // See `lengthsRead`: such a length has an input only in a parameter. The field `items?` has another one before it.
  const isLength = (name: string) =>
    typeof wanted !== 'string' &&
    fieldArrays('', wanted).some(
      (w) =>
        w.refinement === 'uint32' && [`[].${name}.length`, name.endsWith('.length') && `[].${name}`].includes(w.name),
    );
  const refuse = (name: string, sort: ArraySort) =>
    fail(
      arg,
      isLength(name)
        ? `The called function reads ${name.replace(/(\.length)?$/, '.length')} of an element. ${innerArray}`
        : `The elements of the argument need ${name ? `a field ${name}` : 'values'} of type ${elementSort(sort)}. Declare it with the same type in both functions`,
    );
  if (typeof wanted === 'string') {
    if (source.sort !== wanted) refuse('', arraysOf('', wanted)[0]!.sort);
    return [{ kind: 'var', name: source.name, loc: location(arg) }];
  }
  if (typeof source.sort === 'string') refuse('', arraysOf('', source.sort)[0]!.sort);
  // Any number can be in a row of number[], but only a whole one in a row of int[].
  const row = rowSort(wanted);
  if (row && rowSort(source.sort) !== row)
    fail(arg, `The argument needs rows with elements of type ${row}. Declare it with the same type in both functions`);
  // The callee reads the current state of a local array.
  return arraysFor(lowering, arg, source, wanted, refuse).map((array): Expr =>
    array.kind === 'array' ? { ...array, kind: 'var' } : array,
  );
}

/** Check the default of an object, and each default in a pattern against the type of its field, whoever leaves it out. */
export function checkDefaults(lowering: Lowering, parameter: ts.ParameterDeclaration, shape: Shape): Stmt[] {
  const checked: Stmt[] = [];
  const check = (expr: Expr, sort: Sort, refinement: string | undefined) => {
    const { loc } = expr;
    const name = `#default:${parameter.getStart()}:${checked.length}`;
    checked.push({ kind: 'const', loc, name, expr });
    const test = refinement && numericRefinement(refinement, name, loc, false, sort);
    if (test) checked.push({ kind: 'assert', loc, expr: test, refinement });
  };
  const visit = (pattern: ts.ObjectBindingPattern, fields: Shape) => {
    for (const { name, sort, refinement, array } of fields) {
      if (array) continue;
      const element = pattern.elements.find((e) => propertyKey(e) === name);
      if (!element) continue;
      if (element.initializer)
        check(lowering.expected(element.initializer, new Map(), contract, sort as Sort), sort as Sort, refinement);
      if (ts.isObjectBindingPattern(element.name)) visit(element.name, sort as Shape);
    }
  };
  if (ts.isObjectBindingPattern(parameter.name)) visit(parameter.name, shape);
  if (parameter.initializer) {
    const initial = objectLiteralDefault(parameter, lowering.checker, lowering.constants) ?? parameter.initializer;
    const values = recordArgument(lowering, initial, shape, new Map(), contract, parameter.name);
    leaves('', shape).forEach(({ sort, refinement }, i) => check(values[i]!, sort, refinement));
  }
  return checked;
}

function objectMethod(node: ts.Expression, checker: ts.TypeChecker) {
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression, name } = node.expression;
  if (
    platformGlobal(expression, checker) &&
    expression.text === 'Object' &&
    builtIn(checker.getSymbolAtLocation(name)?.valueDeclaration)
  )
    return name.text;
}

export function descriptorQuery(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (lowering.methods || lowering.proofContext(mode) || mode.inCallback || mode.loopTest) return;
  const { checker } = lowering;
  const loc = location(node);
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'get' &&
    !ts.isOptionalChain(node) &&
    ts.isIdentifier(node.expression)
  ) {
    const d = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
    if (
      d &&
      ts.isVariableDeclaration(d) &&
      d.initializer &&
      objectMethod(d.initializer, checker) === 'getOwnPropertyDescriptor' &&
      ts.isVariableDeclarationList(d.parent) &&
      d.parent.flags & ts.NodeFlags.Const
    ) {
      const value = lowering.expected(node.expression, scope, mode, 'unknown');
      const name = lowering.freshCallbackBinding();
      const expr: Expr = {
        kind: 'binary',
        op: '!==',
        left: { kind: 'var', name, loc },
        right: { kind: 'literal', value: undefined, loc },
        loc,
      };
      return {
        sort: 'unknown',
        expr: {
          kind: 'binding',
          loc,
          name,
          value,
          check: { expr, message: 'The property descriptor can be undefined' },
          body: {
            kind: 'external',
            loc,
            receiver: '',
            args: [],
            spec: {
              name: 'PropertyDescriptor.get',
              declaration: {
                ...loc,
                name: 'PropertyDescriptor.get',
                declaration: 'The getter of a defined property descriptor may be absent.',
              },
              sort: 'unknown',
              fields: new Set(),
              float64: true,
              requires: [],
              ensures: [],
              params: [],
            },
          },
        },
      };
    }
  }
  if (!ts.isCallExpression(node)) return;
  const method = objectMethod(node, checker);
  if (method !== 'isFrozen' && method !== 'getOwnPropertyDescriptor') return;
  const [target, key] = node.arguments;
  if (
    !target ||
    !ts.isIdentifier(target) ||
    scope.get(lowering.nameOf(target)) !== 'unknown' ||
    node.arguments.length !== (method === 'isFrozen' ? 1 : 2)
  )
    return;
  const value = lowering.expected(target, scope, mode, 'unknown');
  const id = lowering.freshCallbackBinding();
  const name = 'Object.' + method;
  const sort = key ? 'unknown' : 'boolean';
  return {
    sort,
    expr: {
      kind: 'binding',
      name: id,
      value,
      loc,
      check: {
        expr: predicate('object', { kind: 'var', name: id, loc }, 'unknown')!,
        message: 'Check for a non-null object first',
      },
      body: {
        kind: 'external',
        receiver: '',
        args: key ? [lowering.expected(key, scope, mode, 'string')] : [],
        loc,
        spec: {
          name,
          sort,
          params: key ? [{ name: 'key', sort: 'string' }] : [],
          fields: new Set(),
          float64: true,
          requires: [],
          ensures: [],
          throws: true,
          declaration: {
            name,
            ...loc,
            declaration: 'Inspect an ordinary object without changing it. The result is opaque.',
          },
        },
      },
    },
  };
}

/** A standalone record freeze changes writability without changing data values. */
export function freezeParameter(lowering: Lowering, update: ts.Expression, scope: Scope): Stmt[] | undefined {
  const { checker, methods } = lowering;
  const loc = location(update);
  if (
    ts.isCallExpression(update) &&
    objectMethod(update, checker) === 'freeze' &&
    update.arguments.length === 1 &&
    !methods &&
    !lowering.fn.spec &&
    !lowering.fn.lemma
  ) {
    const target = update.arguments[0]!;
    const path = ts.isIdentifier(target) && recordPath(lowering, target, scope, executable);
    if (path && !path.nil && !path.array && !path.index && lowering.fn.records?.some((r) => r.name === path.name)) {
      const fields = checker.getTypeAtLocation(target).getProperties();
      if (
        fields.length &&
        fields.every((f) =>
          f.declarations?.every(
            (d) => ts.isPropertySignature(d) && d.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
          ),
        )
      ) {
        lowering.fn.standaloneEffect = 'freezes an argument';
        const name = 'Object.freeze';
        return [
          {
            kind: 'external',
            receiver: '',
            args: [],
            loc,
            spec: {
              name,
              sort: 'void',
              params: [],
              fields: new Set(),
              float64: true,
              requires: [],
              ensures: [],
              throws: true,
              declaration: {
                name,
                ...loc,
                declaration: 'Freezing a plain record preserves the values of its readonly fields.',
              },
            },
          },
        ];
      }
    }
  }
}
