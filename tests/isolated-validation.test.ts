import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let index = 0;
/** The first problem of a file, or what verifies. */
async function check(source: string, float64 = false) {
  const path = join(dir, `case${++index}.js`);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path], {
    isolated: true,
    numericMode: float64 ? 'float64' : 'safe-integer',
  });
  return diagnostics[0] ?? { verified };
}

// Reduced from getLengthFromType in three.js NodeUtils.js.
test.each([
  ['return message.length === 0 ? 0 : -1;', 9, { verified: ['getLengthFromType'], diagnostics: [] }],
  ['return message.length === 0 ? 0 : -1;', 12, { verified: [], diagnostics: [{ message: 'Postcondition failed' }] }],
  [
    'throw new Error( message );',
    9,
    { verified: ['getLengthFromType'], mayThrow: ['getLengthFromType'], diagnostics: [] },
  ],
])(
  'checks a template substitution in an isolated function ending in %s for length %i',
  async (end, length, expected) => {
    const path = join(dir, `lengths${length}${end.length}.js`);
    writeFileSync(
      path,
      `/**
 * @param {string} type
 * @returns {number}
 * @ensures type !== 'mat3' || result === ${length}
 */
function getLengthFromType( type ) {
  if ( type === 'vec2' ) return 2;
  if ( type === 'mat3' ) return 9;
  const message = \`TSL: Unsupported type: \${ type }, \${ type.length }\`;
  ${end}
}`,
    );
    expect(await verify([path], { isolated: true })).toMatchObject(expected);
  },
  60_000,
);

test('a static method can infer a numeric result', async () => {
  const source = 'class A {\n/** @ensures result === 0 */\nstatic get(){return 0}\n}';
  expect(await check(source, true)).toEqual({ verified: ['A.get'] });
  expect(await check(source.replace('return 0', 'return 1'), true)).toMatchObject({ message: 'Postcondition failed' });
});

test.each([
  ['get(x){return 0}', 'Expected a parameter with a supported JSDoc type'],
  ['get(){return 0} get(){return 1}', 'Duplicate or potentially shadowed method in isolated class'],
])('rejects ambiguous or unsupported isolated method %s', async (method, message) => {
  expect(await check('class A {\n/** @ensures true */\n' + method + '\n}', true)).toMatchObject({
    line: 3,
    message,
  });
});

test.each([
  ['@numeric float64', 'get(){return 0}', 'Expected a unique instance method A.get'],
  ['@numeric float64', 'get x(){return 0}', 'Expected a plain accessor without a numeric mode override'],
  ['@returns {string}', 'get(){return 0}', 'Expected string, got number'],
  ['@param {number} x', 'get(x=Math.random()){return x}', 'Unsupported parameter default'],
  ['@param {number} x @param {number} y', 'get(x=y,y=1){return x}', 'Unsupported parameter default'],
  ['@param {number} x', 'get(x=x){return x}', 'Unsupported parameter default'],
  ['@param {number} x @param {number} y', 'get(x,y=x++){return y}', 'Unsupported parameter default'],
  ['@param {number} x @param {number} y', 'get(x,y=this.next(x)){return y}', 'Unsupported parameter default'],
  ['@param {boolean} x @param {number} y', 'get(x,y=x*2){return y}', 'Unsupported parameter default'],
  ['@param {number} x', 'get(x,x){return x}', 'Expected valid declarations'],
  ['@param {Float64Array} x', 'get(x){return 0}', 'Float64Array contracts require float64 mode'],
  ['@requires stridedFloat64(x)', 'get(){return 0}', 'Float64Array contracts require float64 mode'],
  ['@reads this', 'get(){return 0}', 'Expected field paths in reads'],
  ['@reads none @reads none', 'get(){return 0}', 'Expected one reads list'],
])('checks isolated method tags: %s on %s', async (tag, method, message) => {
  const source = `class A {
    /** ${tag}
     * @ensures true
     */
    ${method}
  }`;
  expect(await check(source)).toMatchObject({ message });
});

