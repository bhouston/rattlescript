import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-returned-objects-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
async function check(source: string, extension = '.ts', options = {}) {
  const file = join(dir, `case${files++}${extension}`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], options);
  return {
    verified,
    messages: diagnostics.map((d) => d.message),
    counterexamples: diagnostics.map((d) => d.counterexample),
  };
}

const make = (
  type: string,
  claim = 'Object.is(result.x, x)',
  body = 'return { x };',
) => `/** @typedef {{ x: number }} P */
/** @typedef {{ readonly x: number }} R */

/**
 * @param {number} x
 * @returns {${type}}
 * @ensures ${claim}
 */
export function make(x) { ${body} }
`;

test.each(['P', 'R', '{ x: number }', '{ readonly x: number }'])(
  'JavaScript returns a new object of type %s (#1634)',
  async (type) => {
    for (const options of [{}, { isolated: true }]) {
      expect(await check(make(type), '.js', options)).toMatchObject({ verified: ['make'], messages: [] });
      const wrong = await check(make(type, 'result.x === x'), '.js', options);
      expect(wrong).toMatchObject({
        verified: [],
        messages: ['Postcondition failed'],
        counterexamples: [{ x: 'NaN' }],
      });
    }
  },
);

test('a result type written in place can have fields that a caller can change', async () => {
  const source = (value: string) => `import type { uint8 } from '@verifyscript/core';
export function make(x: number): { x: number; readonly name: string; inner: { y?: number } } {
  return { x, name: 'a', inner: {} };
}
/** @ensures result === ${value} */
export function use(x: number): number {
  const p = make(x);
  return p.x;
}
/** @ensures result.r === 300 */
export function wide(): { r: uint8 } { return { r: 300 }; }
`;
  // The contract of make says nothing about x, and 300 is no uint8.
  const { verified, messages } = await check(
    source('x').replace('export function make', '/** @ensures true */\nexport function make'),
  );
  expect(verified).toEqual(['make']);
  expect(messages).toHaveLength(2);
});

test('a write to a returned object is rejected', async () => {
  const { verified, messages } = await check(`/** @ensures result.x === 1 */
export function make(): { x: number } { return { x: 1 }; }
/** @ensures result === 1 */
export function change(): number {
  const p = make();
  p.x = 2;
  return p.x;
}
`);
  expect(verified).toEqual(['make']);
  expect(messages).toEqual([expect.stringMatching(/^p\.x is changed here/)]);
});

const forward = (type: string, body: string, claim = 'Object.is(result.x, x)') => `/**
 * @param {number} x
 * @returns {{ readonly x: number }}
 * @ensures Object.is(result.x, x)
 */
export function make(x) { return { x }; }

/**
 * @param {number} x
 * @returns {${type}}
 * @ensures ${claim}
 */
export function forward(x) { ${body} }
`;

test.each([
  ['{ readonly x: number }', 'return make(x);'],
  ['{ x: number }', 'return make(x);'],
  ['{ readonly x: number }', 'const p = make(x); return p;'],
  ['{ readonly x: number }', 'return x > 0 ? make(x) : { x };'],
])('a function of type %s returns the new object of a checked function: %s (#1632)', async (type, body) => {
  for (const options of [{}, { isolated: true }]) {
    expect(await check(forward(type, body), '.js', options)).toMatchObject({
      verified: ['make', 'forward'],
      messages: [],
    });
    const wrong = await check(forward(type, body, 'result.x === x'), '.js', options);
    expect(wrong).toMatchObject({
      verified: ['make'],
      messages: ['Postcondition failed'],
      counterexamples: [{ x: 'NaN' }],
    });
  }
});

test('a returned object has only the guarantees of the function that made it', async () => {
  const { verified, messages } = await check(`type R = { readonly x: number };
/** @ensures true */
export function vague(): { readonly x: number } { return { x: 1 }; }
/** @ensures result.x === 1 */
export function forward(): { readonly x: number } { return vague(); }
/** @ensures Object.is(result.x, p.x) */
export function same(p: R): { readonly x: number } { return p; }
/** @requires x > 0
 * @ensures result.x === x */
export function positive(x: number): { readonly x: number } { return { x }; }
/** @ensures true */
export function any(x: number): { readonly x: number } { return positive(x); }
/** @requires n >= 0
 * @ensures result.x === 0 */
export function loop(n: number): { readonly x: number } { return loop(n); }
`);
  expect(verified).toEqual(['vague', 'same', 'positive']);
  expect(messages.toSorted()).toEqual([
    'Postcondition failed',
    expect.stringMatching(/^Precondition failed calling positive/),
    'Recursive call to loop requires decreases',
  ]);
});
