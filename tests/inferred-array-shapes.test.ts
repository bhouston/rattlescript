import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  [
    `/** @ensures target: result[0].length === 1 */
   export function subject(name: string) { return [[name]] }`,
    'result[0].length === 1',
  ],
  [
    `/** @requires names.length > 0
     * @ensures target: result[0].width === names[0].length */
   export function subject(names: readonly string[]) {
     return names.map((name) => ({ name, width: name.length }))
   }`,
    'result[0].width === names[0].length',
  ],
  [
    `/** @ensures target: result.length === names.length */
   export function subject(names: readonly string[]) {
     return names.map((name) => ({ name, width: name.length }))
   }`,
    'result.length === names.length',
  ],
  [
    `/** @ensures target: result.length === 1 */
   export function subject(name: string) {
     return [[name]]
   }`,
    'result.length === 1',
  ],
])('infer an array shape for %s', async (source, property) => {
  await expectProofPair({ source, property, replacement: `!(${property})`, witness: {} });
});
