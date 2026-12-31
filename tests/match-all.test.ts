import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-match-all-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(code: string, extension = 'ts', options = {}) {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, messages: diagnostics.map((d) => d.message), diagnostics };
}
const start = 'const it = value.matchAll(/`+/g);';
const f = (ensures: string, body: string, result = 'boolean', name = 'subject') =>
  `/** @ensures target: ${ensures} */\nexport function ${name}(value: string): ${result} { ${body} }\n`;

test('the first read says whether there is a run', async () => {
  await expectProofPair({
    source: f("result === value.includes('`')", `${start} return !it.next().done;`),
    property: "result === value.includes('`')",
    replacement: 'result',
    witness: { $result: 'false' },
  });
});

const three = `const it = '\`a\`\`\`'.matchAll(/\`+/g);
  const a = it.next(); const b = it.next(); const c = it.next(); const d = it.next();
  if (a.done || b.done || !c.done || !d.done) return 0;
  return a.value[0].length * 10 + b.value[0].length;`;
test('reads go through the runs in order, and the iterator stays done', async () => {
  await expectProofPair({
    source: f('result === 13', three, 'number'),
    property: 'result === 13',
    // What it would be if every run had one backtick.
    replacement: 'result === 11',
    witness: { $result: '13' },
  });
});

test('a run can be longer than one', async () => {
  const body = `${start} const m = it.next(); return m.done ? 0 : m.value[0].length;`;
  const { verified, diagnostics } = await check(f('result <= 1', body, 'number'));
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', clause: 'target' }]);
  const { value, $result } = diagnostics[0]!.counterexample!;
  const [run] = (JSON.parse(value!) as string).match(/`+/)!;
  expect(run.length).toBeGreaterThan(1);
  expect($result).toBe(String(run.length));
});

test('verifies other ways to read an iterator', async () => {
  const bodies: [ensures: string, body: string, result: string][] = [
    ["result === '' || value.includes(result)", `${start} return it.next().value?.[0] ?? '';`, 'string'],
    ['result', `${start} const m = it.next(); return m.done || /^\`+$/.test(m.value[0]);`, 'boolean'],
    ["result || value.includes('`')", `${start} it.next(); return it.next().done === true;`, 'boolean'],
    ['result === 2', "const it = 'aaa'.matchAll(/a{1,2}/g); return it.next().value![0].length;", 'number'],
    // Each branch leaves the same place.
    [
      'result',
      "const it = 'aXbX'.matchAll(/X/g); if (value) it.next(); else { const m = it.next(); if (m.done) return false; } if (it.next().done) return false; return it.next().done === true;",
      'boolean',
    ],
    // Two iterators with one name.
    [
      'result',
      "const it = 'X'.matchAll(/X/g); { const it = ''.matchAll(/X/g); if (!it.next().done) return false; } return !it.next().done;",
      'boolean',
    ],
  ];
  const report = await check(bodies.map(([a, b, c], k) => f(a, b, c, `f${k}`)).join(''));
  expect(report).toMatchObject({ verified: bodies.map((_, k) => `f${k}`), messages: [] });
}, 60_000);

test('reads an iterator in a method', async () => {
  const cls = (ensures: string) => `export class Text {
  constructor() {
    /** @type {string} */
    this.value = '';
  }
  /** @returns {boolean}
   * @ensures ${ensures} */
  any() { const it = this.value.matchAll(/\`+/g); const m = it.next(); return !m.done; }
}`;
  expect(await check(cls("result === this.value.includes('`')"), 'js', { isolated: true })).toMatchObject({
    verified: ['Text.any'],
    messages: [],
  });
  const { verified, messages } = await check(cls('result'), 'js', { isolated: true });
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Postcondition failed']);
});

test.each([
  // A read moves the iterator, also in a loop and in one of two branches.
  ["result === value.includes('`')", `${start} it.next(); return !it.next().done;`, 'Postcondition failed'],
  [
    'result',
    `${start} let same = true; for (let i = 0; i < 3; i++) { const m = it.next(); same = !m.done; } return same;`,
    'Postcondition failed',
  ],
  ['result', "const it = 'X'.matchAll(/X/g); if (value) it.next(); return !it.next().done;", 'Postcondition failed'],
  ['result', `${start} return it.next().value![0] !== '';`, 'The iterator can be done here'],
  // A run of a pattern that is not maximal can touch the next one.
  [
    '!result',
    "const it = value.matchAll(/a{1,2}/g); const m = it.next(); return !m.done && value.startsWith(m.value[0] + 'a');",
    'Postcondition failed',
  ],
])(
  'rejects %s for %s',
  async (ensures, body, message) => {
    const report = await check(f(ensures, body));
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toContain(message);
  },
  60_000,
);

