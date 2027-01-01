import {
  errorChecks,
  arrayName,
  children,
  declaredName,
  elementName,
  elementSort,
  excluded,
  isArray,
  isCollection,
  isConversion,
  isGeneric,
  isNullable,
  nullable,
  numericRefinement,
  sortParts,
  sourceNames,
  statements,
  unionOf,
  type Diagnostic,
  type Expr,
  type Fn,
  type Location,
  type Nullable,
  type Param,
  type Shape,
  type When,
  holdsPair,
} from '@verifyscript/ir';
import { basename } from 'node:path';
import ts from 'typescript';
import { rowSort } from './lower-records.js';
import { collectionFields, maybeOf, unreadFields } from './records.js';
import { present } from './tagged-unions.js';
import { functionStrings } from './module-scope.js';
import { hasContractTag } from './contract-expression.js';
import { defaultArrowName, defaultDeclarationName } from './jsdoc.js';
import { hasIdentityMap, isDate, nilOf } from './declared-sorts.js';
import type { Parsed } from './syntax.js';

function scalar(name: string, sort: string): string {
  if (isNullable(sort)) {
    const { base, ...nil } = sortParts(sort);
    const missing = (['null', 'undefined'] as const).filter((value) => nil[value]);
    return [...missing.map((value) => `${name} === ${value}`), `(${scalar(name, base!)})`].join(' || ');
  }
  // Every value has the type of a type parameter, except those that the proof relies on its constraint to exclude.
  if (isGeneric(sort))
    return (
      excluded(sort)
        .map((value) => (value === 'number' ? `typeof ${name} !== "number"` : `${name} !== ${value}`))
        .join(' && ') || 'true'
    );
  switch (sort) {
    case 'unknown':
      return 'true';
    case 'number':
      return `globalThis.Number.isSafeInteger(${name})`;
    case 'float64':
      return `typeof ${name} === "number"`;
    case 'float32':
      return `typeof ${name} === "number" && globalThis.Object.is(globalThis.Math.fround(${name}), ${name})`;
    default:
      return `typeof ${name} === "${sort}"`;
  }
}

/** Whether an expression reads an array of records by a name that a callback around it gives to something else. */
const hidesRecords = (e: Expr, names: (string | undefined)[]): boolean =>
  (e.kind === 'index' && e.name.includes('[]') && names.some((n) => n && sourceNames(n) === arrayName(e.name))) ||
  children(e).some((child) => hidesRecords(child, names));

