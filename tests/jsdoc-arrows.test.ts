import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-jsdoc-arrows-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let id = 0;
function check(source: string, options: Options = {}, extension = 'js') {
  const file = join(dir, `example${++id}.${extension}`);
  writeFileSync(file, source);
  return verify([file], options);
}
// The text a diagnostic points at, up to the end of its line.
const at = (source: string, d: { line: number; column: number }) => source.split('\n')[d.line - 1]!.slice(d.column - 1);

const good = `
const RATE = 0.2;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @ensures positive: result >= 0n
 */
const abs = (a) => {
  if (a < 0n) return -a;
  return a;
};
/**
 * @param {bigint} a
 * @ensures result > 0n
 */
export const next = (a) => abs(a) + 1n;
/**
 * @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a * 0.2)
 */
export const tax = (a) => a * RATE;
/**
 * @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a * 0.2)
 */
export const taxBlock = (a) => { return a * RATE; };
/**
 * @param {bigint} a
 * @returns {boolean}
 * @ensures result === !(a <= 0n)
 */
export const positive = (a) => a > 0n;
`;

const wrong = `
/** @param {bigint} a
 * @returns {bigint}
 * @requires a > 0n
 * @ensures result <= a
 */
const half = (a) => a / 2n;
/**
 * @param {int} a
 * @returns {int}
 * @requires a >= 0 && a < 100
 * @ensures bigger: result > a
 */
export const f = (a) => a - 1;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @requires a !== 1n
 * @ensures true
 */
export const g = (a) =>
  // The divisor can be zero.
  1n +
    10n / a;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @ensures true
 */
export const h = (a) => half(a); /* trailing */ export const missing = 1;
/** @param {bigint} a
 * @returns {bigint}
 * @ensures result === a
 */
export const k = (a) => { return a + 1n; };
`;

describe.each([{}, { isolated: true }])('with options %j', (options) => {
  test('verifies contracts on const arrows with either body form', async () => {
    const report = await check(good, options);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['abs', 'next', 'tax', 'taxBlock', 'positive']);
  });

  test('reports counterexamples at the original positions', async () => {
    const report = await check(wrong, options);
    expect(report.verified).toEqual(['half']);
    expect(report.diagnostics.map((d) => [d.message, at(wrong, d)])).toEqual([
      ['Postcondition failed', 'result > a'],
      ['Division by zero', '10n / a;'],
      ['Precondition failed calling half', 'half(a); /* trailing */ export const missing = 1;'],
      ['Postcondition failed', 'result === a'],
    ]);
    expect(report.diagnostics[0]).toMatchObject({ clause: 'bigger', counterexample: { a: '0', $result: '-1' } });
    expect(report.diagnostics[1]).toMatchObject({ counterexample: { a: '0' } });
  });

  const tags = '/** @param {bigint} a\n * @returns {bigint}\n * @ensures result === a\n */\n';
  test.each([
    ['a var', tags + 'export var f = (a) => a;', 'Expected a contract'],
    ['several bindings', tags + 'export const f = (a) => a, one = 1;', 'Expected a contract'],
    ['a generator', tags + 'export const f = function* (a) { return a; };', 'Expected a contract'],
    ['a comment inside the declaration', 'export const f = ' + tags + '(a) => a;', 'Expected a contract'],
    ['this', tags + 'export const f = (a) => this;', 'TS2322'],
    [
      'a binding with a rest parameter',
      '/** @type {(...a: bigint[]) => bigint}\n * @ensures result === a\n */\nexport const f = (a) => a;',
      'Write the types on the function instead, with @param and @returns',
    ],
    [
      'a satisfies tag',
      '/** @satisfies {(a: number) => int}\n * @ensures result === a\n */\nexport const f = (a) => a;',
      'arrow',
    ],
  ])('rejects %s', async (_, source, message) => {
    const report = await check(source, options);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  });
});

// `use` calls `f`, so it has to follow the same rule.
const identity = '/** @param {bigint} a\n * @returns {bigint}\n * @ensures result === a */\n';
const bound = `${identity}export let f = (a) => a;\n${identity}export function use(a) { return f(a); }\n`;

