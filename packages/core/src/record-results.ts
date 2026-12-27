import ts from 'typescript';
import { aliased, allKinds, arrayType, nilOf, type Policy } from './declared-sorts.js';
import { canRunFirst } from './evaluation-order.js';
import { elementSort, expressions, identities, newObject, nullable, sortParts, statements } from './ir.js';
import type { ArraySort, Expr, Fn, Shape, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import {
  arrayValue,
  iterate,
  noteArrays,
  refuseSharedArray,
  sliced,
  type Naming,
  type Source,
} from './lower-arrays.js';
import {
  bindPath,
  checkFields,
  counted,
  existing,
  firstField,
  hasElement,
  inside,
  isElement,
  isObjectKeys,
  optionalPath,
  read,
  recordArgument,
  recordPath,
  withIndex,
} from './lower-records.js';
import { convert, executable, type Lowering, type Mode, type RecordPath } from './lowering.js';
import { elementFields, fieldArrays, leaves, recordShape } from './records.js';
import { numeric, type Typed } from './scalar.js';
import { parameterType, resultType } from './signature-types.js';
import { elementsShape, taggedShape } from './tagged-unions.js';
import { fail, location } from './unsupported.js';
import { parsed } from './zod-parses.js';
import { isParse, schemaElement } from './zod-schemas.js';

export const literalResult =
  'JSDoc functions cannot return a new object yet. TypeScript functions can: in a .ts file, declare the return type with readonly fields';

type RecordResult = NonNullable<Fn['recordResult']>;

/** The result type of a function that gives an element of an array of records, or an array of them. */
export function recordResult(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): RecordResult | undefined {
  const type = resultType(node, checker);
  if (!type) return inferredResult(node, result, checker, policy);
  const ofSchema = schemaElement(type, checker, policy);
  if (ofSchema?.array) return ofSchema;
  const elements = elementsShape(type, checker, policy);
  if (elements) return { sort: elements, array: true };
  let union: ts.TypeNode | undefined = type;
  while (union && !ts.isUnionTypeNode(union))
    union = ts.isParenthesizedTypeNode(union) ? union.type : aliased(union, checker);
  const parts = union?.types ?? [];
  const others = parts.filter((part) => part.kind !== ts.SyntaxKind.UndefinedKeyword);
  const optional = others.length === 1 && parts.length === 2;
  let element = optional ? others[0]! : type;
  while (ts.isParenthesizedTypeNode(element)) element = element.type;
  const given = schemaElement(element, checker, policy);
  if (given) return { ...given, made: true, ...(optional && { optional }) };
  const shape = taggedShape(element, checker, policy) ?? recordShape(element, checker, policy);
  return shape && { sort: elementFields(shape, element), ...(optional && { optional }) };
}

/** The result type that TypeScript infers, where the elements of an array parameter have it. */
function inferredResult(
  node: ts.SignatureDeclaration,
  result: ts.Type,
  checker: ts.TypeChecker,
  policy: Policy,
): RecordResult | undefined {
  const { null: no, undefined: optional } = nilOf(result);
  const value = checker.getNonNullableType(result);
  const array = checker.isArrayType(value);
  const element = array ? checker.getTypeArguments(value as ts.TypeReference)[0] : value;
  if (no || (array && optional)) return;
  for (const param of node.parameters) {
    const type = parameterType(param, checker);
    const own = arrayType(type, checker)?.element;
    const sort = own && checker.getTypeFromTypeNode(own) === element && elementsShape(type, checker, policy);
    if (sort) return { sort, ...(array ? { array } : optional && { optional }) };
  }
}

/** The way to the fields of a result that has this name. One element is the only one of an array. */
export function resultPath(name: string, { sort, array }: RecordResult, node: ts.Node, scope: Scope): RecordPath {
  for (const field of fieldArrays(name, sort)) scope.set(field.name, field.sort);
  if (array) return { name, sort, array };
  return { name: name + '[]', sort, index: { kind: 'literal', value: 0, loc: location(node) } };
}

export function strip(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? strip(node.expression) : node;
}

/** Give the elements of an array at some of its positions a name. */
function picked(
  { name, sort }: RecordPath,
  to: string,
  node: ts.Node,
  scope: Scope,
  lowering: Lowering,
  choose: (all: string) => Expr,
): Stmt[] {
  const loc = location(node);
  // The calls of a chain start at one place.
  const [all, at] = ['#all' + node.end, '#at' + node.end];
  const [element, position] = [lowering.freshCallbackBinding(), lowering.freshCallbackBinding()];
  const made: Stmt[] = [];
  const add = (own: string, elements: ArraySort, expr: Expr) => {
    scope.set(own, elements);
    made.push({ kind: 'const', name: own, expr, loc });
  };
  const body: Expr = { kind: 'var', name: position, loc };
  const first = firstField({ name, sort }).name;
  add(all, 'number[]', { kind: 'iterate', method: 'map', name: first, element, position, body, sort: 'number[]', loc });
  add(at, 'number[]', choose(all));
  const fields = fieldArrays(name, sort as Shape);
  fieldArrays(to, sort as Shape).forEach((field, i) =>
    add(field.name, field.sort, { kind: 'pick', name: fields[i]!.name, at, loc }),
  );
  return made;
}

/**
 * The value of `xs.filter(...)` or `xs.slice(...)`, or of a call that returns an element or an array of elements, under
 * a name. The methods run on the positions of the elements. The fields of the new array are those of the elements at
 * the positions that it keeps.
 */
function created(
  lowering: Lowering,
  node: ts.Expression,
  name: string,
  scope: Scope,
): { path: RecordPath; made: Stmt[] } | undefined {
  const call = strip(node);
  if (ts.isConditionalExpression(call)) {
    const value = chosen(lowering, call, name, scope);
    return value?.source.records && { path: value.source.records, made: value.made };
  }
  // A read of a field still has to prove that there is an element.
  if (ts.isNonNullExpression(call)) return created(lowering, call.expression, name, scope);
  if (!ts.isCallExpression(call)) return;
  const parse = parsed(lowering, call, name, scope);
  if (parse) return parse;
  const result = lowering.signatureOf(call.expression)?.fn.recordResult;
  if (result) {
    const { expr } = lowering.expression(call, scope, executable, { bind: name });
    const made: Stmt[] = [{ kind: 'const', name, expr, loc: location(call) }];
    return { path: resultPath(name, result, call, scope), made };
  }
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  const { expression, name: method } = call.expression;
  if (!['filter', 'slice'].includes(method.text)) return;
  const object = strip(expression);
  // An array without a name gets one.
  const source = created(lowering, object, hidden(lowering, 'part'), scope);
  const records = source?.path ?? (ts.isIdentifier(object) && recordPath(lowering, object, scope, executable));
  if (!records || !records.array) return;
  if (ts.isOptionalChain(call)) fail(call, 'Optional chaining is unsupported');
  const made = picked(records, name, call, scope, lowering, (all) =>
    method.text === 'slice'
      ? sliced(lowering, call, all, scope, executable)
      : iterate(lowering, call, scope, executable, all, 'number[]', 'filter', undefined, records).expr,
  );
  return { path: { name, sort: records.sort, array: true }, made: [...(source?.made ?? []), ...made] };
}

/**
 * A name of its own for a value without a name. A place in the source is not enough: a conditional and its last arm end
 * at one place, and a conditional and its test start at one place.
 */
const hidden = (lowering: Lowering, kind: string) => `#${kind}${lowering.freshCallbackBinding()}`;

/** `test ? xs.filter(...) : xs`, with a name for each array. Each arm runs only where the test leads to it. */
function chosen(
  lowering: Lowering,
  node: ts.ConditionalExpression,
  name: string,
  scope: Scope,
  target?: ArraySort,
): { source: Source; made: Stmt[] } | undefined {
  const { checker } = lowering;
  const values = [node.whenTrue, node.whenFalse].map(strip);
  if (!values.every((value) => checker.isArrayType(checker.getTypeAtLocation(value)))) return;
  const loc = location(node);
  const test: Expr = { kind: 'var', name: hidden(lowering, 'test'), loc };
  const made: Stmt[] = [
    { kind: 'const', name: test.name, expr: lowering.condition(node.condition, scope, executable), loc },
  ];
  scope.set(test.name, 'boolean');
  const isEmpty = (value: ts.Expression) => ts.isArrayLiteralExpression(value) && !value.elements.length;
  const arm = (value: ts.Expression, before: Stmt[], like?: Source): Source | undefined => {
    if (like?.records && isEmpty(value)) {
      const path = { ...like.records, name: hidden(lowering, 'part') };
      for (const { name: field, sort } of fieldArrays(path.name, path.sort as Shape)) {
        scope.set(field, sort);
        before.push({ kind: 'const', name: field, expr: { kind: 'elements', values: [], sort, loc }, loc });
      }
      return { name: firstField(path).name, records: path };
    }
    const records = ts.isIdentifier(value) ? recordPath(lowering, value, scope, executable) : undefined;
    if (records?.array) return { name: firstField(records).name, records };
    return chained(lowering, scope, before)(value, target ?? (like && (scope.get(like.name) as ArraySort)));
  };
  const before: [Stmt[], Stmt[]] = [[], []];
  // An empty literal has the type of the other array.
  const first = isEmpty(values[0]!) ? 1 : 0;
  const known = arm(values[first]!, before[first]);
  const other = known && arm(values[1 - first]!, before[(1 - first) as 0 | 1], known);
  if (!other) return;
  const [yes, no] = first ? [other, known] : [known, other];
  made.push({ kind: 'if', test, yes: before[0], else: before[1], loc });
  const add = (own: string, sort: ArraySort, a: string, b: string) => {
    if (scope.get(a) !== sort || scope.get(b) !== sort)
      fail(node, 'Expected two arrays with elements of the same type');
    scope.set(own, sort);
    const [left, right] = [a, b].map((array): Expr => ({ kind: 'array', name: array, loc }));
    made.push({ kind: 'const', name: own, expr: { kind: 'conditional', test, yes: left!, else: right!, loc }, loc });
  };
  if (!yes.records || !no.records) {
    add(name, scope.get(yes.name) as ArraySort, yes.name, no.name);
    return { source: { name }, made };
  }
  const { sort } = yes.records;
  if (JSON.stringify(sort) !== JSON.stringify(no.records.sort)) fail(node, 'Expected two arrays of the same objects');
  const [a, b] = [yes.records, no.records].map((path) => fieldArrays(path.name, sort as Shape));
  fieldArrays(name, sort as Shape).forEach((field, i) => add(field.name, field.sort, a![i]!.name, b![i]!.name));
  const records: RecordPath = { name, sort, array: true };
  return { source: { name: firstField(records).name, records }, made };
}

/** Names for the arrays of a chain, such as `xs.filter(...)` in `xs.filter(...).slice(1)`. They go in `before`. */
export function chained(lowering: Lowering, scope: Scope, before: Stmt[]): Naming {
  const naming: Naming = (node, target) => {
    const name = hidden(lowering, 'part');
    const records = created(lowering, node, name, scope);
    if (records?.path.array) {
      before.push(...records.made);
      return { name: firstField(records.path).name, records: records.path };
    }
    const value = strip(node);
    if (ts.isConditionalExpression(value)) {
      const part = chosen(lowering, value, name, scope, target);
      before.push(...(part?.made ?? []));
      return part?.source;
    }
    const array = arrayValue(lowering, node, scope, executable, target, false, naming);
    if (!array) return;
    scope.set(name, array.sort);
    before.push({ kind: 'const', name, expr: array.expr, loc: location(node) });
    return { name };
  };
  return naming;
}

/** Whether an expression makes an array: a call of filter, slice or map on one, or of a checked function. */
export function makesArray(lowering: Lowering, given: ts.Expression): boolean {
  const node = strip(given);
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  const made = lowering.signatureOf(node.expression)?.fn;
  if (made) return !!made.arrayResult || !!made.recordResult?.array;
  const { checker } = lowering;
  if (isObjectKeys(node, checker)) return true;
  const { expression } = node;
  if (!ts.isPropertyAccessExpression(expression) || expression.questionDotToken) return false;
  return (
    ['filter', 'slice', 'map'].includes(expression.name.text) &&
    checker.isArrayType(checker.getTypeAtLocation(expression.expression))
  );
}

/**
 * Consts for the arrays without a name that an expression reads, as in `xs.filter(...)[0]`. They run before the
 * statement that `lower` makes, so an array that the expression may not reach gets none, and `canRunFirst` has to allow
 * it. A method gets none, because a call before another part can change a field that the part reads. Without `lower`,
 * only the whole expression gets a const.
 */
export function unnamed(lowering: Lowering, given: ts.Expression, scope: Scope, lower?: () => Stmt[]): Stmt[] {
  const before: Stmt[] = [];
  const early: { node: ts.Expression; name: string; values: Expr[] }[] = [];
  const name = (node: ts.Expression): boolean => {
    const made: Stmt[] = [];
    const part = chained(lowering, scope, made)(node);
    if (!part) return false;
    before.push(...made);
    lowering.parts.set(node, part);
    early.push({ node, name: part.records?.name ?? part.name, values: [...statements(made)].flatMap(expressions) });
    return true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (isParse(node, lowering.checker)) {
      const name = hidden(lowering, 'parsed');
      const { path, made } = parsed(lowering, node, name, scope)!;
      const array = path.array && (typeof path.sort === 'string' ? path : firstField(path));
      before.push(...made);
      lowering.parts.set(node as ts.Expression, { name: array ? array.name : name, records: path });
      early.push({ node: node as ts.Expression, name, values: [...statements(made)].flatMap(expressions) });
      return;
    }
    if (ts.isOptionalChain(node)) return visit(node.expression);
    if (ts.isConditionalExpression(node)) return visit(node.condition);
    if (ts.isBinaryExpression(node) && /^(?:&&|\|\||\?\?)$/.test(node.operatorToken.getText())) return visit(node.left);
    const read = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !counted(node);
    if (read && makesArray(lowering, node.expression) && name(node.expression))
      return ts.isElementAccessExpression(node) ? visit(node.argumentExpression) : undefined;
    ts.forEachChild(node, visit);
  };
  const whole = makesArray(lowering, given);
  if (!lower) {
    if (whole) name(given);
    return before;
  }
  if (!whole && !lowering.methods) visit(given);
  const after = lower();
  const result = [...statements(after)].flatMap(expressions);
  for (const { node, ...part } of early)
    if (!canRunFirst(node, given.parent, { ...part, result }))
      fail(
        node,
        `JavaScript evaluates what is to the left of ${node.getText()} first. Give this array a name, as in const kept = xs.filter(...)`,
      );
  return [...before, ...after];
}

/** A const for a new array of records or for the result of a call. */
export function createdLocal(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const pattern = ts.isObjectBindingPattern(d.name);
  const value = created(lowering, d.initializer!, `#made${d.pos}`, scope);
  if (!value) return;
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    fail(d, value.path.array ? 'Array locals must be const' : 'A name for an object in an array must be const');
  bindPath(lowering, d.name, value.path, scope);
  if (!pattern) return value.made;
  return [
    ...value.made,
    { kind: 'const', name: '#checked', expr: existing(value.path, location(d)), loc: location(d) },
  ];
}

/** `return undefined`, for a function that can give no element, or `return []`. */
export const noElement = ({ sort }: RecordResult, loc: Stmt['loc']): Stmt => ({
  kind: 'return',
  loc,
  expr: { kind: 'literal', value: 0, loc },
  fields: fieldArrays('', sort).map((field) => ({ kind: 'elements', values: [], sort: field.sort, loc })),
});

/** `return a ? b : c`, or `return b ?? c` for an element of an array, as an `if` with a return in each arm. */
export function returnedArms(
  lowering: Lowering,
  given: ts.Expression,
  scope: Scope,
  lower: (value: ts.Expression, scope: Scope) => Stmt[],
): Stmt[] | undefined {
  const node = strip(given);
  const arm = (value: ts.Expression) => {
    const inner = new Map(scope);
    return unnamed(lowering, value, inner, () => lower(value, inner));
  };
  const loc = location(node);
  if (ts.isConditionalExpression(node)) {
    const test = lowering.condition(node.condition, scope, executable);
    return [{ kind: 'if', loc, test, yes: arm(node.whenTrue), else: arm(node.whenFalse) }];
  }
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return;
  const there = hasElement(lowering, node.left, scope, executable);
  return there && [{ kind: 'if', loc, test: there.expr, yes: arm(node.left), else: arm(node.right) }];
}

/** Return a new object, a parameter or the result of a parse as the only element of an array. */
function returnedObject(lowering: Lowering, node: ts.Expression, scope: Scope, { sort }: RecordResult): Stmt[] {
  const { checker, declaration } = lowering;
  const loc = location(node);
  const unread: Expr[] = [];
  const values = recordArgument(lowering, node, sort, scope, executable, undefined, unread);
  const wanted = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!);
  checkFields(checker, node, checker.getNonNullableType(wanted));
  const id: Expr = { kind: 'apply', name: newObject, sort: 'bigint', args: [], fresh: true, loc };
  const fields = fieldArrays('', sort).map((field, i): Expr => {
    return { kind: 'elements', values: [values[i] ?? id], sort: field.sort, loc };
  });
  return [
    ...unread.map((expr): Stmt => ({ kind: 'const', name: '#checked', expr, loc })),
    { kind: 'return', loc, expr: { kind: 'literal', value: 1, loc }, fields },
  ];
}

