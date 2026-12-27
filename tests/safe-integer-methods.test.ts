import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithEvidence, verifyWithTests } from '../packages/core/src/verify.js';

const options = { isolated: true, numericMode: 'safe-integer' } as const;
const directory = mkdtempSync(join(tmpdir(), 'rattlescript-safe-integer-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
writeFileSync(join(directory, 'limits.js'), 'export const LIMIT = 7;\n');
const path = join(directory, 'point.js');

const point = (contract: string, body: string) =>
  `import { LIMIT } from './limits.js';
class Temporary {
  x = 0;
  /** @param {number} n */
  set(n) { this.x = n; return this; }
}
class Pair {
  /** @param {number} x */
  constructor(x) { this.x = x; }
}
export class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    /** @type {('low'|'high')} */
    this.level = 'low';
    /** @type {string} */
    this.name = '';
  }
  /** @param {number} n */
  set(n) { this.x = n; return this; }
  /** @param {Point} p */
  copy(p) { this.x = p.x; return this; }
  /** @param {number} i */
  at(i) { switch (i) { case 0: return this.x; case 1: return this.y; default: throw new Error('index'); } }
  /** @param {number} i @param {number} v */
  put(i, v) { switch (i) { case 0: this.x = v; break; case 1: this.y = v; break; default: throw new Error('index'); } return this; }
  notify() {}
  /** @param {number} n
   * @requires writesOnly(this.notify, this.y)
   * @ensures this.x === n
   */
  tell(n) { this.x = n; this.notify(); return this; }
  /** ${contract.split('; ').join('\n   * ')}
   */
  run(${[...contract.matchAll(/@param \{[^}]*\} (\w+)/g)].map((m) => m[1]).join(', ')}) { ${body} }
}
/** @scratch */
const one = new Temporary();
/** @scratch */
const two = new Temporary();
/** @fixed x */
const fixed = new Pair(3);
`.replaceAll(/^( *)\/\*\* (@param .*) (@param .*) \*\//gm, '$1/** $2\n$1 * $3 */');

const n = '@param {number} n; ';
test.each([
  ['a constant of a module', '@ensures result > ', '6', '7', 'return LIMIT;'],
  [
    'a component that is read',
    n + '@requires n === 1 && this.y === 4; @ensures result === ',
    '4',
    '5',
    'return this.at(n);',
  ],
  ['a component that is written', n + '@requires n === 1; @ensures this.y === ', '5', '4', 'return this.put(n, 5);'],
  [
    'temporaries that differ',
    '@ensures result === ',
    '2',
    '1',
    'one.set(1); two.set(2); if (one === two) return 1; return two.x;',
  ],
  [
    'implies',
    '@requires implies(this.x > 0, this.y === 3) && this.x === 1; @ensures result === ',
    '3',
    '4',
    'return this.y;',
  ],
  ['a loop of calls', '@ensures this.x > ', '1', '2', 'for (let i = 0; i < 3; i++) { this.set(i); } return this;'],
  [
    'a result of two branches',
    n + '@ensures result === ',
    '(n > 0 ? 1 : 2)',
    '1',
    'let r = 0; if (n > 0) { r = 1; } else { r = 2; } return r;',
  ],
  ['a listed string', '@ensures this.level === ', "'high'", "'low'", "this.level = 'high'; return this;"],
  [
    'a string at entry',
    '@snapshot before = this.name; @ensures result === ',
    '(before === this.name)',
    'false',
    'return this.name === this.name;',
  ],
  [
    'a search that succeeds',
    n + '@ensures result === ',
    '(n === 0 || n === 1)',
    '(n === 0)',
    'for (let i = 0; i < 2; i++) { if (n === i) return true; } return false;',
  ],
  [
    'a search that fails',
    n + '@ensures result === ',
    '(n !== 0 && n !== 1)',
    '(n !== 0)',
    'for (let i = 0; i < 2; i++) { if (n === i) return false; } return true;',
  ],
  [
    'a notification',
    n + '@requires writesOnly(this.notify, this.y); @ensures this.',
    'x === n',
    'y === old(this.y)',
    'return this.tell(n);',
  ],
  [
    'a write after an early return',
    '@ensures this.x === (this.y > 0 ? ',
    'old(this.x) : 1)',
    '1 : 1)',
    'if (this.y > 0) return false; this.x = 1; return true;',
  ],
  ['a second object', '@param {Point} p; @ensures this.x === ', 'old(p.x)', 'old(this.x)', 'return this.copy(p);'],
  ['a constant object', '@ensures result === ', '3', '4', 'return fixed.x;'],
  [
    'a write through an alias',
    '@param {Point} p; @requires p.x < 9 && p.x > 0; @ensures p.x === old(p.x) + 1 && this.x === ',
    '(p === this ? old(this.x) + 1 : old(this.x))',
    'old(this.x)',
    'p.x++; return this;',
  ],
  ['a new object', n + '@ensures result === ', 'n', '0', 'const p = new Pair(n); return p.x;'],
])('%s', async (_, contract, right, wrong, body) => {
  writeFileSync(path, point(contract + right, body));
  expect(await verify([path], options)).toEqual({ verified: ['Point.tell', 'Point.run'], diagnostics: [] });
  writeFileSync(path, point(contract + wrong, body));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('a counterexample becomes a test of the original method', async () => {
  writeFileSync(
    path,
    `export class Point {
  x = 0;
  /** @param {number} v
   * @ensures this.x === old(this.x)
   */
  set(v) { this.x = v; return this; }
}`,
  );
  const report = await verifyWithTests([path], join(directory, 'point.test.mjs'), options);
  expect(report.generation).toMatchObject({ generated: 1, reasons: [] });
});

test.each([
  ['a temporary without a value', 'return one.y;', 'The field y can have no value here'],
  ['two zeros', 'return Object.is(this.x, 0);', 'Unsupported library method ObjectConstructor.is'],
  ['a sum that is not a safe integer', 'this.x++; return this;', 'Unsafe integer arithmetic'],
  ['a fraction', 'this.x = 0.5; return this;', 'Only safe integer literals are supported. Try --float64'],
])('rejects %s', async (_, body, message) => {
  writeFileSync(path, point('@ensures true', body));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe(message);
});

test('the evidence says that a method assumes safe integers', async () => {
  writeFileSync(path, point(n + '@ensures this.x === n', 'this.x = n; return this;'));
  const { evidence } = await verifyWithEvidence([path], options);
  expect(evidence.length).toBeGreaterThan(0);
  for (const each of evidence)
    expect(each).toMatchObject({ numericMode: 'safe-integer', defaultNumber: 'safe-integer' });
});

test('a setter with a guard in parentheses and a block', async () => {
  const setter = (claim: string) => `class Flag {
  /** @param {number} v
   * @requires this.version > 0 && this.version < 9
   * @ensures this.version === ${claim}
   */
  set value(v) { if ((v > 0)) { this.version++; } }
}`;
  writeFileSync(path, setter('(v > 0 ? old(this.version) + 1 : old(this.version))'));
  expect(await verify([path], options)).toEqual({ verified: ['Flag.set.value'], diagnostics: [] });
  writeFileSync(path, setter('old(this.version)'));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('an isolated check in mixed mode reports each class with contracts and checks the functions', async () => {
  const body = `  /** @ensures result === 1 */\n  one() { return 1; }\n}\n`;
  writeFileSync(
    path,
    `class A {\n${body}class B extends A {\n${body}class Plain {}\n/** @ensures result === 1 */\nfunction one() { return 1; }\n`,
  );
  const message = (name: string) =>
    `Isolated checks do not support classes in mixed mode, so ${name} is not checked. Remove --mixed`;
  expect(await verify([path], { isolated: true, numericMode: 'mixed' })).toEqual({
    verified: ['one'],
    diagnostics: [
      { file: path, line: 1, column: 7, message: message('A') },
      { file: path, line: 5, column: 7, message: message('B') },
    ],
  });
});

test.each([
  ['a stored value', 'this.x === ', 'n', 'n + 1', 'this.x = n; return this;'],
  ['another field', 'this.y === ', 'old(this.y)', 'n', 'this.x = n; return this;'],
  ['a guarded write', 'this.x >= ', '0', '1', 'if (n > 0) { this.x = n; } else { this.x = 0; } return this;'],
])('a linear certificate covers %s', async (_, left, right, wrong, body) => {
  const certified = { ...options, requireCertificates: true };
  const only = (claim: string) =>
    `class C {\n  constructor() { this.x = 0; this.y = 0; }\n  /** @param {number} n\n   * @requires n < 9\n   * @ensures ${claim}\n   */\n  run(n) { ${body} }\n}`;
  writeFileSync(path, only(left + right));
  expect(await verify([path], certified)).toEqual({ verified: ['C.run'], diagnostics: [] });
  writeFileSync(path, only(left + wrong));
  expect((await verify([path], certified)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('a nullable field in the safe-integer mode', async () => {
  const cell = (body: string) =>
    `class C {\n  constructor() {\n    /** @type {number|null} */\n    this.n = null;\n  }\n  /** @ensures result === (this.n === 0) */\n  f() { return ${body}; }\n}`;
  writeFileSync(path, cell('this.n === 0'));
  expect(await verify([path], options)).toEqual({ verified: ['C.f'], diagnostics: [] });
  // Object.is tells the two zeros apart.
  writeFileSync(path, cell('Object.is(this.n, 0)'));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe(
    'Unsupported library method ObjectConstructor.is',
  );
});
