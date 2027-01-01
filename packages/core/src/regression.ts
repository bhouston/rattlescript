import {
  replayArrays,
  replayWitnesses,
  type ReplayInput,
  mayThrow,
  declaredName,
  elementSort,
  isArray,
  isConversion,
  isCollection,
  isGeneric,
  isNullable,
  sortParts,
  type ArraySort,
  type Diagnostic,
  type Expr,
  type Fn,
  type Param,
  type Sort,
} from '@verifyscript/ir';
import { dirname, relative, sep, isAbsolute } from 'node:path';
import ts from 'typescript';
import { modifies } from './field-types.js';
import { literalKey, memberKey } from './module-writes.js';

// Substitute concrete literals so parameter names cannot shadow the test harness.
function render(expr: Expr, bindings: Map<string, string>, depth?: number): string | undefined {
  const print = (e: Expr) => render(e, bindings, depth);
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (expr.kind) {
    case 'literal':
      if (typeof expr.value === 'string') return JSON.stringify(expr.value);
      if (Object.is(expr.value, -0)) return '-0';
      return String(expr.value) + (typeof expr.value === 'bigint' ? 'n' : '');
    case 'convert':
      return print(expr.operand);
    case 'test': {
      const operand = expr.operand && print(expr.operand);
      if (!operand) return;
      if (expr.test === 'typeof') return `(typeof ${operand} === ${JSON.stringify(expr.of)})`;
      if (expr.test === 'isView') return `ArrayBuffer.isView(${operand})`;
      return expr.test === 'isArray' ? `Array.isArray(${operand})` : `(${operand} instanceof ${expr.of})`;
    }
    case 'iterate': {
      if (depth === undefined || (expr.method !== 'some' && expr.method !== 'every') || expr.key || expr.waits) return;
      const array = bindings.get(expr.name);
      if (!array) return;
      const item = 'item' + depth;
      const index = 'index' + depth;
      const inner = new Map(bindings).set(expr.element, item);
      if (expr.position) inner.set(expr.position, index);
      const body = render(expr.body, inner, depth + 1);
      return body && '(' + array + ').' + expr.method + '((' + item + ', ' + index + ') => ' + body + ')';
    }
    case 'length':
    case 'index': {
      if (depth === undefined) return;
      const array = bindings.get(expr.name);
      if (!array) return;
      if (expr.kind === 'length') return '(' + array + ').length';
      const index = print(expr.index);
      return index && '(' + array + ')[' + index + ']';
    }
    case 'lengthOf': {
      const operand = print(expr.operand);
      return operand && `(${operand}).length`;
    }
    case 'elementOf': {
      const operand = print(expr.operand);
      const index = print(expr.index);
      return operand && index && `(${operand})[${index}]`;
    }
    case 'date': {
      if (expr.of !== 'time' && expr.of !== 'new') return;
      const operand = print(expr.operand);
      return operand && `new Date(${operand}).getTime()`;
    }
    case 'var':
      return bindings.get(expr.name);
    case 'unary': {
      const operand = print(expr.operand);
      return operand && `(${expr.op}(${operand}))`;
    }
    case 'binary': {
      const left = print(expr.left);
      const right = print(expr.right);
      if (expr.op === 'is') return left && right && `Object.is(${left}, ${right})`;
      return left && right && `(${left} ${expr.op} ${right})`;
    }
    case 'string': {
      const [receiver, ...args] = expr.args.map(print);
      if (!receiver || args.includes(undefined)) return;
      if (expr.method === 'test') return `${expr.regex}.test(${receiver})`;
      // A replacement with a callback, whose text is not here.
      if (args.length > 2 || /^replace(?:Capture|By|AllBy)$/.test(expr.method)) return;
      if (expr.regex) args[0] = expr.regex + (expr.method === 'replaceAll' ? 'g' : '');
      if (['encodeURIComponent', 'decodeURIComponent', 'match', 'afterMatch'].includes(expr.method)) return;
      if (expr.method === 'radixText') return `(${receiver}).toString(${args[0]})`;
      if (expr.method === 'fromCharCode' || expr.method === 'fromCodePoint')
        return `globalThis.String.${expr.method}(${[receiver, ...args].join(', ')})`;
      if (expr.method === 'String') return `String(${receiver})`;
      if (expr.method === 'quote') return `JSON.stringify(${receiver})`;
      if (expr.method === 'length') return `${receiver}.length`;
      if (expr.method === 'index') return `${receiver}[${args[0]}]`;
      if (expr.method === 'split')
        return `${receiver}.split(${args[0]})${args[1] === '-1' ? '.pop()' : `[${args[1]}]`}`;
      if (expr.method === 'split().length') return `${receiver}.split(${args[0]}).length`;
      return `${receiver}.${expr.method}(${args.join(', ')})`;
    }
    case 'math': {
      const numberTest = ['isFinite', 'isInteger', 'isSafeInteger', 'isNaN'].includes(expr.method);
      if (!numberTest && !isConversion(expr.method)) return;
      const x = print(expr.args[0]!);
      return x && `${numberTest ? 'Number.' : ''}${expr.method}(${x})`;
    }
    case 'conditional': {
      const test = print(expr.test);
      const yes = print(expr.yes);
      const no = print(expr.else);
      return test && yes && no && `(${test} ? ${yes} : ${no})`;
    }
  }
}

