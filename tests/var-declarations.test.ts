import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

// A `var` is accepted where it behaves like `let`, or like a constant at the top level (#547).
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-var-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
/** The files share a folder, so each check gives them names of their own. Only the first is passed to the checker. */
async function check(text: string | Record<string, string>, options = {}) {
  const run = 'r' + ++count + '-';
  const files = typeof text === 'string' ? { 'a.js': text } : text;
  for (const [name, code] of Object.entries(files))
    writeFileSync(join(dir, run + name), code.replaceAll("'./", "'./" + run));
  const path = join(dir, run + Object.keys(files)[0]!);
  const report = await verify([path], options);
  return { path, verified: report.verified.toSorted(), diagnostics: report.diagnostics };
}

const contract = (ensures: string, params = '') =>
  `/**\n${params ? ` * ${params}\n` : ''} * @returns {int}\n * @ensures ${ensures}\n */\n`;
const scan = (declaration: string) => `
/**
 * @param {readonly int[]} array
 * @returns {boolean}
 * @ensures result === array.some((x) => x < 0)
 */
export function negative(array) {
  var index = 0,
      length = array.length;
  /**
   * @invariant 0 <= index && index <= length && length === array.length && forall(0, index, (i) => array[i] >= 0)
   * @decreases length - index
   */
  while (index < length) {
    var value = ${declaration};
    if (value < 0) return true;
    index++;
  }
  return false;
}`;

test.each([
  [
    'the example of issue 547',
    contract('result === n + 1', '@param {uint8} n'),
    'n',
    'var one = 1; return n + one;',
    1,
  ],
  ['an assignment', contract('result === n + 2', '@param {uint8} n'), 'n', 'var m = n; m++; m += 1; return m;', 1],
  [
    'a counted loop',
    contract('0 <= result && result <= xs.length', '@param {readonly int[]} xs'),
    'xs',
    'for (var i = 0, n = xs.length; i < n; i++) if (xs[i] === 3) return i; return xs.length;',
    [3],
  ],
  ['a shadowing let', contract('result === 6'), '', 'var x = 6; { let x = 7; x = 8; } return x;', undefined],
  ['a block', contract('result === n', '@param {uint8} n'), 'n', 'if (n > 3) { var x = n; return x; } return n;', 5],
  [
    'a nested function that has statements',
    contract('result === 6'),
    '',
    'var x = 6; function g() { const y = x; return y; } return g();',
    undefined,
  ],
])('%s verifies, and a wrong contract has a counterexample', async (_, tags, params, body, input) => {
  const code = `${tags}export function f(${params}) { ${body} }`;
  const right = await check(code);
  expect(right).toMatchObject({ verified: ['f'], diagnostics: [] });
  const { f } = (await import(pathToFileURL(right.path).href)) as { f: (input: unknown) => number };
  const n = input as number;
  const xs = input as number[];
  expect(f(input)).toBe(
    { 'n + 1': n + 1, 'n + 2': n + 2, 6: 6, n }[/result === (.*)/.exec(tags)?.[1] ?? ''] ?? xs.indexOf(3),
  );
  const wrong = await check(code.replace(/@ensures .*/, '@ensures result === 250'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]!.message).toMatch(/^Postcondition failed/);
  expect(wrong.diagnostics[0]!.counterexample).toBeDefined();
});

