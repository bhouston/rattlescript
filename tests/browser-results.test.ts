import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const check: typeof verify = (files) => verify(files, { compilerOptions: dom });
const fixture = checker('browser-results-');

test.each([
  ['atob(text)', "implies(text === '', result === '')"],
  ['decodeURI(text)', "implies(text === '', result === '')"],
  ['new URL(text).hostname', "implies(result === 'localhost', result.length === 9)"],
  ['crypto.randomUUID()', "typeof result === 'string'"],
  ['performance.now()', 'result >= 0'],
])('normal return of %s', async (expr, property) => {
  const param = expr.includes('text') ? 'text: string' : '';
  await expectProofPair(
    {
      source: `/** @ensures target: ${property} */
        export const subject = (${param}): ${expr === 'performance.now()' ? 'number' : 'string'} => ${expr};`,
      property,
      replacement: `!(${property})`,
      witness: {},
    },
    check,
  );
});

test('a failed URL parse can reach catch and independent samples can differ', async () => {
  const report = await fixture(
    `
    /** @ensures parsed: result */
    export function parse(text:string):boolean {
      try { const host = new URL(text).hostname; return true; } catch {return false;}
    }
    /** @ensures clock: result */
    export function now():boolean {
      const t=performance.now(); return t===performance.now();
    }
    /** @ensures uuid: result */
    export function uuid():boolean {
      const id=crypto.randomUUID(); return id===crypto.randomUUID();
    }`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.diagnostics.map((d) => [d.clause, d.message])).toEqual(
    ['parsed', 'clock', 'uuid'].map((name) => [name, 'Postcondition failed']),
  );
});

test('URL object results remain unsupported', async () => {
  const report = await fixture(
    `/** @ensures true */
    export const size=(text:string): number => new URL(text).searchParams.size;`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});
