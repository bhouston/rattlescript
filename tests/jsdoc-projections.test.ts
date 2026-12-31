import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-jsdoc-projection-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let id = 0;
function check(source: string, options: Options = {}, extension = 'js') {
  const file = join(dir, `example${++id}.${extension}`);
  writeFileSync(file, source);
  return verify([file], options);
}

test.each<Options>([{ isolated: true, numericMode: 'safe-integer' }])(
  'checks hasErrorStatus #1491 %j',
  async (options) => {
    const code = String.raw`/**
 * @param {{statusCode:int}} err
 * @returns {boolean}
 * @ensures result === (err.statusCode >= 400)
 */
function hasErrorStatus(err) {
  return err?.statusCode >= 400
}
`;
    expect((await check(code, options)).diagnostics).toEqual([]);
    expect((await check(code.replace('>= 400', '> 400'), options)).diagnostics[0]?.message).toContain(
      'Postcondition failed',
    );
  },
);

test.each<Options>([{ isolated: true, numericMode: 'safe-integer' }])(
  'checks completeGlob #1492 %j',
  async (options) => {
    const code = String.raw`/**
 * @param {string} rule
 * @returns {string}
 * @ensures result === rule
 */
function completeGlob(rule) {
  // Windows directory C:\src
  return rule
}
`;
    expect((await check(code, options)).diagnostics).toEqual([]);
    expect((await check(code.replace('=== rule', '!== rule'), options)).diagnostics[0]?.message).toContain(
      'Postcondition failed',
    );
  },
);

