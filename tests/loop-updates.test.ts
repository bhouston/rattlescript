import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

// `while (++i < n) body` lowers to `i = i + 1; while (i < n) { body; i = i + 1 }`. Every claim about the
// value of the counter is compared with Node.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-loop-updates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, options: Options = {}, ext = 'js') {
  const file = join(dir, `input${++id}.${ext}`);
  writeFileSync(file, text);
  return verify([file], options);
}
async function rejects(text: string, message: string | RegExp, options?: Options) {
  const { verified, diagnostics } = await check(text, options);
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toMatch(message);
  return diagnostics[0]!;
}

const strictIndexOf = `/**
 * @param {readonly number[]} array
 * @param {number} value
 * @param {int} fromIndex
 * @returns {int}
 * @requires 0 <= fromIndex && fromIndex <= array.length
 * @ensures result === -1 || (fromIndex <= result && result < array.length && array[result] === value)
 * @ensures implies(result === -1, forall(fromIndex, array.length, (i) => array[i] !== value))
 */
export function strictIndexOf(array, value, fromIndex) {
  let index = fromIndex - 1;
  const length = array.length;
  while (++index < length) {
    if (array[index] === value) {
      return index;
    }
  }
  return -1;
}`;

test('verifies strictIndexOf of lodash with its contract alone', async () => {
  expect((await check(strictIndexOf)).diagnostics).toEqual([]);
});

test.each([
  ['index = fromIndex - 1', 'index = fromIndex', 'Postcondition failed'],
  ['++index', 'index++', 'Array index out of bounds'],
  ['++index < length', '++index <= length', /Array index out of bounds|Unsupported loop/],
  ['array.length;', 'array.length + 1;', 'Array index out of bounds'],
  ['return index;', 'return index + 1;', 'Postcondition failed'],
  ['return -1;', 'return 0;', 'Postcondition failed'],
])('rejects strictIndexOf with %s replaced by %s', async (from, to, message) => {
  expect(strictIndexOf).toContain(from);
  const failure = await rejects(strictIndexOf.replace(from, to), message);
  if (!failure.message.startsWith('Unsupported')) expect(failure.counterexample).toBeDefined();
});

test('rejects strictIndexOf that scans past the end under a written invariant', async () => {
  const wrong = strictIndexOf
    .replace(
      '  while',
      '  /** @invariant 0 <= index && index <= length + 1\n   * @decreases length + 1 - index */\n  while',
    )
    .replace('++index < length', '++index <= length');
  expect((await rejects(wrong, 'Array index out of bounds')).counterexample).toBeDefined();
});

