import ts from 'typescript';
import { parameterType } from './signature-types.js';
import { denseFill, fillLoop } from './refused-features.js';
import { invariantFirst } from './contract-expression.js';
import { callbackArgument, noteCall } from './inner-functions.js';
import {
  arraySort,
  arrayType,
  declared,
  nilOf,
  knownSort,
  nullableElements,
  primitive,
  refuseAny,
  scalarAnnotation,
  isList,
} from './declared-sorts.js';
import { builtIn } from './extensions.js';
import { promiseAll, refuseStarted, startedMap } from './lower-await.js';
import type { ArrayMethod, ArraySort, Expr, Fn, Scalar, Sort, Stmt } from '@verifyscript/ir';
import {
  mapChildren,
  identities,
  instantiateSort,
  arrayOf,
  children,
  elementSort,
  expressions,
  isArray,
  isCollection,
  isGeneric,
  isPair,
  isNullable,
  nullable,
  sortParts,
  statements,
} from '@verifyscript/ir';
import { unsupportedMethod } from './array-reads.js';
import { sortedNumbers } from './comparators.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import { unwrap, frozenValue, projectedColumn, projectedPairs } from './constant-tables.js';
import { constantTable, namedConstant, resolveSymbol, valueSymbol } from './module-scope.js';
import { platformGlobal } from './library.js';
import { constantTexts } from './lower-tables.js';
import {
  convert,
  nothing,
  executable,
  generated,
  marker,
  narrowTo,
  parameterName,
  plainName,
  type Counted,
  type Lowering,
  type Mode,
  localLists,
  type RecordPath,
} from './lowering.js';
import {
  bindPath,
  behindOptional,
  optionalPath,
  checkFields,
  convertedArray,
  counted,
  elementPath,
  firstField,
  fieldOf,
  readField,
  objectKeys,
  rowSort,
  recordPath,
  refuseUnclaimed,
  there,
  unsupportedCall,
  visitedPath,
  pairUses,
} from './lower-records.js';
import { callbackSplit, codePoints, mappedMatchLengths, splitArray, stringType } from './lower-strings.js';
import { numeric, untested, type Typed } from './scalar.js';
import { canBe, checked } from './tagged-unions.js';
import { typedParameter, typedResult, typeOf } from './typed-callbacks.js';
import { fail, holesUnsupported, location } from './unsupported.js';
import { commentReturnType, commentType, isNative } from './syntax.js';

export function aliasing(operation: string) {
  return (
    operation +
    ' is supported only on a local array initialized with an array literal in this function. Parameters and other bindings may be aliased'
  );
}

/** The sort of a new array with elements like this one. */
function newArrayOf(sort: Sort, node: ts.Node): ArraySort {
  const { base } = sortParts(sort);
  if (!base) fail(node, 'Declare the type of an array whose first element is null or undefined');
  if (sort === 'object') return fail(node, 'Array elements must be scalars');
  if (isGeneric(base) && isNullable(sort)) fail(node, nullableElements);
  return arrayOf(sort);
}

/** The sort of a new array with these elements. Numbers of several types are all float64. */
const newArrayWith = ([first, ...more]: Typed[], node: ts.Node): ArraySort =>
  newArrayOf(
    numeric(first!.sort) && more.some(({ sort }) => numeric(sort) && sort !== first!.sort) ? 'float64' : first!.sort,
    node,
  );

/** Whether a value becomes an integer that has another numeric type before. */
const narrowed = (e: Expr): boolean =>
  e.kind === 'convert'
    ? e.target === 'number'
    : e.kind === 'conditional'
      ? narrowed(e.yes) || narrowed(e.else)
      : e.kind === 'binding' && narrowed(e.body);

/** Note a new array whose elements are integers unless it gets another number. See `inferNumbers`. */
export function countElements({ numbers }: Lowering, d: Counted, name: string, sort: ArraySort | undefined) {
  if (sort === 'number[]' || numbers.floats.has(d)) numbers.names.set(d, name);
}

/** Note that an array gets these values. If one is no integer by its type, the elements hold any number. See `inferNumbers`. */
export function noteElements(lowering: Lowering, name: string, values: readonly Expr[]) {
  if (values.some(narrowed)) widenElements(lowering, name);
}

function widenElements({ numbers }: Lowering, name: string) {
  for (const [d, id] of numbers.names) if (id === name) numbers.widened.add(d);
}

// Lower a pure callback block to a conditional expression. Sequencing the
// initializer separately retains its checks even if the binding is unused.
function callbackBody(
  lowering: Lowering,
  body: ts.ConciseBody,
  scope: Scope,
  mode: Mode,
  /** Whether only the truth of the result matters. */
  tests = false,
  callbackStatements?: readonly ts.Statement[],
  make?: (node: ts.Expression, mode: Mode) => Typed,
): Typed {
  const { checker, projected, policy } = lowering;
  const result = (node: ts.Expression, inner: Mode): Typed => {
    if (make) return make(node, inner);
    return tests
      ? { sort: 'boolean', expr: lowering.condition(node, scope, inner) }
      : lowering.expression(node, scope, inner);
  };
  if (!ts.isBlock(body)) return result(body, mode);
  // Branch lowering duplicates continuations, so bound the expression tree.
  let complexity = 0;
  function count(node: ts.Node) {
    if (ts.isIfStatement(node)) complexity++;
    ts.forEachChild(node, count);
  }
  for (const callbackStatement of callbackStatements ?? body.statements) count(callbackStatement);
  if (complexity > 8) fail(body, 'Array callback has too many branches');
  const callbackDeclared = new Set(mode.callbackDeclared);
  function collectLocals(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) callbackDeclared.add(symbol);
    }
    ts.forEachChild(node, collectLocals);
  }
  for (const callbackStatement of callbackStatements ?? body.statements) collectLocals(callbackStatement);
  function lowerCallback(items: readonly ts.Statement[], locals: ReadonlyMap<ts.Symbol, Typed>): Typed {
    const [first, ...rest] = items;
    if (!first) return fail(body, 'Array callback must return a value on every path');
    const inner: Mode = { ...mode, callbackLocals: locals, callbackDeclared };
    if (ts.isReturnStatement(first) && first.expression) return result(first.expression, inner);
    if (ts.isBlock(first)) return lowerCallback([...first.statements, ...rest], locals);
    if (ts.isIfStatement(first)) {
      const test = lowering.condition(first.expression, scope, inner);
      const yes = lowerCallback([first.thenStatement, ...rest], locals);
      const no = lowerCallback(first.elseStatement ? [first.elseStatement, ...rest] : rest, locals);
      const sort = yes.sort === no.sort ? yes.sort : numeric(yes.sort) && numeric(no.sort) ? 'float64' : undefined;
      if (!sort) return fail(first, `Expected ${yes.sort}, got ${no.sort}`);
      return {
        sort,
        expr: {
          kind: 'conditional',
          loc: location(first),
          test,
          yes: convert(yes, sort, first),
          else: convert(no, sort, first),
        },
      };
    }
    if (
      ts.isVariableStatement(first) &&
      (first.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
    ) {
      const bindings = first.declarationList.declarations;
      function bind(index: number, env: ReadonlyMap<ts.Symbol, Typed>): Typed {
        if (index === bindings.length) return lowerCallback(rest, env);
        const d = bindings[index]!;
        const split = callbackSplit(lowering, d, scope, { ...inner, callbackLocals: env });
        if (split) {
          const result = bind(index + 1, split.next);
          return {
            sort: result.sort,
            expr: { kind: 'binding', name: split.name, value: split.value, body: result.expr, loc: location(d) },
          };
        }
        if (!ts.isIdentifier(d.name) || !d.initializer)
          return fail(d, 'Array callback locals need a simple const initializer');
        const outer = scope.get(d.name.text);
        if (projected && scope.has('#' + d.name.text) && (!outer || isArray(outer) || isCollection(outer)))
          return fail(d, 'Shadowing is supported only for scalar locals in isolated mode');
        const init = d.initializer;
        const here = { ...inner, callbackLocals: env };
        if (
          !d.type &&
          !commentType(d) &&
          ts.isCallExpression(init) &&
          ts.isPropertyAccessExpression(init.expression) &&
          init.expression.name.text === 'get' &&
          lowering.mapNamed(init.expression.expression)
        ) {
          const path = optionalPath(lowering, init, scope, here);
          if (path?.optional && path.index && typeof path.sort !== 'string') {
            // Keep both the lookup position and its presence flag inside the
            // callback, even when no later read needs the object.
            checkFields(checker, init, checker.getTypeAtLocation(d.name));
            const { optional, ...known } = path;
            const before = behindOptional(lowering, d, known, optional, scope);
            const nextValue = bind(index + 1, env);
            let expr = nextValue.expr;
            for (const step of before.toReversed()) {
              if (step.kind !== 'const') return fail(d, 'A callback can read only an immutable Map');
              expr = { kind: 'binding', name: step.name, loc: step.loc, value: step.expr, body: expr };
            }
            return { sort: nextValue.sort, expr };
          }
        }
        let value = lowering.expression(init, scope, here);
        const annotation = d.type ?? commentType(d);
        if (annotation) {
          if (
            !numericAnnotationName(annotation, checker) &&
            ![
              ts.SyntaxKind.NumberKeyword,
              ts.SyntaxKind.BigIntKeyword,
              ts.SyntaxKind.BooleanKeyword,
              ts.SyntaxKind.StringKeyword,
            ].includes(annotation.kind)
          )
            return fail(annotation, 'Array callback locals support only primitive or built-in numeric annotations');
          const sort = declared(primitive(checker.getTypeAtLocation(d), d), annotation, checker, policy);
          value = { sort, expr: convert(value, sort, d) };
        }
        const symbol = checker.getSymbolAtLocation(d.name);
        if (!symbol) return fail(d, 'Unbound array callback local');
        lowering.noteQuotient(d.name, value);
        const name = lowering.freshCallbackBinding();
        const check = lowering.obligation(annotation, name, d, value.sort);
        const next = new Map(env).set(symbol, { sort: value.sort, expr: { kind: 'var', loc: location(d), name } });
        const result = bind(index + 1, next);
        const loc = location(d);
        return {
          sort: result.sort,
          expr: { kind: 'binding', loc, name, value: value.expr, body: result.expr, ...(check && { check }) },
        };
      }
      return bind(0, locals);
    }
    if (ts.isExpressionStatement(first)) {
      const call = ts.isCallExpression(first.expression) && generated(first.expression) && first.expression;
      if (
        call &&
        marker(checker, call) === 'lemma' &&
        !inner.inContract &&
        !inner.inAssertion &&
        !make &&
        !lowering.fn.lemma &&
        !lowering.fn.spec &&
        !lowering.policy.method
      ) {
        const use = call.arguments.at(0);
        if (
          call.questionDotToken ||
          call.arguments.length !== 1 ||
          !use ||
          !ts.isCallExpression(use) ||
          use.questionDotToken ||
          !lowering.signatureOf(use.expression)?.fn.lemma
        )
          return fail(first, 'Expected the call of one lemma after @lemma, as in @lemma name(a, b)');
        const { expr: value } = lowering.expression(use, scope, { ...inner, inContract: true }, { lemma: true });
        const next = lowerCallback(rest, locals);
        return {
          sort: next.sort,
          expr: {
            kind: 'binding',
            loc: location(first),
            name: lowering.freshCallbackBinding(),
            value,
            body: next.expr,
          },
        };
      }
      if (call) fail(first, `@${marker(checker, call)} in a comment is unsupported in the callback of an array method`);
      return fail(
        first,
        'Unsupported statement or write in array callback: ' +
          first.expression.getText() +
          (ts.isCallExpression(first.expression) && marker(checker, first.expression) === 'invariant'
            ? '. ' + invariantFirst
            : ''),
      );
    }
    return fail(first, 'Array callbacks support only const declarations, if statements and returns');
  }
  return lowerCallback(callbackStatements ?? body.statements, mode.callbackLocals ?? new Map());
}