/** A name as a guard writes it. The names with # are those of the result and of the position in `numericRefinement`. */
const written = (name: string) =>
  sourceNames(name)
    .replace(/^#return\b/, returned)
    .replace(/^#element$/, '__verifyscript_i');

// Emit only the executable fragment. In particular, a verified specification
// call cannot be retained because its definition is erased from the module.
function predicate(e: Expr): string | undefined {
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (e.kind) {
    case 'literal':
      if (e.value === -Infinity) return '(-globalThis.Infinity)';
      if (typeof e.value === 'number' && !Number.isFinite(e.value)) return `globalThis.${e.value}`;
      if (Object.is(e.value, -0)) return '(-0)';
      if (typeof e.value === 'string') return JSON.stringify(e.value);
      return String(e.value) + (typeof e.value === 'bigint' ? 'n' : '');
    case 'apply':
      return /^#function-field ([a-zA-Z_$][\w$]*\.[a-zA-Z_$][\w$]*)$/.exec(e.name)?.[1];
    case 'var':
      return written(e.name);
    case 'array':
      return e.of || e.name.includes('[]') ? undefined : written(e.name);
    case 'length':
      return written(arrayName(e.name)) + '.length';
    case 'count': {
      const array = predicate(e.array);
      return array && array + '.length';
    }
    case 'index': {
      const i = predicate(e.index);
      return i && elementName(written(e.name), i);
    }
    case 'quantifier': {
      // The type of the elements of an array. The checks before this one have found that each is there.
      const body = e.name === '#element' && e.upper.kind === 'length' && predicate(e.body);
      if (!body) return;
      const array = written(arrayName((e.upper as Expr & { kind: 'length' }).name));
      return `globalThis.Array.prototype.every.call(${array}, (__verifyscript_cell, __verifyscript_i) => ${body})`;
    }
    case 'convert':
      return predicate(e.operand);
    case 'coerce': {
      const value = predicate(e.operand);
      return value && `globalThis.${e.to === 'string' ? 'String' : 'Number'}(${value})`;
    }
    case 'test': {
      if (!e.operand) return `(typeof ${e.of} !== "undefined")`;
      const value = predicate(e.operand);
      if (!value) return;
      if (e.test === 'typeof') return `(typeof ${value} === ${JSON.stringify(e.of)})`;
      if (e.test === 'isView') return `globalThis.ArrayBuffer.isView(${value})`;
      return e.test === 'isArray' ? `globalThis.Array.isArray(${value})` : `(${value} instanceof globalThis.${e.of})`;
    }
    case 'lengthOf': {
      const value = predicate(e.operand);
      return value && `(${value}).length`;
    }
    case 'elementOf': {
      const value = predicate(e.operand);
      const index = predicate(e.index);
      return value && index && `(${value})[${index}]`;
    }
    case 'date': {
      if (e.of !== 'time' && e.of !== 'new') return;
      const value = predicate(e.operand);
      return (
        value && `globalThis.Date.prototype.getTime.call(${e.of === 'new' ? `new globalThis.Date(${value})` : value})`
      );
    }
    case 'unary': {
      const value = predicate(e.operand);
      return value && `(${e.op}(${value}))`;
    }
    case 'binary': {
      const a = predicate(e.left);
      const b = predicate(e.right);
      if (!a || !b) return;
      return e.op === 'is' ? `globalThis.Object.is(${a}, ${b})` : `(${a} ${e.op} ${b})`;
    }
    case 'conditional': {
      const a = predicate(e.test);
      const b = predicate(e.yes);
      const c = predicate(e.else);
      return a && b && c && `(${a} ? ${b} : ${c})`;
    }
    case 'binding': {
      const value = predicate(e.value);
      const body = predicate(e.body);
      return value && body && `((${e.name}) => ${body})(${value})`;
    }
    case 'string': {
      const [receiver, ...args] = e.args.map(predicate);
      if (!receiver || args.includes(undefined)) return;
      if (e.method === 'test') return `${e.regex}.test(${receiver})`;
      // A replacement with a callback, whose text is not here.
      if (args.length > 2 || /^replace(?:Capture|By|AllBy)$/.test(e.method)) return;
      if (e.regex) args[0] = e.regex + (e.method === 'replaceAll' ? 'g' : '');
      if (['encodeURIComponent', 'decodeURIComponent', 'match', 'afterMatch'].includes(e.method)) return;
      if (e.method === 'radixText') return `(${receiver}).toString(${args[0]})`;
      if (e.method === 'fromCharCode' || e.method === 'fromCodePoint')
        return `globalThis.String.${e.method}(${[receiver, ...args].join(', ')})`;
      if (e.method === 'String') return `globalThis.String(${receiver})`;
      if (e.method === 'quote') return `globalThis.JSON.stringify(${receiver})`;
      if (e.method === 'length') return `${receiver}.length`;
      if (e.method === 'index') return `${receiver}[${args[0]}]`;
      if (e.method === 'split') return `${receiver}.split(${args[0]})${args[1] === '-1' ? '.pop()' : `[${args[1]}]`}`;
      if (e.method === 'split().length') return `${receiver}.split(${args[0]}).length`;
      return `${receiver}.${e.method}(${args.join(', ')})`;
    }
    case 'parts': {
      const [text, separator, limit] = [e.operand, e.separator, e.limit].map((x) => x && predicate(x));
      if (!text || !separator || (e.limit && !limit)) return;
      return `${text}.split(${e.regex ?? separator}${limit ? ', ' + limit : ''})`;
    }
    case 'iterate': {
      // Call the intrinsic, never a method an argument could override.
      const body = predicate(e.body);
      if (!body || e.method === 'map' || e.method === 'flatMap' || hidesRecords(e.body, [e.element, e.position]))
        return;
      // Each field of an array of objects is an array of its own.
      const field = /\[\]\.(\w+)$/.exec(e.name)?.[1];
      const element = field ? `{ ${field}: ${e.element} }` : e.element;
      const params = e.position ? `${element}, ${e.position}` : element;
      // The clause nests its scopes in the same way, so each name can shadow again.
      return (
        sourceNames(`globalThis.Array.prototype.${e.method}.call(${arrayName(e.name)}, (${params}) => `) + `${body})`
      );
    }
    case 'slice': {
      const args = [e.from, e.to].flatMap((x) => (x ? [predicate(x)] : []));
      if (args.includes(undefined)) return;
      return `globalThis.Array.prototype.slice.call(${[written(arrayName(e.name)), ...args].join(', ')})`;
    }
    case 'math': {
      if (e.spread || errorChecks.includes(e.method)) return;
      const args = e.args.map(predicate);
      if (args.includes(undefined)) return;
      if (isConversion(e.method)) return `globalThis.${e.method}(${args.join(', ')})`;
      const owner = e.method.startsWith('is') ? 'Number' : 'Math';
      return `globalThis.${owner}.${e.method}(${args.join(', ')})`;
    }
  }
}

/** Whether the tag of an object says that it has a field. */
const selected = (path: string, when: When) =>
  predicate(present(when, { kind: 'var', name: path + '.' + when.tag, loc: { file: '', line: 0, column: 0 } }))!;

// Statements that throw unless a value has its sort. A record must be an object whose fields are own data
// properties. Accessors are rejected before any field is read.
function sortChecks(
  path: string,
  sort: Param['sort'] | Shape,
  fail: (path: string) => string,
  array = false,
  unread?: Shape[number],
  callable = false,
): string[] {
  if (array) {
    const at = '__verifyscript_i';
    const cell = `globalThis.Object.getOwnPropertyDescriptor(${path}, ${at})`;
    const maybe = typeof sort === 'string' ? undefined : maybeOf(sort as Shape);
    const item = `${path}[${at}]`;
    const found = sortChecks(item, maybe?.sort ?? sort, (inner) => fail(inner.replace(at, 'i')), false, unread);
    const element = maybe ? unlessMissing(item, maybe.nil, found) : found;
    return [
      `if (!globalThis.Array.isArray(${path})) ${fail(path)}`,
      `for (let ${at} = 0; ${at} < ${path}.length; ${at}++) {
        if (!${cell} || !globalThis.Object.hasOwn(${cell}, "value")) ${fail(path)}
        ${element.join('\n        ')}
    }`,
    ];
  }
  if (typeof sort !== 'string')
    return [
      callable
        ? `if (typeof ${path} !== "function") ${fail(path)}`
        : `if (typeof ${path} !== "object" || ${path} === null) ${fail(path)}`,
      ...[...sort, ...unreadFields(sort)].flatMap((field, i) => {
        const cell = `globalThis.Object.getOwnPropertyDescriptor(${path}, ${JSON.stringify(field.name)})`;
        const value = path + '.' + field.name;
        // An optional field can be absent, but not inherited.
        const none = field.optional ? `${JSON.stringify(field.name)} in ${path}` : 'true';
        const inner = sortChecks(value, field.sort, fail, field.array, unread || i >= sort.length ? field : undefined);
        const checks = [
          `if (${cell} ? !globalThis.Object.hasOwn(${cell}, "value") : ${none}) ${fail(value)}`,
          ...(field.nil ? unlessMissing(value, field.nil, inner) : inner),
        ];
        // The tag is the first field, so it is checked already.
        return field.when ? [`if (${selected(path, field.when)}) {`, ...checks, '}'] : checks;
      }),
    ];
  // Fields outside the proof have no refinement in fn.requires. Check it at the leaf, inside any
  // presence test or array loop, after checking own properties and before running user code.
  if (unread?.refinement && typeof unread.sort === 'string') {
    const range = numericRefinement(unread.refinement, path, { file: '', line: 0, column: 0 }, false, unread.sort);
    if (range) return [...sortChecks(path, sort, fail), `if (!(${predicate(range)})) ${fail(path)}`];
  }
  const base = isArray(sort) || isCollection(sort) ? undefined : sortParts(sort).base;
  if (base === 'unknown' || (isGeneric(base) && !excluded(base).length)) return [];
  if (!isArray(sort)) return [`if (!(${scalar(path, sort)})) ${fail(path)}`];
  const check = scalar('__verifyscript_cell.value', elementSort(sort));
  return [
    `if (!globalThis.Array.isArray(${path})) ${fail(path)}`,
    `for (let __verifyscript_i = 0; __verifyscript_i < ${path}.length; __verifyscript_i++) {
        const __verifyscript_cell = globalThis.Object.getOwnPropertyDescriptor(${path}, __verifyscript_i);
        if (!__verifyscript_cell || !globalThis.Object.hasOwn(__verifyscript_cell, "value") || !(${check})) ${fail(path)}
    }`,
  ];
}

/** Checks of an object that can be null or undefined, which count only if there is one. */
const unlessMissing = (path: string, nil: string, checks: string[]) => {
  const parts = sortParts(nil as Nullable);
  const none = (['null', 'undefined'] as const).filter((value) => parts[value]);
  return [`if (${none.map((value) => `${path} !== ${value}`).join(' && ')}) {`, ...checks, '}'];
};

// The value of a parameter at entry. A record is copied, because the body can pass it to code that a package gives.
const entry = (path: string, sort: Param['sort'] | Shape, nil?: Nullable): string =>
  typeof sort === 'string'
    ? path
    : `${nil ? `${path} == null ? ${path} : ` : ''}{ ${sort
        .map((field) => {
          const value = path + '.' + field.name;
          // An array is not copied, and neither are the objects in it.
          const copy = `${field.name}: ${field.array ? value : entry(value, field.sort, field.nil)}`;
          return field.when ? `...(${selected(path, field.when)} && { ${copy} })` : copy;
        })
        .join(', ')} }`;

// A field that the body copies must be data too, or its getter could change what the guard has checked.
const copyChecks = (
  steps: NonNullable<Fn['copied']>[number],
  fail: (path: string) => string,
  nil?: Nullable,
): string[] => {
  const from = (i: number, missing?: Nullable): string[] => {
    if (i + 1 === steps.length) return [];
    const { name, optional, nil: next } = steps[i + 1]!;
    const object = steps
      .slice(0, i + 1)
      .map((step) => step.name)
      .join('.');
    const [data] = sortChecks(object, [{ name, sort: [] }], fail).slice(1);
    const checks = [
      ...(i ? sortChecks(object, [], fail) : []),
      optional ? `if (${JSON.stringify(name)} in ${object}) { ${data} }` : data!,
      ...from(i + 1, next),
    ];
    return missing ? unlessMissing(object, missing, checks) : checks;
  };
  return from(0, nil);
};

/** The arrays that a check of a value reads. */
const arraysIn = (path: string, sort: Param['sort'] | Shape): string[] =>
  typeof sort === 'string'
    ? isArray(sort)
      ? [path]
      : []
    : [...sort, ...unreadFields(sort)].flatMap((field) => {
        const value = path + '.' + field.name;
        return field.array ? [value] : arraysIn(value, field.sort);
      });

const returned = '__verifyscript_result';
const reserved = new Set(['globalThis', '__verifyscript_i', '__verifyscript_cell', returned]);
/** A name in a module that could stand for another value inside a guard. */
export const guardName = (node: ts.Node): ts.Identifier | undefined =>
  ts.isIdentifier(node) && reserved.has(node.text) ? node : ts.forEachChild(node, guardName);

const quantified = (e: Expr): boolean => e.kind === 'quantifier' || children(e).some(quantified);

// Source expressions, so every call can get fresh objects. The same guards
// as the checked export filter the candidates before the function runs.
function samples(sort: Param['sort'] | Shape, array = false): string[] {
  if (array || (typeof sort === 'string' && isArray(sort))) {
    const item = typeof sort === 'string' && isArray(sort) ? elementSort(sort) : sort;
    return ['[]', ...samples(item).map((value) => `[${value}]`)];
  }
  if (typeof sort !== 'string') {
    const fields = sort.map((field) => samples(field.sort, field.array));
    return Array.from(
      { length: Math.max(1, ...fields.map((f) => f.length)) },
      (_, i) =>
        `{${sort.map(({ name }, j) => `[${JSON.stringify(name)}]: ${fields[j]![i % fields[j]!.length]}`).join(', ')}}`,
    );
  }
  if (isNullable(sort))
    return sort
      .split('|')
      .flatMap((part) => (part === 'null' || part === 'undefined' ? [part] : samples(part as Param['sort'])));
  const numbers = [
    '0',
    '-0',
    '1',
    '-1',
    '0.5',
    '-0.5',
    'NaN',
    'Infinity',
    '-Infinity',
    '9e15',
    'Number.MIN_VALUE',
    'Number.MAX_VALUE',
    'Number.MAX_SAFE_INTEGER',
    'Number.MIN_SAFE_INTEGER',
  ];
  if (sort === 'number' || sort === 'float64' || sort === 'float32') return numbers;
  if (sort === 'string') return ['""', '"a"', '"0"', '"1970-01-01"'];
  if (sort === 'boolean') return ['true', 'false'];
  if (sort === 'bigint') return ['0n', '1n', '-1n'];
  return [
    ...numbers,
    ...samples('string'),
    ...samples('boolean'),
    ...samples('bigint'),
    'null',
    'undefined',
    'new Date(0)',
    'new Date(NaN)',
    '{}',
    '[]',
  ];
}

// The names that a module exports, also through `export { f as g }` and `export default f`, with their functions.
// `fn` is absent for a value that is no function literal.
function exportedFunctions(source: ts.SourceFile) {
  const names = new Map(
    source.statements.flatMap((s): [string, string][] => {
      if (ts.isExportAssignment(s)) return ts.isIdentifier(s.expression) ? [[s.expression.text, 'default']] : [];
      if (!ts.isExportDeclaration(s) || s.moduleSpecifier || !s.exportClause || !ts.isNamedExports(s.exportClause))
        return [];
      return s.exportClause.elements.map((e) => [(e.propertyName ?? e.name).text, e.name.text]);
    }),
  );
  return source.statements
    .flatMap((s): (ts.Declaration | ts.ArrowFunction)[] =>
      ts.isVariableStatement(s)
        ? [...s.declarationList.declarations]
        : ts.isFunctionDeclaration(s)
          ? [s]
          : ts.isExportAssignment(s) && ts.isArrowFunction(s.expression)
            ? [s.expression]
            : [],
    )
    .flatMap((node) => {
      if (ts.isArrowFunction(node)) return [{ name: defaultArrowName, exported: 'default', fn: node }];
      if (
        ts.isFunctionDeclaration(node) &&
        !node.name &&
        ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Default &&
        hasContractTag(node)
      )
        return [{ name: defaultDeclarationName, exported: 'default', fn: node }];
      const name = (node as ts.FunctionDeclaration | ts.VariableDeclaration).name?.getText();
      if (!name) return [];
      const flags = ts.getCombinedModifierFlags(node);
      const exported =
        flags & ts.ModifierFlags.Default ? 'default' : flags & ts.ModifierFlags.Export ? name : names.get(name);
      const value = ts.isVariableDeclaration(node) ? node.initializer : node;
      const fn =
        value && (ts.isFunctionDeclaration(value) || ts.isArrowFunction(value) || ts.isFunctionExpression(value))
          ? value
          : undefined;
      return exported !== undefined ? [{ name, exported, fn }] : [];
    });
}

// A callback unused by the contract has no IR input. Only sample a plain
// call signature returning Date, with no required properties on the function.
function dateFactory(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const given = checker.getTypeAtLocation(param);
  const nil = nilOf(given);
  const type = checker.getNonNullableType(given);
  const signatures = type.getCallSignatures();
  const [signature] = signatures;
  if (
    signatures.length !== 1 ||
    nil.null ||
    signature!.typeParameters ||
    type.isUnion() ||
    type.getProperties().length ||
    type.getConstructSignatures().length ||
    !isDate(checker.getReturnTypeOfSignature(signature!))
  )
    return;
  return { optional: nil.undefined };
}

// Insert guards only in the JavaScript output. Leave the proof AST and
// declaration emitter untouched, and preserve names and default exports.
export function guardExports(
  javascript: string,
  functions: Fn[],
  parsed: Pick<Parsed, 'original'>,
  postconditions = false,
  original?: { source: ts.SourceFile; checker: ts.TypeChecker },
) {
  const source = ts.createSourceFile('output.js', javascript, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const diagnostics: Diagnostic[] = [];
  const scans: string[] = [];
  const trustedTests: { name: string; guard: string; samples: string[][]; fresh?: true }[] = [];
  let output = '';
  let cursor = 0;
  const insert = (at: number, text: string) => {
    output += javascript.slice(cursor, at) + text;
    cursor = at;
  };
  for (const fn of functions)
    if (fn.presenceChoices)
      diagnostics.push(
        parsed.original({ ...fn.loc, message: 'Checked exports do not support field presence guarantees' }),
      );
    else if (fn.spread)
      diagnostics.push(
        parsed.original({
          ...fn.spread,
          message: 'Checked exports cannot guarantee enumerable spread fields or exclude getters on extra fields',
        }),
      );
  for (const fn of functions)
    if (fn.params.some((p) => p.name.includes('.#symbol:')))
      diagnostics.push(parsed.original({ ...fn.loc, message: 'Checked exports do not support symbol-keyed fields' }));
    else if (fn.rowInputs || fn.records?.some((r) => rowSort(r.sort)))
      diagnostics.push(parsed.original({ ...fn.loc, message: 'Checked exports do not support matrix parameters' }));
    else if (fn.rows)
      diagnostics.push(parsed.original({ ...fn.loc, message: 'Checked exports do not support nested array results' }));
  // The guard checks only named fields. An extra enumerable getter could run even if the loop ignores its value.
  for (const fn of functions)
    for (const s of statements(fn.body))
      if (s.kind === 'const' && s.expr.kind === 'keys' && s.expr.valuesOf)
        diagnostics.push(
          parsed.original({
            ...s.loc,
            message: 'Checked exports cannot rule out getters on extra fields. Use Object.keys and read named fields',
          }),
        );
  const declarations = new Map(original && exportedFunctions(original.source).map(({ name, fn }) => [name, fn]));
  for (const fn of functions) {
    const name = declaredName(fn.name);
    if (name.startsWith('default.'))
      diagnostics.push(
        parsed.original({
          ...fn.loc,
          message: `Checked exports cannot check calls of ${name}. Declare it as a function and export that`,
        }),
      );
  }
  for (const { name, exported, fn: literal } of exportedFunctions(source)) {
    const error = (loc: Location, message: string) => parsed.original({ ...loc, message });
    const fn = literal?.body && functions.find((f) => declaredName(f.name) === name);
    // A function with a parameter of type never is not checked.
    if (!fn) {
      for (const f of functions) {
        const unguarded = declaredName(f.name);
        // The methods of a constant object have names such as api.f.
        if (unguarded === name || unguarded.startsWith(name + '.') || unguarded.startsWith(name + '['))
          diagnostics.push(
            error(
              f.loc,
              `Checked exports cannot check calls of ${unguarded}. Declare it as a function and export that`,
            ),
          );
      }
      continue;
    }
    const { parameters } = literal;
    const body = literal.body!;
    const failure = (loc: Location, message: string) => {
      const d = error(loc, message);
      const label = d.clause ? ` [${d.clause}]` : '';
      return `throw new globalThis.TypeError(${JSON.stringify(`${basename(d.file)}:${d.line}:${d.column} ${name === defaultArrowName || name === defaultDeclarationName ? exported : name} ${message}${label}`)});`;
    };
    // The guards run at once and would read the promise, not the value that the contract describes.
    if (fn.generator) {
      diagnostics.push(error(fn.loc, 'Checked exports do not support generators'));
      continue;
    }
    if (fn.promise) {
      diagnostics.push(
        error(fn.loc, 'Checked exports do not support async functions. Check it without --checked-exports'),
      );
      continue;
    }
    if (fn.records && collectionFields(fn.records)) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot check Map or Set fields'));
      continue;
    }
    if (fn.collectionResult) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot check Map or Set results'));
      continue;
    }
    if (hasIdentityMap(fn)) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot check object map parameters'));
      continue;
    }
    if (fn.constrained) {
      diagnostics.push(
        error(
          fn.loc,
          'Checked exports cannot check the fields of a value of a type parameter. Declare the parameter with the object type itself',
        ),
      );
      continue;
    }
    if (parameters.some((p) => !ts.isIdentifier(p.name))) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot destructure a parameter. Name it and read its fields'));
      continue;
    }
    // A guard would have to check each object that the function reaches, and keep the values of `old`.
    if (fn.heap) {
      diagnostics.push(
        error(
          fn.loc,
          fn.page
            ? `Checked exports cannot use properties of ${fn.page}`
            : 'Checked exports cannot change an object parameter. Return the new values',
        ),
      );
      continue;
    }
    if ([...(fn.records ?? []), fn.object].some((r) => r?.nil === 'unknown')) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot check a value that can be a scalar or an object'));
      continue;
    }
    if ([...(fn.records ?? []), fn.object, fn.recordResult].some((r) => r && holdsPair(r.sort))) {
      diagnostics.push(
        error(
          fn.loc,
          'Checked exports cannot check an array with a fixed length. Pass and return its elements by name',
        ),
      );
      continue;
    }
    const root = (p: Param) => p.name.split(/[.[#]/)[0]!;
    const inputs = parameters.map((p) => p.name.getText());
    // An object from which the function reads no key has no input.
    const known = new Set([...fn.params.map(root), ...(fn.records ?? []).map((r) => r.name)]);
    const factories = new Map<string, { optional: boolean }>();
    if (original && postconditions && fn.trusted && fn.fresh && inputs.some((input) => !known.has(input))) {
      const declaration = exportedFunctions(original.source).find((f) => f.name === name);
      for (const param of declaration?.fn?.parameters ?? []) {
        const input = param.name.getText();
        if (known.has(input) || param.initializer || param.dotDotDotToken) continue;
        const factory = dateFactory(param, original.checker);
        if (!factory) continue;
        factories.set(input, factory);
        known.add(input);
      }
    }
    if (
      fn.params.some(
        (p) =>
          p.typed ||
          (p.range ?? isCollection(p.sort)) ||
          (p.name.includes('.') && !fn.records?.some((r) => r.name === root(p))),
      ) ||
      known.size !== inputs.length ||
      inputs.some((input) => !known.has(input))
    ) {
      diagnostics.push(error(fn.loc, 'Checked exports require scalar or readonly array parameters'));
      continue;
    }
    // A clause reads a Set as the array of its values, and a Map as an array of objects with a key and a value.
    const maps = (fn.records ?? []).filter((r) => r.map).map((r) => r.name);
    const sets = [...fn.params.filter((p) => p.set).map((p) => p.name), ...maps];
    const unlessNil = (name: string) =>
      (record(name)?.nil ?? fn.params.find((p) => p.name === name)?.when) ? `${name} == null ? ${name} : ` : '';
    const listed = (name: string) =>
      maps.includes(name)
        ? `[...globalThis.Map.prototype.entries.call(${name})].map(([key, value]) => ({ key, value }))`
        : `[...globalThis.Set.prototype.values.call(${name})]`;
    const clause = (e: Expr, kind: string, condition: (text: string) => string) => {
      const found = predicate(e);
      const text =
        found && sets.length
          ? `((${sets.join(', ')}) => ${found})(${sets.map((name) => unlessNil(name) + listed(name)).join(', ')})`
          : found;
      if (text) return `if (!(${condition(text)})) ${failure(e.loc, kind + ' failed')}`;
      const hint = quantified(e)
        ? '. Quantifiers and helpers such as noNaN do not run. Use every or some on an array'
        : '';
      diagnostics.push(error(e.loc, `Unsupported ${kind} in checked export ${fn.name}${hint}`));
      return '';
    };
    const argument = (path: string) => failure(fn.loc, 'invalid argument ' + path);
    const record = (input: string) => fn.records?.find((r) => r.name === input);
    const values = [...(fn.records ?? []), ...fn.params.filter((p) => !/[.[#]/.test(p.name) && !record(p.name))];
    const callable = new Set<string>();
    if (original && fn.records?.length) {
      const declaration = exportedFunctions(original.source).find((f) => f.name === name);
      for (const param of declaration?.fn?.parameters ?? [])
        if (original.checker.getTypeAtLocation(param).getCallSignatures().length) callable.add(param.name.getText());
    }
    const self = declarations.get(name);
    const fields = self && original && functionStrings(self, original.checker);
    const checks = [
      ...[...(fields?.keys() ?? [])].map((key) => {
        const field = `globalThis.Object.getOwnPropertyDescriptor(${name}, ${JSON.stringify(key)})`;
        return `if (!${field} || !globalThis.Object.hasOwn(${field}, "value") || typeof ${field}.value !== "string") ${argument(name + '.' + key)}`;
      }),
      ...[...factories].map(
        ([input, { optional }]) =>
          `if (${optional ? input + ' !== undefined && ' : ''}typeof ${input} !== "function") ${argument(input)}`,
      ),
      ...values.flatMap((p) => {
        const set = sets.includes(p.name);
        const checked = sortChecks(p.name, p.sort, argument, 'array' in p, undefined, callable.has(p.name));
        const found = set
          ? [
              `if (!(${p.name} instanceof globalThis.${maps.includes(p.name) ? 'Map' : 'Set'})) ${argument(p.name)}`,
              `((${p.name}) => { ${checked.join('\n')} })(${listed(p.name)});`,
            ]
          : checked;
        const nil = ('nil' in p ? p.nil : 'when' in p ? p.when?.sort : undefined) as Nullable | undefined;
        return nil ? unlessMissing(p.name, nil, found) : found;
      }),
      ...fn.params.flatMap((p) => {
        const name = unionOf(p.name);
        return name ? [`if (globalThis.Array.isArray(${name})) {`, ...sortChecks(name, p.sort, argument), '}'] : [];
      }),
      ...new Set(
        fn.copied?.map((steps) =>
          copyChecks(steps, argument, record(steps[0]!.name)?.nil as Nullable | undefined).join('\n    '),
        ),
      ),
      // The checks of a default are those of the type of its parameter, which are above.
      ...fn.requires
        .filter((e) => !(e.kind === 'binding' && e.name.startsWith('#default:')))
        .map((e) => clause(e, 'precondition', (text) => text)),
    ];
    for (const p of values)
      scans.push(...('array' in p ? [p.name] : arraysIn(p.name, p.sort)).map((path) => name + '.' + path));

    if (postconditions && fn.trusted) {
      trustedTests.push({
        name: exported,
        ...(fn.fresh && { fresh: true as const }),
        guard: `(${inputs.join(', ')}) => {
    ${checks.join('\n    ')}
  }`,
        samples: inputs.map((input) => {
          const factory = factories.get(input);
          if (factory)
            return [
              '() => new Date(0)',
              'value => value instanceof Date ? value : new Date(0)',
              ...(factory.optional ? ['undefined'] : []),
            ];
          const p = values.find((v) => v.name === input)!;
          const candidates = samples(p.sort, 'array' in p);
          if (maps.includes(input))
            return [
              'new Map()',
              ...candidates.slice(1).map((value) => `new Map(${value}.map(({key,value})=>[key,value]))`),
            ];
          if (sets.includes(input)) return candidates.map((value) => `new Set(${value})`);
          return candidates;
        }),
      });
    }
    const concise = !ts.isBlock(body);
    const start = body.getStart() + (concise ? 0 : 1);
    const end = body.end - (concise ? 0 : 1);
    if (!postconditions || !fn.ensures.length) {
      if (checks.length)
        insert(start, (concise ? '{' : '') + '\n    ' + checks.join('\n    ') + (concise ? '\n    return ' : ''));
      if (checks.length && concise) insert(end, ';\n}');
      continue;
    }
    // An array is not copied, and neither are the records in it.
    const atEntry = (input: string) => {
      if (factories.has(input)) return input;
      const value = values.find((p) => p.name === input)!;
      if ('array' in value) return input;
      return entry(input, value.sort, 'nil' in value ? (value.nil as Nullable | undefined) : undefined);
    };
    // The clauses read the parameters at entry, so they are arguments that JavaScript evaluates before the body.
    // An arrow function keeps `this` and `arguments`, and a body that throws has no result to check.
    const fail = (path: string) => failure(fn.loc, 'invalid result' + path.slice(returned.length));
    const payload = fn.fields?.filter((f) => f.payload) ?? [];
    const { recordResult: records } = fn;
    if (fn.arrayResult ?? records?.array) scans.push(name + '.result');
    // The clauses read an element as the only one of an array.
    const read = records && !records.array ? `(${returned} === undefined ? [] : [${returned}])` : returned;
    const { object, missing } = fn;
    if (object) scans.push(...arraysIn(name + '.result', object.sort));
    const nil = records?.optional ? nullable('boolean', { null: false, undefined: true }) : (missing ?? object?.nil);
    const whole = object?.sort ?? (missing ? undefined : fn.fields?.filter((f) => !f.payload));
    const valid = records
      ? sortChecks(returned, records.sort, fail, records.array)
      : fn.void || fn.lemma
        ? []
        : sortChecks(returned, whole ?? fn.arrayResult ?? fn.sort, fail);
    const guarantees = [
      ...(nil ? unlessMissing(returned, nil, valid) : valid),
      // Only the success arm of a tagged result has the other fields.
      ...(payload.length ? [`if (${returned}.ok) {`, ...sortChecks(returned, payload, fail), '}'] : []),
      ...fn.ensures.map(({ expr, refinement, result }) =>
        clause(expr, 'postcondition', (text) =>
          refinement
            ? read === returned
              ? (payload.length ? `!${returned}.ok || ` : '') + text
              : `((${returned}) => ${text})(${read})`
            : `((${sourceNames(result)}) => ${text})(${read})`,
        ),
      ),
      `return ${returned};`,
    ];
    insert(
      start,
      `${concise ? '{' : ''}
    ${checks.join('\n    ')}
    return ((${[...inputs, returned].join(', ')}) => {
    ${guarantees.join('\n    ')}
    })(${inputs.map((input) => atEntry(input) + ', ').join('')}${concise ? '' : '(() => {'}`,
    );
    insert(end, concise ? ');\n}' : '})());\n');
  }
  return { javascript: output + javascript.slice(cursor), diagnostics, scans, trustedTests };
}