// The result of each body for n, as an expression over n. `trace` numbers record which iterations ran.
const exact: [body: string, result: string, wrong: string][] = [
  ['let i = -1; while (++i < n) {} return i;', 'n', 'n - 1'],
  ['let i = 0; while (i++ < n) {} return i;', 'n + 1', 'n'],
  ['let i = n; while (i--) {} return i;', '-1', '0'],
  ['let i = n; while ((i--)) {} return i;', '-1', '0'],
  ['let i = n; while (i-- > 0) {} return i;', '-1', '0'],
  ['let i = n; while (--i >= 0) {} return i;', '-1', '0'],
  ['while (n--) {} return n;', '-1', '0'],
  // A break skips the update of the next test, and a continue does not.
  ['let i = -1; while (++i < n) { break; } return i;', '0', 'n'],
  [
    'let i = n; /** @invariant -1 <= i && i < n && (i >= 0 || n === 0) */ while (i--) { if (i === 0) break; } return i;',
    'n === 0 ? -1 : 0',
    '-1',
  ],
  ['let i = -1; while (++i < n) { if (i < 2) continue; break; } return i;', 'Math.min(n, 2)', 'Math.min(n, 1)'],
  // The rest of the test sees the new value.
  ['let i = -1; while (++i < n && i < 3) {} return i;', 'Math.min(n, 3)', 'Math.min(n, 4)'],
  [
    'let i = n; /** @invariant -1 <= i && i < n && (i >= 3 || i === n - 1) */ while (i-- && i > 3) {} return i;',
    'n === 0 ? -1 : n <= 4 ? n - 1 : 3',
    'n === 0 ? 0 : n <= 4 ? n - 1 : 3',
  ],
  ['let i = 5; /** @invariant i === 6 @decreases 1 */ while (++i < i + n) { break; } return i;', '6', '5'],
  [
    'let i = n; let r = 0; /** @invariant i === n - 1 @decreases 1 */ while (i-- > i) { r = i; break; } return r;',
    'n - 1',
    'n',
  ],
  // Shadowing in the body leaves the counter alone.
  ['let i = -1; while (++i < n) { const i = 7; if (i === 7) continue; } return i;', 'n', '7'],
  // The update of the inner loop runs in each iteration of the outer one.
  [
    'let i = -1; let j = 0; /** @invariant 0 <= i && i <= n && j === (i === 0 ? 0 : 2) */ while (++i < n) { j = -1; while (++j < 2) {} } return i + j;',
    'n === 0 ? 0 : n + 2',
    'n',
  ],
  // Each way out of a `try` keeps the counter that the last test left, and `finally` runs before the next update.
  [
    "let i = -1; try { while (++i < n) { if (i === 2) throw new Error('x'); } } catch {} return i;",
    'Math.min(n, 2)',
    'Math.min(n, 1)',
  ],
  [
    'let i = -1; /** @invariant 0 <= i && i <= n && i <= 2 */ while (++i < n) { try { if (i === 2) throw new Error(); } catch { break; } } return i;',
    'Math.min(n, 2)',
    'n',
  ],
  ['let i = -1; while (++i < n) { try { throw new Error(); } catch { continue; } } return i;', 'n', '0'],
  [
    'let i = -1; let c = 0; /** @invariant 0 <= i && i <= n && c === i */ while (++i < n) { try { continue; } finally { c = i + 1; } } return c;',
    'n',
    'n === 0 ? 0 : n + 1',
  ],
  [
    'let i = -1; /** @invariant i === 0 */ while (++i < n) { try { break; } finally { i = i + 5; } } return i;',
    'n === 0 ? 0 : 5',
    'n === 0 ? 0 : 6',
  ],
  ['let i = n; try { while (i--) { throw new Error(); } } catch { return i; } return i;', 'n - 1', 'n'],
  [
    'let i = n; try { /** @invariant i === n - 1 @decreases 1 */ while (i--) { break; } } finally { i = i + 10; } return i;',
    'n + 9',
    'n + 10',
  ],
  [
    'let i = -1; try { /** @invariant i === 0 */ while (++i < n) { return i; } } finally { i = 7; } return i;',
    'n === 0 ? 7 : 0',
    '0',
  ],
  // A call in the test can only throw after the update.
  ['let i = -1; try { while (++i < n && Math.abs(i) < 5) {} } catch { return i >= 0 ? 0 : 1; } return 0;', '0', '1'],
];
const counted = (body: string, result: string) => `/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 1000
 * @ensures result === (${result})
 */
export function f(n) { ${body.replace('/**', '\n/**').replace(' @decreases', '\n* @decreases').replace('*/', '*/\n')} }`;

test.each(exact)('models %s exactly', async (body, result, wrong) => {
  const f = new Function('n', body) as (n: number) => number;
  const claim = new Function('n', `return ${result};`) as (n: number) => number;
  const other = new Function('n', `return ${wrong};`) as (n: number) => number;
  const inputs = [0, 1, 2, 3, 4, 5, 6, 9];
  expect(inputs.map((n) => f(n))).toEqual(inputs.map((n) => claim(n)));
  expect(inputs.map((n) => f(n))).not.toEqual(inputs.map((n) => other(n)));
  expect((await check(counted(body, result))).diagnostics).toEqual([]);
  expect((await rejects(counted(body, wrong), 'Postcondition failed')).counterexample).toBeDefined();
});

test('a body can throw out of the function', async () => {
  const body = "let i = -1; while (++i < n) { if (i === 2) throw new Error('x'); } return i;";
  const { verified, diagnostics } = await check(counted(body, 'n'));
  expect({ verified, diagnostics }).toEqual({ verified: ['f'], diagnostics: [] });
  await rejects(counted(body, 'n + 1'), 'Postcondition failed');
});

test('a method keeps the fields that a body wrote before it threw', async () => {
  const source = `export class Counter {
  constructor() {
    /** @type {int} */
    this.last = -1;
  }
  /**
   * @param {int} n
   * @returns {int}
   * @requires 0 <= n && n <= 1000
   * @ensures result === Math.min(n, 2) && (n <= 2 || this.last === 2)
   */
  run(n) {
    let i = -1;
    try {
      while (++i < n) {
        this.last = i;
        if (i === 2) throw new Error('x');
      }
    } catch {}
    return i;
  }
}`;
  for (const isolated of [true, false]) {
    expect((await check(source, { isolated })).diagnostics).toEqual([]);
    await rejects(source.replace('this.last === 2)', 'this.last === 1)'), 'Postcondition failed', { isolated });
  }
});

