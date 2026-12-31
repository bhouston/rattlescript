import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  [
    `type Method = 'get' | 'post' | (string & Record<never, never>);
  /** @ensures target: result === method */
  export function subject(method: string): Method { return method; }`,
    'result === method',
  ],
  [
    `type Method = 'get' | 'post' | (string & {});
  /** @ensures target: result === (method === 'get') */
  export function subject(method: Method): boolean { return method === 'get'; }`,
    "result === (method === 'get')",
  ],
  [
    `/** @ensures target: result === value */
  export function subject<T extends string & { readonly tag: 'id' }>(value: string): T { return value as T; }`,
    'result === value',
  ],
])('compare string values in %s', async (source, property) => {
  await expectProofPair({ source, property, replacement: `!(${property})`, witness: {} });
});
