import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-table-search-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string) {
  const path = join(dir, 'array' + ++id + '.ts');
  writeFileSync(path, body);
  return verify([path]);
}

const patterns = `const KINDS: readonly (readonly [string, RegExp])[] = [
  ['number', /^[0-9]+$/],
  ['word', /^[a-z]+$/],
];

/** @ensures implies(text === '', result === 'other') */
export function kindOf(text: string): string {
  for (const [name, pattern] of KINDS) {
    if (pattern.test(text)) return name;
  }
  return 'other';
}
`;
const passes = `const PASSES = [(text: string): string => text, (text: string): string => text.trim()];

/** @ensures implies(a === b, result) */
export function matches(a: string, b: string): boolean {
  for (const pass of PASSES) {
    if (pass(a) === pass(b)) return true;
  }
  return false;
}
`;
test.each([
  [patterns, 'kindOf', "result === 'other'", "result === 'number'", 6],
  [passes, 'matches', ', result)', ', !result)', 3],
] as const)('search %#', async (source, name, property, falseProperty, line) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [] });
  expect((await check(source.replace(property, falseProperty))).diagnostics).toMatchObject([
    { line, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('the second pattern selects the second label', async () => {
  expect(
    (await check(patterns.replace("text === '', result === 'other'", "text === 'abc', result === 'word'"))).diagnostics,
  ).toEqual([]);
});
test('the second function can match after the first one missed', async () => {
  expect((await check(passes.replace('a === b', "a === 'a' && b === ' a'"))).diagnostics).toEqual([]);
});
test.each([
  patterns.replace('$/]', '$/g]'),
  patterns + '\nexport { KINDS };',
  patterns.replace('if (pattern.test(text))', 'pattern.compile(".*"); if (pattern.test(text))'),
  passes + '\nPASSES.pop();',
  passes + '\nconst alias = PASSES;',
])('rejects an escaping or mutable table %#', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/module constant/);
});

const records = `type Known = { text: string; key: string };
const FIRST: Known[] = [{ text: 'a', key: 'key.a' }];
const ALL: Known[] = [...FIRST, { text: 'b', key: 'key.b' }];

/** @ensures target: implies(text === 'a', result === 'key.a') */
export function keyOf(text: string): string | null {
  for (const known of ALL) {
    if (known.text === text) {
      return known.key;
    }
  }
  return null;
}`;
test('a search over a spread of literal records reads each row in order', async () => {
  expect(await check(records)).toMatchObject({ verified: ['keyOf'], diagnostics: [] });
  expect((await check(records.replace("result === 'key.a'", "result === 'key.b'"))).diagnostics).toMatchObject([
    { line: 5, clause: 'target', message: 'Postcondition failed', counterexample: { text: '"a"' } },
  ]);
});

test('the first matching row wins even when a later row has the same text', async () => {
  expect((await check(records.replace("text: 'b'", "text: 'a'"))).verified).toEqual(['keyOf']);
  expect(
    (await check(records.replace("text === 'a', result === 'key.a'", "text === 'b', result === 'key.b'"))).verified,
  ).toEqual(['keyOf']);
});

test.each([
  records + '\nexport { FIRST };',
  records + '\nFIRST[0].key = "changed";',
  records + '\nconst alias = ALL;',
  records + '\nfor (const row of ALL) row.key = "changed";',
  records + '\nfor (const row of ALL) { const alias = row; alias.key = "changed"; }',
  records.replace("key: 'key.a'", "get key() { return 'key.a'; }"),
  records.replace("text: 'a'", 'text: String(Math.random())'),
])('refuse a record spread that can change %#', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(
    /ALL is a module constant whose contents are unknown/,
  );
});
