import ts from 'typescript';
import { assigned } from './untrusted.js';
import { written } from './array-reads.js';
import { builtIn } from './extensions.js';
import { arrowIn, privateRows, tableOf, unwrap, type Table } from './constant-tables.js';
import { bindDefault, namedFields } from './generic-fields.js';
import { nullable, sortParts, type Expr, type Shape, type Sort, type Stmt, isPair } from '@verifyscript/ir';
import { inline } from './local-functions.js';
import type { Scope } from './loop-inference.js';
import { sameValueZero } from './value-search.js';
import { bindPath, onlyReadsLength, boundField, fieldOf, hasObject, readField, recordPath } from './lower-records.js';
import { convert, executable, once, plainName, type Lowering, type Mode } from './lowering.js';
import {
  namedConstant,
  constantTable,
  importedArray,
  isModuleValue,
  moduleValue,
  valueSymbol,
  resolveSymbol,
} from './module-scope.js';
import { propertyKey as fieldKey } from './records.js';
import { common, either, numeric, type Typed } from './scalar.js';
import { checked } from './tagged-unions.js';
import { fail, location } from './unsupported.js';
import { commentType } from './syntax.js';

// Reads of a lookup table in a module constant. Its contents are known, so a read is a comparison with each entry.

const supported = {
  Set: 'has(value)',
  Map: 'has(key) and get(key)',
  array: 'includes(value), join(separator) for strings, length and T[index]',
  object: 'T.name, T[key], key in T and Object.hasOwn(T, key)',
};

const inherited = Object.getOwnPropertyNames(Object.prototype);

/** The table that a whole expression names, or fail with what can be read from it. */
export function wholeTable(lowering: Lowering, node: ts.Expression): void {
  const table = constantTable(node, lowering.checker, lowering.constants);
  if (table) misuse(node, table);
}

function misuse(node: ts.Expression, { kind }: Table): never {
  const reads = supported[kind].replaceAll('T', () => node.getText());
  return fail(node, `${node.getText()} is a lookup table. The supported reads are ${reads}`);
}

/** What a read gives for a field with a regular expression. */
type PatternValue = (literal: ts.RegularExpressionLiteral) => Typed;

const locals = new WeakMap<Lowering, Map<ts.Symbol, Table>>();
const localTable = (lowering: Lowering, at: ts.Expression) =>
  ts.isIdentifier(at) ? locals.get(lowering)?.get(valueSymbol(at, lowering.checker)!) : undefined;

