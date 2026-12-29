import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A condition runs once before each pass and once more at the end. Each evaluation of a call in it is a new one.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-loop-conditions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string, ext = 'ts') {
  const file = join(dir, `input${++id}.${ext}`);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const functions = `/** @ensures result === s.length */
export function len(s: string): number { return s.length; }
/** @requires k > 0n
 * @ensures result === k - 1n */
export function less(k: bigint): bigint { return k - 1n; }
/** @ensures k <= 3n && result === 1n */
export function small(k: bigint): bigint { if (k > 3n) throw new RangeError('k'); return 1n; }
/** @trusted
 * @ensures result >= 0 */
function some(): number { return Math.random(); }
`;
const loop = (contract: string, head: string, body: string) =>
  `${functions}/** @ensures ${contract} */\nexport function f${head} { ${body} }\n`;

test.each([
  [
    'a scan',
    'result === a.length || a[result]!.length === 0',
    '(a: readonly string[]): number',
    'let i = 0; while (i < a.length && len(a[i]!) > 0) { i++; } return i;',
  ],
  [
    'a for loop',
    'result === a.length || a[result]!.length === 0',
    '(a: readonly string[]): number',
    'let i = 0; for (; i < a.length && len(a[i]!) > 0; i++) {} return i;',
  ],
  [
    'a precondition from the left side and a fact in the body',
    'result <= 0n || result === n || result >= 3n',
    '(n: bigint): bigint',
    'let k = n;\n/** @invariant k >= 3n || k === n\n * @decreases k */\nwhile (k > 3n && less(k) >= 3n) { k = less(k); } return k;',
  ],
  ['a throw', 'result === 5n', '(): bigint', 'let i = 0n; while (i < 5n && small(i) > 0n) { i++; } return i;'],
  ['a trusted function', 'result === 10', '(): number', 'let i = 0; while (i < 10 && some() >= 0) { i++; } return i;'],
  [
    'a parser',
    'result <= 10',
    '(s: string): number',
    'let i = 0; while (i < 10 && i < parseInt(s)) { i++; } return i;',
  ],
  [
    'library functions',
    'result <= 10',
    '(d: Date, v: DataView): number',
    'let i = 0; while (i < 10 && Math.random() < 0.5 && Date.now() > 5 && d.getFullYear() > 1990) { i++; } while (i < 5 && i < v.byteLength && v.getUint8(i) > 0) { i++; } return i;',
  ],
])('a condition can call %s', async (_, contract, head, body) => {
  const { verified, messages } = await check(loop(contract, head, body));
  expect(messages).toEqual([]);
  expect(verified).toContain('f');
});

const again = (call: string) =>
  `let i = 0; while (i < 10 && ${call} > 0.5) { i++; } return i === 10 || !(${call} > 0.5);`;
const boolean = '(): boolean';
test.each([
  [
    'a precondition',
    'true',
    '(n: bigint): boolean',
    'let i = 0n; while (less(n) > 3n && i < 5n) { i++; } return true;',
    'Precondition failed calling less',
  ],
  [
    'a precondition on the right of ||',
    'true',
    '(n: bigint): boolean',
    'let i = 0n; while (i < 5n && (n > 0n || less(n) > 3n)) { i++; } return true;',
    'Precondition failed calling less',
  ],
  ['a trusted function after the loop', 'result', boolean, again('some()'), 'Postcondition failed'],
  ['Math.random after the loop', 'result', boolean, again('Math.random()'), 'Postcondition failed'],
  [
    'the clock in the body',
    'result',
    boolean,
    'const t = Date.now(); let i = 0; while (i < 10 && Date.now() === t) { if (Date.now() !== t) return false; i++; } return true;',
    'Postcondition failed',
  ],
  [
    'an invariant with the call',
    'true',
    boolean,
    'let i = 0;\n/** @invariant some() >= 0\n * @decreases 10 - i */\nwhile (i < 10 && some() > 0.5) { i++; } return true;',
    'Calls inside contracts are unsupported',
  ],
  [
    'what a break leaves',
    'result === 5n',
    '(): bigint',
    'let i = 0n; while (i < 5n && small(i) > 0n) { i++; if (i === 2n) break; } return i;',
    'Postcondition failed',
  ],
  [
    'what throws',
    'result === 9n',
    '(): bigint',
    'let i = 0n; try { while (i < 9n && small(i) > 0n) { i++; } } catch { return 0n; } return i;',
    'Postcondition failed',
  ],
  [
    'an end',
    'false',
    '(n: bigint): bigint',
    'let i = 0n; while (i < 5n && less(6n) > 3n) { i++; } return i;',
    'Postcondition failed',
  ],
  [
    'an end that never comes',
    'true',
    boolean,
    'let i = 0;\n/** @invariant i >= 0\n * @decreases 10 - i */\nwhile (some() >= 0) { i++; } return true;',
    'Loop measure may be negative',
  ],
])('a call in a condition does not prove %s', async (_, contract, head, body, message) => {
  const { verified, messages } = await check(loop(contract, head, body));
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
});

test('a condition in a method cannot call a checked function', async () => {
  const contract = '/** @returns {number}\n * @ensures result <= 3 */\n';
  const { verified, messages } = await check(
    `/** @param {number} k
 * @returns {number}
 * @ensures result === 0 || result === 1 */
export function sign(k) { return k > 0 ? 1 : 0; }
export class Counter {
  constructor() { /** @type {number} */ this.n = 3; }
  /** @returns {number} */
  get() { return this.n; }
  ${contract}one() { let i = 0; while (i < 3 && this.get() > 0) { this.n = 0; i++; } return i; }
  ${contract}two() { let i = 0; while (i < 3 && sign(this.n) > 0) { this.n = 0; i++; } return i; }
  ${contract}three() {
    let i = 0;
    while (i < 3) { const v = sign(this.n); if (!(v > 0)) break; this.n = 0; i++; }
    return i;
  }
}
`,
    'js',
  );
  const refused = 'The condition of a loop in a method cannot call ';
  expect(messages).toEqual([
    expect.stringContaining(refused + 'this.get.'),
    expect.stringContaining(refused + 'sign.'),
  ]);
  expect(verified).toContain('Counter.three');
});