/** The numeric type that a type names, also through an alias or in a field, if it says more than `number` does. */
function numericPart(node: ts.Node, checker: ts.TypeChecker, seen = new Set<ts.Node>()): string | undefined {
  const name = numericAnnotationName(node as ts.TypeNode, checker);
  if (name) return name === 'float64' ? undefined : name;
  const inner = (child: ts.Node) => numericPart(child, checker, seen);
  const named = ts.isTypeReferenceNode(node)
    ? node.typeName
    : ts.isTypeQueryNode(node)
      ? node.exprName
      : // The type after `extends`.
        ts.isExpressionWithTypeArguments(node) && node.expression;
  for (const meaning of (named && resolveSymbol(named, checker)?.declarations) || []) {
    if (seen.has(meaning) || builtIn(meaning)) continue;
    seen.add(meaning);
    const found = ts.forEachChild(meaning, inner);
    if (found) return found;
  }
  return ts.forEachChild(node, inner);
}

/** Reject a numeric type in the type of a record, unless that is the type that the array gives its elements. */
export function checkRecordType(lowering: Lowering, param: ts.ParameterDeclaration, array: ts.Expression) {
  const { checker } = lowering;
  const type = typeOf(param);
  if (!type) return;
  const own = checker.getIndexTypeOfType(checker.getTypeAtLocation(array), ts.IndexKind.Number);
  if (ts.isTypeReferenceNode(type) && !type.typeArguments && checker.getTypeFromTypeNode(type) === own) return;
  const found = numericPart(type, checker);
  if (found) fail(type, `${found} is not checked in this type. Use the type that the array gives its elements`);
}

/**
 * Introduce the names of an element and its position in a callback. An object has no value, so its name, or the names in
 * its pattern, stand for its fields at the position. Only the scope from `enter` has the element.
 */
function visited(
  lowering: Lowering,
  array: ts.Expression,
  [item, index]: readonly ts.ParameterDeclaration[],
  scope: Scope,
  sort: ArraySort,
  records?: RecordPath,
  placed = !!records,
) {
  if (!item)
    return {
      element: lowering.freshCallbackBinding(),
      position: undefined,
      enter: () => new Map(scope),
      check: (body: Typed) => body,
    };
  const pattern =
    !!records &&
    (lowering.isMap(records) || isPair(records.sort)
      ? ts.isArrayBindingPattern(item!.name)
      : ts.isObjectBindingPattern(item!.name));
  if (pattern && (item!.dotDotDotToken || item!.initializer))
    fail(item!, 'Only simple required parameters are supported');
  const name = pattern ? item!.name : parameterName(item!);
  const element = records ? lowering.freshCallbackBinding() : lowering.introduce(name as ts.Identifier, scope);
  // The position of an object is read wherever its fields are, also where an inner name hides the one in the source.
  const unique = placed ? lowering.freshCallbackBinding() : undefined;
  const named = index && lowering.introduce(parameterName(index), scope, false, unique);
  const position = unique ?? named;
  if (position) scope.set(position, 'number');
  if (records) checkRecordType(lowering, item!, array);
  const typed = records ? undefined : typedParameter(lowering, item!, element, elementSort(sort));
  const place = index && typedParameter(lowering, index, position!, 'number');
  if (place && place.sort !== 'number') fail(index, 'The position is an integer. Give it the type number or int');
  const enter = () => {
    const inner = new Map(scope);
    if (typed) return inner.set(element, typed.sort);
    const at: Expr = { kind: 'var', name: position!, loc: location(item!) };
    bindPath(lowering, name, visitedPath(records!, at, name), inner);
    return inner;
  };
  const check = (body: Typed) => {
    const inner = place?.check?.(body) ?? body;
    return typed?.check?.(inner) ?? inner;
  };
  return { element, position, enter, check };
}

// A nested array exposes its length. The presence of the requested text
// in a nonempty row is an arbitrary predicate of its position and the text.
function nestedSearch(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed | undefined {
  const callee = node.expression;
  if (
    !mode.inCallback ||
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'some' ||
    node.questionDotToken ||
    callee.questionDotToken ||
    node.arguments.length !== 1
  )
    return;
  const field = callee.expression;
  if (!ts.isPropertyAccessExpression(field) || field.questionDotToken || !ts.isIdentifier(field.expression)) return;
  const { checker } = lowering;
  const type = checker.getTypeAtLocation(field);
  if (
    !checker.isArrayType(type) ||
    !(checker.getIndexTypeOfType(type, ts.IndexKind.Number)!.flags & ts.TypeFlags.String)
  )
    return;
  const predicate = node.arguments[0]!;
  if (!ts.isArrowFunction(predicate) || predicate.modifiers?.length || predicate.parameters.length !== 1) return;
  const arg = predicate.parameters[0]!;
  if (!ts.isIdentifier(arg.name) || arg.initializer || arg.dotDotDotToken || ts.isBlock(predicate.body)) return;
  const test = plainName(predicate.body);
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !ts.isIdentifier(test.left) ||
    checker.getSymbolAtLocation(test.left)?.valueDeclaration !== arg
  )
    return;
  const needle = test.right;
  if (
    !ts.isStringLiteral(needle) &&
    (!ts.isIdentifier(needle) ||
      !lowering.declaration.parameters.includes(
        checker.getSymbolAtLocation(needle)?.valueDeclaration as ts.ParameterDeclaration,
      ))
  )
    return;
  const row = recordPath(lowering, field.expression, scope, mode);
  if (!row?.index || row.optional || row.nil || typeof row.sort === 'string') return;
  const cells = row.sort.find((f) => f.name === field.name.text);
  if (
    !cells ||
    cells.nil ||
    cells.optional ||
    cells.when ||
    typeof cells.sort === 'string' ||
    cells.sort[0]?.name !== 'length'
  )
    return;
  const loc = location(node);
  const length: Expr = { kind: 'index', name: row.name + '.' + cells.name + '.length', index: row.index, loc };
  const value = lowering.expected(needle, scope, mode, 'string');
  return {
    sort: 'boolean',
    expr: {
      kind: 'binary',
      op: '&&',
      loc,
      left: { kind: 'binary', op: '>', left: length, right: { kind: 'literal', value: 0, loc }, loc },
      right: { kind: 'apply', name: '#nestedSome', fresh: true, args: [row.index, value], sort: 'boolean', loc },
    },
  };
}

/** A method of an array of records whose result is a scalar. Undefined if the receiver is no such array. */
export function recordCall(lowering: Lowering, node: ts.CallExpression, scope: Scope, mode: Mode): Typed | undefined {
  const nested = nestedSearch(lowering, node, scope, mode);
  if (nested) return nested;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !lowering.isName(callee.expression)) return;
  const records = recordPath(lowering, callee.expression, scope, mode);
  if (!records?.array) return;
  if (node.questionDotToken || lowering.skips(callee)) fail(node, 'Optional chaining is unsupported');
  const method = callee.name.text;
  const { name, sort } = firstField(records);
  if (method === 'map') fail(node, 'Bind a map result directly to a const or return it');
  if (method === 'reduce') return reduce(lowering, node, scope, mode, name, sort, records);
  // The element that `find` gives is a way to its fields, so only its position is a value. See `recordPath`.
  const found = /^find(?:Last)?$/.test(method) ? method + 'Index' : method;
  const { expr } = iterate(lowering, node, scope, mode, name, sort, found, undefined, records);
  return { sort: found.endsWith('Index') ? 'number' : 'boolean', expr };
}

// Lower an inline pure arrow over a readonly dense array. The body is a
// single expression evaluated for every index, so its obligations are
// checked for all elements, including ones after a short-circuit.
const keepsMissing = (sort: Sort) => `${canBe('An element', sort)} where this filter keeps it`;

/** Whether TypeScript takes the elements of `xs.filter(...)` for values that are neither null nor undefined. */
export function dropsMissing({ checker }: Lowering, node: ts.CallExpression): boolean {
  const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(node), ts.IndexKind.Number);
  const nil = element && nilOf(element);
  return !!nil && !nil.null && !nil.undefined;
}

/**
 * The rows of `test ? [a, b] : []` in the callback of `flatMap`: each value, and when there is a row, if some elements
 * have none. All other rows have the same length. A value that no row has is a literal, and nothing reads it.
 */
function chosenRows(
  lowering: Lowering,
  node: ts.ConditionalExpression,
  scope: Scope,
  mode: Mode,
  target: Sort | undefined,
  refuse: () => never,
): { sort: ArraySort; values: Expr[]; some?: Expr } {
  type Rows = ReturnType<typeof arrayValue> | { test: Expr; yes: Rows; no: Rows };
  let sort: ArraySort | undefined;
  let width = 0;
  let mixed = false;
  const rowsOf = (given: ts.Expression, wanted?: ArraySort): Rows => {
    const at = plainName(given);
    if (ts.isConditionalExpression(at))
      return {
        test: lowering.condition(at.condition, scope, mode),
        yes: rowsOf(at.whenTrue, wanted),
        no: rowsOf(at.whenFalse, wanted),
      };
    if (!ts.isArrayLiteralExpression(at) || at.elements.some(ts.isSpreadElement)) return refuse();
    if (!at.elements.length) return;
    const row = arrayValue(lowering, at, scope, mode, wanted);
    if (row?.expr.kind !== 'elements' || (width && row.expr.values.length !== width)) return refuse();
    width = row.expr.values.length;
    // Numbers of several types are all float64.
    if (sort && row.sort !== sort && !(numeric(elementSort(sort)) && numeric(elementSort(row.sort))))
      fail(at, `Expected readonly ${sort}, got ${row.sort}`);
    mixed ||= !!sort && row.sort !== sort;
    sort = mixed ? 'float64[]' : row.sort;
    return row;
  };
  if (target === 'object') refuse();
  let rows = rowsOf(node, target && arrayOf(target));
  if (!sort) return refuse();
  if (mixed) rows = rowsOf(node, sort);
  const element = elementSort(sort);
  const { base, ...nil } = sortParts(element);
  const loc = location(node);
  const literal = (value: string | number | bigint | boolean): Expr => ({ kind: 'literal', value, loc });
  const unread = { number: 0, float64: 0, string: '', bigint: 0n }[base as 'number'];
  if (unread === undefined) return fail(node, `flatMap cannot leave out elements of the type ${element}`);
  const plain: Typed = { sort: base === 'float64' ? 'number' : base!, expr: literal(unread) };
  // Through its own type, 0 also says that the value is an integer, as the index of an element is.
  const filler = convert({ sort: base!, expr: convert(plain, base!, node) }, nullable(base, nil), node);
  const either = (test: Expr, yes: Expr, no: Expr): Expr => ({ kind: 'conditional', loc, test, yes, else: no });
  const value = (from: Rows, i: number): Expr => {
    if (!from) return filler;
    if ('test' in from) return either(from.test, value(from.yes, i), value(from.no, i));
    return (from.expr as Extract<Expr, { kind: 'elements' }>).values[i]!;
  };
  const some = (from: Rows): Expr | boolean => {
    if (!from || !('test' in from)) return !!from;
    const [yes, no] = [some(from.yes), some(from.no)];
    if (typeof yes === 'boolean' && typeof no === 'boolean')
      return yes === no ? yes : yes ? from.test : { kind: 'unary', op: '!', operand: from.test, loc };
    const [a, b] = [yes, no].map((x) => (typeof x === 'boolean' ? literal(x) : x));
    return either(from.test, a!, b!);
  };
  const test = some(rows);
  return {
    sort,
    values: Array.from({ length: width }, (_, i) => value(rows, i)),
    ...(typeof test !== 'boolean' && { some: test }),
  };
}

export function tablePredicate(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    ts.isOptionalChain(node) ||
    mode.inCallback
  )
    return;
  const method = node.expression.name.text;
  if (method !== 'some' && method !== 'every') return;
  const input = node.expression.expression;
  const loc = location(node);
  const literal = (value: number | string): Expr => ({ kind: 'literal', value, loc });
  let sort: ArraySort = 'string[]';
  let values: Expr[];
  if (ts.isArrayLiteralExpression(input) && input.elements.length && !input.elements.some(ts.isSpreadElement)) {
    const array = arrayValue(lowering, input, scope, mode);
    if (array?.expr.kind !== 'elements') return;
    sort = array.sort;
    values = array.expr.values;
  } else {
    const table = constantTable(input, lowering.checker, lowering.constants);
    if (
      table?.kind !== 'array' ||
      !table.entries.length ||
      !table.entries.every((e) => e.part !== undefined || ts.isStringLiteralLike(e.value))
    )
      return;
    values = table.entries.map((entry) => literal(entry.part ?? (entry.value as ts.StringLiteralLike).text));
  }
  const { expr } = iterate(lowering, node, scope, mode, lowering.freshCallbackBinding(), sort, method);
  if (expr.kind !== 'iterate') return;
  // Bind each known entry to the same checked callback body. JavaScript short-circuits in list order.
  // Evaluate every initializer before short-circuiting the callback.
  const names = values.map(() => lowering.freshCallbackBinding());
  const tests = names.map((name, i): Expr => {
    const body: Expr = expr.position
      ? { kind: 'binding', name: expr.position, value: literal(i), body: expr.body, loc }
      : expr.body;
    return {
      kind: 'binding',
      name: expr.element,
      value: { kind: 'var', name, loc },
      body,
      loc,
    };
  });
  return {
    sort: 'boolean',
    expr: values.reduceRight<Expr>(
      (body, value, i) => ({ kind: 'binding', name: names[i]!, value, body, loc }),
      tests.reduce((left, right): Expr => ({
        kind: 'binary',
        op: method === 'some' ? '||' : '&&',
        left,
        right,
        loc,
      })),
    ),
  };
}

