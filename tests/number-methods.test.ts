import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/index.js';

// Locals without a type mean the same in a method as in a function. See number-locals.test.ts.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-number-methods-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;
async function check(members: string, options = {}) {
  const path = join(root, `m${id++}.js`);
  writeFileSync(path, `export class C {\n  constructor() { this.total = 0; }\n${members}\n}\n`);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
/** A method for the argument 0.5. */
const half = (name: string, ensures: string, body: string) =>
  `/** @param {number} x\n * @returns {number}\n * @requires x === 0.5\n * @ensures ${ensures} */\n${name}(x) { ${body} }`;
/** A method without parameters. */
const none = (name: string, ensures: string, body: string) =>
  `/** @returns {number}\n * @ensures ${ensures} */\n${name}() { ${body} }`;
const failed = 'Postcondition failed';

// A loop makes a number literal an integer in the whole method.
const loop = 'for (let i = 0; i < 3; i++)';
test.each([
  ['a sum', half('f', 'result === $', `let s = 0; ${loop} s += x; return s;`), 1.5, 2.5],
  ['a decrement', half('f', 'result === $', `let s = 4; ${loop} s -= x; return s;`), 2.5, 1.5],
  ['a method that it calls', half('f', 'result === $', 'let s = 1; s += this.g(x); return s;') + twice(), 2.5, 1.5],
  [
    'a getter',
    `/** @returns {number}\n * @requires this.total === 0.5\n * @ensures result === $ */
    get f() { let s = 1; ${loop} s += this.total; return s; }`,
    2.5,
    1.5,
  ],
  [
    'a setter',
    `/** @param {number} x\n * @requires x === 0.5\n * @ensures this.total === $ */
    set f(x) { let s = 1; ${loop} s += x; this.total = s; }`,
    2.5,
    1.5,
  ],
])('a local that starts at an integer holds any number in %s', async (_, code, right, wrong) => {
  expect((await check(code.replace('$', String(right)))).messages).toEqual([]);
  expect((await check(code.replace('$', String(wrong)))).messages).toEqual([failed]);
});
function twice() {
  return `\n/** @param {number} x\n * @returns {number} */\ng(x) { let s = 0; ${loop} s += x; return s; }`;
}

test('a local that code needs as an integer stays one', async () => {
  const code = (step: string) => `/** @param {number[]} xs\n * @returns {number}
    * @requires xs.length === 4 && xs[1] === 0.5\n * @ensures result === 0.5 */
    at(xs) { let j = 0; ${loop} { if (j < 1) j += ${step}; } return xs[j]; }`;
  expect(await check(code('1'))).toEqual({ verified: ['C.at'], messages: [] });
  expect((await check(code('0.5'))).messages).toEqual([expect.stringMatching(/safe integer/)]);
});

test('an integer that can leave the safe range is a float64', async () => {
  const add = `let r = 9007199254740991; ${loop} r += 1; return r;`;
  const helper = `\n/** @returns {number} */\nbig() { ${add} }`;
  const right =
    none('f', 'result === 9007199254740992', add) +
    '\n' +
    none('g', 'result === 9007199254740992', 'return this.big();');
  expect(await check(right + helper)).toEqual({ verified: ['C.f', 'C.g'], messages: [] });
  expect((await check(right.replaceAll('0992', '0994') + helper)).messages).toEqual([failed, failed]);
  const unsafe = expect.stringMatching(/^Unsafe integer arithmetic/);
  expect(
    (
      await check(right.replaceAll('=== 9007199254740992', '> 0') + helper, {
        isolated: true,
        numericMode: 'safe-integer',
      })
    ).messages,
  ).toEqual([unsafe, unsafe]);
});

test('a session checks again after an edit of a type alone, also in a method that is called', async () => {
  const session = createVerificationSession();
  const path = join(root, 'session.js');
  const run = async (text: string) => {
    writeFileSync(
      path,
      `export class C {
  constructor() { this.total = 0; }
  /** @returns {number} */
  big() {
    ${text}
    let r = 9007199254740991;
    ${loop} r += 1;
    return r;
  }
  ${none('f', 'result === 9007199254740992', 'return this.big();')}
}`,
    );
    const { verified, reused } = await session.verify([path]);
    expect(verified).toEqual((await verify([path])).verified);
    return [verified, reused];
  };
  const [plain, typed] = ['// the value     ', '/** @type {int} */'];
  expect(await run(plain)).toEqual([['C.f'], 0]);
  expect(await run(plain)).toEqual([['C.f'], 1]);
  expect(await run(typed)).toEqual([[], 0]);
  expect(await run(plain)).toEqual([['C.f'], 0]);
});