test('searches backward with an index used as a condition', async () => {
  const source = `/**
 * @param {readonly number[]} xs
 * @param {number} v
 * @returns {int}
 * @ensures result === -1 ? forall(0, xs.length, (j) => xs[j] !== v) : 0 <= result && result < xs.length && xs[result] === v
 */
export function lastIndexOf(xs, v) {
  let index = xs.length;
  while (index--) if (xs[index] === v) return index;
  return -1;
}`;
  expect((await check(source)).diagnostics).toEqual([]);
  await rejects(source.replace('index = xs.length', 'index = xs.length + 1'), 'Array index out of bounds');
  await rejects(source.replace('return -1', 'return -2'), 'Postcondition failed');
});

test('reads the element at the new index in the rest of the test', async () => {
  const source = `/** @param {int} x @returns {boolean} @ensures result === x > 0 */
function positive(x) { return x > 0; }
/**
 * @param {readonly int[]} xs
 * @returns {int}
 * @ensures 0 <= result && result <= xs.length && forall(0, result, (j) => xs[j] > 0)
 */
export function prefix(xs) {
  let index = -1;
  while (++index < xs.length && xs[index] > 0) {}
  return index;
}`;
  expect((await check(source)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('xs[index] > 0)', 'xs[index + 1] > 0)'));
  expect(wrong.diagnostics[0]?.message).toMatch('Array index out of bounds');
});

const limit = (body: string) => `/** @param {int} n @returns {int} @ensures true */
export function f(n) { ${body} }`;
test('an update has the obligations of the statement', async () => {
  // The last evaluation adds one to Number.MAX_SAFE_INTEGER.
  await rejects(limit('let i = 0; while (i++ < n) {} return i;'), 'Unsafe integer arithmetic');
  expect((await check(limit('let i = -1; while (++i < n) {} return i;'))).diagnostics).toEqual([]);
  const byte = `/** @param {uint8} n @returns {int} @ensures true */
export function f(n) { while (n--) {} return 0; }`;
  // The last value is -1.
  await rejects(byte, 'uint8');
});

test.each([
  ['a negative start never reaches zero', 'int', '-5 <= n', 'Loop measure may be negative'],
  ['a fraction never reaches zero', 'number', 'n > 0', 'n-- in a condition needs an integer. Declare n as int'],
])('rejects while (n--): %s', async (_, type, rule, message) => {
  const source = `/** @param {${type}} n @returns {int} @requires ${rule} @ensures true */
export function f(n) { while (n--) {} return 0; }`;
  expect((await check(source)).diagnostics[0]?.message).toContain(message);
});

test('binary64 counters use the value after a prefix update and need a written measure', async () => {
  const source = `/** @param {number} x @returns {number} @ensures result === 1.5 */
export function f(x) {
  let /** @type {number} */ i = 0.5;
  let left = 1;
  /** @invariant left >= 0
   * @decreases left */
  while (++i < x && left > 0) { left--; i = 0.5; }
  return 1.5;
}`;
  expect((await check(source)).diagnostics).toEqual([]);
  await rejects(source.replace('return 1.5', 'return i'), 'Postcondition failed');
  await rejects(source.replace('++i', 'i++'), 'i++ in a condition needs an integer');
});

test('annotations describe the state after the update', async () => {
  const comment = `/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 1000
 * @ensures result === n
 */
export function f(n) {
  let i = -1;
  let k = 0;
  /** @invariant 0 <= i && i <= n && k === i */
  while (++i < n) k++;
  return k;
}`;
  expect((await check(comment)).diagnostics).toEqual([]);
  await rejects(comment.replace('k === i', 'k === i + 1'), 'Loop invariant failed on entry');
  // A call runs after the update, so it has the same meaning.
  const call = comment
    .replace(/ {2}\/\*\* @invariant.*\n/, '')
    .replace('k++;', '{ invariant(0 <= i && i <= n && k === i); k++; }');
  const imported = "import { invariant } from '@verifyscript/core';\n" + call;
  expect((await check(imported)).diagnostics).toEqual([]);
  await rejects(imported.replace('k === i', 'k === i + 1'), 'Loop invariant failed on entry');
});

test('a bigint counter needs annotations only for progress', async () => {
  const source = `/** @param {bigint} n @returns {bigint} @requires n >= 0n @ensures result === -1n */
export function f(n) {
  /** @invariant n >= -1n
   * @decreases n */
  while (n--) {}
  return n;
}`;
  expect((await check(source)).diagnostics).toEqual([]);
  await rejects(source.replace('=== -1n', '=== 0n'), 'Postcondition failed');
  const up = `/** @param {bigint} n @returns {bigint} @requires n >= 0n @ensures result === n */
export function f(n) { let i = -1n; while (++i < n) {} return i; }`;
  expect((await check(up)).diagnostics).toEqual([]);
});

const value = (op: string, name: string) =>
  `Unsupported ${op} as a value, except at the start of a while condition or in an index. Update ${name} in its own statement`;
test.each([
  ['a conditional update in &&', 'while (i < n && ++j < n) {}', value('++', 'j')],
  ['a conditional update in ||', 'while (i < n || j--) {}', value('--', 'j')],
  ['a conditional update in ?:', 'while (i < n ? ++i < n : false) {}', value('++', 'i')],
  ['a conditional start', 'while ((n > 3 ? i-- : ++i < n)) {}', value('--', 'i')],
  ['an update on the right', 'while (n > ++i) {}', value('++', 'i')],
  ['a second update', 'while (++i < ++j) {}', value('++', 'j')],
  ['a second update of the same local', 'while (++i < i++) {}', value('++', 'i')],
  ['a negated update', 'while (!(++i >= n)) {}', value('++', 'i')],
  ['the test of a counted loop', 'for (; ++i < n; ) {}', value('++', 'i')],
  ['the test of a loop with an update', 'for (let k = 0; ++k < n; k++) {}', value('++', 'k')],
  ['an if', 'if (++i < n) return 1;', value('++', 'i')],
  ['an initializer', 'const k = i++;', value('++', 'i')],
  ['an index in &&', 'return i < 1 && xs[i++] > 0 ? 1 : 0;', value('++', 'i')],
  ['the middle of a do...while test', 'do {} while (i < n && ++j < n);', value('++', 'j')],
  ['a const', 'const k = 0; while (++k < n) {}', 'Cannot assign to'],
  ['an element', 'while (++xs[0] < n) {}', 'only permits reading'],
  [
    'an element of a local array',
    '/** @type {int[]} */ const r = [0]; r.push(1); while (++r[0] < n) {}',
    'Only r[i] = e',
  ],
  ['a module variable', 'while (++shared < n) {}', /shared|Unsupported top-level|Assignment only/],
  ['an invariant', '/** @invariant i++ >= 0 */ while (i < n) i++;', value('++', 'i')],
  ['a measure', '/** @decreases n - i++ */ while (i < n) i++;', value('++', 'i')],
])('stays unsupported: %s', async (_, body, message) => {
  const source = `${body.includes('shared') ? 'let shared = 0;\n' : ''}/**
 * @param {readonly int[]} xs
 * @param {int} n
 * @returns {int}
 * @ensures true
 */
export function f(xs, n) {
  let i = 0;
  let j = 0;
  ${body.replace('*/ ', '*/\n  ')}
  return 0;
}`;
  const { verified, diagnostics } = await check(source);
  expect(verified).toEqual([]);
  if (typeof message === 'string') expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
  else expect(diagnostics.map((d) => d.message).join('\n')).toMatch(message);
});

test.each(['@requires n++ > 0', '@ensures n++ > 0'])('a contract cannot update: %s', async (tag) => {
  await rejects(`/** @param {int} n @returns {int} ${tag} */\nexport function f(n) { return n; }`, value('++', 'n'));
});

test('an arrow cannot update a captured local', async () => {
  await rejects(
    `/** @param {readonly int[]} xs @returns {boolean} @ensures true */
export function f(xs) { let i = 0; return xs.every((x) => ++i < 5); }`,
    value('++', 'i'),
  );
});

test('methods and isolated functions share the rules', async () => {
  const cls = `export class Counter {
  /**
   * @param {readonly number[]} xs
   * @param {number} v
   * @param {int} from
   * @returns {int}
   * @requires 0 <= from && from <= xs.length
   * @ensures result === -1 || (from <= result && result < xs.length)
   */
  find(xs, v, from) {
    let index = from - 1;
    while (++index < xs.length) { if (xs[index] === v) return index; }
    return -1;
  }
  /**
   * @param {int} n
   * @returns {int}
   * @requires 0 <= n
   * @ensures result === -1
   */
  drain(n) { while (n--) {} return n; }
}`;
  for (const isolated of [true, false]) {
    expect((await check(cls, { isolated })).diagnostics).toEqual([]);
    const { diagnostics } = await check(cls.replace('from - 1', 'from - 2').replace('=== -1\n', '=== 0\n'), {
      isolated,
    });
    expect(diagnostics).toHaveLength(2);
    for (const d of diagnostics) expect(d.counterexample).toBeDefined();
  }
  const search = strictIndexOf.replace(/ \* @ensures implies.*\n/, '');
  expect((await check(search, { isolated: true })).diagnostics).toEqual([]);
  const wrong = await check(search.replace('fromIndex - 1', 'fromIndex - 2'), { isolated: true });
  expect(wrong.verified).toEqual([]);
});

const counter = (body: string) => `export class Counter {
  constructor() {
    /** @type {int} */
    this.n = 0;
  }
  /** @returns {int} @ensures true */
  run() { ${body} return 0; }
}`;
test('a method cannot update a field or text in a condition', async () => {
  for (const body of ['while (++this.n < 3) {}', 'while (this.n--) {}', "let s = 'a'; while (++s !== 'a1') {}"]) {
    const { verified, diagnostics } = await check(counter(body), { isolated: true });
    expect(verified.filter((name) => name.includes('run'))).toEqual([]);
    expect(diagnostics.length).toBeGreaterThan(0);
  }
});

test('a boolean chooses the direction of the update in a while condition', async () => {
  const source = `/**
 * @param {readonly number[]} array
 * @param {boolean} fromRight
 * @returns {number}
 * @ensures target: result === -1 || array[result] === 0
 */
export function findZero(array, fromRight) {
  let index = fromRight ? array.length : -1;
  /**
   * @invariant -1 <= index && index <= array.length
   * @decreases fromRight ? index : array.length - index
   */
  while (fromRight ? index-- : ++index < array.length) {
    if (array[index] === 0) return index;
  }
  return -1;
}`;
  expect(await check(source)).toMatchObject({ verified: ['findZero'], diagnostics: [] });
  const reversed = source
    .replace('fromRight ? index-- : ++index < array.length', 'fromRight ? ++index < array.length : index--')
    .replace('fromRight ? array.length : -1', 'fromRight ? -1 : array.length')
    .replace('fromRight ? index : array.length - index', 'fromRight ? array.length - index : index');
  expect(await check(reversed)).toMatchObject({ verified: ['findZero'], diagnostics: [] });
  await rejects(
    source.replace('fromRight ? array.length : -1', 'fromRight ? array.length : -2'),
    'Array index out of bounds',
  );
  const failure = await rejects(
    source.replace('result === -1 || array[result] === 0', 'result !== -1'),
    'Postcondition failed',
  );
  expect(failure).toMatchObject({ line: 5, clause: 'target', counterexample: { $result: '-1' } });
});

test('the emitted module keeps the loop', async () => {
  const file = join(dir, 'emit.vts');
  writeFileSync(
    file,
    'export function f(n: int): int requires 0 <= n && n < 100; ensures result === n; { let i = -1; while (++i < n) invariant 0 <= i && i <= n; decreases n - i; {} return i; }',
  );
  const { diagnostics, outputs } = await compile([file]);
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.javascript).toContain('while (++i < n)');
  const { f } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(f(4)).toBe(4);
});

test('a call reads the index before the update in a string hash', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.startsWith('css-') */
export const subject = (text: string): string => {
  let i = 0
  let out = 11
  /** @invariant 0 <= i && i <= text.length
   * @decreases text.length - i */
  while (i < text.length) {
    out = (101 * out + text.charCodeAt(i++)) >>> 0
  }
  return 'css-' + out
}`,
    property: "result.startsWith('css-')",
    replacement: "result.startsWith('other-')",
    witness: { text: expect.any(String) },
  });
});

test('a postfix argument leaves its new value for the following statement', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 13 */
export function subject(): number {
  let i = 1;
  const old = Math.abs(i++);
  return old * 10 + Math.abs(++i);
}`,
    property: 'result === 13',
    replacement: 'result === 23',
    witness: { $result: '13' },
  });
});

test.each(['n > 0 && Math.abs(i++) > 1', 'Math.max(i, i++) > 1', 'n > 0 ? Math.abs(i++) > 1 : true'])(
  'rejects a skipped or observable argument update in %s',
  async (expression) => {
    await rejects(
      `/** @param {int} n @returns {boolean} @ensures true */
export function f(n) { let i = 0; return ${expression}; }`,
      /Unsupported \+\+ as a value/,
    );
  },
);