/** Literal rows of a local const whose only uses read individual cells. */
export function localRows(lowering: Lowering, d: ts.VariableDeclaration): Stmt[] | undefined {
  if (
    !d.initializer ||
    !ts.isObjectLiteralExpression(d.initializer) ||
    !ts.isIdentifier(d.name) ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    commentType(d)
  )
    return;
  const table = tableOf(d);
  if (!table || typeof table === 'string' || table.kind !== 'object') return;
  const strings =
    d.type &&
    ts.isTypeReferenceNode(d.type) &&
    d.type.typeName.getText() === 'Record' &&
    builtIn(lowering.checker.getSymbolAtLocation(d.type.typeName)?.declarations?.[0]) &&
    d.type.typeArguments?.length === 2 &&
    d.type.typeArguments.every((t) => t.kind === ts.SyntaxKind.StringKeyword);
  if (d.type && !strings) return;
  let rows = false;
  for (const { value } of table.entries) {
    if (ts.isStringLiteralLike(value)) continue;
    if (strings) return;
    if (ts.isNumericLiteral(value)) continue;
    if (!ts.isArrayLiteralExpression(value) && !ts.isCallExpression(value)) return;
    if (
      ts.isCallExpression(value) &&
      (!ts.isPropertyAccessExpression(value.expression) ||
        value.expression.name.text !== 'split' ||
        !ts.isStringLiteralLike(value.expression.expression))
    )
      return;
    const row = tableOf({ initializer: value });
    if (
      !row ||
      typeof row === 'string' ||
      row.kind !== 'array' ||
      !row.entries.every((e) => ts.isStringLiteralLike(e.value) || ts.isNumericLiteral(e.value))
    )
      return;
    rows = true;
  }
  const symbol = lowering.checker.getSymbolAtLocation(d.name);
  if ((!rows && !strings) || !symbol) return;
  const escapes = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node !== d.name && valueSymbol(node, lowering.checker) === symbol) {
      const row = node.parent;
      if (
        strings &&
        ts.isCallExpression(row) &&
        row.arguments[0] === node &&
        ts.isPropertyAccessExpression(row.expression) &&
        row.expression.getText() === 'Object.hasOwn' &&
        builtIn(lowering.checker.getSymbolAtLocation(row.expression.expression)?.valueDeclaration)
      )
        return false;
      if (
        !(ts.isElementAccessExpression(row) || ts.isPropertyAccessExpression(row)) ||
        row.expression !== node ||
        row.questionDotToken
      )
        return true;
      if (strings) {
        let target: ts.Expression = row;
        while (
          ts.isParenthesizedExpression(target.parent) ||
          ts.isNonNullExpression(target.parent) ||
          ts.isAssertionExpression(target.parent) ||
          ts.isSatisfiesExpression(target.parent)
        )
          target = target.parent;
        return assigned(target) || ts.isDeleteExpression(target.parent);
      }
      const cell = row.parent;
      if (!ts.isElementAccessExpression(cell) || cell.expression !== row || cell.questionDotToken || written(cell))
        return true;
    }
    return !!ts.forEachChild(node, escapes);
  };
  if (escapes(lowering.declaration)) return;
  const known = locals.get(lowering) ?? new Map<ts.Symbol, Table>();
  known.set(symbol, table);
  locals.set(lowering, known);
  return [];
}

/** The table that an expression names, with a way to lower its values. */
function tableIn(lowering: Lowering, given: ts.Expression, mode: Mode, pattern?: PatternValue) {
  const { checker, constants } = lowering;
  const at = unwrap(given);
  let table = localTable(lowering, at) ?? constantTable(at, checker, constants);
  if (!table && ts.isPropertyAccessExpression(at)) {
    const local = localTable(lowering, at.expression);
    const entry = local?.entries.findLast((e) => e.name === at.name.text);
    const row = entry && tableOf({ initializer: entry.value });
    if (row && typeof row === 'object' && row.kind === 'array') table = row;
  }
  if (!table && (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at))) {
    const outer = constantTable(at.expression, checker, constants);
    const entry = ts.isPropertyAccessExpression(at)
      ? outer?.kind === 'object' && outer.entries.findLast((e) => e.name === at.name.text)
      : outer?.kind === 'array' &&
        ts.isNumericLiteral(at.argumentExpression) &&
        outer.entries[Number(at.argumentExpression.text)];
    const inner = entry && (entry.row ?? tableOf({ initializer: entry.value }));
    if (typeof inner === 'object' && inner.kind === 'object' && inner.frozen) table = inner;
  }
  const d = table ? undefined : resolveSymbol(at, checker)?.valueDeclaration;
  // A method has no earlier check of the names that it uses.
  if (d && ts.isVariableDeclaration(d) && isModuleValue(d) && !constants.has(d) && tableOf(d))
    fail(at, moduleValue(at.getText(), d, false, checker, constants));
  // The operands belong to the file of the constant, so they mean what they mean there.
  if (!table) return;
  const value = (e: ts.Expression, part?: string): Typed => {
    if (part !== undefined) return { sort: 'string', expr: { kind: 'literal', value: part, loc: location(e) } };
    if (ts.isRegularExpressionLiteral(e))
      return pattern
        ? pattern(e)
        : fail(given, `Use a regular expression of ${at.getText()} only as in ${at.getText()}[key].test(s)`);
    if (ts.isArrayLiteralExpression(e))
      fail(given, 'The contents of a nested array can change. Pass it as a parameter instead');
    if (ts.isPropertyAssignment(e.parent) && importedArray(e, checker))
      fail(
        given,
        `The value of field ${e.parent.name.getText()} is unknown because ${e.getText()} is an imported array. Pass it as a parameter instead`,
      );
    return lowering.expression(e, new Map(), mode);
  };
  return { ...table, at, value };
}
type Found = NonNullable<ReturnType<typeof tableIn>>;