test.each([
  ['const Math = {};', 'Shadowed intrinsics are unsupported. Rename the variable Math'],
  ['function f(){}', 'Expected a JSDoc contract in isolated mode'],
  [
    '/** @ensures true */ function f$(){return 1}',
    'A member name with $, a reserved name or an escape outside a string is unsupported in an isolated function',
  ],
  ['/** @ensures true */ function f(){return `a${ y$ }b${ 1 }`}', "TS2304 Cannot find name 'y$'."],
  ['/** @ensures true */ function f(){return `${ 1 }${ `${ y$ }` }`}', "TS2304 Cannot find name 'y$'."],
  [
    '/** @ensures true */ function f(){const \\u0061 = 1; return `${ a }`}',
    'A member name with $, a reserved name or an escape outside a string is unsupported in an isolated function',
  ],
  ['/** @snapshot before */ function f(){return 0}', 'Expected a JSDoc contract in isolated mode'],
  ['/** @reads none */ function f(){return 0}', 'Expected a contract on a function or instance method'],
  ['class A {\n/** @writes none */ get(){return 0}}', 'Field permissions require a method contract'],
])('fails closed when isolation cannot safely project %s', async (source, message) => {
  expect(await check(source)).toMatchObject({ message });
});

test('accepts an own function with the name escape, but no call of the built-in', async () => {
  const text = '/** @param {string} x\n * @returns {string}\n * @ensures ';
  const own = text + "result === x + ';' */\nexport default function escape(x) { return x + ';'; }\n";
  const use = text + "result === x + ';' */\nexport function use(x) { return escape(x); }";
  expect(await check(own + use)).toEqual({ verified: ['escape', 'use'] });
  expect(await check(own + use.replace("+ ';'", "+ '!'"))).toMatchObject({ message: 'Postcondition failed' });
  const string = text + "typeof result === 'string' */\nexport function use(x) { return escape(x); }";
  for (const code of [string, "import { escape } from './other.js';\n" + string])
    expect(await check(code)).toMatchObject({ message: expect.stringMatching(/^Only direct calls|^Shadowed library/) });
});

test.each([['@param {uint8|Other} x', 'x', 'Expected the declared class']])(
  'prevents specialized projections from dropping constraints: %s',
  async (tag, expr, message) => {
    const source = `class A {
    /** ${tag}
     * @ensures true
     */
    get(${tag.includes('@param') ? 'x' : ''}){return ${expr}}
  }`;
    expect(await check(source)).toMatchObject({ message });
  },
);

test.each([['/** @invariant this.x >= 0 */ class B {}', 'Expected a parameter with a supported JSDoc type']])(
  'rejects a union with incompatible receiver assumptions: %s',
  async (declaration, message) => {
    const source = `${declaration}
  class A {
    /** @param {B|C} arg
     * @ensures true
     */
    get(arg){return arg.x}
  }`;
    expect(await check(source, true)).toMatchObject({ message });
  },
);

test('rejects field paths continuing through a numeric scalar', async () => {
  const source = `class A {
    /** @type {int} */ x = 0;
    /** @ensures true */
    get(){return this.x.y}
  }`;
  expect(await check(source, true)).toMatchObject({ message: 'Expected an object' });
});

test('uses closed numeric constants and leaves out the others', async () => {
  const source = (value: number, body = 'factor') => `const factor=(1+2)*3, unused=4, unsafe=compute();
  /** @ensures result === ${value} */
  function get(){return ${body}}`;
  expect(await check(source(9))).toEqual({ verified: ['get'] });
  expect(await check(source(8))).toMatchObject({ message: 'Postcondition failed' });
  expect(await check(source(9, 'unsafe'))).toHaveProperty('message');
});

test.each(["'magnitude'", "['magnitude']", '[key]', 'magn\\u0069tude', "get 'magnitude'"])(
  'rejects a method overwritten by %s',
  async (key) => {
    const source = `class Box {
    /** @ensures result === 1 */
    magnitude() { return 1; }
    ${key}() { return -1; }
  }`;
    expect(await check(source)).toMatchObject({
      message: 'Duplicate or potentially shadowed method in isolated class',
    });
  },
);

