import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const check: typeof verify = (files) => verify(files, { compilerOptions: dom });
const fixture = checker('dom-params-');

test.each([
  [
    'path: SVGPathElement | null',
    'number',
    'path === null ? 0 : Math.max(0, path.getTotalLength() || 0)',
    'result >= 0',
    'result > 0',
  ],
  [
    'target: EventTarget | null',
    'boolean',
    "target instanceof Element && target.matches('svg')",
    'implies(target === null, !result)',
    'result',
  ],
  ['nodes: NodeListOf<ChildNode>', 'number', 'nodes.length', 'result === nodes.length', 'result > 0'],
  ['item: Item', 'boolean', 'item.e === undefined', 'result === (item.e === undefined)', '!result'],
])('project only the checked attributes of %s', async (params, result, body, property, replacement) => {
  await expectProofPair(
    {
      source: `interface Item {e?:HTMLElement; name:string}
      /** @ensures target: ${property} */
      export const subject=(${params}):${result}=>${body};`,
      property,
      replacement,
      witness: {},
    },
    check,
  );
});

test('a missing target cannot be used, and presence gives no guarantee about an element field', async () => {
  const report = await fixture(
    `interface Item {e?:HTMLElement}
    /** @ensures true */
    export const read=(item:Item):string=>item.e === undefined ? '' : item.e.id;
    /** @ensures true */
    export const length=(path:SVGPathElement|null):number=>path!.getTotalLength();`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(2);
});
