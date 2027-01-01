import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { codePoint } from '../packages/ir/src/index.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-iterate-strings-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const loop = (step: string) => `let n = 0; for (const c of s) { ${step} } return n;`;
test.each([
  [loop("if (c !== ' ') break; n++;"), 'number', 'result >= 0 && result <= s.length', 'result === 0'],
  // A pair of surrogates is one element.
  [loop('n++;'), 'number', 'result <= s.length', 'result === s.length'],
  [loop('if (c.length > 1) return c.length;'), 'number', 'result === 0 || result === 2', 'result === 0'],
  // The loop visits the string that the name had before it.
  [loop('s = s + c; n++;'), 'number', 'result >= 0', 'result === 0'],
  [
    'return [...s].length;',
    'number',
    'implies(/^[a-z]*$/.test(s), result === s.length) && 2 * result >= s.length',
    'result === s.length',
  ],
  ['return [...s].length;', 'number', "implies(s === '\\ude00\\ud83d', result === 2)", 'result === 2'],
  [
    'const all = [...s]; return all.length;',
    'number',
    "implies(s === '', result === 0)",
    "implies(s === '', result === 1)",
  ],
  ["return [...s][0] ?? '';", 'string', 's.startsWith(result) && result.length <= 2', 'result.length <= 1'],
  ['return Array.from(s);', 'string[]', 'result.every((c) => s.includes(c))', 'result.every((c) => c.length === 1)'],
] as [body: string, result: string, claim: string, wrong: string][])(
  '%s',
  async (body, result, property, replacement) => {
    const source = `/** @ensures target: ${property} */\nexport function subject(s: string): ${result} { ${body} }\n`;
    await expectProofPair({ source, property, replacement, witness: {} });
  },
);

test('a string that can be undefined is no iterable', async () => {
  const path = join(root, 'missing.js');
  writeFileSync(
    path,
    '/** @param {string | undefined} s\n * @ensures true */\nexport function f(s) { let n = 0; for (const c of s) n++; return n; }\n',
  );
  expect((await verify([path])).verified).toEqual([]);
});

test('the pattern for the elements of a string finds those of its iterator', () => {
  const regex = new RegExp(codePoint.slice(1, -1), 'g');
  const units = ['', 'a', '\n', '\ud83d', '\ude00', '\u2028'];
  for (const a of units)
    for (const b of units)
      for (const c of units)
        for (const d of units) {
          const text = a + b + c + d;
          expect(text.match(regex) ?? []).toEqual(Array.from(text));
        }
});
