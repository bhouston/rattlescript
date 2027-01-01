import { checker } from './adversarial-helpers.js';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each(['HTMLElement | SVGElement', 'Mover'])('style.filter on %s leaves array methods intact', async (type) => {
  await expectProofPair(
    {
      source: `type Mover = HTMLElement;
export function blur(element: ${type}, value: string): void { element.style.filter = value; }
/** @ensures target: result <= values.length */
export function subject(values: readonly number[]): number {
  return values.filter(value => value > 0).length;
}`,
      property: 'result <= values.length',
      replacement: 'result < values.length',
      witness: {},
    },
    (files) => verify(files, { contractsOnly: true, compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } }),
  );
});

const check = checker('style-filter-');
test.each([
  'interface Widget {style: { filter: string }}',
  'type Widget = HTMLElement; const proto = Array.prototype;',
])('keeps possible replacements for %s', async (declaration) => {
  const report = await check(
    `${declaration}
export function blur(element: Widget, value: string): void { element.style.filter = value; }
/** @ensures result <= values.length */
export function count(values: readonly number[]): number { return values.filter(x=>x>0).length; }`,
    { contractsOnly: true, compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } },
    'ts',
  );
  expect(report.diagnostics.some((d) => d.message.includes('method filter may be replaced'))).toBe(true);
});