export function iterate(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  name: string,
  sort: ArraySort,
  method: string,
  target?: Sort,
  records?: RecordPath,
  /** Gives one scalar of the new object that the callback of `map` returns, where `place` is the position. */
  make?: (node: ts.Expression, scope: Scope, mode: Mode, place: Expr) => Typed,
) {
  const { mutable } = lowering;
  const loc = location(node);
  const from = method === 'map' && isArrayFrom(node, lowering.checker);
  if (/^find(?:Last)?$/.test(method) && (!lowering.nullable || lowering.methods?.untyped))
    fail(node, `Array ${method} is unsupported in a method. Use ${method}Index and an indexed read`);
  if (method === 'reduceRight') fail(node, 'Array reduceRight is unsupported. Use reduce');
  if (method === 'shift' && mutable.has(name))
    fail(
      node,
      'Call shift as a statement, or where the statement always evaluates it first, as in const first = parts.shift()',
    );
  if (method === 'pop' && mutable.has(name)) fail(node, 'Call pop as a statement on a mutable local array');
  if (method === 'push')
    fail(node, mutable.has(name) ? 'Call push only as a statement; its result is unsupported' : aliasing('push'));
  if (!['every', 'some', 'find', 'findIndex', 'findLast', 'findLastIndex', 'map', 'flatMap', 'filter'].includes(method))
    fail(node, unsupportedMethod(method));
  const arrow = callbackArgument(lowering, node.arguments[from ? 1 : 0], scope);
  if (
    (method === 'some' || method === 'every') &&
    !records &&
    numeric(elementSort(sort)) &&
    !node.typeArguments &&
    node.arguments.length === 1 &&
    arrow &&
    ts.isPropertyAccessExpression(arrow) &&
    arrow.name.text === 'isFinite' &&
    platformGlobal(arrow.expression, lowering.checker) &&
    arrow.expression.text === 'Number' &&
    builtIn(lowering.checker.getSymbolAtLocation(arrow.name)?.valueDeclaration)
  ) {
    const element = lowering.freshCallbackBinding();
    const body: Expr = { kind: 'math', method: 'isFinite', args: [{ kind: 'var', name: element, loc }], loc };
    const expr: Expr = { kind: 'iterate', method, name, element, body, loc };
    return { sort: undefined, expr };
  }
  if (
    method === 'filter' &&
    !records &&
    !node.typeArguments &&
    node.arguments.length === 1 &&
    arrow &&
    ts.isIdentifier(arrow) &&
    arrow.text === 'Boolean' &&
    builtIn(lowering.checker.getSymbolAtLocation(arrow)?.valueDeclaration) &&
    elementSort(sort) === 'string'
  ) {
    const element = lowering.freshCallbackBinding();
    const body: Expr = {
      kind: 'binary',
      op: '!==',
      loc,
      left: { kind: 'var', name: element, loc },
      right: { kind: 'literal', value: '', loc },
    };
    const expr: Expr = { kind: 'iterate', method, name, element, body, sort, loc };
    return { sort, expr };
  }
  if (
    method === 'filter' &&
    !records &&
    !node.typeArguments &&
    node.arguments.length === 1 &&
    arrow &&
    ts.isIdentifier(arrow) &&
    !mode.inContract &&
    !mode.inCallback
  ) {
    const target = lowering.signatureOf(arrow);
    if (target && ts.isFunctionDeclaration(target.declaration) && target.declaration.parameters.length === 1) {
      const { fn, declaration } = target;
      const [param] = fn.params;
      const [statement] = fn.body;
      const input = declaration.parameters[0]!;
      const scalar = (expr: Expr): boolean =>
        expr.kind === 'var'
          ? expr.name === param?.name && !expr.guard
          : ['binary', 'literal', 'convert', 'unary', 'conditional'].includes(expr.kind) &&
            children(expr).every(scalar);
      if (
        !input.initializer &&
        !input.dotDotDotToken &&
        ts.isIdentifier(input.name) &&
        !fn.requires.length &&
        !fn.trusted &&
        !fn.promise &&
        !fn.spec &&
        !fn.lemma &&
        fn.sort === 'boolean' &&
        fn.params.length === 1 &&
        param &&
        !param.refinement &&
        !param.range &&
        param.sort === elementSort(sort) &&
        fn.body.length === 1 &&
        statement?.kind === 'return' &&
        scalar(statement.expr)
      ) {
        const element = lowering.freshCallbackBinding();
        const replace = (expr: Expr): Expr =>
          expr.kind === 'var' ? { ...expr, name: element } : mapChildren(expr, replace);
        const expr: Expr = { kind: 'iterate', method, name, element, body: replace(statement.expr), sort, loc };
        ((lowering.outer ?? lowering).fn.passes ??= []).push({ name: fn.name, loc, called: true });
        return { sort, expr };
      }
    }
  }
  if (
    node.typeArguments ||
    node.arguments.length !== (from ? 2 : 1) ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers?.length ||
    arrow.typeParameters ||
    (arrow.parameters.length < 1 && (method !== 'map' || !!records || !!make)) ||
    arrow.parameters.length > 2
  )
    return fail(
      node,
      'Expected ' + method + '((x) => e) or ' + method + '((x, i) => e) with one inline arrow and no thisArg',
    );
  const body = arrow.body;
  const inner = new Map(scope);
  const array = from ? node.arguments[0]! : (node.expression as ts.PropertyAccessExpression).expression;
  const { element, position, enter, check } = visited(
    lowering,
    array,
    arrow.parameters,
    inner,
    sort,
    records,
    !!records || !!make,
  );
  const inside = enter();
  if (method === 'flatMap') {
    const message =
      'flatMap needs an expression that returns array literals of one length, which some elements can leave empty, or a split with a nonempty string separator';
    if (
      records &&
      !Object.values(mode).some(Boolean) &&
      !make &&
      !arrow.type &&
      !commentReturnType(arrow) &&
      ts.isPropertyAccessExpression(body) &&
      !body.questionDotToken &&
      ts.isIdentifier(body.expression) &&
      arrow.parameters.length === 1 &&
      lowering.checker.getSymbolAtLocation(body.expression)?.valueDeclaration === arrow.parameters[0]
    ) {
      const row = recordPath(lowering, body.expression, inside, mode);
      const field = row && typeof row.sort !== 'string' && row.sort.find((f) => f.name === body.name.text);
      const type = lowering.checker.getTypeAtLocation(body);
      const item = lowering.checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      const scalar = item && knownSort(item);
      if (
        row?.index &&
        !row.nil &&
        field &&
        !field.nil &&
        !field.when &&
        !field.optional &&
        typeof field.sort !== 'string' &&
        field.sort[0]?.name === 'length' &&
        lowering.checker.isArrayType(type) &&
        scalar &&
        (scalar === 'string' || scalar === 'boolean' || scalar === 'bigint' || scalar === 'float64')
      ) {
        const sort = arrayOf(scalar);
        const chunk: Expr = { kind: 'index', name: row.name + '.' + field.name + '.length', index: row.index, loc };
        const expr: Expr = {
          kind: 'iterate',
          loc,
          method,
          name,
          element,
          position,
          body: chunk,
          sort,
          chunkLength: true,
        };
        return { sort, expr };
      }
    }
    if (
      mode.inContract ||
      mode.inCallback ||
      mode.quantified ||
      mode.inAssertion ||
      records ||
      make ||
      ts.isBlock(body) ||
      arrow.type ||
      commentReturnType(arrow)
    )
      return fail(node, message);
    const innerMode = { ...mode, quantified: true, inCallback: true };
    const part = plainName(body);
    let chunk: Expr;
    let result: ArraySort;
    if (ts.isConditionalExpression(part)) {
      const rows = chosenRows(lowering, part, inside, innerMode, target, () => fail(node, message));
      result = rows.sort;
      const checkedValue = (expr: Expr) => check({ sort: elementSort(result), expr }).expr;
      const row = (values: Expr[]): Expr => ({ kind: 'elements', loc: location(part), sort: result, values });
      const yes = row(rows.values.map(checkedValue));
      chunk = rows.some
        ? {
            kind: 'conditional',
            loc: yes.loc,
            test: check({ sort: 'boolean', expr: rows.some }).expr,
            yes,
            else: row([]),
          }
        : yes;
    } else if (ts.isArrayLiteralExpression(part)) {
      if (!part.elements.length || part.elements.some(ts.isSpreadElement) || target === 'object')
        return fail(node, message);
      const literal = arrayValue(lowering, part, inside, innerMode, target && arrayOf(target));
      if (literal?.expr.kind !== 'elements') return fail(part, message);
      result = literal.sort;
      chunk = {
        ...literal.expr,
        values: literal.expr.values.map((expr) => check({ sort: elementSort(result), expr }).expr),
      };
    } else {
      const parts = splitArray(lowering, part, inside, innerMode);
      if (parts?.expr.kind !== 'parts' || parts.expr.regex || parts.expr.limit) return fail(part, message);
      const { separator } = parts.expr;
      if (separator.kind !== 'literal' || !separator.value) return fail(part, message);
      result = parts.sort;
      chunk = { ...parts.expr, operand: check({ sort: 'string', expr: parts.expr.operand }).expr };
    }
    const expr: Expr = { kind: 'iterate', loc, method, name, element, position, body: chunk, sort: result };
    return { sort: result, expr };
  }
  const wanted = method === 'map' ? target : 'boolean';
  const type = arrow.type ?? commentReturnType(arrow);
  if (make && type)
    fail(type, 'Leave out this type, and give the type of the new array to the const or the result of the function');
  let value = callbackBody(
    lowering,
    body,
    inside,
    { ...mode, quantified: true, inCallback: true },
    method !== 'map',
    undefined,
    make && ((node, own) => make(node, inside, own, { kind: 'var', name: position!, loc: location(node) })),
  );
  value = typedResult(lowering, arrow, value);
  if (wanted) value = { sort: wanted, expr: convert(value, wanted, body) };
  // The array of the results is a constant, so nothing writes other values to it. The same holds for new objects.
  const { sort: made } = value;
  const constant = (!!make || lowering.started.has(body)) && made !== 'object' && made !== 'unknown';
  let result = constant
    ? arrayOf(made)
    : method === 'map'
      ? newArrayOf(made, body)
      : method === 'filter'
        ? sort
        : undefined;
  if (
    method === 'filter' &&
    (records ? !(target && isNullable(target)) && dropsMissing(lowering, node) : isNullable(elementSort(sort)))
  ) {
    // The callback has to keep only elements that are there.
    let kept: Expr | undefined;
    if (records) {
      const own = elementPath(records, { kind: 'var', name: position!, loc });
      if (own.nil)
        kept = checked(
          lowering.freshCallbackBinding(),
          { kind: 'literal', value: true, loc },
          there(lowering, own, loc),
          keepsMissing(own.nil),
          loc,
        );
    } else if (isNullable(elementSort(sort))) {
      const before = sortParts(elementSort(sort));
      const after = lowering.checker.getIndexTypeOfType(lowering.checker.getTypeAtLocation(node), ts.IndexKind.Number);
      const inferred = after ? nilOf(after) : before;
      const requested = target && sortParts(target);
      const next = nullable(before.base, {
        null: before.null && (inferred.null || !!requested?.null),
        undefined: before.undefined && (inferred.undefined || !!requested?.undefined),
      });
      result = arrayOf(next as Exclude<Sort, 'object'>);
      const present = narrowTo(
        { sort: elementSort(sort), expr: { kind: 'var', name: element, loc } },
        next,
        keepsMissing(elementSort(sort)),
      );
      if (next !== elementSort(sort))
        kept = {
          kind: 'binding',
          name: lowering.freshCallbackBinding(),
          value: present.expr,
          body: { kind: 'literal', value: true, loc },
          loc,
        };
    }
    if (kept) value = { sort: 'boolean', expr: { kind: 'binary', op: '&&', left: value.expr, right: kept, loc } };
  }
  const expr: Expr = {
    kind: 'iterate',
    loc,
    method: method as ArrayMethod,
    name,
    element,
    ...(position && { position }),
    body: check(value).expr,
    ...(result && { sort: result }),
  };
  return { sort: result, expr };
}