test('copies constants used only by parameter defaults', async () => {
  const text = `const K = 3;
  /** @param {number} n
   * @returns {number}
   * @ensures result === n */
  export function f(n, m = K) {const K = 4; return n;}`;
  expect(await check(text)).toEqual({ verified: ['f'] });
  expect(await check(text.replace('result === n', 'result !== n'))).toMatchObject({ message: 'Postcondition failed' });
  expect(await check(text.replace('m = K', 'm = UNKNOWN'))).toMatchObject({
    message: expect.stringContaining("Cannot find name 'UNKNOWN'"),
  });
});

test.each([
  ['const A = 2; const K = A + 1;', '3'],
  ['const K = 3n + 1n;', '4n'],
  ['const K = Math.max(3, 1);', '3'],
  ['const K = 3 ** 1;', '3'],
  ['const K = Math.abs(-4) + Math.sign(9);', '5'],
  ['/** @type {number} */ const K = Math.abs(-Number.MAX_SAFE_INTEGER);', '9007199254740991'],
])('isolated assertions retain %s', async (declarations, value) => {
  const run = (op: string) =>
    check(`${declarations}
  /** @returns {boolean}
   * @ensures result */
  export function f() {
    /** @assert K ${op} ${value} */
    return true;
  }`);
  expect(await run('===')).toEqual({ verified: ['f'] });
  expect(await run('!==')).toMatchObject({ message: expect.stringMatching(/assertion/i) });
});
test('an isolated function reads a constant that is calculated with Math functions', async () => {
  const source = (value: string, ensures: string) => `const ROOT = ${value};
/**
 * @param {number} x
 * @returns {number}
 * @ensures ${ensures}
 */
export function scale(x) { return x * ROOT; }`;
  const root = 'Math.sqrt(2 * Math.PI)';
  const run = (value: string, ensures: string) => check(source(value, ensures), true);
  expect(await run(root, 'implies(x === 0, result === 0)')).toEqual({ verified: ['scale'] });
  expect(await run(root, 'implies(x === 1, result > 2.506 && result < 2.507)')).toEqual({ verified: ['scale'] });
  for (const wrong of ['implies(x === 0, result === 1)', 'implies(x === 1, result > 2.507)', 'result >= x'])
    expect(await run(root, wrong)).toMatchObject({ message: 'Postcondition failed' });
  // Engines can give another last digit for these, and another value for each run of Math.random.
  for (const value of ['Math.exp(1)', 'Math.sin(1) * 2', 'Math.pow(2, 0.5)', 'Math.random()'])
    expect(await run(value, 'implies(x === 0, result === 0)')).toMatchObject({
      message: expect.stringContaining('ROOT is a module constant whose value is unknown here'),
    });
  for (const change of ['Math.sqrt = () => 1;\n', 'const Math = { sqrt: () => 1, PI: 3 };\n'])
    expect(await check(change + source(root, 'true'), true)).toHaveProperty('message');
});
test('an isolated function can call an unshadowed parseFloat alias', async () => {
  expect(
    await check(
      `const p = parseFloat;
  /** @returns {number}
   * @ensures result >= 0 */
  export function f() { const n = p("3"); return n >= 0 ? n : 0; }`,
      true,
    ),
  ).toEqual({ verified: ['f'] });
});
test.each([
  'let A = 2; const K = A + 1;',
  'const Math = { max: () => 0 }; const K = Math.max(3, 1);',
  'Math.max = () => 0; const K = Math.max(3, 1);',
])('an isolated assertion cannot assume %s', async (source) => {
  expect(
    await check(`${source}
  /** @returns {boolean}
   * @ensures result */
  export function f() {
    /** @assert K === 3 */
    return true;
  }`),
  ).toHaveProperty('message');
});

