import { recordShape } from './records.js';
import { marker } from './contract-expression.js';
import ts from 'typescript';
import { inlineTuple, innerDeclaration, localFunctionField, isScalar } from './local-functions.js';
import { aliased, arraySort, arrayType, declared, nilOf, primitive, refuseAny, scalarSort } from './declared-sorts.js';
import type { ArraySort, Expr, Sort, Stmt } from '@verifyscript/ir';
import {
  elementSort,
  isArray,
  isCollection,
  isGeneric,
  isPair,
  isNullable,
  nullable,
  sortParts,
  numericRefinement,
} from '@verifyscript/ir';
import { numericAnnotationName } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import {
  aliasing,
  appends,
  arrayValue,
  countElements,
  makesNewArray,
  mutableLocal,
  noteArrays,
  noteElements,
  spliceLocal,
} from './lower-arrays.js';
import {
  checkLocal,
  fulfilled,
  givesPromise,
  immutable,
  localAwait,
  isAsync,
  promiseAll,
  reachesTrusted,
  refuseShared,
  refuseStarted,
  unwrap,
} from './lower-await.js';
import { newCollection, optionalCollection } from './lower-collections.js';
import { newDate, replaceDate } from './lower-dates.js';
import {
  fieldPath,
  guardOf,
  input,
  measurement,
  packageLocal,
  objectPath,
  presence,
  setField,
} from './lower-objects.js';
import { genericPattern, heldRecord } from './generic-fields.js';
import { lastIndexStore, matchLocal } from './lower-matches.js';
import { calledParameter, parameterCall } from './function-parameters.js';
import {
  bindPath,
  bindRecord,
  changedRecord,
  elementAssign,
  mergedLocal,
  ofRecord,
  recordLocal,
} from './lower-records.js';
import { constantTable } from './module-scope.js';
import { defaultsPattern, localRows } from './lower-tables.js';
import {
  chained,
  createdLocal,
  localFieldStore,
  undefinedLocal,
  missingLocal,
  moveLocal,
  objectLocal,
  objectNamed,
  unnamed,
} from './record-results.js';
import { patternLocal, splitLocal, splitPattern } from './lower-strings.js';
import { globalPattern, storedTypeof, typeofLocal } from './lower-unknown.js';
import { contract, convert, executable, isUndefined, nothing, plainName, type Lowering } from './lowering.js';
import { binary as scalarBinary, common, compoundOperator, numeric, truth, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { unsupportedStyle } from './unsupported-styles.js';
import { moduleVariable } from './lower-math.js';
import { assignedFirst, checkArrayBinding, localDeclaration, moduleRecord, snapshotReads } from './var-scope.js';
import { parsedLocal } from './schema-parses.js';
import { commentType } from './syntax.js';

// Scalar writes have obligations. A local array or record may instead share
// storage with another name, so an initializer check alone would be insufficient.
function checkLocalRange(type: ts.TypeNode, checker: ts.TypeChecker, record?: Stmt[]) {
  const seen = new Set<ts.TypeNode>();
  const visit = (node: ts.TypeNode, nested: boolean): void => {
    if (seen.has(node)) return;
    seen.add(node);
    const range = numericAnnotationName(node, checker);
    if (range) {
      // Record storage already emits obligations for literals, moves and pushes.
      if (record?.some((stmt) => stmt.kind === 'assert' && stmt.refinement === range)) return;
      if (nested && numericRefinement(range, '', location(type), false))
        fail(
          type,
          `A local array or object cannot enforce the range of ${range}. Omit the annotation or check the range explicitly`,
        );
      return;
    }
    if (ts.isUnionTypeNode(node)) return node.types.forEach((part) => visit(part, nested));
    if (ts.isParenthesizedTypeNode(node) || ts.isJSDocNullableType(node)) return visit(node.type, nested);
    const alias = aliased(node, checker);
    if (alias) return visit(alias, nested);
    const array = arrayType(node, checker);
    if (array) return visit(array.element, true);
    if (ts.isTypeLiteralNode(node))
      for (const field of node.members) if (ts.isPropertySignature(field) && field.type) visit(field.type, true);
  };
  visit(type, false);
}

/** Save the chosen literal in source order, including values skipped by the pattern. */
function literalPattern(
  lowering: Lowering,
  pattern: ts.ArrayBindingPattern,
  value: ts.Expression,
  scope: Scope,
): Stmt[] | undefined {
  const choice = ts.isConditionalExpression(value) ? value : undefined;
  const first = choice ? unwrap(choice.whenTrue) : value;
  const second = choice && unwrap(choice.whenFalse);
  if (!ts.isArrayLiteralExpression(first) || (second && !ts.isArrayLiteralExpression(second))) return;
  if (first.elements.length < pattern.elements.length || (second && second.elements.length !== first.elements.length))
    return fail(value, 'Use literals of the same length with a value for each name');
  const made: Stmt[] = [];
  const save = (expr: Expr): Expr => {
    const name = lowering.freshCallbackBinding();
    made.push({ kind: 'const', name, expr, loc: expr.loc });
    return { kind: 'var', name, loc: expr.loc };
  };
  const test = choice && save(lowering.condition(choice.condition, scope, executable));
  const scalar = (node: ts.Expression) => {
    if (ts.isSpreadElement(node) || ts.isOmittedExpression(node))
      return fail(node, 'Use a literal without spreads or holes');
    const item = lowering.expression(node, scope, executable);
    if (item.sort === 'object') return fail(node, 'Use scalar values in an array pattern');
    return item;
  };
  const values = first.elements.map((node, i) => {
    const a = scalar(node);
    if (!second || !test) return { sort: a.sort, expr: save(a.expr) };
    const b = scalar(second.elements[i]!);
    const sort = common(a.sort, b.sort, value, fail);
    return {
      sort,
      expr: save({
        kind: 'conditional',
        test,
        yes: convert(a, sort, node),
        else: convert(b, sort, second.elements[i]!),
        loc: location(value),
      }),
    };
  });
  for (const [i, item] of pattern.elements.entries()) {
    if (ts.isOmittedExpression(item)) continue;
    if (item.initializer || item.dotDotDotToken || !ts.isIdentifier(item.name))
      return fail(item, 'A pattern for a literal needs plain names without defaults or rest');
    const name = lowering.introduce(item.name, scope, true);
    const { sort, expr } = values[i]!;
    scope.set(name, sort);
    made.push({ kind: 'const', name, expr, calls: true, loc: location(item) });
  }
  return made;
}

// A copy keeps its own presence flag. A later read of the module slot can yield another record.
function moduleSnapshot(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  if (
    lowering.projected ||
    !d.initializer ||
    !ts.isIdentifier(d.initializer) ||
    !ts.isIdentifier(d.name) ||
    d.type ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    d.parent.parent.parent !== lowering.declaration.body
  )
    return;
  const { checker } = lowering;
  const type = moduleRecord(checker.getSymbolAtLocation(d.initializer)?.valueDeclaration, checker);
  if (!type) return;
  if (!snapshotReads(d.name, d.parent.parent.parent, checker))
    fail(d, 'A module record may change. Test for undefined and read each field once without passing the record on');
  const sort = recordShape(type, checker, lowering.policy);
  if (!sort || !sort.every((field) => field.sort === 'string')) return;
  const name = '#snapshot' + d.pos;
  const nil = 'boolean|undefined';
  const loc = location(d);
  const expr: Expr = {
    kind: 'conditional',
    test: { kind: 'apply', name: '#present', sort: 'boolean', args: [], fresh: true, loc },
    yes: convert({ sort: 'boolean', expr: { kind: 'literal', value: true, loc } }, nil, d),
    else: convert(nothing(undefined, loc), nil, d),
    loc,
  };
  const made: Stmt[] = [{ kind: 'const', name, expr, loc }];
  scope.set(name, nil);
  for (const field of sort) {
    const key = name + '.' + field.name;
    scope.set(key, 'string');
    made.push({
      kind: 'const',
      name: key,
      loc,
      expr: { kind: 'apply', name: '#moduleField', sort: 'string', args: [], fresh: true, loc },
    });
  }
  bindPath(lowering, d.name, { name, sort, nil }, scope);
  return made;
}

export function variables(lowering: Lowering, list: ts.VariableDeclarationList, scope: Scope, ghost: boolean): Stmt[] {
  const { signatures, checker, projected, policy, ghosts, mutated } = lowering;
  const flags = list.flags & ts.NodeFlags.BlockScoped;
  // A var here behaves like let. See `checkVars`.
  if (flags > ts.NodeFlags.Const) fail(list, 'Only let and const declarations are supported');
  const lower = (d: ts.VariableDeclaration): Stmt[] => {
    if (!ghost && innerDeclaration(lowering, d, scope)) return [];
    const matches = !ghost && (matchLocal(lowering, d, scope) ?? patternLocal(lowering, d, scope));
    if (matches) return matches;
    const note = d.type ?? commentType(d);
    if (
      !ghost &&
      !note &&
      flags === ts.NodeFlags.Const &&
      ts.isIdentifier(d.name) &&
      d.initializer &&
      ts.isCallExpression(d.initializer)
    ) {
      const call = d.initializer;
      const callee = calledParameter(lowering, call);
      const type = callee && lowering.fn.functions?.[callee];
      if (type && type.second) {
        const projection = parameterCall(lowering, call, scope, executable, false, 0)!.expr;
        if (projection.kind !== 'apply') return fail(call, 'Expected a pure callback');
        const loc = location(call);
        const made: Stmt[] = [];
        // Evaluate the arguments once before projecting both components.
        const args = projection.args.map((expr): Expr => {
          const name = lowering.freshCallbackBinding();
          made.push({ kind: 'const', name, expr, loc });
          return { kind: 'var', name, loc };
        });
        const name = lowering.freshCallbackBinding();
        const sort = [type.sort, type.second].map((item, index) => {
          const key = name + '.' + index;
          scope.set(key, item);
          made.push({
            kind: 'const',
            name: key,
            loc,
            expr: { ...projection, args, sort: item, name: index ? projection.name + ', item 1' : projection.name },
          });
          return { name: String(index), sort: item };
        });
        bindPath(lowering, d.name, { name, sort }, scope);
        return made;
      }
    }
    if (!ghost && !note && flags === ts.NodeFlags.Const && ts.isIdentifier(d.name) && d.initializer) {
      // A private name for a Map field shares the entry arrays and the
      // presence flag. Do not require the field to be present until a read.
      const init = d.initializer;
      if (ts.isPropertyAccessExpression(init) && !init.questionDotToken && ts.isIdentifier(init.expression)) {
        const owner = checker.getSymbolAtLocation(init.expression)?.valueDeclaration;
        const map = owner && ts.isParameter(owner) && lowering.mapNamed(init);
        if (map) {
          lowering.introduce(d.name, scope, false, map.name);
          lowering.recordParams.set(checker.getSymbolAtLocation(d.name)!, map);
          return [];
        }
      }
    }
    const fromPackage = !ghost && packageLocal(lowering, d, scope);
    if (fromPackage) {
      const { name, symbol, fields, made } = fromPackage;
      lowering.recordParams.set(symbol, objectNamed(lowering, name, { sort: fields, nil: 'boolean|null' }, scope));
      return made;
    }
    const record =
      !ghost &&
      (globalPattern(lowering, d, scope) ??
        undefinedLocal(lowering, d, scope) ??
        (d.initializer &&
          (localRows(lowering, d) ??
            moduleSnapshot(lowering, d, scope) ??
            parsedLocal(lowering, d, scope) ??
            missingLocal(lowering, d, scope) ??
            mergedLocal(lowering, d, scope) ??
            objectLocal(lowering, d, scope) ??
            createdLocal(lowering, d, scope) ??
            recordLocal(lowering, d, scope))));
    if (note) checkLocalRange(note, checker, record || undefined);
    if (record) return record;
    const kept = !ghost && typeofLocal(lowering, d, scope);
    if (kept) return kept;
    const parts = !ghost && splitPattern(lowering, d, scope);
    if (parts) return parts;
    if (!ghost && !note && flags === ts.NodeFlags.Const && ts.isArrayBindingPattern(d.name) && d.initializer) {
      const call = unwrap(d.initializer);
      const literal = literalPattern(lowering, d.name, call, scope);
      if (literal) return literal;
      const tuple = ts.isCallExpression(call) && inlineTuple(lowering, call, scope);
      if (tuple) {
        bindPath(lowering, d.name, tuple.path, scope);
        return tuple.made;
      }
      const result = ts.isCallExpression(call) && lowering.signatureOf(call.expression)?.fn;
      const named = ts.isIdentifier(call) && checker.isArrayType(checker.getTypeAtLocation(call));
      const copy =
        ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        ['slice', 'sort', 'toSorted'].includes(call.expression.name.text) &&
        checker.isArrayType(checker.getTypeAtLocation(call.expression.expression));
      if (named || copy || (result && result.arrayResult && !result.missing && !result.rows)) {
        const before: Stmt[] = [];
        const array = arrayValue(lowering, call, scope, executable, undefined, false, chained(lowering, scope, before));
        if (!array) return fail(call, 'Expected a dense array of scalar values');
        const name = lowering.freshCallbackBinding();
        before.push({ kind: 'const', name, expr: array.expr, loc: location(call) });
        for (const [i, item] of d.name.elements.entries()) {
          if (ts.isOmittedExpression(item)) continue;
          if (item.initializer || !ts.isIdentifier(item.name))
            return fail(item, 'A pattern for an array needs plain names without defaults');
          const local = lowering.introduce(item.name, scope, true);
          const loc = location(item);
          const index: Expr = { kind: 'literal', value: i, loc };
          const rest = !!item.dotDotDotToken;
          scope.set(local, rest ? array.sort : elementSort(array.sort));
          const expr: Expr = rest ? { kind: 'slice', name, from: index, loc } : { kind: 'index', name, index, loc };
          before.push({ kind: 'const', name: local, loc, calls: true, expr });
        }
        return before;
      }
    }
    const fields = !ghost && (genericPattern(lowering, d, scope) ?? defaultsPattern(lowering, d, scope));
    if (fields) return fields;
    const all = !ghost && d.initializer && promiseAll(lowering, d.initializer);
    if (all && !ts.isIdentifier(d.name)) return startedTogether(lowering, all, scope, d);
    // This names the problem with an `await` that is unsupported.
    if (!ts.isIdentifier(d.name) && d.initializer && ts.isAwaitExpression(d.initializer))
      lowering.expression(d.initializer, scope, executable);
    if (!ts.isIdentifier(d.name)) {
      const value = d.initializer && unwrap(d.initializer);
      const chosen =
        value &&
        (ts.isConditionalExpression(value) ||
          (ts.isBinaryExpression(value) && /^(?:\?\?|\|\|)$/.test(value.operatorToken.getText())));
      return fail(
        d,
        chosen
          ? 'A pattern cannot take one of two values. Choose for each name of its own, as in const a = p ? p[0] : 1'
          : 'Expected local with initializer',
      );
    }
    if (!d.initializer && !ghost) {
      const optional = optionalCollection(lowering, d, d.name, scope);
      if (optional) return optional;
    }
    if (!d.initializer) return [unset(lowering, d, d.name, scope, ghost)];
    // A const can name a library object. Reads through it use the same inputs.
    if (!ghost && flags === ts.NodeFlags.Const) {
      const rect = measurement(lowering, d.name, d.initializer, scope);
      if (rect) return rect;
      const object = objectPath(lowering, d.initializer);
      const field = object || d.type || commentType(d) ? undefined : fieldPath(lowering, d.initializer);
      const path = object ?? (field && presence(lowering, d.initializer) && field.join('.'));
      if (path) {
        lowering.introduce(d.name, scope, false, path);
        if (path.includes('.')) lowering.pageNames.set(d.name, path);
        // The path itself can be null, but not the objects before it.
        const guard = guardOf(lowering, path.slice(0, path.lastIndexOf('.')));
        const checked = guard.length && input(lowering, location(d), guard.at(-1)!, guard);
        return checked ? [{ loc: location(d), kind: 'const', name: '#checked', expr: checked }] : [];
      }
    }
    const shadowed = scope.has('#' + d.name.text);
    const outer = scope.get(d.name.text);
    const scalarOnly = (isScalar: boolean) => {
      if (projected && shadowed && !isScalar)
        fail(d.name, 'Shadowing is supported only for scalar locals in isolated mode');
    };
    scalarOnly(!!outer && !isArray(outer) && !isCollection(outer));
    const name = lowering.introduce(d.name, scope, true);
    const symbol = checker.getSymbolAtLocation(d.name);
    // An element of an array on the heap is a field.
    const reference = !ghost && lowering.methods?.refers(lowering, d.initializer, scope, executable);
    if (symbol && mutated.has(symbol) && !reference) {
      scalarOnly(false);
      return mutableLocal(lowering, d, name, scope);
    }
    if (!ghost && ts.isCallExpression(d.initializer)) {
      const removed = spliceLocal(lowering, d.initializer, scope, name);
      if (removed) {
        scalarOnly(false);
        checkArrayBinding(d);
        refuseAny(d, checker, scope.get(name) as ArraySort);
        return removed;
      }
    }
    const date = !ghost && newDate(lowering, d, name, scope);
    if (date) return date;
    const collection = !ghost && newCollection(lowering, d, name, scope);
    if (collection) {
      scalarOnly(false);
      return collection;
    }
    const split = !ghost && splitLocal(lowering, d, name, scope);
    if (split) {
      scalarOnly(false);
      return split;
    }
    // The first element does not show that others can have another type, so the declared type decides.
    const plain = arraySort(note, checker, policy, 'parameter');
    const wide =
      plain &&
      ((ts.isArrayLiteralExpression(d.initializer) && !d.initializer.elements.length) ||
        plain === 'unknown[]' ||
        isNullable(elementSort(plain)));
    const replaceable =
      flags === ts.NodeFlags.Let &&
      (ts.isArrayLiteralExpression(unwrap(d.initializer)) || ts.isCallExpression(unwrap(d.initializer))) &&
      symbol &&
      lowering.assigned(symbol).length > 0;
    const target =
      (wide || replaceable ? plain : arraySort(note, checker, policy)) ??
      (lowering.numbers.floats.has(d) ? 'float64[]' : undefined);
    const before: Stmt[] = [];
    const array =
      !ghost && arrayValue(lowering, d.initializer, scope, executable, target, false, chained(lowering, scope, before));
    if (array) {
      scalarOnly(false);
      if (!replaceable) checkArrayBinding(d);
      else if (makesNewArray(lowering, array.expr)) lowering.newArrays.add(name);
      const { expr } = array;
      const counts =
        expr.kind === 'elements' || ('name' in expr && [...lowering.numbers.names.values()].includes(expr.name));
      if (!note && counts) countElements(lowering, d, name, array.sort);
      if (lowering.nullable) refuseAny(d, checker, array.sort);
      scope.set(name, array.sort);
      const changes = !!symbol && lowering.sorted.has(symbol);
      if (changes) {
        if (replaceable)
          fail(d, 'sort changes this array, so the local cannot also be assigned another one. Use a const');
        if (!makesNewArray(lowering, array.expr))
          fail(d, 'sort changes this array, which other code may hold. Start with a copy, as in const ys = xs.slice()');
        lowering.mutable.add(name);
      }
      return [
        ...before,
        { loc: location(d), kind: changes || replaceable ? 'let' : 'const', name, expr: array.expr } as Stmt,
      ];
    }
    const initial = lowering.expression(d.initializer, scope, ghost ? contract : executable, {
      bind: !ghost && !d.type && flags === ts.NodeFlags.Const ? name : undefined,
    });
    const held = !ghost && heldRecord(lowering, d, name, initial, scope, flags === ts.NodeFlags.Const);
    if (held) return held;
    if (initial.expr.kind === 'call' && initial.expr.bind) {
      scalarOnly(false);
      bindRecord(lowering, d.name, signatures.get(initial.expr.name)!.fn.fields!);
      return [{ loc: location(d), kind: 'const', name, expr: initial.expr } as Stmt];
    }
    const annotation = d.type ?? commentType(d);
    const type = checker.getTypeAtLocation(d);
    let sort = !annotation
      ? initial.sort
      : lowering.nullable
        ? scalarSort(type, d, annotation, checker, policy, true)
        : declared(primitive(type, d), annotation, checker, policy);
    if (!sortParts(sort).base)
      fail(d, 'Declare the type of a local that starts without a value, such as number | null');
    const { floats, whole, names } = lowering.numbers;
    const range = numericAnnotationName(annotation, checker);
    if (!ghost && flags !== ts.NodeFlags.Const && initial.sort === 'number' && !range && numeric(sort)) {
      names.set(d, name);
      // A declared type changes only a counter that no loop accepts as any number.
      if (whole.has(d)) sort = 'number';
      else if (floats.has(d)) sort = 'float64';
    }
    const expr = convert(initial, sort, d);
    if (flags === ts.NodeFlags.Const) lowering.noteQuotient(d.name, { sort, expr });
    if (ghost) {
      const binding = checker.getSymbolAtLocation(d.name);
      if (!binding) fail(d, 'Unbound ghost local');
      ghosts.add(binding);
    }
    if (sort === 'object') {
      if (!initial.object) return fail(d, 'Expected an object of a known class');
      const path = flags === ts.NodeFlags.Const ? initial.object.path : undefined;
      lowering.methods!.known.set(name, { ...initial.object, path });
    }
    scope.set(name, sort);
    return lowering.write(
      {
        loc: location(d),
        kind: flags === ts.NodeFlags.Const ? 'const' : 'let',
        name,
        expr,
        ...(ghost && { ghost: true as const }),
      },
      annotation,
      name,
      d,
      sort,
    );
  };
  return list.declarations.flatMap((d) => {
    if (!ghost && isAsync(lowering.declaration) && fulfilled(checker.getTypeAtLocation(d), checker)) {
      const pair = localAwait(d, checker);
      if (pair) {
        const target = lowering.signatureOf(pair.call.expression);
        if (!target || !givesPromise(target.declaration) || !immutable(checker.getTypeAtLocation(pair.value)))
          fail(d, 'Await a direct call of an async function returning a scalar value');
        lowering.localAwaits.set(pair.value, pair.call);
        return [];
      }
    }
    const made = !ghost && d.initializer ? unnamed(lowering, d.initializer, scope, () => lower(d)) : lower(d);
    noteArrays(lowering, made);
    checkLocal(lowering, d);
    return made;
  });
}

/** A local that starts as undefined. Each read where TypeScript leaves undefined out has to prove that it has a value. */
function unset(lowering: Lowering, d: ts.VariableDeclaration, id: ts.Identifier, scope: Scope, ghost: boolean): Stmt {
  const { checker, policy, float64, mixed } = lowering;
  // A method has no undefined values.
  if (ghost || !lowering.nullable)
    return fail(d, 'Expected local with initializer. Give the local a value where it is declared');
  const note = d.type ?? commentType(d);
  const symbol = checker.getSymbolAtLocation(id)!;
  // Without a declared type, the values that the function stores decide.
  const stored = note ? [] : lowering.assigned(symbol);
  const types = note ? [checker.getTypeAtLocation(d)] : stored.map((value) => checker.getTypeAtLocation(value));
  const sortOf = (type: ts.Type) =>
    checker.getNonNullableType(type).flags & ts.TypeFlags.Never
      ? nullable(undefined, nilOf(type))
      : scalarSort(checker.getBaseTypeOfLiteralType(type), d, note, checker, policy, true);
  const declare = (): never =>
    fail(d, 'Declare the type of a local that starts without a value, such as number | string');
  const sorts = types.map(sortOf);
  const found = sorts.reduce((a, b) => common(a, b, d, declare), 'undefined' as Sort);
  const name = lowering.introduce(id, scope, true);
  // An assignment to several locals looks for the name here.
  lowering.unset.add(name);
  const loc = location(d);
  const { base, ...nil } = sortParts(found);
  if (base && (numeric(base) || base === 'bigint') && !sorts.some(isNullable) && assignedFirst(d, id, checker)) {
    const { floats, whole, names } = lowering.numbers;
    // As for `let i = 0`, how the function uses the local decides whether it is an integer.
    const open = numeric(base) && (mixed || !float64) && !numericAnnotationName(note, checker);
    if (open) names.set(d, name);
    const sort = !open ? base : whole.has(d) ? 'number' : floats.has(d) ? 'float64' : note ? base : 'number';
    scope.set(name, sort);
    // Nothing reads this value.
    const zero: Typed =
      sort === 'bigint'
        ? { sort, expr: { kind: 'literal', value: 0n, loc } }
        : { sort: 'number', expr: { kind: 'literal', value: 0, loc } };
    return { loc, kind: 'let', name, expr: convert(zero, sort, d) };
  }
  const sort = found === 'unknown' ? found : nullable(base, { ...nil, undefined: true });
  scope.set(name, sort);
  return { loc, kind: 'let', name, expr: convert(nothing(undefined, loc), sort, d) };
}

/** A parameter is a local copy. After its last read a reset to undefined
 * has no observable effect. Postconditions see the entry value. */
function unusedReset(lowering: Lowering, statement: ts.ExpressionStatement, left: ts.Identifier, scope: Scope) {
  const update = statement.expression;
  if (
    !ts.isBinaryExpression(update) ||
    update.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isAsExpression(update.right) ||
    update.right.type.kind !== ts.SyntaxKind.AnyKeyword ||
    !isUndefined(lowering, update.right.expression, scope)
  )
    return false;
  const { body } = lowering.declaration;
  if (!body || lowering.methods) return false;
  // No back edge or finally block can bring execution back to an earlier read.
  for (let part: ts.Node = statement; part !== body; part = part.parent) {
    if (!ts.isExpressionStatement(part) && !ts.isBlock(part) && !ts.isIfStatement(part)) return false;
  }
  // A closure can run later even if it appears before the write.
  const observed = (part: ts.Node): boolean =>
    (ts.isFunctionLike(part) &&
      !(ts.isCallExpression(part.parent) && marker(lowering.checker, part.parent) === 'ensures')) ||
    (ts.isIdentifier(part) && part.text === left.text && part.pos >= statement.end) ||
    !!ts.forEachChild(part, observed);
  return !observed(body);
}

// Returns undefined when `update` is not an assignment, ++ or -- expression.
export function assign(
  lowering: Lowering,
  update: ts.Expression,
  node: ts.Node,
  scope: Scope,
  saved?: Typed,
  target?: ts.Identifier | ts.ElementAccessExpression,
): Stmt[] | undefined {
  const { checker, declaration, mixed, float64, mutable } = lowering;
  const loc = location(node);
  function localToFunction(id: ts.Identifier) {
    const binding = localDeclaration(id, checker);
    return binding && ts.isVariableDeclaration(binding) && ts.findAncestor(binding, ts.isFunctionLike) === declaration;
  }
  const logical =
    ts.isBinaryExpression(update) &&
    ts.isIdentifier(update.left) &&
    [
      ts.SyntaxKind.QuestionQuestionEqualsToken,
      ts.SyntaxKind.BarBarEqualsToken,
      ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ].includes(update.operatorToken.kind) &&
    (lowering.unset.has(lowering.nameOf(update.left)) ||
      (ts.isExpressionStatement(node) && node.expression === update && localToFunction(update.left)));
  const assignment =
    ts.isBinaryExpression(update) &&
    (logical || update.operatorToken.kind === ts.SyntaxKind.EqualsToken || compoundOperator(update.operatorToken.kind))
      ? update
      : undefined;
  // `x++`, `++x`, `x--` and `--x` as whole statements desugar to `x = x ± 1`.
  const step =
    (ts.isPostfixUnaryExpression(update) || ts.isPrefixUnaryExpression(update)) && compoundOperator(update.operator)
      ? update
      : undefined;
  // A direct store of an ordinary record parameter has no expression effects. Each subsequent
  // read already allows every possible value, so no state is carried into another call.
  if (
    !target &&
    !saved &&
    !lowering.projected &&
    assignment &&
    ts.isIdentifier(assignment.left) &&
    moduleRecord(checker.getSymbolAtLocation(assignment.left)?.valueDeclaration, checker)
  )
    return [];
  const ofModule =
    !target &&
    !ts.isIdentifier(unwrap(update)) &&
    (moduleVariable(lowering, update, scope, executable) ?? lastIndexStore(lowering, update, scope));
  // The expression can still have calls and obligations.
  if (ofModule) return [{ kind: 'const', name: lowering.freshCallbackBinding(), expr: ofModule.expr, loc }];
  if (!assignment && !step) return;
  const given = target ?? (assignment ? assignment.left : step!.operand);
  const element = plainName(given);
  const left = ts.isElementAccessExpression(element) ? element : given;
  if (!saved && assignment && ts.isExpressionStatement(node)) {
    const field = localFunctionField(lowering, left);
    if (field) {
      if (
        scope.has(field) ||
        assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        node.parent !== declaration.body ||
        node.expression !== assignment
      )
        fail(left, 'Set a local function property once in the body of the enclosing function');
      const value = lowering.expression(assignment.right, scope, executable);
      if (!isScalar(value.sort) || value.object)
        fail(assignment.right, 'A local function property needs a scalar value');
      scope.set(field, value.sort);
      return [{ kind: 'const', name: field, expr: value.expr, loc }];
    }
    if (
      ts.isElementAccessExpression(left) &&
      ts.isNumericLiteral(left.argumentExpression) &&
      assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const table = constantTable(left.expression, checker, lowering.constants);
      if (table?.scratchLength !== undefined) {
        const index = Number(left.argumentExpression.text);
        if (!Number.isInteger(index) || index < 0 || index >= table.scratchLength)
          fail(left, 'A scratch array store needs an in-bounds index');
        // The view never escapes and no proof can read its cells. Preserve
        // evaluation of the right hand side, including calls and obligations.
        const value = lowering.expression(assignment.right, scope, executable);
        if (!numeric(value.sort)) fail(assignment.right, 'A numeric scratch array needs a number');
        return [{ kind: 'const', name: lowering.freshCallbackBinding(), expr: value.expr, loc }];
      }
    }
    const call = unwrap(assignment.right);
    if (
      ts.isArrayLiteralExpression(left) &&
      assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isCallExpression(call)
    ) {
      const result = lowering.signatureOf(call.expression)?.fn.object;
      if (result && !result.nil && isPair(result.sort) && !lowering.chains(call)) {
        const name = lowering.freshCallbackBinding();
        const { expr } = lowering.expression(call, scope, executable, { bind: name });
        objectNamed(lowering, name, result, scope);
        const made: Stmt[] = [{ kind: 'const', name, expr, loc: location(call) }];
        for (const [i, item] of left.elements.entries()) {
          if (ts.isOmittedExpression(item)) continue;
          const field = result.sort.at(i);
          if (!ts.isIdentifier(item) || !field || field.array || typeof field.sort !== 'string' || field.when)
            return fail(item, 'Assign scalar tuple elements to plain local names');
          const part: Typed = {
            sort: field.sort,
            expr: { kind: 'var', name: name + '.' + field.name, loc: location(item) },
          };
          const writes = assign(lowering, assignment, node, scope, part, item)!;
          for (const write of writes) write.calls = true;
          made.push(...writes);
        }
        return made;
      }
    }
    const pairs = lowering.literalStores(assignment);
    if (
      pairs?.every(({ target }) => {
        if (ts.isElementAccessExpression(target)) return mutable.has(lowering.nameOf(target.expression));
        const decl = localDeclaration(target, checker);
        return (
          decl &&
          ts.isVariableDeclaration(decl) &&
          ((ts.isArrayLiteralExpression(left) &&
            ts.isVariableDeclarationList(decl.parent) &&
            !!(decl.parent.flags & ts.NodeFlags.Let)) ||
            (!decl.initializer && lowering.unset.has(lowering.nameOf(target))))
        );
      })
    ) {
      // Evaluate every value before the first store, even if the targets overlap.
      const before: Stmt[] = [];
      const savedValues = pairs.map(({ target, value }) => {
        const { sort, expr } = lowering.expression(value, scope, executable);
        const name = lowering.freshCallbackBinding();
        before.push({ kind: 'const', name, expr, loc });
        return { sort, name, target };
      });
      const writes = savedValues.flatMap(({ sort, name, target }) => {
        const stores = assign(lowering, assignment, node, scope, { sort, expr: { kind: 'var', name, loc } }, target)!;
        // Advancing the array iterator can exhaust the stack before each store.
        if (ts.isArrayLiteralExpression(left)) for (const stmt of stores) stmt.calls = true;
        return stores;
      });
      return [...before, ...writes];
    }
  }
  // Simple local references have no evaluation effects. Save the rightmost expression
  // once and perform each write from right to left, checking every local's refinement.
  if (!saved && assignment && ts.isBinaryExpression(unwrap(assignment.right))) {
    const stores: ts.BinaryExpression[] = [];
    let rhs: ts.Expression = assignment;
    while (
      ts.isBinaryExpression(rhs) &&
      !lowering.updates.has(rhs) &&
      rhs.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(rhs.left) &&
      lowering.unset.has(lowering.irName(rhs.left))
    ) {
      stores.push(rhs);
      rhs = unwrap(rhs.right);
    }
    if (stores.length > 1) {
      const value = lowering.expression(rhs, scope, executable);
      const name = lowering.freshCallbackBinding();
      const temp: Typed = { sort: value.sort, expr: { kind: 'var', name, loc } };
      return [
        { kind: 'const', name, expr: value.expr, loc },
        ...stores.reverse().flatMap((store) => assign(lowering, store, node, scope, temp)!),
      ];
    }
  }
  const stored =
    !target &&
    assignment &&
    (localFieldStore(lowering, assignment, scope) ??
      moveLocal(lowering, assignment, scope) ??
      elementAssign(lowering, assignment, scope));
  if (stored) return stored;
  if (ofRecord(lowering, left)) changedRecord(left, checker);
  const compound = compoundOperator(assignment ? assignment.operatorToken.kind : step!.operator);
  const plain = assignment?.operatorToken.kind === ts.SyntaxKind.EqualsToken ? assignment.right : undefined;
  const newValue = (sort: Sort | undefined, read: () => Typed) => {
    if (saved) return sort ? convert(saved, sort, left) : saved.expr;
    if (plain)
      return sort
        ? lowering.expected(plain, scope, executable, sort)
        : lowering.expression(plain, scope, executable).expr;
    if (!assignment || !compound || !sort) return fail(update, `Write ${left.getText()} = ... with the new value`);
    const { right } = assignment;
    const value = lowering.expression(right, scope, executable);
    return convert(scalarBinary(update, loc, compound, left, read(), right, value, float64, mixed, fail), sort, update);
  };
  const set = setField(lowering, left, newValue, scope, saved ? undefined : plain);
  if (set) return set;
  if (plain && ts.isPropertyAccessExpression(left) && left.name.text === 'length' && ts.isIdentifier(left.expression)) {
    const name = lowering.irName(left.expression);
    if (mutable.has(name)) {
      const length = lowering.expected(plain, scope, executable, 'number');
      return [{ kind: 'assign', name, expr: { kind: 'truncate', loc, name, length }, loc }];
    }
  }
  if (ts.isElementAccessExpression(left)) {
    const receiver = left.expression;
    const name = ts.isIdentifier(receiver) ? lowering.irName(receiver) : '';
    if (!mutable.has(name)) fail(left, aliasing('Index assignment'));
    if (!assignment || (!plain && !compound))
      fail(update, 'Only r[i] = e or an arithmetic compound assignment is supported on a local array');
    const sort = elementSort(scope.get(name) as ArraySort);
    const at = lowering.expected(left.argumentExpression, scope, executable, 'number');
    // Read and write the same index even if computing it calls a function.
    const before: Stmt[] = [];
    let index = at;
    if (compound) {
      const key = lowering.freshCallbackBinding();
      before.push({ kind: 'const', name: key, expr: at, loc });
      index = { kind: 'var', name: key, loc };
    }
    const value = newValue(sort, () => ({ sort, expr: { kind: 'index', name, index, loc } }));
    noteElements(lowering, name, [value]);
    return [
      ...before,
      {
        loc,
        kind: 'assign',
        name,
        expr: {
          kind: 'store',
          loc,
          name,
          index,
          value,
          append:
            appends(left) ||
            lowering.indexed.has(name) ||
            [...lowering.filling.values()].some((fill) => fill.name === name),
        },
      },
    ];
  }
  if (!ts.isIdentifier(left))
    fail(
      left,
      unsupportedStyle(left, lowering.checker) ??
        'Assignment only supported for let locals and parameters' +
          (ts.isPropertyAccessExpression(left) && declaration.typeParameters?.length
            ? '. Move the field write to a top-level function with a concrete object type'
            : ''),
    );
  if (lowering.nullable && storedTypeof(left, checker))
    fail(left, 'A local that keeps typeof cannot be assigned again');
  const binding = localDeclaration(left, checker);
  const owner = binding && ts.isBindingElement(binding) ? ts.walkUpBindingElementsAndPatterns(binding) : binding;
  const deferred = lowering.deferredCollections.get(update);
  if (deferred) return [deferred];
  const name = lowering.irName(left);
  let sort = scope.get(name);
  if (mutable.has(name)) fail(left, 'A mutable local array cannot be reassigned. Use push or r[i] = e');
  if (
    isArray(sort) &&
    binding &&
    ts.isVariableDeclaration(binding) &&
    ts.isVariableDeclarationList(binding.parent) &&
    binding.parent.flags & ts.NodeFlags.Let &&
    binding.initializer &&
    (ts.isArrayLiteralExpression(unwrap(binding.initializer)) || ts.isCallExpression(unwrap(binding.initializer))) &&
    !saved &&
    assignment &&
    assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const value = arrayValue(lowering, assignment.right, scope, executable, sort);
    // Later returns may rely on the original binding owning its array.
    if (!value || !makesNewArray(lowering, value.expr))
      return fail(assignment.right, 'Reassign an array local with a new array, as in xs = xs.filter(predicate)');
    if (value.expr.kind === 'elements') noteElements(lowering, name, value.expr.values);
    return [{ kind: 'assign', name, expr: value.expr, loc }];
  }
  if (sort === 'object') fail(left, 'Expected a let local');
  if (isCollection(sort)) fail(left, 'A Map or Set cannot be reassigned. Use its update methods');
  if (
    !sort ||
    isArray(sort) ||
    !binding ||
    // Postconditions read parameters at entry, so reassigning one is a plain local update.
    (!(ts.isParameter(owner!) && owner.parent === declaration) &&
      (!ts.isVariableDeclaration(owner!) ||
        !ts.isVariableDeclarationList(owner.parent) ||
        !!(owner.parent.flags & ts.NodeFlags.Const)))
  )
    fail(left, unsupportedStyle(left, lowering.checker) ?? 'Assignment only supported for let locals and parameters');
  if (lowering.dates.has(name)) {
    if (
      !assignment ||
      saved ||
      assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isExpressionStatement(node)
    )
      return fail(left, 'Assign a new Date to a Date local in a statement of its own');
    return [replaceDate(lowering, name, assignment.right, scope)];
  }
  let expr: Expr;
  let value: Typed;
  if (assignment && (logical || assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken)) {
    if (
      !saved &&
      ts.isParameter(binding) &&
      ts.isExpressionStatement(node) &&
      node.expression === update &&
      unusedReset(lowering, node, left, scope)
    )
      return [];
    value = saved ?? lowering.expression(assignment.right, scope, executable);
    // A direct store in the declaring block removes the extra undefined from an unset local.
    // T itself can still include undefined, so a non-null check would reject a valid value of T.
    if (
      !logical &&
      lowering.unset.has(name) &&
      isGeneric(value.sort) &&
      sortParts(sort).base === value.sort &&
      ts.isVariableDeclaration(binding) &&
      ts.isVariableDeclarationList(binding.parent) &&
      binding.parent.flags & ts.NodeFlags.Let &&
      ts.isVariableStatement(binding.parent.parent) &&
      ts.isExpressionStatement(node) &&
      ts.isBlock(node.parent) &&
      node.parent === binding.parent.parent.parent &&
      checker.getTypeAtLocation(binding).isTypeParameter()
    ) {
      sort = value.sort;
      scope.set(name, sort);
    }
    expr = convert(value, sort, assignment.right);
  } else {
    // Exactly the lowering of `x = x op e`, so every obligation of the long form applies.
    const one: Typed =
      sortParts(sort).base === 'bigint'
        ? { sort: 'bigint', expr: { loc, kind: 'literal', value: 1n } }
        : {
            sort: float64 && !mixed ? 'float64' : 'number',
            expr: { loc, kind: 'literal', value: 1, floating: float64 && !mixed },
          };
    const right = assignment ? assignment.right : left;
    value = scalarBinary(
      update!,
      loc,
      compound!,
      left,
      lowering.expression(left, scope, executable),
      right,
      assignment ? lowering.expression(right, scope, executable) : one,
      float64,
      mixed,
      fail,
    );
    // `+` joins a string, but `++` makes a number of it.
    if (step && !numeric(value.sort) && value.sort !== 'bigint') fail(step, 'Expected a number');
    expr = convert(value, sort, update);
  }
  const { names, whole, widened } = lowering.numbers;
  if (
    sort === 'number' &&
    value.sort !== sort &&
    numeric(value.sort) &&
    ts.isVariableDeclaration(binding) &&
    names.has(binding)
  ) {
    widened.add(binding);
    const need = whole.get(binding);
    // Name the place that needs an integer. The value is only a problem there.
    if (need && expr.kind === 'convert')
      expr = {
        ...expr,
        loc: need.loc,
        message:
          `${left.text} has to be a safe integer here, and the value that it gets on line ${loc.line} may not be one` +
          (need.loop ? '. A loop with an invariant and a decreases clause accepts any number' : ''),
      };
  }
  const type =
    ts.isVariableDeclaration(binding) || ts.isParameter(binding) ? (binding.type ?? commentType(binding)) : undefined;
  const write = lowering.write({ loc, kind: 'assign', name, expr }, type, name, node, sort);
  if (!logical || !assignment) return write;
  // Inspect the raw value, including the undefined of a local that has never been assigned.
  // The right operand and its range obligations only run on the path that stores it.
  const current: Expr = { kind: 'var', name, loc };
  const op = assignment.operatorToken.kind;
  const missing = (nil: null | undefined): Expr => ({
    kind: 'binary',
    op: '===',
    left: current,
    right: nothing(nil, loc).expr,
    loc,
  });
  const test: Expr =
    op === ts.SyntaxKind.QuestionQuestionEqualsToken
      ? { kind: 'binary', op: '||', left: missing(null), right: missing(undefined), loc }
      : truth({ sort, expr: current }, left, fail);
  const invert = op === ts.SyntaxKind.BarBarEqualsToken;
  return [{ kind: 'if', test, yes: invert ? [] : write, else: invert ? write : [], loc }];
}

/**
 * Lower `const [a, b] = await Promise.all([f(x), g(y), p])`, or this `await` as a statement. JavaScript evaluates the
 * elements in order, where each call runs up to its first `await`. A checked function changes no object of its caller, so
 * each call finds the objects as they were before the first. No later element can read them once a call can run a
 * trusted function, see `reachesTrusted`. Each call has to be right without the guarantees of the others,
 * which come only when they are done.
 */
export function startedTogether(lowering: Lowering, all: ts.Expression, scope: Scope, d?: ts.VariableDeclaration) {
  const { checker } = lowering;
  const loc = location(d ?? all);
  if (!ts.isArrayLiteralExpression(all)) {
    const from = all.parent.parent as ts.Expression;
    if (d) fail(d.name, `Give the array of this Promise.all a name, as in const values = ${from.getText()}`);
    const before: Stmt[] = [];
    const made = arrayValue(lowering, from, scope, executable, undefined, false, chained(lowering, scope, before));
    return [
      ...before,
      { loc, kind: 'const', name: `#await:${loc.line}:${loc.column}`, expr: made!.expr },
    ] satisfies Stmt[];
  }
  const pattern = d?.name;
  if (d && (!ts.isArrayBindingPattern(d.name) || d.type || !(d.parent.flags & ts.NodeFlags.Const)))
    fail(
      d,
      'Declare a constant for each value of Promise.all, without a type, as in const [a, b] = await Promise.all([...])',
    );
  const names = pattern && ts.isArrayBindingPattern(pattern) ? [...pattern.elements] : [];
  const ids = names.map((name) => {
    if (ts.isOmittedExpression(name)) return;
    if (!ts.isIdentifier(name.name) || name.dotDotDotToken || name.initializer)
      return fail(name, 'Only a name can stand for a value of Promise.all here');
    return name.name;
  });
  let starts: string | undefined;
  const elements = all.elements.map((element, i) => {
    const value = unwrap(element);
    const type = checker.getTypeAtLocation(value);
    const callee = ts.isCallExpression(value) ? lowering.signatureOf(value.expression) : undefined;
    const waited = callee && givesPromise(callee.declaration);
    if (starts) refuseShared(lowering, element, starts);
    if (waited || (ts.isIdentifier(value) && fulfilled(type, checker)))
      lowering.started.set(value, { array: true, statement: !ids[i] });
    else if (ts.isSpreadElement(value) || ts.isOmittedExpression(value) || !immutable(type)) refuseStarted(value);
    const { sort, expr } = lowering.expression(value, scope, executable);
    if (waited && expr.kind !== 'call')
      fail(
        value,
        'An argument of a call in Promise.all cannot choose between objects or read an element of an array of objects. Store the fields that it needs in constants, or await the call on its own',
      );
    if (waited && callee.fn.trusted && callee.fn.arrayResult)
      fail(
        value,
        `Other code can change the array that ${callee.fn.name} gives while Promise.all waits for the rest. Await this call on its own`,
      );
    if (waited) starts ??= reachesTrusted(lowering, callee);
    return { sort: (waited && callee.fn.arrayResult) || sort, expr };
  });
  return [
    { loc, kind: 'start', values: elements.map(({ expr }) => expr) },
    ...elements.map(({ sort, expr }, i): Stmt => {
      const at = ids[i];
      const name = at ? lowering.introduce(at, scope, true) : `#await:${expr.loc.line}:${expr.loc.column}`;
      if (at) scope.set(name, sort);
      return { loc: expr.loc, kind: 'const', name, expr };
    }),
  ] satisfies Stmt[];
}