/** Return an element of an array of records, or an array of them. */
export function returnedRecords(lowering: Lowering, given: ts.Expression, scope: Scope, result: RecordResult): Stmt[] {
  const { checker } = lowering;
  const node = strip(given);
  const loc = location(node);
  const lower = (value: ts.Expression, inner: Scope) => returnedRecords(lowering, value, inner, result);
  const arms = returnedArms(lowering, node, scope, lower);
  if (arms) return arms;
  if (ts.isAsExpression(node)) fail(node, 'Return an object of an array, or an array of them, without as');
  const tag = !lowering.declaration.type && ts.getJSDocReturnTag(lowering.declaration);
  if (tag && ts.isObjectLiteralExpression(node)) fail(tag, literalResult);
  if (result.array && ts.isArrayLiteralExpression(node) && !node.elements.length) return [noElement(result, loc)];
  if (result.optional && ts.isIdentifier(node) && checker.isUndefinedSymbol(checker.getSymbolAtLocation(node)!))
    return [noElement(result, loc)];
  if (result.made) {
    const own = ts.isObjectLiteralExpression(node) ? undefined : recordPath(lowering, node, scope, executable);
    if (ts.isObjectLiteralExpression(node) || (own && !own.index && !own.array))
      return returnedObject(lowering, node, scope, result);
  }
  const name = `#returned${node.pos}`;
  const value = created(lowering, node, name, scope);
  const made = value?.made ?? [];
  let path = value?.path ?? recordPath(lowering, node, scope, executable);
  if (!path || !!path.array !== !!result.array || !(path.array || (path.index && isElement(path))))
    return fail(
      node,
      result.array
        ? 'Expected an array of objects by name, filter or slice on one, a call that returns one, or []'
        : 'Expected an element of an array of objects. To return a new object, declare the return type inline with readonly fields, as in ' +
            (result.optional
              ? '{ readonly ok: true; readonly x: number } | { readonly ok: false }'
              : '{ readonly x: number }'),
    );
  const { array, index } = path;
  if (array) {
    noteArrays(lowering, made);
    // The value of a call has only one name, and other arrays have one for each field.
    if (![path.name, firstField(path).name].some((own) => lowering.newArrays.has(own)))
      refuseSharedArray(lowering, node);
  } else {
    const at: Expr = { kind: 'var', name: '#index' + node.pos, loc };
    const element = { ...path, index: at };
    made.push({ kind: 'const', name: at.name, expr: index!, loc });
    if (!result.optional) made.push({ kind: 'const', name: '#checked', expr: existing(element, loc), loc });
    const zero: Expr = { kind: 'literal', value: 0, loc };
    const next: Expr = { kind: 'binary', op: '+', left: at, right: { kind: 'literal', value: 1, loc }, loc };
    const bound = (yes: Expr): Expr => ({ kind: 'conditional', test: inside(element, loc), yes, else: zero, loc });
    // No element, or the one at the index.
    const source = { ...path, name: path.name.slice(0, -2) };
    const only = name + 'only';
    made.push(
      ...picked(source, only, node, scope, lowering, (all) => ({
        kind: 'slice',
        name: all,
        from: bound(at),
        to: bound(next),
        loc,
      })),
    );
    path = { ...source, name: only };
  }
  const signature = checker.getSignatureFromDeclaration(lowering.declaration)!;
  checkFields(checker, node, checker.getReturnTypeOfSignature(signature), array);
  const own = fieldArrays(path.name, path.sort as Shape);
  const fields = fieldArrays('', result.sort).map((wanted): Expr => {
    const field = own.find((f) => f.name === path.name + wanted.name);
    if (field?.sort !== wanted.sort)
      return fail(
        node,
        `The returned objects need a field ${wanted.name.slice(3)} of type ${elementSort(wanted.sort)}. Declare it with the same type in both places`,
      );
    return { kind: 'array', name: field.name, loc };
  });
  return [...made, { kind: 'return', loc, expr: { kind: 'length', name: own[0]!.name, loc }, fields }];
}