export function literal(sort: string, value: string, cells?: readonly string[]): string | undefined {
  if (typeof value !== 'string') return;
  const parameter = sortParts(sort as Sort).base;
  if (isGeneric(parameter)) {
    if (/^(?:null|undefined|NaN|-?0)$/.test(value)) return value;
    // Any other value will do, and a constraint can ask for a certain one.
    return parameter.includes(' ') ? undefined : JSON.stringify(value);
  }
  if (sort === 'unknown') {
    if (/^(?:null|undefined|true|false|-?\d+n)$/.test(value)) return value;
    // The model does not say which symbol, function or object it needs.
    return literal(value.startsWith('"') ? 'string' : 'float64', value);
  }
  if (isNullable(sort)) {
    // A string prints with quotes, so these are never one.
    const { base, ...nil } = sortParts(sort);
    if (value === 'null' || value === 'undefined') return nil[value] ? value : undefined;
    return base && literal(base, value);
  }
  if (isArray(sort as Param['sort'])) {
    if (!cells) return;
    const items = cells.map((item) => literal(elementSort(sort as ArraySort), item));
    return items.includes(undefined) ? undefined : '[' + items.join(', ') + ']';
  }
  if (sort === 'boolean') return /^(true|false)$/.test(value) ? value : undefined;
  if (sort === 'string') {
    try {
      // Counterexamples print strings as JSON-compatible JS literals.
      return typeof JSON.parse(value) === 'string' ? value : undefined;
    } catch {
      return;
    }
  }
  // Only emit canonical Number strings from the model, including NaN and infinities.
  if (['number', 'float64', 'float32'].includes(sort) && (value === '-0' || String(Number(value)) === value))
    return value;
  if (!/^-?(0|[1-9]\d*)$/.test(value)) return;
  if (sort === 'bigint') return value + 'n';
}

export function replayPath(file: string, source: string) {
  const path = relative(dirname(file), source);
  if (!isAbsolute(path)) return './' + path.split(sep).map(encodeURIComponent).join('/');
}

/**
 * The properties that lead from the namespace of a module to a function that it exports, or undefined. `import()` gives
 * the exports of a CommonJS file as `default`.
 */
function exportPath(source: ts.SourceFile, declaration: ts.FunctionDeclaration): string[] | undefined {
  const name = declaration.name!.text;
  const flags = ts.getCombinedModifierFlags(declaration);
  if (flags & ts.ModifierFlags.Export) return flags & ts.ModifierFlags.Default ? ['default'] : [name];
  const named = (node: ts.Node) => ts.isIdentifier(node) && node.text === name;
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
    const { left, operatorToken, right } = statement.expression;
    if (operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    if (left.getText(source) === 'module.exports') {
      if (named(right)) return ['default'];
      const property =
        ts.isObjectLiteralExpression(right) &&
        right.properties.find((p) =>
          ts.isShorthandPropertyAssignment(p) ? named(p.name) : ts.isPropertyAssignment(p) && named(p.initializer),
        );
      if (property && ts.isIdentifier(property.name!)) return ['default', property.name.text];
    }
    if (
      ts.isPropertyAccessExpression(left) &&
      ['exports', 'module.exports'].includes(left.expression.getText(source)) &&
      named(right)
    )
      return ['default', left.name.text];
  }
}