const done = 'return !it.next().done;';
const using = 'can be used only in it.next()';
test.each([
  // The iterator.
  ['const it = value.matchAll(/`+/);' + done, 'matchAll throws a TypeError without the g flag'],
  ['const it = value.matchAll(/`*/g);' + done, 'a pattern that can match an empty string'],
  ['const it = value.matchAll(/`?/g);' + done, 'a pattern that can match an empty string'],
  ['const it = value.matchAll(/a{0}/g);' + done, 'a pattern that can match an empty string'],
  ['const it = value.matchAll(/^a+/g);' + done, 'without ^ and $'],
  ['const it = value.matchAll(/a+$/g);' + done, 'without ^ and $'],
  ['const it = value.matchAll(/a+/gy);' + done, 'the y flag'],
  ['const it = value.matchAll(/a+/gm);' + done, 'the m flag'],
  ['const it = value.matchAll(/a+?/g);' + done, 'a lazy quantifier'],
  ['const it = value.matchAll(/a|b/g);' + done, 'alternatives'],
  ['const it = value.matchAll(/(a|bc)/g);' + done, 'a group'],
  [
    'const it = value.matchAll(/\\ba/g);' + done,
    'backreferences, lookahead, lookbehind, word boundaries and anchors inside the pattern',
  ],
  ["const it = value.matchAll(new RegExp('a', 'g'));" + done, 'needs a regular expression literal in the call'],
  [
    'const re = /a/g; re.lastIndex = 1; const it = value.matchAll(re);' + done,
    'Unsupported expression: RegularExpressionLiteral',
  ],
  ['const it = value.matchAll(stateful);' + done, 'stateful is a regular expression that other code could change'],
  [
    'const it = value.matchAll(Object.assign(/a/g, { lastIndex: 1 }));' + done,
    'needs a regular expression literal in the call',
  ],
  [
    'const it = value.matchAll({ [Symbol.matchAll]: () => [][Symbol.iterator]() } as any);' + done,
    'needs a regular expression literal in the call',
  ],
  ['let it = value.matchAll(/a/g);' + done, 'matchAll is supported only as the value of a const'],
  ['const it = value.matchAll(/a/g), m = it.next(); return !m.done;', 'matchAll is supported only as'],
  ['return !value.matchAll(/a/g).next().done;', 'matchAll is supported only as the value of a const'],
  ['for (const m of value.matchAll(/a/g)) return true; return false;', 'for...of is only supported over'],
  // Its uses.
  [start + 'const other = it; other.next();' + done, using],
  [start + 'Array.from(it);' + done, using],
  [start + 'const o = { it }; o.it.next();' + done, using],
  [start + 'const all = [...it]; return all.length > 0;', using],
  [start + 'for (const m of it) return true; return false;', using],
  [start + 'const read = () => it.next();' + done, using],
  [start + 'const { next } = it;' + done, using],
  [start + 'const same = it[Symbol.iterator]();' + done, using],
  [start + 'return typeof it === "object";', using],
  [start + '\n/** @assert it !== null */\n' + done, using],
  // Where next() can be.
  [start + "return value === '' || !it.next().done;", 'Call next() where it always runs once'],
  [start + 'return value ? !it.next().done : false;', 'Call next() where it always runs once'],
  [start + 'let n = 9; while (n > 0 && !it.next().done) n--; return n > 0;', 'Call next() where it always runs once'],
  [start + 'try { it.next(); } catch { return false; }' + done, 'Call next() where it always runs once'],
  [
    start + "const [a = it.next().done ? '1' : '2'] = value.split(',');" + done,
    'Call next() where it always runs once',
  ],
  [start + '\n/** @assert !it.next().done */\n' + done, 'Call next() where it always runs once'],
  // Its result.
  [start + 'let m = it.next(); return !m.done;', 'Name the result of next() in a const'],
  [start + 'const { done } = it.next(); return !done;', 'Name the result of next() in a const'],
  [start + 'const m = it.next(); return !m.done && m.value.index > 0;', 'Read the result of next() only as'],
  [start + 'const m = it.next(); return !m.done && m.value.length > 0;', 'Read the result of next() only as'],
  [start + 'const m = it.next(); return !m.done && m.value[1] !== undefined;', 'Read the result of next() only as'],
  [start + 'const m = it.next(); const same = m; return !same.done;', 'Read the result of next() only as'],
])('does not support %s', async (body, message) => {
  const report = await check('const stateful = /a/g;\n' + f('true', body));
  expect(report.verified, body).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
  // A type error would hide what the verifier says.
  expect(report.messages.join('\n')).not.toMatch(/TS\d/);
});

test.each([
  'String.prototype.matchAll = () => [][Symbol.iterator]() as any;',
  'RegExp.prototype[Symbol.matchAll] = () => [][Symbol.iterator]() as any;',
  'RegExp.prototype.exec = () => null;',
  'Object.getPrototypeOf(/a/g[Symbol.matchAll]("")).next = () => ({ done: true, value: undefined });',
])('does not trust an iterator after %s', async (code) => {
  const { verified } = await check(code + '\n' + f("result === value.includes('`')", start + done));
  expect(verified).toEqual([]);
});