/**
 * Whether two expressions that name elements, such as `xs[i]` or `xs.find(...)`, give the same object or are both
 * undefined. Undefined for any other expressions. The fields follow from the identity, so the formula says it too.
 */
export function sameElement(
  lowering: Lowering,
  left: ts.Expression,
  right: ts.Expression,
  scope: Scope,
  mode: Mode,
): Typed | undefined {
  // A scalar such as `p.name.length` is no element, and no path either.
  if ([left, right].some((side) => allKinds(lowering.checker.getTypeAtLocation(side)))) return;
  const [a, b] = [left, right].map((side) => optionalPath(lowering, side, scope, mode));
  if (!a?.index || !b?.index || !isElement(a) || !isElement(b)) return;
  return samePaths(lowering, a, b, left);
}

/** As `sameElement`, for the paths of two elements. `node` is one of the two expressions. */
export function samePaths(lowering: Lowering, a: RecordPath, b: RecordPath, node: ts.Expression): Typed {
  const left = node;
  if (lowering.isMap(a) || lowering.isMap(b))
    fail(node.parent, 'Each read of an entry of a Map gives a new array. Compare the keys or the values');
  const loc = location(left.parent);
  const join = (op: '&&' | '===' | 'is', x: Expr, y: Expr): Expr => ({ kind: 'binary', op, left: x, right: y, loc });
  return withIndex(lowering, a, (i) =>
    withIndex(lowering, b, (j) => {
      const [here, there] = [inside({ ...a, index: i }, loc), inside({ ...b, index: j }, loc)];
      const id = ({ name }: RecordPath, index: Expr) => read(identities(name.slice(0, -2)), index, loc);
      const others = leaves(b.name, b.sort as Shape);
      const fields = leaves(a.name, a.sort as Shape).flatMap(({ name, sort }) => {
        const other = others.find((f) => f.name === b.name + name.slice(a.name.length));
        if (!other) return [];
        const [own, given] = [sort, other.sort].map((x) => sortParts(x).base);
        const numbers = own && given && numeric(own) && numeric(given);
        if (own !== given && !numbers) return [];
        // The types can give the same number the names int and number.
        const as = (value: Typed) =>
          numbers && sort !== other.sort
            ? convert(value, nullable('float64', sortParts(value.sort)), left)
            : value.expr;
        const [x, y] = [read(name, i, loc), read(other.name, j, loc)];
        return [join('is', as({ sort, expr: x }), as({ sort: other.sort, expr: y }))];
      });
      const same = fields.reduce((x, y) => join('&&', x, y), join('===', id(a, i), id(b, j)));
      const neither: Expr = { kind: 'unary', op: '!', operand: there, loc };
      return {
        sort: 'boolean',
        expr: { kind: 'conditional', test: here, yes: join('&&', there, same), else: neither, loc },
      };
    }),
  );
}