/** What a Set parameter allows. Its `entries()` gives each value twice and no position. */
export const setUses =
  'A Set parameter supports only size, has, for...of, [...set] and calls that take it by its name. It cannot be changed or aliased';

// A left fold with an explicit initial value. The callback may start with
// invariant(...) clauses over the accumulator, the index and captured values.
// They describe the state before visiting each index, and at the end.
export function reduce(
  lowering: Lowering,
  node: ts.CallExpression,
  scope: Scope,
  mode: Mode,
  name: string,
  sort: ArraySort,
  records?: RecordPath,
  floating = false,
): Typed {
  const { checker } = lowering;
  const loc = location(node);
  const initial = node.arguments[1];
  const arrow = callbackArgument(lowering, node.arguments[0], scope);
  if (node.arguments.length !== 2 || !initial)
    return fail(node, 'Expected reduce((acc, x) => e, init) with an explicit initial value');
  if (
    node.typeArguments ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers?.length ||
    arrow.typeParameters ||
    arrow.parameters.length < 2 ||
    arrow.parameters.length > 3
  )
    return fail(node, 'Expected reduce((acc, x) => e, init) or reduce((acc, x, i) => e, init) with an inline arrow');
  // Without the position, induction over every element is independent of the traversal order.
  const right = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'reduceRight';
  if (right && arrow.parameters.length !== 2) fail(arrow, 'Use a reduceRight callback without an index');
  let init = lowering.expression(initial, scope, mode);
  if (floating) init = { sort: 'float64', expr: convert(init, 'float64', initial) };
  if (isNullable(init.sort)) fail(initial, 'The accumulator of reduce cannot be null or undefined');
  if (isGeneric(init.sort)) fail(initial, 'The accumulator of reduce cannot be of a type parameter. Use a loop');
  if (init.sort === 'unknown') fail(initial, untested('reduce'));
  const state = new Map(scope);
  const [first, ...others] = arrow.parameters;
  const acc = lowering.introduce(parameterName(first!), state);
  state.set(acc, init.sort);
  const array = (node.expression as ts.PropertyAccessExpression).expression;
  const { element, position, enter, check } = visited(lowering, array, others, state, sort, records);
  const typed = typedParameter(lowering, first!, acc, init.sort);
  const callback: Mode = { ...mode, quantified: true, inCallback: true };
  const invariants: Expr[] = [];
  let statements: readonly ts.Statement[] | undefined;
  if (ts.isBlock(arrow.body)) {
    let count = 0;
    for (const annotation of arrow.body.statements) {
      const call =
        ts.isExpressionStatement(annotation) && ts.isCallExpression(annotation.expression)
          ? annotation.expression
          : undefined;
      if (!call || marker(checker, call) !== 'invariant') break;
      if (call.questionDotToken || call.arguments.length !== 1)
        return fail(annotation, 'Expected invariant with one argument');
      invariants.push(lowering.expected(call.arguments[0]!, state, { ...callback, inContract: true }, 'boolean'));
      count++;
    }
    if (count) noteCall(lowering, node, arrow);
    statements = arrow.body.statements.slice(count);
  }
  const value = callbackBody(lowering, arrow.body, enter().set(acc, typed.sort), callback, false, statements);
  const result = typedResult(lowering, arrow, value);
  const range = numericAnnotationName(scalarAnnotation(typeOf(first!)), checker);
  // An accumulator that starts at an integer can still get any number.
  if (
    init.sort === 'number' &&
    numeric(result.sort) &&
    (result.sort !== init.sort || lowering.numbers.folds) &&
    (!range || range === 'float64')
  )
    return reduce(lowering, node, scope, mode, name, sort, records, true);
  const next = convert(result, init.sort, arrow.body);
  const checked = check({ sort: init.sort, expr: next });
  if (
    right &&
    ts.isNumericLiteral(initial) &&
    Number.isInteger(Number(initial.text)) &&
    ts.isBinaryExpression(arrow.body) &&
    ['|', '&', '^', '<<', '>>', '>>>'].includes(arrow.body.operatorToken.getText())
  ) {
    invariants.push({ kind: 'math', method: 'isInteger', args: [{ kind: 'var', name: acc, loc }], loc });
  }
  // For a contract sum, define the exact left fold at the array length.
  // Loop inference can replace that length with the number of visited items.
  const body = (typed.check?.(checked) ?? checked).expr;
  const exactSum =
    lowering.proofContext(mode) &&
    !records &&
    !position &&
    !invariants.length &&
    ((sort === 'bigint[]' && init.sort === 'bigint') ||
      ((sort === 'float64[]' || sort === 'float32[]') && init.sort === 'float64')) &&
    ((ts.isNumericLiteral(initial) && initial.text === '0') ||
      (ts.isBigIntLiteral(initial) && initial.text === '0n')) &&
    body.kind === 'binary' &&
    body.op === '+' &&
    body.left.kind === 'var' &&
    body.left.name === acc &&
    body.right.kind === 'var' &&
    body.right.name === element;
  // For a nonnegative sum, propose just the sign. The ordinary invariant
  // obligations still check the initial value and the rounded callback.
  if (
    !invariants.length &&
    !exactSum &&
    init.sort === 'float64' &&
    next.kind === 'binary' &&
    next.op === '+' &&
    next.left.kind === 'var' &&
    next.left.name === acc &&
    next.right.kind === 'var' &&
    next.right.name === element
  ) {
    const zero = (e: Expr): boolean => (e.kind === 'convert' ? zero(e.operand) : e.kind === 'literal' && e.value === 0);
    const positive = (e: Expr, x: string): boolean => {
      if (e.kind !== 'binary') return false;
      if (e.op === '&&') return positive(e.left, x) || positive(e.right, x);
      return (
        (e.op === '<=' && zero(e.left) && e.right.kind === 'var' && e.right.name === x) ||
        (e.op === '>=' && zero(e.right) && e.left.kind === 'var' && e.left.name === x)
      );
    };
    if (
      zero(init.expr) &&
      lowering.fn.requires.some(
        (e) => e.kind === 'iterate' && e.method === 'every' && e.name === name && positive(e.body, e.element),
      )
    )
      invariants.push({ kind: 'binary', op: '>=', left: { kind: 'var', name: acc, loc }, right: init.expr, loc });
  }
  return {
    sort: init.sort,
    expr: {
      kind: 'reduce',
      loc,
      name,
      acc,
      element,
      ...(position && { position }),
      init: init.expr,
      body,
      ...(exactSum && { upper: { kind: 'length' as const, name, loc } }),
      invariants,
    },
  };
}

// `[a, ...xs, b]` or the rest arguments of a call. Each run of plain elements between spreads is an array of its own.
export function joined(
  lowering: Lowering,
  node: ts.ArrayLiteralExpression | ts.CallExpression,
  scope: Scope,
  mode: Mode,
  target?: ArraySort,
  start = 0,
  lowered?: ReadonlyMap<ts.Expression, Typed>,
): { sort: ArraySort; expr: Expr } {
  let sort = target;
  let floats = false;
  const spreadArgs = ts.isCallExpression(node);
  const elements = spreadArgs ? node.arguments.slice(start) : node.elements;
  /** The array of a spread. The spread copies the elements that a local array has now, so it creates no alias. */
  const spreadOf = (node: ts.Expression): { sort: ArraySort; expr: Expr } => {
    const choice = plainName(node);
    if (
      ts.isBinaryExpression(choice) &&
      choice.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ts.isIdentifier(choice.left)
    ) {
      const name = lowering.missing(choice.left);
      if (name) {
        const loc = location(choice);
        const test = lowering.isThere(name, loc);
        const yes = lowering.where(name, () => spreadOf(choice.left));
        const no = spreadOf(choice.right);
        if (yes.sort !== no.sort) fail(choice, 'Use the same element type for an array and its fallback');
        return { sort: yes.sort, expr: { kind: 'conditional', loc, test, yes: yes.expr, else: no.expr } };
      }
    }
    if (
      ts.isPropertyAccessExpression(choice) &&
      !choice.questionDotToken &&
      ts.isIdentifier(choice.expression) &&
      lowering.checker.isTupleType(lowering.checker.getTypeAtLocation(choice))
    ) {
      const path = recordPath(lowering, choice, scope, mode);
      if (path && !path.array && !path.index && !path.nil && !path.claimable && typeof path.sort !== 'string') {
        const fields = path.sort;
        const sort = fields[0]?.sort;
        if (
          (sort === 'number' || sort === 'float64' || sort === 'string' || sort === 'boolean' || sort === 'bigint') &&
          fields.every((f, i) => !f.array && f.name === String(i) && f.sort === sort)
        ) {
          const loc = location(choice);
          const values = fields.map((f) => readField(lowering, fieldOf(path, f), loc));
          return { sort: arrayOf(sort), expr: { kind: 'elements', loc, values, sort: arrayOf(sort) } };
        }
      }
    }
    if (ts.isConditionalExpression(choice)) {
      const test = lowering.condition(choice.condition, scope, mode);
      const [yes, no] = [choice.whenTrue, choice.whenFalse].map((arm) => {
        const value = plainName(arm);
        return ts.isArrayLiteralExpression(value) && !value.elements.length ? undefined : spreadOf(arm);
      });
      const own = yes?.sort ?? no?.sort ?? sort;
      if (!own) return fail(node, 'Annotate the element type of an empty array literal');
      if (yes && no && yes.sort !== no.sort) {
        if (target || ![yes, no].every((arm) => numeric(elementSort(arm.sort))))
          fail(node, `Expected two arrays with elements of the same type, got ${yes.sort} and ${no.sort}`);
        floats = true;
      }
      const loc = location(node);
      const nothing: Expr = { kind: 'elements', loc, sort: own, values: [] };
      return {
        sort: own,
        expr: { kind: 'conditional', loc, test, yes: yes?.expr ?? nothing, else: no?.expr ?? nothing },
      };
    }
    const declaration = namedConstant(node, lowering.checker, lowering.constants);
    const frozen = declaration?.initializer && frozenValue(declaration.initializer);
    if (frozen?.frozen && ts.isArrayLiteralExpression(frozen.node)) {
      const copy = arrayValue(lowering, frozen.node, new Map(), mode, sort, true);
      if (copy) return copy;
    }
    const local = localLists(lowering, node, scope)?.lists;
    if (local?.[1]) fail(node.parent, entriesUnnamed);
    if (local) return { sort: arrayOf(local[0]!.sort as Scalar), expr: local[0]!.expr };
    const visited = lowering.listName(node);
    // In mixed mode a local initialized with integer literals may have an integer sort.
    // A spread copies those values, so converting them cannot introduce an alias.
    if (
      target === 'float64[]' &&
      ts.isIdentifier(node) &&
      scope.get(lowering.irName(node)) === 'number[]' &&
      !lowering.isSet(node)
    )
      return { sort: target, expr: convertedArray(lowering, node, lowering.irName(node), 'number[]', target) };
    if (visited)
      return {
        sort: scope.get(visited) as ArraySort,
        expr: { kind: 'array', name: visited, loc: location(node.parent) },
      };
    const array = arrayValue(lowering, node, scope, mode, target ?? (sort === 'number[]' ? undefined : sort), true);
    if (!array) refuseUnclaimed(lowering, node, scope, mode);
    return (
      array ??
      fail(node.parent, 'Expected to spread an array binding, literal, map, filter, slice or array-returning call')
    );
  };
  const parts = elements.map((e) => {
    if (ts.isOmittedExpression(e)) return fail(e, holesUnsupported);
    if (!ts.isSpreadElement(e)) return { node: e, value: lowered?.get(e) ?? lowering.expression(e, scope, mode) };
    const { sort: own, expr } = spreadOf(e.expression);
    if (spreadArgs && target && own !== target) fail(e, `Expected readonly ${target}, got ${own}`);
    if (sort === 'number[]' && own === 'float64[]') floats = true;
    else if (sort && own !== sort) fail(e.expression, `Expected readonly ${sort}, got ${own}`);
    sort = own;
    return { node: e, array: expr };
  });
  // The first array does not decide that the others hold integers too.
  if (!target && sort === 'number[]')
    floats ||= parts.some(({ value }) => value && numeric(value.sort) && value.sort !== 'number');
  if (floats) return joined(lowering, node, scope, mode, 'float64[]', start, lowered);
  const arrays: Expr[] = [];
  for (const part of parts) {
    if (part.array) {
      arrays.push(part.array);
      continue;
    }
    const value = convert(part.value, elementSort(sort!), part.node);
    const last = arrays.at(-1);
    // An array literal that is spread can go on with the next elements too.
    if (last?.kind === 'elements') last.values.push(value);
    else arrays.push({ kind: 'elements', loc: location(part.node), sort: sort!, values: [value] });
  }
  return {
    sort: sort!,
    expr: {
      kind: 'join',
      loc: location(spreadArgs ? elements[0]! : node),
      sort: sort!,
      arrays,
      ...(spreadArgs && { spreadArgs: true }),
    },
  };
}

