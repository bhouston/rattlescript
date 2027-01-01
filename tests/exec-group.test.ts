import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1727 isolated=%s', async (isolated) => {
  const file = join(dir, '1727.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {number}
 * @ensures !Number.isNaN(result)
 */
export function hours(text) {
  const match = /^UTC([+-]\d{1,2})$/.exec(text);
  return match ? parseInt(match[1], 10) : 0;
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test.each([false, true])('exec keeps the interior and requires a match %s', async (isolated) => {
  for (const [name, pattern, body, claim] of [
    ['interior', '/^x([A-Z]+)!$/', 'm?m[1]:""', 'implies(text === "xAB!", result === "AB")'],
    ['unchecked', '/^(a)$/', 'm[1]', 'result === text'],
    ['optional', '/^(a)?$/', 'm?m[1]:text', 'result === text'],
    ['wrong', '/^x(.*)$/', 'm?m[1]:text', 'result === text'],
  ] as const) {
    const file = join(dir, name + '.js');
    writeFileSync(
      file,
      `/** @param {string} text
  * @returns {string}
  * @ensures ${claim} */
 export function f(text){const m=${pattern}.exec(text);return ${body};}`,
    );
    const report = await verify([file], { isolated });
    expect(report.verified, name).toEqual(name === 'interior' ? ['f'] : []);
    expect(report.diagnostics.length, name).toBe(name === 'interior' ? 0 : 1);
  }
});

const date = 'const m = s.match(/^([0-9]{4})-([0-9]{2})$/);';
describe.each([false, true])('groups of a match, isolated=%s', (isolated) => {
  const run = async (body: string, claim: string) => {
    const file = join(dir, 'groups.js');
    writeFileSync(
      file,
      `const day = /^(\\d{2})\\.$/;
/** @param {string} s
 * @returns {string}
 * @ensures ${claim} */
export function f(s) { ${body} }`,
    );
    const report = await verify([file], { isolated });
    return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
  };
  test.each([
    [
      `${date} return m ? m[1] : '';`,
      "implies(s === '2020-01', result === '2020')",
      "implies(s === '2020-01', result === '01')",
    ],
    [`${date} return m === null ? '' : m[2];`, "result === '' || s.endsWith('-' + result)", "result !== '01'"],
    [`${date} if (!m) return ''; return m[0];`, "result === '' || result === s", 'result === s'],
    [`${date} return m?.[1] ?? '';`, "result === '' || result.length === 4", "result !== ''"],
    [
      "const m = /^(a+)(b)/.exec(s); return m ? (m[1] ?? '') : 'a';",
      "s.includes(result) || result === 'a'",
      's.includes(result)',
    ],
    ["const m = /a+b/.exec(s); return m ? m[0] : '';", 's.includes(result)', "result !== ''"],
    [
      "const m = /-(\\d\\d)$/.exec(s); return m ? m[1] : '00';",
      's.endsWith(result) || result === "00"',
      "result === '00'",
    ],
    [`return s.replace(/^"(.+)"$/, '$1');`, `implies(s === '"a"', result === 'a')`, 'result.length < s.length'],
    [
      "return s.replace(/^(\\d)(\\d)$/, '$2-$01$$$&');",
      "implies(s === '12', result === '2-1$12')",
      "implies(s === '12', result === '1-2$12')",
    ],
    [
      "return s.replace(/\\.(js|ts)$/, '-$1');",
      "implies(s === 'a.ts', result === 'a-ts')",
      "implies(s === 'a.ts', result === 'a.ts')",
    ],
    ["return s.replace(/^(a+)b/g, 'x');", "implies(s === 'ab', result === 'x')", 'result !== s'],
    [
      "return s.replace(/^0\\.?0*|\\./, '');",
      "implies(s === '0.5', result === '5') && implies(s === '1.5', result === '15')",
      "!result.includes('.')",
    ],
    ['return s.replace(/^a|^b|c/, s);', "implies(s === 'bc', result === 'bcc')", 'result === s'],
    ["return s.replace(/a|bc/, '$&');", 'result === s', 'result !== s'],
    ["return s.replace(/^a|bc/g, '');", 'result.length <= s.length', "!result.startsWith('a')"],
    ["const m = s.match(/^(a)?b$/); return m?.[1] ?? '';", 's.includes(result)', 'result === s'],
    ["const m = s.match(/^(a)?b$/); return m ? m[1] : '';", undefined, 'string|undefined'],
    ['const m = s.match(/^(a)b$/); return m[1];', undefined, "'m' is possibly 'null'"],
    ["const m = s.match(/^(a)b$/); return m ? m[2] : '';", undefined, 'string|undefined'],
    ["const m = s.match(/^(a)b$/g); return m ? m[1] : '';", undefined, 'Array index out of bounds'],
  ] as [string, string | undefined, string][])('%s', async (body, claim, wrong) => {
    if (claim === undefined) {
      const { verified, messages } = await run(body, 'true');
      expect(verified).toEqual([]);
      expect(messages.join('\n')).toContain(wrong);
      return;
    }
    expect(await run(body, claim)).toEqual({ verified: ['f'], messages: [] });
    const refuted = await run(body, wrong);
    expect(refuted.verified).toEqual([]);
    // The input of a counterexample can be too hard to find.
    expect(refuted.messages.join('\n')).toMatch(/^(Postcondition failed|Inconclusive solver result)/);
  });
  if (!isolated)
    test('of a constant pattern', async () => {
      const body = "const m = s.match(day); return m ? m[1] : '';";
      expect((await run(body, "implies(s === '07.', result === '07')")).verified).toEqual(['f']);
      expect((await run(body, "result === ''")).messages).toEqual(['Postcondition failed']);
    });
});

test('a sign without a digit can parse as NaN', async () => {
  const file = join(dir, 'sign.js');
  writeFileSync(
    file,
    `/** @returns {number}
 * @ensures !Number.isNaN(result) */
 export function f(){return parseInt("-",10);}`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('an optional read of the whole match distinguishes no match from an empty match', async () => {
  const file = join(dir, 'first-line.ts');
  for (const [pattern, op] of [
    ['/\\S.{0,4}/', '==='],
    ['/^$/', '!=='],
  ] as const) {
    const source = `/** @ensures target: text !== "" || result ${op} undefined */
export const getFirstLine = (text:string) => ${pattern}.exec(text)?.[0];`;
    writeFileSync(file, source);
    expect(await verify([file])).toMatchObject({ verified: ['getFirstLine'], diagnostics: [] });
    writeFileSync(file, source.replace('result ' + op, 'result ' + (op === '===' ? '!==' : '===')));
    expect((await verify([file])).diagnostics).toMatchObject([
      { line: 1, clause: 'target', message: 'Postcondition failed', counterexample: { text: expect.any(String) } },
    ]);
  }
});

test('a capture is not the whole text of an optional exec', async () => {
  const file = join(dir, 'optional-group.ts');
  writeFileSync(
    file,
    `/** @ensures result === undefined */
export function group(text:string) { return /(a)/.exec(text)?.[1]; }`,
  );
  expect((await verify([file])).diagnostics).toMatchObject([
    { message: expect.stringContaining('Optional chaining is unsupported') },
  ]);
});