test('a var in a loop body has a new value in each iteration, also in a callback', async () => {
  expect(await check(scan('array[index]'))).toMatchObject({ verified: ['negative'], diagnostics: [] });
  expect((await check(scan('array[0]'))).verified).toEqual([]);
  const callback = (method: string) => `
/**
 * @param {readonly int[]} xs
 * @returns {boolean}
 * @ensures result
 */
export function f(xs) {
  for (var i = 0; i < xs.length; i++) {
    var x = xs[i];
    if (!xs.${method}((y) => y === x)) return false;
  }
  return true;
}`;
  expect(await check(callback('some'))).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(await check(callback('every'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test.each([
  ['before its declaration', 'x = 3; var x = 1; return x;', 'used before its declaration'],
  ['before its declaration in a callback', 'var b = xs.some((y) => y === x); var x = 1; return x;', 'used before its'],
  ['in its own initializer', 'var x = xs.some((y) => y === x) ? 1 : 2; return x;', 'x'],
  ['in an earlier iteration', 'var s = 0; for (var i = 0; i < 3; i++) { if (i > 0) s = x; var x = 1; } return s;', 'x'],
  ['after its block', 'if (xs.length > 0) { var x = 1; } return x;', 'x'],
  [
    'written after its block',
    'if (xs.length > 0) { var x = 1; } x = 2; return x;',
    'outside the block that declares it',
  ],
  ['without a block', 'if (xs.length > 0) var x = 1; return 1;', 'might not run'],
  ['after its loop', 'for (var x = 0; x < 3; x++) {} return x;', 'outside the block that declares it'],
  [
    'without a value',
    'for (var i = 0; i < 3; i++) { var x; if (i === 0) x = 1; } return 1;',
    'keeps the value of the previous round',
  ],
  [
    'without a value in a for loop inside a loop',
    'for (var i = 0; i < 3; i++) { for (var j = 0, x; j < 1; j++) x = 1; } return 1;',
    'keeps the value of the previous round',
  ],
  ['with a parameter of its name', 'var xs; return 1;', 'xs'],
  ['declared twice', 'var x = 1; var x = 2; return x;', 'The var x is declared again'],
  ['declared twice in a list', 'for (var x = 0, x = 1; x < 3; x++) {} return 1;', 'The var x is declared again'],
  ['declared again inside its loop', 'for (var x = 0; x < 3; x++) { { var x = 5; } } return 1;', 'is declared again'],
  ['declared again around a loop', 'var x = 4; for (var x = 0; x < 3; x++) {} return x;', 'is declared again'],
  ['declared again by for...of', 'for (var x = 0; x < 3; x++) {} for (var x of xs) {} return 1;', 'is declared again'],
  ['declared again without a value', 'for (var x = 0; x < 3; x++) {} { var x; } return 1;', "Variable 'x' must be"],
  ['declared again with another type', "{ var x = 1; } { var x = 'a'; } return 1;", "Variable 'x' must be"],
  ['declared again without a block', 'if (xs.length) var x = 1; { var x = 2; } return 1;', 'might not run'],
  [
    'after two loops',
    'for (var x = 0; x < 3; x++) {} for (var x = 0; x < 3; x++) {} return x;',
    'outside the block that',
  ],
  [
    'between two loops',
    'for (var x = 0; x < 3; x++) {} var y = x; for (var x = 0; x < 3; x++) {} return y;',
    'outside',
  ],
  [
    'in the initializer of the second loop',
    'for (var x = 0; x < 3; x++) {} for (var x = x; x < 5; x++) {} return x;',
    'x',
  ],
  [
    'before the second declaration',
    '{ var x = 1; } { var y = x; var x = 2; return y; }',
    'used before its declaration',
  ],
  [
    'after try, catch and finally',
    'try { var x = 1; } catch { var x = 2; } finally { var x = 3; } return x;',
    'outside',
  ],
  [
    'in two loops named like a parameter',
    'for (var xs = 0; xs < 3; xs++) {} for (var xs = 0; xs < 3; xs++) {} return 1;',
    "Variable 'xs' must be",
  ],
  [
    'in two loops named like a function',
    'for (var x = 0; x < 3; x++) {} for (var x = 0; x < 3; x++) {} function x() {} return 1;',
    "Duplicate identifier 'x'",
  ],
  [
    'in two blocks and a callback',
    '{ var x = 1; } { var x = 2; if (xs.some((y) => y === x)) return 1; } return 1;',
    'inner function',
  ],
  ['named like a parameter', 'var xs = xs; return 1;', 'The var xs is declared again'],
  ['named arguments', 'var arguments = 1; return 1;', "Invalid use of 'arguments'"],
  [
    'that a nested function reads too early',
    'var y = g(); var x = 1; function g() { return x; } return y;',
    "Unknown or unsupported variable 'x'",
  ],
  ['named like a nested function', 'var x = 1; function x() {} return 1;', "Duplicate identifier 'x'"],
  ['in a closure that is stored', 'var x = 1; let g = () => x; return g();', 'It cannot be stored in another way'],
  ['in for...of', 'for (var x of xs) {} return 1;', 'Expected for (const x of xs)'],
  [
    'in a callback',
    'return xs.some((y) => { var z = y; return z === 1; }) ? 1 : 2;',
    'Array callbacks support only const',
  ],
])('rejects a var %s', async (_, body, message) => {
  const { verified, diagnostics } = await check(
    `${contract('true', '@param {readonly int[]} xs')}export function f(xs) { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(diagnostics[0]!.message).toContain(message);
});

const int = (ensures: string, body: string) =>
  `${contract(ensures, '@param {readonly int[]} xs')}export function f(xs) {\n${body}\n}`;
const inputs = [[], [0], [1], [0, 1], [1, 0], [2, 2, 1], [2, 2, 2, 2]];
test.each<[string, string, string, string, string]>([
  [
    'the example of issue 569',
    'result < xs.length',
    'result < 1',
    'for (var i = 0; i < xs.length; i++) if (xs[i] === 0) return i;\nfor (var i = 0; i < xs.length; i++) if (xs[i] === 1) return i;\nreturn -1;',
    'js',
  ],
  [
    'loops with two variables and an invariant with a quantifier',
    'result === (xs.some((x) => x === 1) ? 1 : 0)',
    'result === 0',
    `for (var i = 0, n = 3; i < n; i++) {}
/**
 * @invariant 0 <= i && i <= n && n === xs.length && forall(0, i, (k) => xs[k] !== 1)
 * @decreases n - i
 */
for (var i = 0, n = xs.length; i < n; i++) { if (xs[i] === 1) return 1; }
return 0;`,
    'js',
  ],
  [
    'branches and a loop around them',
    'result === (xs.length > 1 ? 6 : 9)',
    'result === 6',
    `var s = 0;
/**
 * @invariant 0 <= j && j <= 3 && s === j * (xs.length > 1 ? 2 : 3)
 * @decreases 3 - j
 */
for (var j = 0; j < 3; j++) { if (xs.length > 1) { var i = 2; s += i; } else { var i = 1; i += 2; s += i; } }
return s;`,
    'js',
  ],
  [
    'try, catch and finally',
    'result === (xs.length > 1 ? 13 : 9)',
    'result === 9',
    `var s = 0;
try { { var i = 1; s += i; } if (xs.length > 1) throw new Error('e'); { var i = 2; s += i; } }
catch { var i = 6; s += i; }
finally { var i = 6; s += i; }
return s;`,
    'js',
  ],
  [
    'numeric types of their own',
    'result === 303',
    'result === 47',
    '{ var k: uint8 = 3; }\n{ var k: int = 3; k += 300; return k; }',
    'ts',
  ],
  [
    'a local array',
    'result === 1',
    'result === 2',
    '{ var a = [1]; a.push(2); }\n{ var a = [3]; return a.length; }',
    'js',
  ],
])('a name can have several var declarations: %s', async (_, ensures, wrong, body, extension) => {
  const code = (post: string) =>
    extension === 'js'
      ? int(post, body)
      : `import type { int, uint8 } from '@verifyscript/core';\n/** @ensures ${post} */\nexport function f(xs: readonly int[]): int {\n${body}\n}`;
  const right = await check({ ['a.' + extension]: code(ensures) });
  expect(right).toMatchObject({ verified: ['f'], diagnostics: [] });
  const { f } = (await import(pathToFileURL(right.path).href)) as { f: (xs: number[]) => number };
  // Both contracts are ordinary JavaScript.
  const holds = (post: string) => {
    // oxlint-disable-next-line typescript/no-implied-eval -- the contract is a constant of this test
    const satisfies = new Function('xs', 'result', 'return ' + post) as (xs: number[], result: number) => boolean;
    return inputs.every((xs) => satisfies(xs, f([...xs])));
  };
  expect([holds(ensures), holds(wrong)]).toEqual([true, false]);
  if (extension === 'js')
    expect(await check(int(ensures, body), { isolated: true })).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(await check({ ['a.' + extension]: code(wrong) })).toMatchObject({
    verified: [],
    diagnostics: [{ message: expect.stringMatching(/^Postcondition failed/) }],
  });
});

test('each of several var declarations has its own numeric type', async () => {
  const types = (first: string, second: string) => `import type { int, uint8 } from '@verifyscript/core';
/** @ensures result === 300 */
export function f(): int {
  { var k: ${first} = 3; }
  { var k: ${second} = 4; k = 300; return k; }
}`;
  expect((await check({ 'a.ts': types('uint8', 'int') })).verified).toEqual(['f']);
  expect(await check({ 'a.ts': types('int', 'uint8') })).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Type invariant failed: uint8' }],
  });
  const starts = int('result === 1', '{ var a = 0.5; a += 1; }\n{ var a = 1; a += 0.5; }\nreturn 1;');
  expect(await check(starts)).toMatchObject({ verified: ['f'], diagnostics: [] });
});

// Sums over small loops and blocks. A `var` of one of them has the name of a `var` in another.
test('generated functions with repeated var declarations agree with Node', async () => {
  let seed = 569;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const part = (sum: number): [code: string, sum: number] => {
    const [from, times, step] = [random(3), random(4), 1 + random(3)];
    const to = from + times;
    const head = `/**\n * @invariant ${from} <= i && i <= ${to} && s === ${sum} + (i - ${from}) * ${step}\n * @decreases ${to} - i\n */\n`;
    return [
      [`${head}for (var i = ${from}; i < ${to}; i++) { var n = ${step}; s += n; }`, sum + times * step],
      [`{\nvar i = ${from};\n${head}while (i < ${to}) { i++; s += ${step}; }\ns += i;\n}`, sum + times * step + to],
      [`{ var i = ${from}, n = ${step}; s += i; i += n; s += i; }`, sum + 2 * from + step],
      [`try { var i = ${from}; s += i; } finally { var i = ${step}; s += i; }`, sum + from + step],
    ][random(4)] as [string, number];
  };
  const bodies = Array.from({ length: 12 }, () => {
    let sum = 0;
    const parts = Array.from({ length: 3 }, () => {
      const [code, next] = part(sum);
      sum = next;
      return code;
    });
    return `var s = 0;\n${parts.join('\n')}\nreturn s;`;
  });
  const file = (results: number[], name: string) =>
    bodies
      .map((body, i) => `${contract('result === ' + results[i])}export function ${name}${i}() {\n${body}\n}`)
      .join('\n');
  const { path } = await check(
    file(
      bodies.map(() => -1),
      'f',
    ),
  );
  const module = (await import(pathToFileURL(path).href)) as Record<string, () => number>;
  const results = bodies.map((_, i) => module['f' + i]!());
  const { verified } = await check(
    file(results, 'right') +
      '\n' +
      file(
        results.map((n) => n + 1),
        'wrong',
      ),
  );
  expect(verified).toEqual(bodies.map((_, i) => 'right' + i).toSorted());
});

test('a contract cannot mean a var of the body', async () => {
  const code = `const MAX = 5;\n${contract('result === MAX')}export function f() { var MAX = 6; return MAX; }`;
  expect(await check(code)).toMatchObject({
    verified: [],
    diagnostics: [{ message: expect.stringContaining('The var MAX is used outside') }],
  });
});

const five = contract('result === 5') + 'export function f() { return MAX; }\n';
test.each([
  ['before the function', 'var MAX = 5;\n' + five],
  ['after the function', five + 'var MAX = 5;'],
  ['exported', 'export var MAX = 5;\n' + five],
  ['with other declarators', 'var A = 2, B = A + 1, MAX = A + B;\n' + five],
  ['typed', '/** @type {number} */\nvar MAX = 5;\n' + five],
  ['with other uses', 'var MAX = 5;\n' + five + 'export function g() { let MAX = 1; MAX = 2; return -MAX; }'],
])('a top-level var %s is a constant', async (_, code) => {
  const right = await check(code);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('f');
  expect(((await import(pathToFileURL(right.path).href)) as { f(): number }).f()).toBe(5);
  const wrong = await check(code.replace('result === 5', 'result === 6'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test.each([
  'MAX = 6',
  'MAX++',
  '--MAX',
  'MAX += 1',
  'MAX ??= 6',
  '(MAX) = 6',
  '[MAX] = [6]',
  '[[MAX]] = [[6]]',
  '({ MAX } = { MAX: 6 })',
  '({ MAX = 6 } = {})',
  '({ a: [MAX = 1] } = { a: [6] })',
  'for (MAX of [6]) {}',
  'for ([MAX] of [[6]]) {}',
])('a top-level var that an unchecked function writes with %s is no constant', async (write) => {
  for (const declaration of ['var MAX = 5;\n', 'export var MAX = 5;\n']) {
    const { verified, diagnostics } = await check(`${declaration}${five}export function g() { ${write}; }`);
    expect(verified).toEqual([]);
    expect(diagnostics[0]!.message).toBe('The top-level var MAX is assigned again, so it is no constant');
  }
});

test.each<[string, string | Record<string, string>, string]>([
  ['that eval can write', `var MAX = 5;\n${five}export function g() { eval('MAX = 6'); }`, 'eval could assign'],
  ['declared twice', 'var MAX = 5;\nvar MAX = 5;\n' + five, 'The var MAX is declared again'],
  ['declared again in a block', `var MAX = 5;\n${five}if (true) { var MAX = 6; }`, 'The var MAX is declared again'],
  ['declared again by a loop', `var MAX = 5;\n${five}for (var MAX of [6]) {}`, 'The var MAX is declared again'],
  ['in a pattern', 'var { MAX } = { MAX: 5 };\n' + five, 'MAX is a module constant whose value is unknown here'],
  ['of a script', ('var MAX = 5;\n' + five).replace('export ', ''), 'can run as a script'],
  [
    'behind a default export that runs',
    'export default f();\nvar MAX = 5;\n' + five,
    'Code before the top-level var MAX',
  ],
  [
    'behind a class that runs a function',
    'export class A { static y = Object.values({ f }).map((g) => g()); }\nvar MAX = 5;\n' + five,
    'Code before the top-level var MAX',
  ],
  [
    'of a module that needs itself',
    {
      'a.js': "import { g } from './b.js';\nvar MAX = 5;\n" + five,
      'b.js': "export { f as g } from './c.js';",
      'c.js': "export * from './a.js';",
    },
    'or a module that imports it back',
  ],
  [
    'of another file that writes it',
    {
      'a.js': "import { MAX } from './b.js';\n" + five,
      'b.js': 'export var MAX = 5;\nexport function set() { MAX = 6; }',
    },
    'The top-level var MAX is assigned again',
  ],
  [
    'with a cast in the write',
    {
      'a.ts':
        'var MAX = 5;\n/** @ensures result === 5 */\nexport function f(): number { return MAX; }\nexport function g(): void { (MAX as number) = 6; }',
    },
    'is assigned again',
  ],
  [
    'of a native module',
    { 'a.vts': 'var MAX = 5;\nexport function f(a: int): int\n  ensures(result === a);\n{ return a; }' },
    'Only top-level const',
  ],
])('rejects a top-level var %s', async (_, files, message) => {
  const { verified, diagnostics } = await check(files);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
});

test('an import cycle reads a top-level var before it has a value', async () => {
  const { path } = await check({
    'a.js': "import { early } from './b.js';\nconsole.log(early);\nvar MAX = 5;\nexport function f() { return MAX; }",
    'b.js': "import { f } from './a.js';\nexport const early = f();",
  });
  expect(execFileSync(process.execPath, [path], { encoding: 'utf8' })).toBe('undefined\n');
});

// Node runs this package while it loads a.mjs, which the declaration file does not show.
test('a package can import the file that imports it', async () => {
  const dep = join(dir, 'node_modules/dep');
  mkdirSync(dep, { recursive: true });
  writeFileSync(
    join(dep, 'package.json'),
    '{ "name": "dep", "type": "module", "main": "index.js", "types": "index.d.ts" }',
  );
  writeFileSync(join(dep, 'index.d.ts'), 'export declare const early: number;');
  const main = `import { early } from 'dep';\nexport const seen = early;\nvar MAX = 5;\n${five}`;
  const direct = await check({ 'a.mjs': main });
  writeFileSync(
    join(dep, 'index.js'),
    `import { f } from '${pathToFileURL(direct.path).href}';\nexport const early = f();`,
  );
  const run = `import { seen } from '${pathToFileURL(direct.path).href}'; console.log(seen);`;
  expect(execFileSync(process.execPath, ['--input-type=module', '-e', run], { encoding: 'utf8' })).toBe('undefined\n');
  const indirect = await check({
    'a.js': "import { g } from './b.js';\nvar MAX = 5;\n" + five,
    'b.js': "import { early } from 'dep';\nexport const g = early;",
  });
  for (const { verified, diagnostics } of [direct, indirect]) {
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('This file imports a package'));
  }
});

test.each<[string, string, Record<string, string>]>([
  ['nothing', '', {}],
  ['a relative file', "import { g } from './b.js';\n", { 'b.js': 'export const g = 1;' }],
  ['a node: module', "import { sep } from 'node:path';\n", {}],
  ['nothing, below a comment with the word require,', '// Callers require (at least) one item.\n', {}],
])('a module that imports %s can have a top-level var', async (_, imports, others) => {
  const files = { 'a.js': `${imports}var MAX = 5;\n${five}`, ...others };
  expect(await check(files, { compilerOptions: { types: ['node'] } })).toMatchObject({
    verified: ['f'],
    diagnostics: [],
  });
});

test('require under another name can load the file again', async () => {
  const files = {
    'a.js': `import { g } from './b.js';\nvar MAX = 5;\n${five}`,
    'b.js': 'const load = require;\nexport const g = 1;',
  };
  const { verified, diagnostics } = await check(files, { compilerOptions: { types: ['node'] } });
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('This file imports a package'));
});

test('a write with a Unicode escape in either name is a write', async () => {
  for (const [name, written] of [
    ['\\u0061bc', 'abc'],
    ['abc', '\\u0061bc'],
  ]) {
    const file = (body: string) => `export var ${name} = 5;
${contract('result === 5')}export function f() { return abc; }
export class A {
  /** @ensures this.x === 5 */
  set() { this.x = abc; return this; }
}
export function bump() { ${body} }`;
    expect(await check(file(`return ${written};`))).toMatchObject({
      verified: ['A.set', 'bump', 'f'],
      diagnostics: [],
    });
    expect((await check(file(`${written} = 2;`))).verified).toEqual([]);
    const method = (body: string) => file(body).replace(/\/\*\*\n[^]*(?=export class)/, '');
    expect((await check(method(`return ${written};`), { isolated: true })).verified).toContain('A.set');
    expect((await check(method(`${written} = 2;`), { isolated: true })).verified).not.toContain('A.set');
    const local = (last: string) => `${contract('true', '@param {boolean} c')}export function f(c) {
  if (c) { var ${name} = 5; return ${written}; }
  return ${last};
}`;
    expect(await check(local('1'))).toMatchObject({ verified: ['f'], diagnostics: [] });
    expect((await check(local(written))).verified).toEqual([]);
  }
});

const typed = '/** @ensures result === 5 */\nfunction f(): number { return MAX; }\n';
test.each([
  ["import type { T } from './b.js';", false],
  ["import { type T } from './b.js';", false],
  ["import { T } from './b.js';", false],
  ["export type { T } from './b.js';", false],
  ['export interface T { x: number }', false],
  ['export type T = number;', false],
  ['export declare const T: number;', false],
  ['interface T { x: number }\nexport { T };', false],
  ['export {};', false],
  ['export const T = 1;', true],
  ['export { f };', true],
  ['export default f;', true],
])('a TypeScript file with %s stays a module: %s', async (line, stays) => {
  const files = { 'a.ts': `${line}\nvar MAX = 5;\n${typed}`, 'b.ts': 'export interface T { x: number }' };
  const { verified, diagnostics } = await check(files);
  if (stays) expect({ verified, diagnostics }).toEqual({ verified: ['f'], diagnostics: [] });
  else {
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('can run as a script'));
  }
});

test('an imported var is a constant of a module without a cycle', async () => {
  const files = { 'a.js': "import { MAX } from './b.js';\n" + five, 'b.js': 'export var MAX = 5;' };
  expect(await check(files)).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await check({ ...files, 'b.js': 'export var MAX = 6;' })).verified).toEqual([]);
});

test('isolated functions accept a local var or a stable module var', async () => {
  const local = contract('result === 6') + 'export function f() { var x = 6; return x; }';
  expect(await check(local, { isolated: true })).toMatchObject({ verified: ['f'], diagnostics: [] });
  const top = await check('var MAX = 5;\n' + five, { isolated: true });
  expect(top).toMatchObject({ verified: ['f'], diagnostics: [] });
  const inner = five.replace('export ', '');
  const report = (code: string) => check(code, { isolated: true });
  // A file without exports, such as a CommonJS module. No other script is assumed to change its variables.
  for (const code of [
    'var MAX = 5;\n' + inner,
    'var HALF = 2.5;\nvar other = [1];\nvar MAX = HALF * 2;\n' + inner,
    "import { sep } from 'node:path';\nvar MAX = 5;\n" + five,
    'var MAX = 5;\n' + inner + 'export { f };\nconst o = {};\no.MAX = 7;',
    'var MAX = 5;\n' + inner + 'function g(MAX) { MAX = 7; }',
  ]) {
    expect(await report(code)).toMatchObject({ verified: ['f'], diagnostics: [] });
    const wrong = await report(code.replace('result === 5', 'result === 6'));
    expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  }
  for (const [code, message] of [
    ['var MAX = 5;\n' + inner + 'MAX = 7;', 'assigned again'],
    ['var MAX = 5;\n' + inner + 'function g() { MAX++; }', 'assigned again'],
    ['var MAX = 5;\n' + inner + 'function g(o) { ({ MAX } = o); }', 'assigned again'],
    ['var MAX = 5;\n' + inner + 'window.MAX = 7;', 'assigns to a property MAX'],
    ['var MAX = 5;\n' + inner + 'var MAX = 7;', 'declared again'],
    ['var MAX = 5;\n' + inner + '{ var MAX = 7; }', 'declared again'],
    ['f(); var MAX = 5;\n' + inner, 'Code before'],
    ['const early = MAX; var MAX = 5;\n' + inner, 'Code before'],
    ["import { g } from './b.js';\nvar MAX = 5;\n" + five, 'may import it back'],
    ['var MAX = 5;\n' + inner + "function g() { eval('MAX = 7'); }", 'eval'],
  ] as const) {
    const result = await report(code);
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
  }
});

const isolatedMax = (more: string) =>
  check(`var MAX = 5;\n${more}\n${five.replace('export ', '')}`, { isolated: true });
// In a script or a CommonJS module, a function in a block outside a function replaces the var (ECMAScript, Annex B).
// The var of a script is also a property of the global object.
test.each([
  ['{ function MAX() {} }', 'declared again'],
  ['if (true) { function MAX() {} }', 'declared again'],
  ['switch (1) { case 1: function MAX() {} }', 'declared again'],
  ['try { function MAX() {} } catch {}', 'declared again'],
  ['this.MAX = 6;', 'assigns to a property MAX'],
  ['function g() { this.MAX = 6; }\ng();', 'assigns to a property MAX'],
  ['(function () { this.MAX = 6; })();', 'assigns to a property MAX'],
  ['(() => { this.MAX = 6; })();', 'assigns to a property MAX'],
  ['(function (root) { root.MAX = 6; })(this);', 'assigns to a property MAX'],
  ['const g = globalThis; g.MAX = 6;', 'assigns to a property MAX'],
  ['globalThis.MAX++;', 'assigns to a property MAX'],
  ['({ a: globalThis.MAX } = { a: 6 });', 'assigns to a property MAX'],
  ['for (globalThis.MAX of [6]) ;', 'assigns to a property MAX'],
  ['Object.assign(this, { MAX: 6 });', 'assigns to a property MAX'],
  ["Object.defineProperty(globalThis, 'MAX', { value: 6 });", 'assigns to a property MAX'],
  ['function g(k) { self[k] = 6; }', 'names are unknown'],
  ['function g(k) { this[k] = 6; }', 'names are unknown'],
  ['const root = this;\nfunction g(k) { root[k] = 6; }', 'names are unknown'],
  ["var root = typeof self === 'object' ? self : this;\nfunction g(k) { root[k] = 6; }", 'names are unknown'],
  ['(function (root, k) { root[k] = 6; })(this, "MAX");', 'names are unknown'],
  ['const more = { MAX: 6 };\nObject.assign(this, more);', 'names are unknown'],
  ['function g(k) { Object.defineProperty(this, k, { value: 6 }); }', 'names are unknown'],
])('an isolated file that can run as a script rejects a var that %s may change', async (code, message) => {
  const { verified, diagnostics } = await isolatedMax(code);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
});

test.each([
  ['other writes', 'const o = {};\nfunction g(k, xs) { o[k] = 6; xs[k] = 7; o.other = 8; function MAX() {} }'],
  ['the members of a class', 'class A { set(k, v) { this[k] = v; Object.assign(this, v); } }'],
  ['a block function of a module', '{ function MAX() {} }\nexport {};'],
  ['a property of a module', 'globalThis.MAX = 6;\nfunction g(k) { this[k] = 7; }\nexport {};'],
  // The var has its value before this code runs.
  ['require in a module', "export function load() { return require('x'); }"],
  ['JSX in a module', 'export function view() { return <a>{MAX}</a>; }'],
])('an isolated var keeps its value beside %s', async (_, code) => {
  expect(await isolatedMax(code)).toMatchObject({ verified: ['f'], diagnostics: [] });
});

test('methods follow the same rules', async () => {
  const method = (body: string, more = '') => `var MAX = 5;
export class A {
  /**
   * @param {boolean} c
   * @ensures this.x === 5
   */
  set(c) { ${body} return this; }
  ${more}
}`;
  const ok = 'var v = MAX; for (var i = 0; i < 3; i++) { this.x = v; } this.x = v;';
  expect(await check(method(ok))).toMatchObject({ verified: ['A.set'], diagnostics: [] });
  expect(await check(method(ok + ' v = 6; this.x = v;'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
  // The checker of a class does not follow imports, so it cannot rule out a cycle.
  const importing = { 'a.js': "import { g } from './b.js';\n" + method(ok), 'b.js': 'export const g = 1;' };
  expect((await check(importing)).diagnostics[0]!.message).toBe("Unknown or unsupported variable 'MAX'");
  expect((await check("import { sep } from 'node:path';\n" + method(ok))).verified).toEqual(['A.set']);
  const reassigned = await check(method(ok, 'other() { MAX = 6; }'));
  expect(reassigned.verified).toEqual([]);
  // `i` is undefined if the loop did not run.
  for (const isolated of [false, true]) {
    const after = await check(method('if (c) { for (var i = 0; i < 5; i++) {} } this.x = i;'), { isolated });
    expect(after.verified).toEqual([]);
    expect(after.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('outside the block'));
  }
});

// The loops of a method are unrolled if the number of iterations is known.
test('a method can have several var declarations of a name', async () => {
  const method = (ensures: string, body: string) => `export class A {
  constructor() {
    /** @type {number} */
    this.x = 0;
    /** @type {number} */
    this.y = 0;
  }
  /** @ensures ${ensures} */
  set() { ${body} return this; }
}`;
  for (const [body, x, y] of [
    ['for (var i = 0; i < 3; i++) this.x = i; for (var i = 0; i < 4; i++) this.y = i;', 2, 3],
    ['for (var i = 0; i < 3; i++) this.x = i; { var i = 5; this.y = i; }', 2, 5],
    [
      '{ var n = 3; for (var i = 0; i < n; i++) this.x = i; } { var n = 4; for (var i = 0; i < n; i++) this.y = i; }',
      2,
      3,
    ],
  ] as const) {
    const right = await check(method(`this.x === ${x} && this.y === ${y}`, body));
    expect(right).toMatchObject({ verified: ['A.set'], diagnostics: [] });
    const { A } = (await import(pathToFileURL(right.path).href)) as { A: new () => { set(): object } };
    expect(new A().set()).toEqual({ x, y });
    for (const wrong of [x, y + 1])
      expect(await check(method(`this.y === ${wrong}`, body))).toMatchObject({
        verified: [],
        diagnostics: [{ message: 'Postcondition failed' }],
      });
  }
  const after = await check(
    method('true', 'for (var i = 0; i < 3; i++) {} for (var i = 0; i < 4; i++) {} this.x = i;'),
  );
  expect(after.verified).toEqual([]);
  expect(after.diagnostics[0]!.message).toContain('outside the block');
});

test('a method cannot store the object of another var with the name', async () => {
  const code = (stored: string) => `export class Rate {
  constructor() {
    /** @type {number} */
    this.v = 1;
  }
  /** @ensures result === 1 */
  get() { return 1; }
}
export class Other {
  constructor() {
    /** @type {number} */
    this.v = 1;
  }
  get() { return 3; }
}
export class H {
  constructor() {
    /** @type {Rate} */
    this.rate = new Rate();
    /** @type {Other} */
    this.other = new Other();
  }
  /** @ensures true */
  set() { { var r = this.rate; } { var r = this.${stored}; this.rate = r; } return this; }
}`;
  expect((await check(code('rate'))).verified).toContain('H.set');
  const { verified, diagnostics } = await check(code('other'));
  expect(verified).not.toContain('H.set');
  expect(diagnostics.map((d) => d.message)).toContain(
    'Field rate is declared as Rate but holds r, which has another type. Declare one type',
  );
});

test.each(['var range = n + 0;', 'if (n > 0) { var range = n; }'])(
  'a hoisted local hides the function name with %s',
  async (body) => {
    const code = `/**
   * @param {number} n
   * @returns {number}
   * @ensures same: Object.is(result, n)
   */
  export function range(n) {
    ${body}
    return n;
  }`;
    const positive = await check(code);
    expect(positive.diagnostics).toEqual([]);
    expect(positive.verified).toEqual(['range']);
    const negative = await check(code.replace('Object.is', '!Object.is'));
    expect(negative.verified).toEqual([]);
    expect(negative.diagnostics).toMatchObject([
      { line: 4, clause: 'same', message: 'Postcondition failed', counterexample: { n: expect.any(String) } },
    ]);
  },
);

test('a var named for its function cannot escape its block', async () => {
  const code = `/**
   * @param {number} n
   * @returns {number}
   * @ensures true
   */
  export function range(n) {
    if (n > 0) { var range = n; }
    return range;
  }`;
  const report = await check(code);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain("TS2454 Variable 'range' is used before being assigned");
});

const prototypeProbe = `var objectProto = Object.prototype;
/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures target: implies(result, value !== null)
 */
export function isPrototype(value) { return value === objectProto; }`;
const symbolProbe = `var hasSymbol = typeof Symbol === 'function' ? Symbol.toStringTag : undefined;
/**
 * @returns {boolean}
 * @ensures target: result === true || result === false
 */
export function hasTag() { return hasSymbol !== undefined; }`;

test.each([
  [prototypeProbe, 'isPrototype', 'implies(value === null, result)'],
  [symbolProbe, 'hasTag', 'result === false'],
])('a module var can store a built-in member for a test: %s', async (code, name, wrong) => {
  const report = await check(code);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual([name]);
  const failed = await check(code.replace(/target: .*/, 'target: ' + wrong));
  expect(failed.diagnostics).toMatchObject([
    {
      clause: 'target',
      message: 'Postcondition failed',
      counterexample: name === 'isPrototype' ? { value: 'null' } : { $result: 'true' },
    },
  ]);
});

test.each([
  'const Object = { prototype: null };\n' + prototypeProbe,
  prototypeProbe + '\nobjectProto = null;',
  'globalThis.Object = {prototype:null};\n' + prototypeProbe,
  'const Symbol = {toStringTag: true};\n' + symbolProbe,
])('a replaced binding cannot stand for a built-in member: %s', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