export function sliced(lowering: Lowering, node: ts.CallExpression, name: string, scope: Scope, mode: Mode): Expr {
  if (node.typeArguments || node.arguments.length > 2)
    fail(node, 'Expected slice(start, end) with at most two positions');
  const [from, to] = node.arguments.map((e) => lowering.expected(e, scope, mode, 'number'));
  return { kind: 'slice', loc: location(node), name, ...(from && { from }), ...(to && { to }) };
}

/** Refuse to read an array that has no name. */
export function withoutName(array: ts.Expression, mode: Mode): never {
  let node = array;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isAssertionExpression(node)) fail(node, 'Read an array without as');
  return fail(
    array,
    (mode.inContract && !mode.loopTest) || mode.inAssertion || mode.inCallback
      ? 'An array cannot get a name in a contract or a callback. Of filter and slice, only the length can be read here, as in xs.filter(...).length'
      : 'Give this array a name to read more of it, as in const kept = xs.filter(...)',
  );
}

/** The length of `xs.filter(...)` or `xs.slice(...)` without a name for the new array. */
export function count(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const call = counted(node);
  if (!call || lowering.chains(node) || lowering.chains(call)) return;
  const { expression: object, name: method } = call.expression;
  const source = receiver(lowering, object, scope, mode);
  if (!source) {
    if (lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(object))) withoutName(object, mode);
    return;
  }
  const { name, records } = source;
  const sort = scope.get(name);
  if (!isArray(sort)) return;
  const array =
    method.text === 'slice'
      ? sliced(lowering, call, name, scope, mode)
      : iterate(lowering, call, scope, mode, name, sort, 'filter', undefined, records).expr;
  return { sort: 'number', expr: { kind: 'count', array, loc: location(node) } };
}

const isJoinable = (checker: ts.TypeChecker, node: ts.Expression) => {
  const type = checker.getTypeAtLocation(node);
  return isList(type, checker) || checker.isTupleType(type);
};

export function reversedText(lowering: Lowering, node: ts.Node): ts.Expression | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== 'join' ||
    ts.isOptionalChain(node) ||
    node.arguments.length !== 1
  )
    return;
  const object = node.expression.expression;
  const [separator] = node.arguments;
  // Iterating a string groups surrogate pairs. Reversing this fresh
  // array and joining without a separator is one operation on code points.
  if (
    separator &&
    ts.isStringLiteralLike(separator) &&
    separator.text === '' &&
    ts.isCallExpression(object) &&
    !ts.isOptionalChain(object) &&
    !object.arguments.length &&
    ts.isPropertyAccessExpression(object.expression) &&
    object.expression.name.text === 'reverse' &&
    isArrayFrom(object.expression.expression, lowering.checker) &&
    builtIn(lowering.checker.getResolvedSignature(object)?.declaration) &&
    builtIn(lowering.checker.getResolvedSignature(node)?.declaration)
  ) {
    const from = object.expression.expression;
    const [input] = from.arguments;
    if (
      input &&
      from.arguments.length === 1 &&
      !ts.isSpreadElement(input) &&
      stringType(lowering.checker.getTypeAtLocation(input))
    ) {
      return input;
    }
  }
}

/** `xs.join(separator)` for an array of strings or numbers. */
export function join(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: object, name } = node.expression;
  if (name.text !== 'join' || !isJoinable(lowering.checker, object)) return;
  const [separator, extra] = node.arguments;
  if (ts.isOptionalChain(node) || node.typeArguments || extra || (separator && ts.isSpreadElement(separator)))
    fail(node, 'Expected join(separator) with at most one argument');
  const loc = location(node);
  const input = reversedText(lowering, node);
  if (input) {
    const text = lowering.expected(input, scope, mode, 'string');
    return { sort: 'string', expr: { kind: 'string', method: 'reverseCodePoints', args: [text], loc } };
  }
  const array = joinable(lowering, object, node, scope, mode, joinForm);
  if (!array) return withoutName(object, mode);
  const element = elementSort(array.sort);
  if (element !== 'string' && element !== 'number' && element !== 'float64') fail(node, joinForm);
  const between: Expr = separator
    ? lowering.expected(separator, scope, mode, 'string')
    : { kind: 'literal', value: ',', loc };
  return { sort: 'string', expr: { kind: 'joined', array: array.expr, separator: between, loc } };
}

/** The text of an array of numbers, strings, booleans or bigints in a template or `String(x)`: its elements with commas between them. */
export function listText(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr | undefined {
  if (!isJoinable(lowering.checker, node)) return;
  const array = joinable(lowering, node, node, scope, mode, listForm);
  if (!array) return;
  if (!['number', 'float64', 'string', 'boolean', 'bigint'].includes(elementSort(array.sort) as string))
    fail(node, listForm);
  const loc = location(node);
  return { kind: 'joined', array: array.expr, separator: { kind: 'literal', value: ',', loc }, implicit: true, loc };
}

/** The methods that the text of an array calls. The source does not name them. */
export const listTextCalls = ['join', 'toString'];
export const textReplacedHere = 'The text of an array may be replaced, because this file writes to join or toString';

/** Whether a function uses the text of an array. */
export const readsListText = (fn: Fn) => evaluates(fn, (e) => e.kind === 'joined' && !!e.implicit);

/** Whether the contract or the body of a function has such an expression. */
export function evaluates({ requires, ensures, body }: Fn, test: (e: Expr) => boolean): boolean {
  const found = (e: Expr): boolean => test(e) || children(e).some(found);
  const own = [...requires, ...ensures.map(({ expr }) => expr), ...[...statements(body)].flatMap(expressions)];
  return own.some(found);
}

function joinable(
  lowering: Lowering,
  node: ts.Expression,
  whole: ts.Expression,
  scope: Scope,
  mode: Mode,
  message: string,
) {
  const texts = constantTexts(lowering, node, mode);
  if (texts) return { sort: 'string[]' as const, expr: texts };
  const source = receiver(lowering, node, scope, mode);
  const own = source && scope.get(source.name);
  if (source && !source.records && isArray(own))
    return { sort: own, expr: { kind: 'array', name: source.name, loc: location(whole) } as const };
  const value = source ? undefined : arrayValue(lowering, node, scope, mode, undefined, true);
  if (!value && lowering.checker.isTupleType(lowering.checker.getTypeAtLocation(node))) fail(node, pairUses);
  return source ? fail(whole, message) : value;
}

const listForm =
  'The text of an array needs a local or a parameter with elements that are numbers, strings, booleans or bigints. Convert other elements first, as in xs.map((x) => x.name)';
const joinForm =
  'join needs an array of strings or numbers without null and undefined. Convert other elements first, as in const words = xs.map((x) => String(x))';

export interface Source {
  name: string;
  records?: RecordPath;
}
/** Gives an array without a name one. Undefined for an expression that is no array. See `chained`. */
export type Naming = (node: ts.Expression, target?: ArraySort) => Source | undefined;

/** The array that a method runs on. */
export function receiver(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  naming?: Naming,
  target?: ArraySort,
): Source | undefined {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))
    return receiver(lowering, node.expression, scope, mode, naming, target);
  if (!lowering.isName(node)) return naming?.(node, target);
  if (lowering.isSet(node)) fail(node, setUses);
  const path = recordPath(lowering, node, scope, mode);
  return path?.array ? { name: firstField(path).name, records: path } : { name: lowering.irName(node) };
}

/** The link of `xs?.map(f)`, which gives a new array wherever there is an `xs`. */
export function skippedArray(lowering: Lowering, given: ts.Expression) {
  const node = plainName(given);
  const callee = ts.isCallExpression(node) && node.expression;
  if (!callee || !ts.isPropertyAccessExpression(callee)) return;
  return ['map', 'flatMap', 'filter', 'slice', 'toSorted'].includes(callee.name.text)
    ? lowering.skipping(node)
    : undefined;
}

export type Choice = ts.ConditionalExpression | (ts.BinaryExpression & { left: ts.Identifier });
/** Whether an expression chooses between arrays by a test or, as `xs ?? ys`, by whether a parameter is there. */
export const isChoice = (lowering: Lowering, node: ts.Expression): node is Choice =>
  ts.isConditionalExpression(node) ||
  (ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
    !!(lowering.missing(node.left) ?? skippedArray(lowering, node.left)));

export const entriesUnnamed = 'An entry of a Map has no name. Copy its keys, as in [...map.keys()], or its values';

/** Only the standard static method has Array.from's iteration and allocation semantics. */
export function isArrayFrom(
  node: ts.Expression,
  checker: ts.TypeChecker,
): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || ts.isOptionalChain(node))
    return false;
  const { expression: owner, name } = node.expression;
  if (name.text !== 'from' || !ts.isIdentifier(owner) || owner.text !== 'Array') return false;
  const declarations = checker.getSymbolAtLocation(name)?.declarations;
  return (
    builtIn(checker.getSymbolAtLocation(owner)?.valueDeclaration) &&
    !!declarations?.length &&
    declarations.every(builtIn)
  );
}