/** The value of the field `name` of a table, which is undefined if it has none. */
function namedValue({ entries, value, at }: Found, name: string, node: ts.Node): Typed {
  // The last entry with a key is the one that counts.
  const own = entries.findLast((entry) => entry.name === name);
  if (own) return value(own.value, own.part);
  if (inherited.includes(name)) fail(node, `${at.getText()} has no field ${name}, so this reads Object.prototype`);
  return { sort: 'undefined', expr: { kind: 'literal', loc: location(node), value: undefined } };
}

/** The strings of a constant array, or undefined for another expression or for elements that are not all strings. */
export function constantTexts(lowering: Lowering, node: ts.Expression, mode: Mode): Expr | undefined {
  const table = tableIn(lowering, node, mode);
  if (table?.kind !== 'array') return;
  const values = table.entries.map((entry) => table.value(entry.value, entry.part));
  if (values.some(({ sort }) => sort !== 'string')) return;
  return { kind: 'elements', values: values.map(({ expr }) => expr), sort: 'string[]', loc: location(node) };
}

/** The value of a read of a constant table. It can be undefined if the key may be missing. */
export function tableRead(
  lowering: Lowering,
  node: ts.Expression,
  scope: Scope,
  mode: Mode,
  pattern?: PatternValue,
): Typed | undefined {
  const { checker } = lowering;
  const loc = location(node);
  const literal = (value: string | number | boolean | null | undefined): Expr => ({ kind: 'literal', loc, value });
  // A type assertion changes no value, and nothing here relies on the type.
  const argumentOf = (at: ts.Expression) => lowering.expression(unwrap(at), scope, mode);

  /** The last entry with a key is the one that counts. */
  const lookup = (
    { kind, entries, value }: Found,
    missing: Typed,
    matches: (entry: Table['entries'][number]) => Expr,
  ) => {
    const values = entries.map((entry) => [entry, value(entry.value, entry.part)] as const);
    const combine = kind === 'array' ? either : common;
    const sort = values.reduce<Sort>((all, [{ value: at }, one]) => combine(all, one.sort, at, fail), missing.sort);
    return {
      sort,
      expr: values.reduce<Expr>(
        (rest, [entry, one]) => ({
          kind: 'conditional',
          loc,
          test: matches(entry),
          yes: convert(one, sort, entry.value),
          else: rest,
        }),
        convert(missing, sort, node),
      ),
    };
  };
  const any = (tests: Expr[]) =>
    tests.length
      ? tests.reduce((left, right): Expr => ({ kind: 'binary', op: '||', loc, left, right }))
      : literal(false);
  /** Whether a property key, which is a string or a number, is the name of a property. */
  const isName = (name: string, [at, key]: [ts.Expression, Typed]): Expr => {
    if (key.sort === 'string') return { kind: 'binary', op: '===', loc, left: key.expr, right: literal(name) };
    const value = Number(name);
    // A number becomes the shortest text that means it, so `T[1]` never reads `'01'`.
    if (String(value) !== name || (key.sort === 'number' && !Number.isSafeInteger(value))) return literal(false);
    const floating = key.sort !== 'number';
    const found: Typed = { sort: floating ? 'float64' : 'number', expr: { kind: 'literal', loc, value, floating } };
    return sameValueZero(lowering, node, [at, found], [at, key]);
  };
  const propertyKey = (at: ts.Expression) => {
    const key = argumentOf(at);
    if (key.sort !== 'string' && !numeric(key.sort)) fail(at, `Expected a string or number as a key, got ${key.sort}`);
    return key;
  };
  const hasName = (found: Found, at: ts.Expression, prototype: boolean) => {
    if (found.kind !== 'object') misuse(found.at, found);
    const names = found.entries.map(({ name }) => name!);
    return once(lowering, propertyKey(at), (key) => ({
      sort: 'boolean',
      expr: any(
        [...new Set([...names, ...(prototype && key.sort === 'string' ? inherited : [])])].map((name) =>
          isName(name, [at, key]),
        ),
      ),
    }));
  };
  const missing: Typed = { sort: 'undefined', expr: literal(undefined) };

  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) {
    const table = tableIn(lowering, node.right, mode);
    return table && hasName(table, node.left, true);
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    // A helper object names a checked function. Its call must prove the preconditions.
    if (ts.isPropertyAccessExpression(callee) && lowering.functions.has(callee)) return;
    if (ts.isIdentifier(callee)) {
      const pass = lowering.passes.get(checker.getSymbolAtLocation(callee)!);
      if (pass) return inline(lowering, node, pass, scope, mode, {});
    }
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
    const holder = tableIn(lowering, callee.expression, mode);
    if (holder?.kind === 'object' && holder.entries.some(({ value }) => arrowIn(value))) {
      if (callee.questionDotToken) misuse(holder.at, holder);
      const run = (name: string) => {
        // The last entry with a key is the one that counts.
        const field = holder.entries.findLast((entry) => entry.name === name);
        const fn = field && arrowIn(field.value);
        if (!fn || fn.getSourceFile() !== node.getSourceFile())
          return fail(node, `${holder.at.getText()} has no arrow function ${name} in this file`);
        return inline(lowering, node, fn, scope, mode, {});
      };
      if (ts.isPropertyAccessExpression(callee)) return run(callee.name.text);
      const at = callee.argumentExpression;
      return once(lowering, propertyKey(at), (key) => {
        const names = [...new Set(holder.entries.map(({ name }) => name!))];
        const tests = names.map((name) => isName(name, [at, key]));
        const arms = names.map(run);
        const sort = arms.reduce((all, arm) => common(all, arm.sort, node, fail), arms[0]!.sort);
        const expr = arms.reduceRight<Expr | undefined>((rest, arm, i) => {
          const yes = convert(arm, sort, node);
          return rest ? { kind: 'conditional', loc, test: tests[i]!, yes, else: rest } : yes;
        }, undefined)!;
        const message = `${at.getText()} must name a function of ${holder.at.getText()}`;
        return { sort, expr: checked(lowering.freshCallbackBinding(), expr, any(tests), message, loc) };
      });
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const method = callee.name.text;
    const [argument] = node.arguments;
    const plain = !node.questionDotToken && !callee.questionDotToken && !node.arguments.some(ts.isSpreadElement);
    const hasOwn = callee.expression.getText() === 'Object' && argument && tableIn(lowering, argument, mode);
    if (hasOwn) {
      const object = checker.getSymbolAtLocation(callee.expression)?.valueDeclaration;
      if (method !== 'hasOwn' || !plain || node.arguments.length !== 2 || !builtIn(object)) misuse(hasOwn.at, hasOwn);
      return hasName(hasOwn, node.arguments[1]!, false);
    }
    const table = tableIn(lowering, callee.expression, mode);
    if (!table) return;
    const { kind, entries, value, at } = table;
    const wanted = { Set: ['has'], Map: ['has', 'get'], array: ['includes'], object: [] }[kind] as string[];
    if (!wanted.includes(method) || !plain || node.arguments.length !== 1) misuse(at, table);
    return once(lowering, argumentOf(argument!), (key) => {
      const matches = (entry: Table['entries'][number]) => {
        const item = entry.key ?? entry.value;
        return sameValueZero(lowering, node, [item, value(item, entry.key ? undefined : entry.part)], [argument!, key]);
      };
      return method === 'get' ? lookup(table, missing, matches) : { sort: 'boolean', expr: any(entries.map(matches)) };
    });
  }
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  const table = tableIn(lowering, node.expression, mode, pattern);
  if (
    !table &&
    ts.isElementAccessExpression(node) &&
    ts.isElementAccessExpression(node.expression) &&
    ts.isNumericLiteral(node.argumentExpression)
  ) {
    const rows = node.expression;
    const declaration = namedConstant(rows.expression, checker, lowering.constants);
    const outer = tableIn(lowering, rows.expression, mode);
    const index = Number(node.argumentExpression.text);
    if (
      outer?.kind === 'object' &&
      (localTable(lowering, rows.expression) || (declaration && privateRows(declaration))) &&
      outer.entries.length &&
      outer.entries.every(
        (e) =>
          ts.isArrayLiteralExpression(e.value) &&
          index < e.value.elements.length &&
          !e.value.elements.some((item) => ts.isSpreadElement(item) || ts.isOmittedExpression(item)),
      )
    ) {
      // Read a column as a scalar table. A missing row must fail before the
      // element read, even if the surrounding expression accepts undefined.
      const entries = outer.entries.map((e) => ({
        ...e,
        value: (e.value as ts.ArrayLiteralExpression).elements[index]!,
      }));
      const key = propertyKey(rows.argumentExpression);
      return once(lowering, key, (used) => {
        if (localTable(lowering, rows.expression)) {
          const select = (entry: Table['entries'][number]) => isName(entry.name!, [rows.argumentExpression, used]);
          const [first, ...rest] = entries;
          const column = lookup({ ...outer, entries: rest }, outer.value(first!.value), select);
          return {
            sort: column.sort,
            expr: checked(
              lowering.freshCallbackBinding(),
              column.expr,
              any(entries.map(select)),
              'The table may have no row for this key',
              loc,
            ),
          };
        }
        const column = lookup({ ...outer, entries }, missing, ({ name }) =>
          isName(name!, [rows.argumentExpression, used]),
        );
        const base = sortParts(column.sort).base;
        if (!base || base === 'object' || entries.some((e) => sortParts(outer.value(e.value).sort).undefined))
          return fail(node, 'Expected defined scalar entries in each row');
        return {
          sort: base,
          expr: {
            kind: 'convert',
            target: base,
            operand: column.expr,
            loc,
            message: 'The table may have no row for this key',
          },
        };
      });
    }
  }
  if (!table) return;
  const { kind, entries, at } = table;
  if (table.scratchLength !== undefined) {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length')
      return { sort: 'number', expr: literal(table.scratchLength) };
    return fail(node, 'The elements of a module scratch array are unknown');
  }
  if (node.questionDotToken || kind === 'Set' || kind === 'Map') misuse(at, table);
  const named = ts.isPropertyAccessExpression(node);
  const index = named ? node.name : node.argumentExpression;
  if (kind === 'array') {
    if (named && node.name.text === 'length') return { sort: 'number', expr: literal(entries.length) };
    if (named) misuse(at, table);
  }
  const key: Typed = named ? { sort: 'string', expr: literal(node.name.text) } : propertyKey(index);
  if (kind === 'array' && !numeric(key.sort)) misuse(at, table);
  const fields = kind === 'object' ? entries : entries.map((entry, i) => ({ ...entry, name: String(i) }));
  const { expr } = key;
  // The fields can have different types if the name is written out.
  if (expr.kind === 'literal' && (typeof expr.value === 'string' || typeof expr.value === 'number'))
    return namedValue({ ...table, entries: fields }, String(expr.value), node);
  return once(lowering, key, (used) => {
    const absent = lookup({ ...table, entries: fields }, missing, ({ name }) => isName(name!, [index, used]));
    // No member of a prototype has a number as its name.
    if (used.sort !== 'string') return absent;
    // The read gives a member of Object.prototype for these names. It is null here, which the conversion refuses.
    const own = new Set(fields.map(({ name }) => name));
    const wide = nullable(sortParts(absent.sort).base, { null: true, undefined: true });
    const test = any(inherited.filter((name) => !own.has(name)).map((name) => isName(name, [index, used])));
    const operand: Expr = {
      kind: 'conditional',
      loc,
      test,
      yes: convert({ sort: 'null', expr: literal(null) }, wide, node),
      else: convert(absent, wide, node),
    };
    const message = `${index.getText()} may be the name of a member of Object.prototype, such as toString. Test Object.hasOwn(${at.getText()}, ${index.getText()}) first`;
    const sort = absent.sort as 'undefined';
    return { sort, expr: { kind: 'convert', target: sort, operand, message, loc } };
  });
}