test('checks primitive output in isolated functions and methods', async () => {
  const source = `/**
 * @ensures result === (n > 0)
 * @param {number} n
 * @returns {boolean}
 */
export function positive(n) {
  if (!(n > 0)) console.warn('not positive', n);
  return n > 0;
}
export class Player {
  constructor() {
    /** @type {boolean} */
    this.playing = false;
  }
  /** @ensures this.playing === true */
  play() {
    if (this.playing) console.warn('already playing');
    this.playing = true;
  }
}`;
  expect(await check(source, true)).toEqual({ verified: ['positive', 'Player.play'] });
});

test.each([
  ["console.warn('test'); return false;", 'Postcondition failed'],
  ['console.warn(n / 0n); return true;', 'Division by zero'],
  ['console.error({ get value() { return n; } }); return true;', ''],
  ["console.table('text'); return true;", ''],
  ['const console = { warn() { throw Error(); } }; console.warn(); return true;', ''],
  ['console.warn = () => {}; console.warn(); return true;', ''],
  ['try { console.log(n); } catch { return false; } return true;', 'Postcondition failed'],
])('checks output arguments and effects in %s', async (body, problem) => {
  const report = await check(`/** @param {bigint} n
 * @returns {boolean}
 * @ensures result */
export function f(n) { ${body} }`);
  expect(report).toMatchObject({ message: expect.stringContaining(problem) });
});

test('refuses a logger declared outside an isolated function', async () => {
  const report = await check(`const console = { warn() { throw Error(); } };
/** @ensures true */
export function f() { console.warn(); return 1; }`);
  expect(report).toHaveProperty('message');
});

test('non-null JSDoc primitives keep their types in method signatures', async () => {
  const source = `export class Filter {
    /** @param {string} tag */
    constructor(tag) {
      /** @type {string} */
      this.tag = tag;
    }

    /** @return {!string}
     * @ensures target: result === this.tag */
    getTag() { return this.tag; }
  }`;
  expect(await check(source)).toEqual({ verified: ['Filter.getTag'] });
  expect(await check(source.replace('result === this.tag', 'result !== this.tag'))).toMatchObject({
    line: 9,
    message: 'Postcondition failed',
  });
  const accepts = `export class Filter {
    /** @param {!string} value
     * @return {!boolean}
     * @ensures target: result */
    accepts(value) { return value !== null; }
  }`;
  expect(await check(accepts)).toEqual({ verified: ['Filter.accepts'] });
  expect(await check(accepts.replace('!string', '?string'))).toMatchObject({
    line: 4,
    message: 'Postcondition failed',
    counterexample: { value: 'null' },
  });
});

test('a write to a parameter leaves a module function of the same name alone', async () => {
  const source = `/** @param {number} x
 * @returns {number}
 * @ensures target: result === x
 */
export function scale(x) { return x; }
export function stretch(x, scale) {
  scale = scale === undefined ? 1 : scale;
  return x * scale;
}`;
  expect(await check(source)).toEqual({ verified: ['scale'] });
  expect(await check(source.replace('=== x', '!== x'))).toMatchObject({
    line: 3,
    clause: 'target',
    message: expect.stringMatching(/^Postcondition failed/),
    counterexample: { x: expect.any(String) },
  });
  expect(await check(source.replace('stretch(x, scale)', 'stretch(x)'))).toMatchObject({
    message: expect.stringContaining('scale is assigned or declared again'),
  });
});

test('a constant computed with a common logarithm in isolated JavaScript', async () => {
  expect(
    await check(
      `const MAXIMUM = 1000;
const LOG_MAX = Math.log10(MAXIMUM);
/** @param {number} value
 * @returns {number}
 * @ensures result <= 1
 * @ensures value >= 1 || result === 0 */
export function position(value) {
 if (!Number.isFinite(value) || value < 1) return 0;
 return Math.min(1, Math.log10(value) / LOG_MAX);
}`,
      true,
    ),
  ).toEqual({ verified: ['position'] });
});