export function literalArgument(lowering: Lowering, arg: ts.Expression, scope: Scope, mode: Mode, sort: ArraySort) {
  if (ts.isArrayLiteralExpression(arg) && !arg.elements.some(ts.isSpreadElement))
    return arrayValue(lowering, arg, scope, mode, sort)?.expr;
  const table = constantTable(arg, lowering.checker, lowering.constants);
  if (table?.kind !== 'array' || !table.frozen) return;
  const init = namedConstant(arg, lowering.checker, lowering.constants)?.initializer;
  const value = init && frozenValue(init)?.node;
  if (
    value &&
    ts.isArrayLiteralExpression(value) &&
    value.elements.every(
      (e) => ts.isLiteralExpression(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword,
    )
  )
    return arrayValue(lowering, value, new Map(), mode, sort)?.expr;
}
/** Both spread and Array.from visit a fresh Set in insertion order.
 * For these scalar types SameValueZero is strict equality, and storing
 * an element does not change its representation. */
function uniqueArray(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
): { sort: ArraySort; expr: Expr } | undefined {
  const { checker } = lowering;
  const spread = ts.isArrayLiteralExpression(node) && node.elements.length === 1 && node.elements[0]!;
  const set =
    spread && ts.isSpreadElement(spread)
      ? spread.expression
      : isArrayFrom(node, checker) && !node.typeArguments && node.arguments.length === 1 && node.arguments[0];
  if (
    !set ||
    !ts.isNewExpression(set) ||
    !ts.isIdentifier(set.expression) ||
    set.expression.text !== 'Set' ||
    !builtIn(checker.getSymbolAtLocation(set.expression)?.valueDeclaration) ||
    set.typeArguments ||
    set.arguments?.length !== 1
  )
    return;
  const input = set.arguments[0]!;
  if (!ts.isIdentifier(input) || lowering.isSet(input)) return;
  const name = lowering.irName(input);
  const sort = scope.get(name);
  if (sort !== 'string[]' && sort !== 'bigint[]' && sort !== 'boolean[]') return;
  const loc = location(node);
  const element = lowering.freshCallbackBinding();
  const position = lowering.freshCallbackBinding();
  const prior = lowering.freshCallbackBinding();
  const body: Expr = {
    kind: 'quantifier',
    op: 'forall',
    name: prior,
    loc,
    lower: { kind: 'literal', value: 0, loc },
    upper: { kind: 'var', name: position, loc },
    body: {
      kind: 'binary',
      op: '!==',
      loc,
      left: { kind: 'index', name, index: { kind: 'var', name: prior, loc }, loc },
      right: { kind: 'var', name: element, loc },
    },
  };
  return { sort, expr: { kind: 'iterate', method: 'filter', name, sort, element, position, body, loc } };
}

/** The string `s` in `[...s]` and `Array.from(s)`. */
export function iteratedText({ checker }: Lowering, given: ts.Expression): ts.Expression | undefined {
  const node = unwrap(given);
  const [only, ...others] = ts.isArrayLiteralExpression(node)
    ? node.elements.map((e) => (ts.isSpreadElement(e) ? e.expression : undefined))
    : isArrayFrom(node, checker)
      ? node.arguments
      : [];
  return only && !others.length && stringType(checker.getTypeAtLocation(only)) ? only : undefined;
}

// Array-valued expressions: a binding, a dense literal, a literal with spreads, map, filter, slice or a call to a
// function with an array result. Returns undefined for anything else.
export function arrayValue(
  lowering: Lowering,
  original: ts.Expression,
  scope: Scope,
  mode: Mode,
  target?: ArraySort,
  returning = false,
  naming?: Naming,
): { sort: ArraySort; expr: Expr } | undefined {
  const { mutable } = lowering;
  let node = original;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  const loc = location(node);
  let result: { sort: ArraySort; expr: Expr } | undefined;
  const fill = denseFill(node, lowering.checker);
  const all = promiseAll(lowering, node);
  if (all) {
    const map = startedMap(lowering, node, all, mode, returning);
    const { sort, expr } = arrayValue(lowering, map, scope, mode, target, false, naming) ?? {};
    const body = expr?.kind === 'iterate' ? expr.body : undefined;
    // The declared element type can be another one than that of the results.
    if (expr?.kind !== 'iterate' || (body!.kind === 'convert' ? body!.operand : body!).kind !== 'call')
      return refuseStarted(map);
    return { sort: sort!, expr: { ...expr, waits: true } };
  }
  const call = ts.isAwaitExpression(node) ? node.expression : node;
  const callee = ts.isCallExpression(call) ? lowering.signatureOf(call.expression) : undefined;
  const text = iteratedText(lowering, node);
  const unique = uniqueArray(lowering, node, scope);
  if (unique) result = unique;
  else if (callee) {
    const sort = callee.fn.arrayResult;
    if (!sort) return;
    const { expr } = lowering.expression(node, scope, mode, { array: true });
    const types = expr.kind === 'call' && expr.types;
    result = { sort: types ? instantiateSort(sort, types) : sort, expr };
  } else if (
    ts.isIdentifier(node) ||
    lowering.fieldArray(node) ||
    (ts.isCallExpression(node) && lowering.optionalArrays.has(lowering.parts.get(node)?.name ?? '')) ||
    (ts.isPropertyAccessExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ThisKeyword &&
      lowering.parts.has(node))
  ) {
    const name = lowering.irName(node);
    const sort = scope.get(name);
    if (!isArray(sort)) return;
    if (!returning && lowering.isSet(node)) fail(node, setUses);
    if (mutable.has(name) && !returning)
      fail(node, 'A mutable local array cannot be aliased. Return it or read it with .length and indexing');
    result = { sort, expr: { kind: 'array', loc, name } };
  } else if (text) {
    result = codePoints(lowering, text, scope, mode);
  } else if (ts.isArrayLiteralExpression(node) && node.elements.some(ts.isSpreadElement)) {
    result = joined(lowering, node, scope, mode, target);
  } else if (ts.isArrayLiteralExpression(node)) {
    const values = node.elements.map((e) => {
      if (ts.isOmittedExpression(e)) fail(e, holesUnsupported);
      return lowering.expression(e, scope, mode);
    });
    const sort = target ?? (values[0] ? newArrayWith(values, node) : undefined);
    if (!sort) return fail(node, 'Annotate the element type of an empty array literal');
    const converted = values.map((v, i) => convert(v, elementSort(sort), node.elements[i]!));
    result = { sort, expr: { kind: 'elements', loc, sort, values: converted } };
  } else if (
    ts.isCallExpression(node) &&
    !ts.isOptionalChain(node) &&
    !node.arguments.length &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'reverse' &&
    isArrayFrom(node.expression.expression, lowering.checker)
  ) {
    // Array.from produces a fresh copy. Reading that copy in reverse order leaves no observable alias.
    const copy = arrayValue(lowering, node.expression.expression, scope, mode, target, false, naming);
    if (!copy || copy.expr.kind !== 'slice') fail(node, 'Expected Array.from(xs).reverse() without a mapper');
    const { name } = copy.expr;
    const position = lowering.freshCallbackBinding();
    const length: Expr = { kind: 'length', name, loc };
    const last: Expr = { kind: 'binary', op: '-', left: length, right: { kind: 'literal', value: 1, loc }, loc };
    const index: Expr = { kind: 'binary', op: '-', left: last, right: { kind: 'var', name: position, loc }, loc };
    const body: Expr = { kind: 'index', name, index, loc };
    const { sort } = copy;
    result = {
      sort,
      expr: {
        kind: 'iterate',
        method: 'map',
        name,
        sort,
        position,
        element: lowering.freshCallbackBinding(),
        body,
        loc,
      },
    };
  } else if (fill) {
    const length = lowering.expected(fill.length, scope, mode, 'number');
    const initial = lowering.expression(fill.value, scope, mode);
    if (initial.sort === 'object' || initial.sort === 'unknown') fail(fill.value, 'Fill an array with a scalar value');
    const sort = target ?? arrayOf(initial.sort);
    const value = convert(initial, elementSort(sort), fill.value);
    result = { sort, expr: { kind: 'filled', sort, length, value, loc } };
  } else if (
    ts.isCallExpression(node) &&
    !ts.isOptionalChain(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'concat' &&
    node.arguments.length === 1 &&
    !node.typeArguments &&
    ts.isIdentifier(node.expression.expression) &&
    ts.isIdentifier(node.arguments[0]!) &&
    lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(node.expression.expression)) &&
    lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(node.arguments[0]!)) &&
    builtIn(lowering.checker.getResolvedSignature(node)?.declaration)
  ) {
    const left = arrayValue(lowering, node.expression.expression, scope, mode);
    const right = arrayValue(lowering, node.arguments[0]!, scope, mode);
    if (!left || !right || left.sort !== right.sort) return;
    const sort = left.sort;
    result = { sort, expr: { kind: 'join', loc, sort, arrays: [left.expr, right.expr] } };
  } else if (isArrayFrom(node, lowering.checker)) {
    const [input, mapper, extra] = node.arguments;
    if (!input || extra || node.typeArguments || node.arguments.some(ts.isSpreadElement))
      return fail(node, 'Expected Array.from(xs) or Array.from(xs, (x, i) => e) without a thisArg');
    if (
      !mapper &&
      ts.isCallExpression(input) &&
      !ts.isOptionalChain(input) &&
      ts.isPropertyAccessExpression(input.expression) &&
      input.expression.name.text === 'segment' &&
      input.arguments.length === 1
    ) {
      const owner = namedConstant(input.expression.expression, lowering.checker, lowering.constants)?.initializer;
      if (owner && ts.isNewExpression(owner) && owner.expression.getText() === 'Intl.Segmenter') {
        const operand = lowering.expected(input.arguments[0]!, scope, mode, 'string');
        result = { sort: 'unknown[]', expr: { kind: 'segments', operand, loc } };
      }
    }
    result ??= mappedMatchLengths(lowering, node, scope, mode, target);
    if (!result) {
      // Dense arrays with the standard iterator yield each element once. Strings, for example,
      // iterate by code point, so an arbitrary iterable's length is not a count of its values.
      const { checker } = lowering;
      const message = 'Array.from needs a dense array of scalars with the standard iterator';
      if (!checker.isArrayType(checker.getTypeAtLocation(input)) && !(mapper && ts.isObjectLiteralExpression(input)))
        return fail(input, message);
      const source = receiver(lowering, input, scope, mode, naming, mapper ? undefined : target);
      const sort = source && scope.get(source.name);
      if (!source || source.records || !isArray(sort)) return fail(input, message);
      const { name } = source;
      if (!mapper) result = { sort, expr: { kind: 'slice', loc, name } };
      else {
        const mapped = iterate(lowering, node, scope, mode, name, sort, 'map', target && elementSort(target));
        result = { sort: mapped.sort!, expr: mapped.expr };
      }
    }
  } else if (
    ts.isCallExpression(node) &&
    !lowering.chains(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ['map', 'flatMap', 'filter', 'slice', 'sort', 'toSorted'].includes(node.expression.name.text)
  ) {
    const method = node.expression.name.text;
    const row = plainName(node.expression.expression);
    if (
      method === 'slice' &&
      !node.arguments.length &&
      !node.typeArguments &&
      ts.isElementAccessExpression(row) &&
      !ts.isOptionalChain(row) &&
      ts.isIdentifier(row.expression)
    ) {
      const table = constantTable(row.expression, lowering.checker, lowering.constants);
      if (table?.copiedRows && target === 'string[]') {
        const key = lowering.expected(row.argumentExpression, scope, mode, 'string');
        if (key.kind !== 'literal' && !(key.kind === 'var' && !key.guard))
          fail(row.argumentExpression, 'Bind the row key to a constant before copying a row');
        const tests = table.entries.map(({ name }): Expr => ({
          kind: 'binary',
          op: '===',
          loc,
          left: key,
          right: { kind: 'literal', value: name!, loc },
        }));
        const present = tests.reduce((left, right): Expr => ({ kind: 'binary', op: '||', left, right, loc }));
        const absent: Expr = { kind: 'elements', loc, sort: target, values: [] };
        const expr = table.entries.reduce<Expr>((other, { value }, i) => {
          const yes = arrayValue(lowering, value, new Map(), mode, target)!.expr;
          const test =
            i === table.entries.length - 1
              ? checked(
                  lowering.freshCallbackBinding(),
                  tests[i]!,
                  present,
                  'The table may have no row for this key',
                  loc,
                )
              : tests[i]!;
          return { kind: 'conditional', loc, test, yes, else: other };
        }, absent);
        return { sort: target, expr };
      }
      const rows = recordPath(lowering, row.expression, scope, mode);
      const cell = rows?.array && rowSort(rows.sort);
      if (rows && cell && !rows.nil && !rows.when && !rows.index) {
        const index = lowering.expected(row.argumentExpression, scope, mode, 'number');
        if (index.kind !== 'literal' && !(index.kind === 'var' && !index.guard))
          fail(row.argumentExpression, 'Bind the row index to a constant before copying a row');
        const sort = arrayOf(cell);
        const at = (name: string): Expr => ({ kind: 'index', name, index, loc });
        if (target && target !== sort) fail(node, 'The copy must keep the row element type');
        return {
          sort,
          expr: {
            kind: 'rowCopy',
            loc,
            sort,
            length: at(rows.name + '[].length'),
            identity: at(identities(rows.name)),
          },
        };
      }
    }
    const owner = node.expression.expression;
    if (method === 'map' && ts.isIdentifier(owner) && target && (target === 'number[]' || target === 'float64[]')) {
      const column = projectedColumn(owner);
      const d = column !== undefined && namedConstant(owner, lowering.checker, lowering.constants);
      const pairs = d && projectedPairs(d);
      if (pairs && column !== undefined) {
        const values = pairs.map((row) =>
          lowering.expected(row.elements[column]!, new Map(), mode, elementSort(target)),
        );
        return { sort: target, expr: { kind: 'elements', sort: target, values, loc } };
      }
    }
    // The elements of filter and slice are those of the array before it.
    const from = method === 'map' || method === 'flatMap' ? undefined : target;
    const source = receiver(lowering, node.expression.expression, scope, mode, naming, from);
    if (!source) return;
    const { name, records } = source;
    const sort = scope.get(name);
    if (!isArray(sort)) return;
    if (lowering.fn.rowInputs?.includes(name)) {
      if (!returning || method !== 'map' || target !== 'float64[]') return fail(node, 'Return a numeric map of rows');
      return {
        sort: target,
        expr: {
          kind: 'external',
          receiver: name,
          loc,
          args: [{ kind: 'length', name, loc }],
          spec: {
            name: 'Array.map.reduce',
            declaration: {
              ...loc,
              name: 'Array.map.reduce',
              declaration: 'Standard map of pure numeric reductions produces one number per dense row.',
            },
            float64: true,
            fields: new Set(),
            params: [{ name: 'length', sort: 'number' }],
            sort: target,
            requires: [],
            ensures: [],
          },
        },
      };
    }
    if (records && method !== 'map' && method !== 'flatMap') fail(node, unsupportedCall(method));
    if (method === 'slice') result = { sort, expr: sliced(lowering, node, name, scope, mode) };
    else if (method === 'sort' || method === 'toSorted') {
      if (Object.values(mode).some(Boolean)) fail(node, `${method} is unsupported in a contract or a callback`);
      const call = node as Parameters<typeof sortedNumbers>[1];
      if (method === 'sort') ownsReceiver(lowering, call, name);
      result = { sort, expr: sortedNumbers(lowering, call, name, scope) };
    } else {
      const mapped = iterate(lowering, node, scope, mode, name, sort, method, target && elementSort(target), records);
      result = { sort: mapped.sort!, expr: mapped.expr };
    }
  } else if (naming && isChoice(lowering, node)) {
    const source = naming(node, target);
    if (!source) return;
    result = { sort: scope.get(source.name) as ArraySort, expr: { kind: 'array', name: source.name, loc } };
  } else {
    result = objectKeys(lowering, node, scope, mode) ?? splitArray(lowering, node, scope, mode);
    if (!result) return;
  }
  // Array.isArray(xs) gives the elements of a readonly T[] the type any. For the checker they still have the type T, which
  // fits no other result.
  const same =
    returning &&
    result.sort === target &&
    (isGeneric(sortParts(elementSort(target)).base) ||
      (result.expr.kind === 'array' && lowering.allocated.has(result.expr.name))) &&
    (result.expr.kind === 'slice' || result.expr.kind === 'array');
  if (lowering.nullable && !same)
    for (const at of new Set([original, node])) refuseAny(at, lowering.checker, result.sort);
  if (!target || result.sort === target) return result;
  const wide = result.expr.kind === 'array' && widened(lowering, node, result.expr.name, result.sort, target);
  if (!wide) {
    // The same expression gives any number if its array holds any.
    if (target === 'float64[]' && result.sort === 'number[]' && 'name' in result.expr)
      widenElements(lowering, result.expr.name);
    return fail(original, `Expected readonly ${target}, got ${result.sort}`);
  }
  // The caller gets the array itself, not the copy that the checker makes.
  if (returning && !isNewArray(lowering, result.expr)) refuseSharedArray(lowering, node);
  return { sort: target, expr: wide };
}

/**
 * `sort` changes its array and returns it. So as a value it needs an array that has no name, or a local that nothing
 * reads after the return.
 */
function ownsReceiver(lowering: Lowering, call: Parameters<typeof sortedNumbers>[1], name: string) {
  const last = ts.isReturnStatement(call.parent) && !ts.findAncestor(call, ts.isTryStatement);
  const named = lowering.isName(plainName(call.expression.expression));
  if (named ? last && lowering.mutable.has(name) : lowering.newArrays.has(name)) return;
  fail(
    call,
    named && lowering.mutable.has(name)
      ? 'sort returns the same array, which cannot get another name. Call sort as a statement'
      : 'sort changes its array, which other code may hold. Sort a copy, as in xs.slice().sort((a, b) => a - b)',
  );
}

/** The elements of an array under a name for a place where they can also be null or undefined, no value or no integer. */
export function widened(
  lowering: Lowering,
  node: ts.Expression,
  name: string,
  given: ArraySort,
  wanted: ArraySort,
): Expr | undefined {
  const [own, other] = [sortParts(elementSort(given)), sortParts(elementSort(wanted))];
  if (wanted !== 'unknown[]')
    if (
      (own.base !== other.base && !(own.base === 'number' && other.base === 'float64')) ||
      (own.null && !other.null) ||
      (own.undefined && !other.undefined)
    )
      return;
  if (lowering.isSet(node)) return;
  return convertedArray(lowering, node, name, given, wanted);
}

/** Whether an expression makes an array itself. The array of a name or of a choice between names can have that name too. */
export const makesNewArray = (lowering: Lowering, expr: Expr) =>
  expr.kind !== 'array' &&
  expr.kind !== 'conditional' &&
  !(expr.kind === 'iterate' && expr.same) &&
  isNewArray(lowering, expr);

/** Whether the function made the array that an expression gives, so that nothing else holds it. */
export function isNewArray(lowering: Lowering, expr: Expr): boolean {
  switch (expr.kind) {
    case 'array':
      return lowering.mutable.has(expr.name) || lowering.newArrays.has(expr.name);
    case 'conditional':
      return isNewArray(lowering, expr.yes) && isNewArray(lowering, expr.else);
    case 'call':
      return !!lowering.signatures.get(expr.name)?.fn.newArray;
    case 'iterate':
      if (expr.same) return isNewArray(lowering, { kind: 'array', name: expr.name, loc: expr.loc });
      return expr.method === 'map' || expr.method === 'flatMap' || expr.method === 'filter';
    case 'external':
      return isArray(expr.spec.sort as Sort);
    default:
      return [
        'filled',
        'rowCopy',
        'elements',
        'join',
        'slice',
        'matchLengths',
        'matches',
        'parts',
        'keys',
        'pick',
        'sorted',
      ].includes(expr.kind);
  }
}

/** Refuse to return an array that is not new, if the result type lets a caller change it. */
export function refuseSharedArray({ fn }: Lowering, node: ts.Expression) {
  if (fn.newArray ?? fn.sharesInput)
    fail(
      node,
      `A caller can change a result of this type, but ${fn.name} may not have made this array. Return a copy, as in ${fn.recordResult ? 'xs.slice()' : '[...xs]'}, or declare the result as a readonly array`,
    );
}

/** Remember the constants that hold a new array. */
export function noteArrays(lowering: Lowering, made: Stmt[]) {
  for (const s of statements(made))
    if (s.kind === 'const' && isNewArray(lowering, s.expr)) lowering.newArrays.add(s.name);
}

/** Whether code writes `r[n++] = e` or `r[r.length] = e`, which can add an element to an array. */
export function appends({ expression, argumentExpression: index }: ts.ElementAccessExpression) {
  return ts.isPostfixUnaryExpression(index)
    ? index.operator === ts.SyntaxKind.PlusPlusToken
    : ts.isPropertyAccessExpression(index) &&
        index.name.text === 'length' &&
        index.expression.getText() === expression.getText();
}

/** Whether no code adds an element to a local array in a way that says so, such as `r.push(e)` or `r[r.length] = e`. */
function onlyIndexed(d: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(d.name);
  const adds = (node: ts.Node): boolean =>
    ((ts.isPropertyAccessExpression(node) && ['push', 'unshift', 'splice'].includes(node.name.text)) ||
      (ts.isElementAccessExpression(node) && appends(node))) &&
    ts.isIdentifier(node.expression) &&
    valueSymbol(node.expression, checker) === symbol
      ? true
      : !!ts.forEachChild(node, adds);
  return !adds(ts.findAncestor(d, ts.isFunctionLike) ?? d.getSourceFile());
}

/** `const r = xs.slice()` or `const r = [...xs]` that the body later mutates. No other code holds the new array. */
function mutableCopy(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  init: ts.Expression,
  name: string,
  scope: Scope,
  kind: 'const' | 'let',
): Stmt[] | undefined {
  const { checker, policy } = lowering;
  if (ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement)) return;
  const annotation = d.type ?? ts.getJSDocType(d);
  const target = annotation
    ? arraySort(annotation, checker, policy, 'local')
    : lowering.numbers.floats.has(d)
      ? 'float64[]'
      : undefined;
  const made = arrayValue(lowering, init, scope, executable, target);
  if (!made || !makesNewArray(lowering, made.expr)) return;
  if (!isGeneric(elementSort(made.sort)) && !['float64[]', 'number[]', 'bigint[]', 'string[]'].includes(made.sort))
    fail(d, 'A local array that changes needs elements of a numeric, bigint or string type');
  if (!annotation) countElements(lowering, d, name, made.sort);
  else refuseAny(d, checker, made.sort);
  const loc = location(init);
  const from = lowering.freshCallbackBinding();
  scope.set(from, made.sort);
  scope.set(name, made.sort);
  lowering.mutable.add(name);
  return [
    { kind: 'const', name: from, expr: made.expr, loc },
    { kind, name, expr: { kind: 'fresh', sort: made.sort, values: [], loc }, loc: location(d) },
    { kind: 'assign', name, expr: { kind: 'array', name: from, loc }, loc },
  ];
}