/**
 * `const { a = 1 } = options ?? DEFAULTS` where DEFAULTS is a constant table with scalars. Each name gets the field of
 * the object that is there, and then its default if that is undefined. None of the reads runs code.
 */
export function defaultsPattern(lowering: Lowering, d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
  const choice = d.initializer && plainName(d.initializer);
  if (
    !choice ||
    !ts.isObjectBindingPattern(d.name) ||
    !ts.isBinaryExpression(choice) ||
    choice.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken
  )
    return;
  const table = tableIn(lowering, choice.right, executable);
  if (table?.kind !== 'object') return;
  const path = ts.isIdentifier(choice.left) ? recordPath(lowering, choice.left, scope, executable) : undefined;
  if (!path || path.array || typeof path.sort === 'string' || isPair(path.sort))
    return fail(choice.left, 'Expected the name of an object with fields to the left of ??');
  if ((d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
    fail(d, 'Names for the fields of an object must be const');
  const note = d.type ?? commentType(d);
  if (note) fail(note, 'Omit the type of this pattern. The objects have the types of the fields');
  const test = hasObject(lowering, choice.left, scope, executable);
  return d.name.elements.map((element): Stmt => {
    if (
      element.dotDotDotToken ||
      !ts.isIdentifier(element.name) ||
      !ts.isIdentifier(element.propertyName ?? element.name)
    )
      return fail(element, namedFields);
    const part = fieldOf(path, boundField(path, path.sort as Shape, element, lowering.checker));
    if (part.array && onlyReadsLength(element.name, d.parent.parent.parent, lowering.checker)) {
      // A mutable default array may have changed since initialization.
      // Its current length is a uint32, regardless of which array was selected.
      const initial = element.initializer;
      const key = fieldKey(element);
      const entry = table.entries.findLast((e) => e.name === key);
      if (
        !initial ||
        !ts.isPropertyAccessExpression(initial) ||
        initial.questionDotToken ||
        initial.name.text !== key ||
        !ts.isIdentifier(initial.expression) ||
        !ts.isIdentifier(choice.right) ||
        lowering.checker.getSymbolAtLocation(initial.expression) !==
          lowering.checker.getSymbolAtLocation(choice.right) ||
        !entry ||
        !ts.isArrayLiteralExpression(entry.value) ||
        !lowering.checker.isArrayType(lowering.checker.getTypeAtLocation(element.name))
      )
        fail(element, 'Use the same literal array field of the default table');
      const loc = location(element);
      const name = lowering.freshCallbackBinding();
      bindPath(lowering, element.name, { name, sort: [{ name: 'length', sort: 'number' }] }, scope);
      scope.set(name + '.length', 'number');
      const result: Expr = { kind: 'var', name: 'result', loc };
      const bound = (op: string, n: number): Expr => ({
        kind: 'binary',
        op,
        left: result,
        right: { kind: 'literal', value: n, loc },
        loc,
      });
      const expr: Expr = {
        kind: 'external',
        receiver: '',
        args: [],
        loc,
        spec: {
          name: '',
          fields: new Set(),
          params: [],
          float64: true,
          sort: 'number',
          requires: [],
          ensures: [bound('>=', 0), bound('<=', 4294967295)],
        },
      };
      return { kind: 'const', name: name + '.length', expr, loc };
    }
    if (typeof part.sort !== 'string' || part.array)
      return fail(element, 'Only a number, bigint, boolean or string can be read from one of two objects');
    const loc = location(element);
    const other = namedValue(table, fieldKey(element), element);
    const sort = common(part.sort, other.sort, element, fail);
    const own: Typed = { sort: part.sort, expr: readField(lowering, part, loc) };
    const yes = convert(own, sort, element);
    const value: Typed = {
      sort,
      expr: { kind: 'conditional', test, yes, else: convert(other, sort, element), loc },
    };
    if (element.initializer) return bindDefault(lowering, element, value, scope);
    const name = lowering.introduce(element.name, scope);
    scope.set(name, sort);
    return { kind: 'const', name, expr: value.expr, loc };
  });
}
