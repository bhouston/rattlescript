import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const check: typeof verify = (files) => verify(files, { compilerOptions: dom });
const fixture = checker('fetch-inputs-');

test.each([
  ['Request', 'string', 'x.method'],
  ['RequestInit', 'boolean', "x.method === 'POST'"],
  ['Headers', 'boolean', "x.has('etag')"],
  ['FormData', 'boolean', "x.has('name')"],
  ['URLSearchParams', 'boolean', "x.has('page')"],
])('read %s in contracts and code', async (type, result, expr) => {
  const property = `result === (${expr})`;
  await expectProofPair(
    {
      source: `/** @ensures target: ${property} */
        export const subject = (x: ${type}): ${result} => ${expr};`,
      property,
      replacement: `result !== (${expr})`,
      witness: {},
    },
    check,
  );
});

test('forward a literal query through a call, keeping different names independent', async () => {
  const report = await fixture(
    `
    /** @ensures result === x.has('a') */
    export function hasA(x: FormData): boolean {return x.has('a')}
    /** @ensures result === data.has('a') */
    export function same(data: FormData): boolean {return hasA(data)}
    /** @ensures wrong: result === data.has('b') */
    export function different(data: FormData): boolean {return hasA(data)}
  `,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.verified).toEqual(['hasA', 'same']);
  expect(report.diagnostics).toMatchObject([
    { clause: 'wrong', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('reject invalid HTTP names', async () => {
  const report = await fixture(
    `/** @ensures true */
    export const invalid = (h: Headers): boolean => h.has('bad name');`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContain('Headers.has needs a valid HTTP field name');
});