test.each<Options>([{}, { isolated: true }])('checks normalize #1585 %j', async (options) => {
  const code = String.raw`/**
 * @param {{ depth?: number }} opts
 * @returns {{ readonly depth: number }}
 * @ensures implies(opts.depth === undefined, result.depth === 5)
 */
export function normalize(opts) {
  return { depth: opts.depth === undefined ? 5 : opts.depth };
}
`;
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect((await check(code.replace('=== 5', '=== 6'), options)).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});

test.each<Options>([{ isolated: true }])('checks isPlainKey #1589 %j', async (options) => {
  const code = String.raw`/**
 * @param {string} key
 * @returns {boolean}
 * @ensures !(result && key.includes('['))
 */
export function isPlainKey(key) {
  return key !== '' && key.indexOf('[') === -1;
}
`;
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect((await check(code.replace('!(result', '(result'), options)).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});

test.each<Options>([{ isolated: true }])('checks copy #1592 %j', async (options) => {
  const code = String.raw`/**
 * @param {string} text
 * @returns {string}
 * @ensures result === text
 */
export function copy(text) {
  let result = '';
  /**
   * @invariant 0 <= i && i <= text.length
   * @invariant result === text.slice(0, i)
   * @decreases text.length - i
   */
  for (let i = 0; i < text.length; i += 1) result += text.charAt(i);
  return result;
}
`;
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect((await check(code.replace('=== text', '!== text'), options)).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});

test.each<Options>([{ isolated: true, numericMode: 'safe-integer' }])(
  'checks numericIdentifier #1493 %j',
  async (options) => {
    const code = String.raw`const numeric = /^[0-9]+$/
/**
 * @param {string} id
 * @returns {boolean}
 * @ensures implies(id === '123', result)
 */
function numericIdentifier(id) {
  return numeric.test(id)
}
`;
    expect((await check(code, options)).diagnostics).toEqual([]);
    expect((await check(code.replace(', result)', ', !result)'), options)).diagnostics[0]?.message).toContain(
      'Postcondition failed',
    );
  },
);

test.each<Options>([{}, { isolated: true }])('checks isList #1576 %j', async (options) => {
  const code = String.raw`const isArray = Array.isArray;

/**
 * @param {unknown} x
 * @returns {boolean}
 * @ensures implies(typeof x === 'string', !result)
 */
export function isList(x) {
  return isArray(x);
}
`;
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect((await check(code.replace('!result', 'result'), options)).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});

test.each<Options>([{}, { isolated: true }])('checks suffix #1575 %j', async (options) => {
  const code = String.raw`/**
 * @param {string} key
 * @returns {string}
 * @ensures result === key + '[]'
 */
export const suffix = function (key) {
  return key + '[]';
};
`;
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect((await check(code.replace(" + '[]'", " + '[1]'"), options)).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});
test('writes resolve to the shadowing local #1486', async () => {
  const code = `/** @param {number} x
   * @returns {number}
   * @ensures Object.is(result, x)
   */
  export function sum(x) {
    let sum = 0;
    sum = x;
    return sum;
  }`;
  const options: Options = { isolated: true, numericMode: 'mixed' };
  expect((await check(code, options)).diagnostics).toEqual([]);
  expect(
    (await check(code.replace('Object.is(result, x)', 'result === 42'), options)).diagnostics[0]?.message,
  ).toContain('Postcondition failed');
  expect((await check(code + 'sum = () => 42;', options)).diagnostics[0]?.message).toContain(
    'assigned or declared again',
  );
});

test.each<Options>([{}, { isolated: true }])('stable function bindings %j', async (options) => {
  for (const kind of ['let', 'var']) {
    const source = `/** @param {bigint} x
 * @returns {bigint}
 * @ensures result === x */
 export ${kind} f = function identity(x) {return x;};`;
    expect(await check(source, options)).toMatchObject({ verified: ['f'], diagnostics: [] });
    expect((await check(source + 'f = () => 0n;', options)).verified).toEqual([]);
  }
});

test('a method observes its numeric default after the helper call #1489', async () => {
  const code = `function now(): number {return 1}
 export class Clock {
 /** @ensures Object.is(result, rawTime) */
 update(rawTime: number = now()): number {return rawTime}
 /** @ensures result === 1 */
 read(): number {return this.update()}
 /** @ensures result === 4 */
 supplied(): number {return this.update(4)}
 }`;
  const run = (source: string) => check(source, {}, 'ts');
  expect((await run(code)).diagnostics).toEqual([]);
  expect((await run(code.replace('=== 1', '=== 2'))).diagnostics[0]?.message).toContain('Postcondition failed');
  expect((await run(code.replace('return 1', 'console.log(1); return 1'))).diagnostics.length).toBeGreaterThan(0);
});

test.each([
  'other(numeric)',
  'numeric = /z/',
  'numeric.test = () => true',
  'RegExp.prototype.exec = () => null',
  'const other = numeric',
  'export { numeric }',
])('reject unsafe isolated patterns with %s', async (code) => {
  const source = `const numeric = /^[0-9]+$/;
 ${code};
 /** @param {string} s
  * @ensures true */
 function check(s){ return numeric.test(s); }`;
  expect((await check(source, { isolated: true })).verified).toEqual([]);
});

test('reject a mutable isolated pattern', async () => {
  const source = `let numeric = /a/;
 /** @param {string} s
  * @ensures true */
 function check(s){ return numeric.test(s); }`;
  expect((await check(source, { isolated: true })).verified).toEqual([]);
});

// Each call changes `lastIndex`, so the result says that the text has a match and not that it has none.
test.each(['g', 'y'])('an isolated pattern with the flag %s depends on its lastIndex', async (flag) => {
  const source = `const pattern = /a/${flag};
 /** @param {string} s
  * @ensures !result || s.includes('a') */
 function found(s){ return pattern.test(s); }
 /** @param {string} s
  * @ensures result || !s.startsWith('a') */
 function missed(s){ return pattern.test(s); }
 /** @param {string} s
  * @ensures result */
 function same(s){ const first = pattern.test(s); return first === pattern.test(s); }`;
  expect((await check(source, { isolated: true })).verified).toEqual(['found']);
});

test.each<Options>([{}, { isolated: true }])('reject a shadowed platform alias %j', async (options) => {
  const source = `const Array = {isArray: () => true};
 const isArray = Array.isArray;
 /** @param {unknown} value
  * @ensures implies(typeof value === 'string', !result) */
 export function isList(value){return isArray(value);}`;
  expect((await check(source, options)).verified).toEqual([]);
});

test.each<Options>([{}, { isolated: true }])(
  'never treat a replacement as the original platform alias %j',
  async (options) => {
    const source = `Array.isArray = () => true;
 const isArray = Array.isArray;
 /** @param {unknown} value
  * @ensures implies(typeof value === 'string', !result) */
 export function isList(value){return isArray(value);}`;
    expect((await check(source, options)).verified).toEqual([]);
  },
);

test.each([
  '// a$',
  '// C:\\dir\n const a$ = s;',
  '// a windows path C:\\dir',
  '\n // C:\\dir\\',
  '\n // C:\\dir\\\n  // and D:\\',
])('line comments allow dollar signs and backslashes %s', async (comment) => {
  const code = `/** @param {string} s
 * @ensures result === s */
 export function f(s) {${comment}
 return s;
 }`;
  expect(await check(code, { isolated: true })).toMatchObject({ verified: ['f'], diagnostics: [] });
});

test.each(['const \\u0061 = s;', 'const post$$assert = s;', '/* // */ const \\u0061 = s;', '// C$constructor\n'])(
  'line comments do not hide reserved names in %s',
  async (body) => {
    const code = `/** @param {string} s
 * @ensures result === s */
 export function f(s) {
 // C:\\dir
 ${body}
 return s;
 }`;
    expect((await check(code, { isolated: true })).verified).toEqual([]);
  },
);

test('a regular expression anchor is allowed in a loop invariant', async () => {
  const code = `/**
 * @param {string} s
 * @returns {int}
 * @ensures 0 <= result && result <= s.length
 */
function digits(s) {
  /** @type {int} */
  let n = 0;
  /**
   * @invariant 0 <= n && n <= s.length
   * @invariant n === 0 || /^[0-9]$/.test(s.charAt(n - 1))
   * @decreases s.length - n
   */
  while (n < s.length && /[0-9]/.test(s.charAt(n))) n += 1;
  return n;
}`;
  expect(await check(code, { isolated: true })).toEqual({ verified: ['digits'], diagnostics: [] });
  expect((await check(code.replace('n === 0', 'n$ === 0'), { isolated: true })).diagnostics[0]?.message).toContain(
    "Cannot find name 'n$'",
  );
});