describe.each<Options>([{ contractsOnly: true }, { isolated: true }])('a let arrow with options %j', (options) => {
  test('is checked if nothing assigns to it', async () => {
    const isBoolean = (right: string) =>
      `/**\n * @param {unknown} x\n * @returns {boolean}\n * @ensures result === (${right})\n */\nexport let isBoolean = x => typeof x === 'boolean';\n`;
    expect(await check(isBoolean('x === true || x === false'), options)).toMatchObject({
      verified: ['isBoolean'],
      diagnostics: [],
    });
    const source = isBoolean('x === true');
    const wrong = await check(source, options);
    expect(wrong.verified).toEqual([]);
    expect(wrong.diagnostics.map((d) => [d.message, at(source, d)])).toEqual([
      ['Postcondition failed', 'result === (x === true)'],
    ]);
    expect(wrong.diagnostics[0]!.counterexample).toMatchObject({ x: 'false' });
    for (const exported of ['export { f as g };', 'export default f;']) {
      const listed = await check(bound.replace('export let', 'let') + exported, options);
      expect(listed, exported).toMatchObject({ verified: ['f', 'use'], diagnostics: [] });
    }
  });

  test('ignores assignments to other variables of the same name', async () => {
    const others = `
      export function parameter(f) { f = 1; return f; }
      export function local() { let f = 1; { let f = 2; f++; } f += 1; return f; }
      export function hoisted() { f = 1; { var f; } return f; }
      export function loop(xs) { for (let f of xs) f = 2; for (const { f } of xs) xs.push(f); }
      export function member(o) { o.f = 1; ({ f: o.g } = o); return { f: 1 }; }
    `;
    expect(await check(bound + others, options)).toMatchObject({ verified: ['f', 'use'], diagnostics: [] });
  });

  test.each([
    'f = g;',
    '(f) = g;',
    'f ||= g;',
    'f += g;',
    'f++;',
    '--f;',
    '[f] = g;',
    '[f = g] = [];',
    '[...f] = g;',
    '({ f } = g);',
    '({ a: [f] } = g);',
    '({ ...f } = g);',
    'for (f of g);',
    'for (f in g);',
    'return () => { f = g; };',
    'return class { static { f = g; } };',
  ])('is rejected with its callers if another function runs %s', async (code) => {
    const source = `${bound}export function replace(g) { ${code} }\n`;
    const report = await check(source, options);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => at(source, d))).toEqual(['f = (a) => a;', 'f(a); }']);
    expect(report.diagnostics[0]!.message).toMatch(
      /^The top-level let f is assigned again at example\d+\.js:9, .* declare it with const$/,
    );
  });

  test.each([
    ['the file assigns to it', bound + 'f = (a) => a + 1n;', 'is assigned again at'],
    [
      'a trusted function assigns to it',
      `${bound}/** @trusted\n * @returns {bigint}\n * @ensures result === 1n */\nexport function g() { f = (a) => a + 1n; return 1n; }`,
      'is assigned again at',
    ],
    ['eval can assign to it', bound + "export function run() { eval('f = 1'); }", 'eval '],
    ['another script can assign to it', bound.replaceAll('export ', ''), 'can run as a script'],
  ])('is rejected if %s', async (_, source, message) => {
    const report = await check(source, options);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toContain(message);
  });
});

test('a let arrow of another TypeScript module', async () => {
  const lib = join(dir, 'lib.ts');
  writeFileSync(
    lib,
    `/** @ensures result === a */
export let same: (a: bigint) => bigint = (a) => a;
export let hook = (a: bigint): bigint => a, count = 1;
/** @ensures result === a */
export let changed = (a: bigint): bigint => a;
export const set = (g: typeof hook): void => { hook = g; (changed as unknown) = g; };
`,
  );
  const use = join(dir, 'use.ts');
  const source = `import { changed, hook, same } from './lib.js';
import * as all from './lib.js';
/** @ensures result === a */
export const good = (a: bigint): bigint => all.same(same(a));
/** @ensures result === a */
export const bad = (a: bigint): bigint => all.changed(a);
/** @ensures result */
export const type = (): boolean => typeof changed === 'function';
/** @ensures result === a */
export const hooked = (a: bigint): bigint => hook(a);
`;
  writeFileSync(use, source);
  const report = await verify([use, lib], { contractsOnly: true });
  expect(report.verified.toSorted()).toEqual(['good', 'same']);
  const message = (name: string) => expect.stringContaining(`The top-level let ${name} is assigned again at lib.ts:6`);
  expect(report.diagnostics.map((d) => [d.file === use ? at(source, d) : 'lib', d.message])).toEqual([
    ['all.changed(a);', message('changed')],
    ["changed === 'function';", message('changed')],
    ['hook(a);', message('hook')],
    ['lib', message('changed')],
  ]);
});