/** Whether a CommonJS file assigns the export at a path from `exportPath` more than once, in any function. */
function exportedAgain(source: ts.SourceFile, [root, key]: string[]) {
  if (root !== 'default') return false;
  let writes = 0;
  const visit = (node: ts.Node) => {
    if (modifies(node)) {
      const { left, right } = node;
      if (left.getText(source) === 'module.exports')
        writes +=
          key !== undefined && ts.isObjectLiteralExpression(right)
            ? right.properties.filter((p) => p.name && memberKey(p.name) === key).length
            : 1;
      else if (
        (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) &&
        ['exports', 'module.exports'].includes(left.expression.getText(source))
      ) {
        const name = ts.isPropertyAccessExpression(left) ? left.name.text : literalKey(left.argumentExpression);
        if (key !== undefined && name === key) writes++;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return writes > 1;
}

/** `original` is the file, if `source` is only its projection. */
function subject(source: ts.SourceFile, functions: Fn[], d: Diagnostic, replay = false, original = source) {
  if (!d.counterexample) return { reason: 'missing-model' };
  for (const fn of functions) {
    if (fn.loc.file !== d.file) continue;
    const name = declaredName(fn.name);
    const post = fn.ensures.find(({ expr: { loc } }) => loc.line === d.line && loc.column === d.column);
    if (!post) continue;
    const declaration = source.statements.find(
      (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    if (!declaration) return { reason: 'unsupported-declaration' };
    const path = exportPath(original, declaration);
    // A generated test imports the function by its name.
    if (!path || (!replay && path[0] !== name)) return { reason: 'not-named-export' };
    if (exportedAgain(original, path)) return { reason: 'reassigned-export' };
    const own = original.statements.findLast(
      (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    const code =
      own && original !== source && /\.[cm]?js$/.test(d.file)
        ? original.text.slice(own.modifiers?.end ?? own.getStart(original), own.end).trimStart()
        : undefined;
    // The result is a promise, and the test reads the value at once.
    if (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async) return { reason: 'unsupported-declaration' };
    const witness = replay && replayWitnesses.get(d.counterexample);
    if (witness) {
      if ('reason' in witness) return { reason: witness.reason };
      if (witness.structured.length !== declaration.parameters.length) return { reason: 'unsupported-input' };
      const inputs = witness.bindings;
      const check = render(post.expr, new Map(inputs).set(post.result, 'result'), 0);
      if (!check) return { reason: 'unsupported-predicate' };
      return { fn, name, path, code, args: '...inputs', check, inputs, witness };
    }
    if (fn.records || fn.params.length !== declaration.parameters.length) return { reason: 'unsupported-input' };
    const inputs = new Map<string, string>();
    for (const param of fn.params) {
      const value = literal(
        param.sort,
        d.counterexample[param.name],
        replayArrays.get(d.counterexample)?.get(param.name),
      );
      if (!value) return { reason: 'unsupported-input' };
      inputs.set(param.name, value);
    }
    const args = fn.params
      .map(({ name: key, set }) => (set ? `new Set(${inputs.get(key)})` : inputs.get(key)))
      .join(', ');
    const check = render(post.expr, new Map(inputs).set(post.result, 'result'));
    if (!check) return { reason: 'unsupported-predicate' };
    return { fn, name, path, code, args, check, inputs };
  }
  return { reason: 'unsupported-declaration' };
}

export type ReplayPlan =
  | { reason: string }
  | {
      reason?: undefined;
      name: string;
      /** The properties that lead from the namespace of the module to the function. */
      path: string[];
      /** The text of the function in a JavaScript file, which Node keeps. Another export can have the same name. */
      code?: string;
      args: string;
      /** The statements that make the objects for a method. The first of `args` is then its receiver. */
      setup?: string;
      check: string;
      guard: string;
      structured?: ReplayInput[];
      shrinkable?: boolean;
    };

/** Keep source predicates tied to the same arguments used by the child. */
export function replayPlan(
  source: ts.SourceFile,
  functions: Fn[],
  d: Diagnostic,
  original?: ts.SourceFile,
): ReplayPlan {
  const target = subject(source, functions, d, true, original);
  if (target.reason !== undefined) return { reason: target.reason };
  const { fn, name, path, code, args, check, inputs } = target;
  if (d.abstract && !fn.params.length) return { reason: 'abstract-model' };
  if (!target.witness)
    for (const p of fn.params) {
      if (p.object || p.class || p.set || isArray(p.sort) || isCollection(p.sort))
        return { reason: 'unsupported-input' };
      const { base } = sortParts(p.sort);
      if (isGeneric(base) || base === 'object' || base === 'unknown') return { reason: 'unsupported-input' };
    }
  const requires = fn.requires.map((expr) => render(expr, inputs, target.witness ? 0 : undefined));
  if (requires.includes(undefined)) return { reason: 'unsupported-precondition' };
  const arrays = target.witness && { structured: target.witness.structured, shrinkable: target.witness.shrinkable };
  return { name, path, code, args, check, guard: requires.join(' && ') || 'true', ...arrays };
}

export function regressionCase(file: string, source: ts.SourceFile, functions: Fn[], d: Diagnostic, index: number) {
  const target = subject(source, functions, d);
  if (target.reason !== undefined) return { reason: target.reason };
  const { fn, name, args, check } = target;
  const specifier = replayPath(file, d.file);
  if (!specifier) return { reason: 'unreachable-module' };
  // The postcondition says nothing about an input that throws, so a fix may add one.
  const [context, call] = mayThrow(functions).has(fn.name)
    ? [
        't',
        `let result;
  try {
    result = subject${index}(${args});
  } catch (error) {
    return t.skip(String(error));
  }`,
      ]
    : ['', `const result = subject${index}(${args});`];
  return {
    code: `import { ${JSON.stringify(name)} as subject${index} } from ${JSON.stringify(specifier)};
test(${JSON.stringify(name + '(' + args + ')')}, (${context}) => {
  ${call}
  assert.ok(${check});
});
`,
  };
}
