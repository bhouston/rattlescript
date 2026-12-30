import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-array-field-locals-');
const failed = 'Postcondition failed';
const run = async (ensures: string, body: string) => {
  const { verified, diagnostics } = await check(`export class Model {
    constructor() {
      /** @type {number[]} */
      this.weights = [];
    }
    /**
     * @param {readonly number[]} features
     * @param {Model} other
     * @returns {boolean}
     * @ensures ${ensures}
     */
    accepts(features, other) { ${body} }
  }`);
  return verified.length ? 'verified' : diagnostics.map((d) => d.message).join();
};

test('a const names an array field to read its length (#1670)', async () => {
  const body = 'const weights = this.weights; return features.length === weights.length;';
  expect(await run('result === (features.length === this.weights.length)', body)).toBe('verified');
  expect(await run('result === (features.length === 3)', body)).toBe(failed);
});

test('two fields can hold one array (#1670)', async () => {
  const body = 'const a = this.weights; const b = other.weights; return a === b;';
  expect(await run('!result || this.weights.length === other.weights.length', body)).toBe('verified');
  expect(await run('!result', body)).toBe(failed);
});

test('a const names an array field to read its elements (#1670)', async () => {
  const body = 'const weights = this.weights; return weights.length === 0 || weights.every((w) => w > 0);';
  expect(await run('result === this.weights.every((w) => w > 0)', body)).toBe('verified');
  expect(await run('result === this.weights.every((w) => w >= 0)', body)).toBe(failed);
});

test('the const keeps the array that the field had before (#1670)', async () => {
  const body = 'const weights = this.weights; this.weights = []; return weights.every((w) => w > 1);';
  expect(await run('result === old(this.weights.every((w) => w > 1))', body)).toBe('verified');
  expect(await run('result === this.weights.every((w) => w > 1)', body)).toBe(failed);
});

test.each([
  ['a push', 'weights.push(1); return weights.length > 0;'],
  ['an element', 'weights[0] = 1; return weights.length > 0;'],
  ['a length', 'weights.length = 0; return weights.length > 0;'],
  ['a write before a read of the elements', 'weights[0] = 1; return weights.every((w) => w > 0);'],
  ['another array in the field', 'this.weights = other.weights; return weights.every((w) => w > 0);'],
])('a change of the array is refused: %s (#1670)', async (_, rest) => {
  const result = await run('true', 'const weights = this.weights; ' + rest);
  expect(result).not.toBe('verified');
  expect(result).not.toBe('');
});