test('an uncontracted let arrow that changes is not checked', async () => {
  const source = `export let hook = (a: bigint): bigint => a;
export function reset(): void { hook = (a) => a + 1n; }
/** @ensures result === 1n */
export const one = (): bigint => 1n;
`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).toEqual(['one']);
  expect(report.diagnostics.map((d) => at(source, d))).toEqual(['hook = (a) => a + 1n; }']);
});

test('a .vts file needs a const', async () => {
  const report = await check('export let f = (a: bigint): bigint => a;\n', {}, 'vts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test('rejects assignments to a checked arrow', async () => {
  const report = await check(good + 'export function change() { abs = next; }');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain('TS2588');
});

test('an isolated arrow can have a range', async () => {
  const range = await check(
    '/** @param {number} n\n * @returns {number}\n * @requires uintRange(n, 5)\n * @ensures result >= n\n */\nexport const f = (n) => n;',
    { isolated: true },
  );
  expect(range).toEqual({ verified: ['f'], diagnostics: [] });
});

test('TypeScript arrows accept JSDoc clauses and concise record results', async () => {
  const source = `
/**
 * @requires a <= b
 * @ensures result.low === a && result.high >= result.low
 */
export const range = (a: bigint, b: bigint): { readonly low: bigint; readonly high: bigint } => ({ low: a, high: b });
/** @ensures result.low === b */
export const swapped = (a: bigint, b: bigint): { readonly low: bigint; readonly high: bigint } => ({ low: a, high: b });
`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).toEqual(['range']);
  expect(report.diagnostics.map((d) => [d.message, at(source, d)])).toEqual([
    ['Postcondition failed', 'result.low === b */'],
  ]);
});

describe('a function that is the fallback for a built-in', () => {
  const contract = (ensures: string) => `/** @param {number} x\n * @returns {number}\n * @ensures ${ensures} */\n`;
  const positive = contract('implies(x > 0, result === 1)');
  const body = 'function (x) {\n  if (x > 0) return 1;\n  return x < 0 ? -1 : 0;\n};\n';

  test.each([{}, { isolated: true }])('has a contract that holds for both (%o)', async (options) => {
    const use = positive + 'export const use = (x) => sign(x);\n';
    for (const head of ['Math.sign || ', 'Math.sign ?? ', 'Math.sign||', 'Math.sign ||\n  ']) {
      const report = await check(`${positive}export const sign = ${head}${body}${use}`, options);
      expect(report.diagnostics).toEqual([]);
      expect(report.verified).toEqual(['sign', 'use']);
    }
  });

  test.each([
    ['only the built-in', 'implies(x > 0, result === 1)', 'function (x) { return 2; }'],
    ['only the function', 'result === 1', 'function (x) { return 1; }'],
  ])('fails if the contract holds for %s', async (_, ensures, fn) => {
    const source = `${contract(ensures)}export const sign = Math.sign || ${fn};\n`;
    for (const options of [{}, { isolated: true }]) {
      const report = await check(source, options);
      expect(report.verified).toEqual([]);
      expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
      expect(at(source, report.diagnostics[0]!)).toContain(ensures);
    }
  });

  test.each([
    ['Math.sign && function (x) { return 1; }', /Expected a contract tag/],
    ['Math.sign || function (Math) { return 1; }', /Expected a contract tag/],
    ['Math.sign || function own(x) { return own(x); }', /Expected a contract tag/],
    ['Math.other || function (x) { return 1; }', /TS2339/],
    ['Math.sign || function (x) { return 1; };\nMath.sign = () => 5', /Math may be replaced|Shadowed intrinsics/],
  ])('is refused: %s', async (code, message) => {
    const report = await check(`${contract('true')}export const f = ${code};\n`);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join()).toMatch(message);
  });
});

test.each([{}, { isolated: true }])('an anonymous default declaration with %j', async (options) => {
  const code = `/**
   * @param {number} a
   * @param {number} b
   * @returns {number}
   * @requires a >= 0 && b >= 0
   * @ensures kept: result >= 0
   */
  export default function (a, b) {
    return Math.max(a, b);
  }`;
  expect(await check(code, options)).toEqual({ verified: ['vsDefault'], diagnostics: [] });
  const bad = await check(code.replace('result >=', 'result <'), options);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics).toMatchObject([
    {
      line: 6,
      clause: 'kept',
      message: 'Postcondition failed',
      counterexample: { a: expect.any(String), b: expect.any(String) },
    },
  ]);
});