/** TypeScript evolves the element type of an empty local with each push.
 * Choose one common kind for the IR. Every store still checks its operand. */
function pushedSort(d: ts.VariableDeclaration, { checker, policy }: Lowering): ArraySort | undefined {
  if (isNative(d.getSourceFile())) return;
  const symbol = checker.getSymbolAtLocation(d.name);
  if (!symbol) return;
  const kinds = new Set<ArraySort | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push' &&
      ts.isIdentifier(node.expression.expression) &&
      valueSymbol(node.expression.expression, checker) === symbol
    ) {
      for (const arg of node.arguments) {
        const sort = knownSort(checker.getTypeAtLocation(arg));
        kinds.add(
          sort === 'string' || sort === 'bigint'
            ? arrayOf(sort)
            : sort === 'float64'
              ? arrayOf(policy.defaultSort)
              : undefined,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  const fn = ts.findAncestor(d, ts.isFunctionLike);
  if (fn) ts.forEachChild(fn, visit);
  if (kinds.size === 1) return [...kinds][0];
}

// `const r: number[] = []` or `let r = [a, b]` that the body later mutates.
export function mutableLocal(lowering: Lowering, d: ts.VariableDeclaration, name: string, scope: Scope): Stmt[] {
  const { checker, fn, policy, mutable } = lowering;
  const init = d.initializer!;
  const fill = fillLoop(init, checker);
  if (fill) {
    const sort = arraySort(d.type ?? commentType(d), checker, policy, 'local') ?? fn.arrayResult;
    if (!sort) return fail(d, 'Declare the array element type, as in const out: number[] = Array(n)');
    const symbol = checker.getSymbolAtLocation(d.name);
    // Array length, iteration and aliases could expose the holes. Reads through
    // an index use the usual bound on the initialized prefix.
    const visit = (node: ts.Node) => {
      if (
        ts.isIdentifier(node) &&
        valueSymbol(node, checker) === symbol &&
        !(ts.isElementAccessExpression(node.parent) && node.parent.expression === node)
      )
        fail(node, 'Use only indexed reads and writes until the array is filled');
      ts.forEachChild(node, visit);
    };
    visit(fill.loop);
    const loc = location(init);
    const capacity = lowering.freshCallbackBinding();
    const value = lowering.expected(fill.capacity, scope, executable, 'number');
    const size: Expr = { kind: 'var', name: capacity, loc };
    const bound = (op: string, n: number): Expr => ({
      kind: 'binary',
      op,
      left: size,
      right: { kind: 'literal', value: n, loc },
      loc,
    });
    scope.set(name, sort);
    mutable.add(name);
    lowering.allocated.add(name);
    lowering.filling.set(fill.loop, { name, capacity });
    return [
      { kind: 'const', name: capacity, expr: value, loc },
      {
        kind: 'assert',
        expr: { kind: 'binary', op: '&&', left: bound('>=', 0), right: bound('<=', 4294967295), loc },
        refinement: 'uint32',
        loc,
      },
      { kind: 'const', name, expr: { kind: 'fresh', loc, sort, values: [] }, loc },
    ];
  }
  // Only a checked return that always makes a new array can become a mutable local.
  // A writable result type alone also permits returning an input.
  const call = plainName(init);
  const made = ts.isCallExpression(call) ? lowering.signatureOf(call.expression)?.fn : undefined;
  if (made?.arrayResult && (!made.newArray || made.trusted))
    fail(d, `A checked function can only read the array that ${made.name} returns. Build a new array with map or push`);
  const kind = d.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
  const copied = mutableCopy(lowering, d, init, name, scope, kind);
  if (copied) return copied;
  if (!ts.isArrayLiteralExpression(init))
    fail(
      d,
      'Only an array literal or a copy such as xs.slice() assigned to a local can be mutated with push or index assignment',
    );
  const values = init.elements.map((e) => {
    if (ts.isSpreadElement(e)) fail(e, 'A local array that changes must start as an array literal without spreads');
    if (ts.isOmittedExpression(e)) fail(e, holesUnsupported);
    return lowering.expression(e, scope, executable);
  });
  const annotation = d.type ?? commentType(d);
  const sort =
    (annotation && arraySort(annotation, checker, policy, 'local')) ??
    (!annotation && lowering.numbers.floats.has(d)
      ? 'float64[]'
      : values[0]
        ? newArrayWith(values, init)
        : annotation
          ? undefined
          : (fn.arrayResult ?? pushedSort(d, lowering)));
  if (sort && sortParts(elementSort(sort)).base === 'boolean' && isNullable(elementSort(sort)))
    fail(
      d,
      'A mutable boolean array needs non-nullable elements. For nullable elements use a numeric, bigint or string type',
    );
  if (!annotation) countElements(lowering, d, name, sort);
  if (annotation) refuseAny(d, checker, sort);
  if (!sort)
    return fail(
      d,
      annotation
        ? 'A local array that changes needs elements of a numeric, boolean, bigint or string type'
        : 'Annotate the element type of a mutable array local, for example number[]',
    );
  const converted = values.map((v, i) => convert(v, elementSort(sort), init.elements[i]!));
  scope.set(name, sort);
  mutable.add(name);
  // Without another way to add an element, a write at the end does.
  if (!values.length && onlyIndexed(d, checker)) lowering.indexed.add(name);
  return [
    {
      loc: location(d),
      kind,
      name,
      expr: { kind: 'fresh', loc: location(init), sort, values: converted },
    },
  ];
}

// A deleting splice on a fresh local. Compute the range before changing the
// receiver. The removed slice and both retained slices read the old cells.
export function spliceLocal(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
  removed?: string,
): Stmt[] | undefined {
  const method = call.expression;
  if (
    !ts.isPropertyAccessExpression(method) ||
    method.name.text !== 'splice' ||
    !ts.isIdentifier(method.expression) ||
    ts.isOptionalChain(call)
  )
    return;
  const name = lowering.irName(method.expression);
  const sort = scope.get(name);
  if (!lowering.mutable.has(name) || !isArray(sort) || lowering.objects.has(name)) return;
  const [start, count] = call.arguments;
  if (!start || call.arguments.length > 2 || call.arguments.some(ts.isSpreadElement))
    fail(call, 'On a local array, use splice(start) or splice(start, count) to remove elements');
  const loc = location(call);
  const before: Stmt[] = [];
  const save = (expr: Expr): Expr => {
    const key = lowering.freshCallbackBinding();
    before.push({ kind: 'const', name: key, expr, loc });
    return { kind: 'var', name: key, loc };
  };
  const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const length: Expr = { kind: 'length', name, loc };
  // Slice already clamps a negative start relative to the end.
  const from = save(lowering.expected(start, scope, executable, 'number'));
  const wanted = count && save(lowering.expected(count, scope, executable, 'number'));
  const rest = save({ kind: 'count', array: { kind: 'slice', name, from, loc }, loc });
  const first = save(binary('-', length, rest));
  const amount: Expr = wanted
    ? {
        kind: 'conditional',
        test: binary('<', wanted, zero),
        yes: zero,
        loc,
        else: { kind: 'conditional', test: binary('<', wanted, rest), yes: wanted, else: rest, loc },
      }
    : rest;
  const end = save(binary('+', first, amount));
  if (removed) {
    scope.set(removed, sort);
    before.push({ kind: 'const', name: removed, expr: { kind: 'slice', name, from: first, to: end, loc }, loc });
  }
  const arrays: Expr[] = [
    { kind: 'slice', name, to: first, loc },
    { kind: 'slice', name, from: end, loc },
  ];
  return [...before, { kind: 'assign', name, expr: { kind: 'join', arrays, sort, loc }, loc }];
}

// `r.push(a, b)` on a mutable local lowers to an assignment of its next state.
export function push(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const { objects, mutable } = lowering;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return;
  const receiver = callee.expression;
  const name = ts.isIdentifier(receiver) ? lowering.irName(receiver) : '';
  if (objects.has(name)) return;
  if (callee.name.text !== 'push') {
    const splice = spliceLocal(lowering, call, scope);
    if (splice) return splice;
    const change = shift(lowering, call, scope);
    if (change) return change.rest;
    if (callee.name.text === 'pop' && mutable.has(name) && !ts.isOptionalChain(call) && !call.arguments.length) {
      const loc = location(call);
      const length: Expr = { kind: 'length', name, loc };
      const zero: Expr = { kind: 'literal', value: 0, loc };
      const next: Expr = {
        kind: 'conditional',
        loc,
        test: { kind: 'binary', op: '>', left: length, right: zero, loc },
        yes: { kind: 'binary', op: '-', left: length, right: { kind: 'literal', value: 1, loc }, loc },
        else: zero,
      };
      return [{ kind: 'assign', name, expr: { kind: 'truncate', name, length: next, loc }, loc }];
    }
    if (callee.name.text === 'sort' && mutable.has(name) && !ts.isOptionalChain(call)) {
      const expr = sortedNumbers(lowering, call as Parameters<typeof sortedNumbers>[1], name, scope);
      return [{ loc: location(call), kind: 'assign', name, expr }];
    }
    if (isArray(scope.get(name)))
      fail(
        call,
        `Unsupported array method ${callee.name.text}. Only push, pop, sort with a comparator, or shift on the array of a split, can change a local array`,
      );
    return;
  }
  if (!mutable.has(name) || call.questionDotToken || callee.questionDotToken) return fail(call, aliasing('push'));
  const sort = scope.get(name) as ArraySort;
  const values = call.arguments.map((arg) => {
    if (ts.isSpreadElement(arg)) fail(arg, 'Spread arguments to push are unsupported');
    return lowering.expected(arg, scope, executable, elementSort(sort));
  });
  noteElements(lowering, name, values);
  const loc = location(call);
  return [{ loc, kind: 'assign', name, expr: { kind: 'push', loc, name, values } }];
}

/**
 * `parts.shift()` on the array of a split that `splitLocal` keeps in a let: a const for the first element, or for
 * undefined if there is none, and the statements that take it off. Undefined for any other call.
 */
export function shift(
  lowering: Lowering,
  call: ts.CallExpression,
  scope: Scope,
): { value: Typed; first: Stmt; rest: Stmt[] } | undefined {
  const { checker, mutable, mutated, shifted } = lowering;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'shift' || !ts.isIdentifier(callee.expression))
    return;
  const symbol = checker.getSymbolAtLocation(callee.expression);
  const name = lowering.irName(callee.expression);
  // Another array that changes keeps its elements in a form that only push and an index assignment know.
  if (!symbol || !shifted.has(symbol) || mutated.has(symbol) || !mutable.has(name)) return;
  if (call.arguments.length || ts.isOptionalChain(call)) return;
  const loc = location(call);
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const element = elementSort(scope.get(name) as ArraySort);
  const sort = nullable(element, { null: false, undefined: true });
  const first: Typed = { sort: element, expr: { kind: 'index', name, index: literal(0), loc } };
  const kept = '#shifted' + call.pos;
  const rest = '#rest' + call.pos;
  scope.set(kept, sort);
  const expr: Expr = {
    kind: 'conditional',
    test: { kind: 'binary', op: '<', left: literal(0), right: { kind: 'length', name, loc }, loc },
    yes: convert(first, sort, call),
    else: convert(nothing(undefined, loc), sort, call),
    loc,
  };
  return {
    value: { sort, expr: { kind: 'var', name: kept, loc } },
    // None of these can throw, so a handler sees the new array.
    first: { kind: 'const', name: kept, expr, loc, calls: false },
    rest: [
      { kind: 'const', name: rest, expr: { kind: 'slice', name, from: literal(1), loc }, loc, calls: false },
      { kind: 'assign', name, expr: { kind: 'array', name: rest, loc }, loc, calls: false },
    ],
  };
}

/**
 * Whether a function returns a map of numeric reductions of a matrix and otherwise reads only its length. The outer
 * length is then enough to represent the matrix. Any other use needs its rows. See `rowShape`.
 */
export function checkRows(param: ts.ParameterDeclaration, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(param.name);
  if (!symbol || param.initializer || param.dotDotDotToken || checker.isOptionalParameter(param)) return false;
  let reduced = false;
  let other = false;
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && node !== param.name && valueSymbol(node, checker) === symbol) {
      const access = node.parent;
      if (ts.isPropertyAccessExpression(access) && access.expression === node) {
        if (access.name.text === 'length') return;
        const call = access.parent;
        if (
          access.name.text === 'map' &&
          ts.isCallExpression(call) &&
          call.expression === access &&
          ts.isReturnStatement(call.parent) &&
          call.parent.expression === call &&
          ts.findAncestor(call, ts.isFunctionLike) === param.parent &&
          call.arguments[0] &&
          ts.isArrowFunction(call.arguments[0]) &&
          ts.isCallExpression(call.arguments[0].body)
        ) {
          checkRowMap(call, param, checker);
          reduced = true;
          return;
        }
      }
      other = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(param.parent);
  return reduced && !other;
}

// An arithmetic reduction with a numeric seed is total for dense rows of
// numbers, including empty ones. Each result may be any binary64 value.
// No effects, user calls or unchecked reads are allowed in either callback.
function checkRowMap(call: ts.CallExpression, matrix: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const bad = (at: ts.Node): never => fail(at, 'Expected a pure numeric row reduction with a numeric seed');
  const plain = (node: ts.Node | undefined, min: number, max: number) => {
    if (
      !node ||
      !ts.isArrowFunction(node) ||
      node.modifiers?.length ||
      node.typeParameters ||
      node.type ||
      ts.isBlock(node.body) ||
      node.parameters.length < min ||
      node.parameters.length > max ||
      node.parameters.some(
        (p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer || p.type || p.questionToken,
      )
    )
      return bad(call);
    return node;
  };
  if (call.arguments.length !== 1 || call.typeArguments || call.questionDotToken) return bad(call);
  const map = plain(call.arguments[0], 1, 1);
  const fold = map.body;
  if (
    !ts.isCallExpression(fold) ||
    fold.arguments.length !== 2 ||
    fold.typeArguments ||
    fold.questionDotToken ||
    !ts.isPropertyAccessExpression(fold.expression) ||
    fold.expression.name.text !== 'reduce' ||
    !ts.isIdentifier(fold.expression.expression) ||
    valueSymbol(fold.expression.expression, checker)?.valueDeclaration !== map.parameters[0] ||
    !ts.isNumericLiteral(fold.arguments[1]!)
  )
    return bad(fold);
  const reducer = plain(fold.arguments[0], 2, 3);
  const numeric = (e: ts.Node): boolean => {
    if (ts.isParenthesizedExpression(e)) return numeric(e.expression);
    if (ts.isNumericLiteral(e)) return true;
    if (ts.isIdentifier(e)) return reducer.parameters.some((p) => valueSymbol(e, checker)?.valueDeclaration === p);
    if (!ts.isBinaryExpression(e)) return false;
    if (['+', '-', '*', '/', '%'].includes(e.operatorToken.getText())) return numeric(e.left) && numeric(e.right);
    const access = e.left;
    if (
      !['||', '??'].includes(e.operatorToken.getText()) ||
      !ts.isElementAccessExpression(access) ||
      !ts.isIdentifier(access.expression) ||
      !ts.isIdentifier(access.argumentExpression) ||
      !reducer.parameters[2] ||
      valueSymbol(access.argumentExpression, checker)?.valueDeclaration !== reducer.parameters[2]
    )
      return false;
    const vector = valueSymbol(access.expression, checker)?.valueDeclaration;
    if (
      !vector ||
      !ts.isParameter(vector) ||
      vector.parent !== matrix.parent ||
      checker.isOptionalParameter(vector) ||
      vector.initializer
    )
      return false;
    const type = arrayType(parameterType(vector, checker), checker);
    return !!type?.readonly && type.element.kind === ts.SyntaxKind.NumberKeyword && numeric(e.right);
  };
  if (!numeric(reducer.body)) bad(reducer.body);
}
