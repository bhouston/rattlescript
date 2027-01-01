import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const check: typeof verify = (files) => verify(files, { compilerOptions: dom });
const fixture = checker('browser-return-');

test.each([200, 204, 404, 599])('return a response with status %i', async (status) => {
  const args = status === 200 ? '' : `${status === 204 ? 'null' : "'error'"}, {status:${status}}`;
  const property = `result.status === ${status}`;
  expect(new Response(status === 204 ? null : 'error', { status }).status).toBe(status);
  await expectProofPair(
    {
      source: `/** @ensures target: ${property} */
    export const subject=():Response=>new Response(${args});`,
      property,
      replacement: `result.status !== ${status}`,
      witness: {},
    },
    check,
  );
});

test('an empty string gives no element', async () => {
  await expectProofPair(
    {
      source: `/** @ensures target: text !== '' || result === null */
    export const subject=(text:string):HTMLElement|null=>{
      if(text==='') return null;
      const mark=document.createElement('mark');
      mark.textContent=text;
      return mark;
    };`,
      property: "text !== '' || result === null",
      replacement: 'result !== null',
      witness: { text: '""' },
    },
    check,
  );
});

test.each([
  ["new Response('x',{status:204})", 'needs a null body'],
  ['new Response(null,{status:199})', 'from 200 through 599'],
  ['new Response(null,{status:600})', 'from 200 through 599'],
  ['new Response(null,{status:s})', 'only a literal status'],
])('reject unsupported Response initializer %s', async (value, why) => {
  const report = await fixture(
    `/** @ensures true */
    export const bad=(s:number):Response=>${value};`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.diagnostics[0]?.message).toContain(why);
});

test('custom elements can run user code', async () => {
  const report = await fixture(
    `/** @ensures result !== null */
    export function bad():HTMLElement|null {
      const item=document.createElement('custom-tag'); return item;
    }`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.diagnostics[0]?.message).toContain('plain HTML tag');
});