describe('checked exports (#2144)', () => {
  const contract = '@param {number} x\n * @returns {number}\n * @requires x > 0\n * @ensures result === x\n */\n';
  const build = (source: string) => {
    const file = join(dir, `example${++id}.js`);
    writeFileSync(file, source);
    return compile([file], { checkedExports: true });
  };

  test.each([
    ['a function expression', 'export const sign = function (x) { return x; };', 'sign'],
    ['one with a name of its own', 'export const sign = function own(x) { return x; };', 'sign'],
    ['one in a var', 'export var sign = function (x) { return x; };', 'sign'],
    ['one with another exported name', 'const sign = function (x) { return x; };\nexport { sign as other };', 'other'],
    ['one that is the default export', 'const sign = function (x) { return x; };\nexport default sign;', 'default'],
    ['an anonymous declaration', 'export default function (x) { return x; }', 'default'],
    ['an arrow that is the default export', 'export default (x) => x;', 'default'],
  ])('check the calls of %s', async (_, code, name) => {
    const { diagnostics, outputs } = await build(`/** ${contract}${code}`);
    expect(diagnostics).toEqual([]);
    const module = await import(
      /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
    );
    expect(module[name](2)).toBe(2);
    expect(() => module[name](-1)).toThrow('precondition failed');
    expect(() => module[name]('2')).toThrow('invalid argument x');
  });

  test.each([
    ['sign', 'api.sign'],
    ["'row.sign'", 'api["row.sign"]'],
  ])('report a method %s of an exported object, which gets no check', async (key, name) => {
    const source = `const api = {\n/** ${contract}${key}(x) { return x; } };\n`;
    const report = await build(source + 'export { api };');
    expect(report.diagnostics.map((d) => d.message)).toEqual([
      `Checked exports cannot check calls of ${name}. Declare it as a function and export that`,
    ]);
    expect(report.outputs).toEqual([]);
  });
});

test.each(['Number', 'String', 'Boolean'])('isolated JSDoc %s denotes the primitive the checker sees', async (type) => {
  const source = `/**
    * @param {${type}} a
    * @return {${type}}
    * @ensures target: Object.is(result, a)
    */
    export const identity = (a) => a;`;
  const options = { isolated: true };
  expect(await check(source, options)).toEqual({ verified: ['identity'], diagnostics: [] });
  const wrong = await check(source.replace('Object.is(', '!Object.is('), options);
  expect(wrong.diagnostics).toMatchObject([{ line: 4, clause: 'target', message: 'Postcondition failed' }]);
  const boxed = await check(
    `/** @ensures typeof a === '${type.toLowerCase()}' */
    export function wrong(a: ${type}): ${type} { return a; }`,
    {},
    'ts',
  );
  expect(boxed.verified).toEqual([]);
  expect(boxed.diagnostics[0]?.message).toContain('built-in object');
});

test('JSDoc Number supports numeric comparisons on an isolated arrow', async () => {
  const code = `/** @param {Number} a
   * @return {Number}
   * @ensures implies(a >= 0, result === a) */
  export const positive = (a) => (a < 0 ? 0 : a);`;
  expect(await check(code, { isolated: true })).toEqual({ verified: ['positive'], diagnostics: [] });
});

test.each([
  ['cast', ': Handler = ((path: string) => path) as Handler'],
  ['expression', ' = function (path: string): string { return path; }'],
])('checks a TypeScript constant with a function %s', async (_, value) => {
  const source = `type Handler = (path: string) => string;
  /** @ensures kept: result === path */
  export const handler${value};`;
  expect(await check(source, {}, 'ts')).toEqual({ verified: ['handler'], diagnostics: [] });
  const wrong = await check(source.replace('===', '!=='), {}, 'ts');
  expect(wrong.diagnostics).toMatchObject([
    { line: 2, clause: 'kept', message: 'Postcondition failed', counterexample: { path: expect.any(String) } },
  ]);
});

test('checks a TypeScript function expression with an inferred null result', async () => {
  const source = '/** @ensures result === null */\nexport const stubNull = function () { return null; };';
  expect(await check(source, {}, 'ts')).toEqual({ verified: ['stubNull'], diagnostics: [] });
});

test('an assertion cannot hide that the arrow does not fit the binding', async () => {
  const source = `type Handler = (path: string) => string;
  /** @ensures true */
  export const handler: Handler = ((path: string) => 1) as Handler;`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('TS2322');
});

test('reports arguments in a function expression', async () => {
  const source = `/**
   * @param {number} date
   * @returns {number}
   * @ensures result >= 0
   */
  export const count = function (date) { return date === 0 ? 0 : arguments.length; };`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('arguments is unsupported');
});
