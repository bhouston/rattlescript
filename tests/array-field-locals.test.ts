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

const change = async (ensures: string, body: string, requires = 'true') => {
  const { verified, diagnostics } = await check(`export class Model {
    constructor() {
      /** @type {number[]} */
      this.weights = [];
      /** @type {string[]} */
      this.names = [];
    }
    /** @returns {void} @ensures this.weights.length === 0 */
    clear() { this.weights = []; }
    /**
     * @param {Model} other
     * @returns {number}
     * @requires ${requires}
     * @ensures ${ensures}
     */
    change(other) { ${body} }
  }`);
  expect(verified).toContain('Model.clear');
  return verified.includes('Model.change') ? 'verified' : diagnostics.map((d) => d.message).join();
};

test('a method stores a new array in a field without a read of the elements (#1881)', async () => {
  const both = 'this.weights = []; this.names = []; return 0;';
  expect(await change('this.weights.length === 0 && this.names.length === 0', both)).toBe('verified');
  expect(await change('this.weights.length === 1', both)).toBe(failed);
  expect(await change('this.weights.length === 0', 'this.clear(); return 0;')).toBe('verified');
  const push = 'this.weights = []; this.weights.push(1); return 0;';
  expect(await change('this.weights.length === 1', push)).toBe('verified');
  expect(await change('this.weights.length === 0', push)).toBe(failed);
});

test('whoever holds the old array keeps it (#1881)', async () => {
  const held = 'const old = this.weights; this.weights = []; return old.length;';
  expect(await change('result === old(this.weights.length)', held)).toBe('verified');
  expect(await change('result === 0', held)).toBe(failed);
  // Both fields can hold one array.
  const shared = 'this.weights = []; return other.weights.length;';
  expect(await change('result === old(other.weights.length)', shared, 'other !== this')).toBe('verified');
  expect(await change('result === 0', shared, 'other !== this')).toBe(failed);
  const push = (before: string) => `${before} this.weights.push(1); return other.weights.length;`;
  const kept = 'result === old(other.weights.length)';
  expect(await change(kept, push('this.weights = [];'), 'other !== this')).toBe('verified');
  expect(await change(kept, push(''), 'other !== this && this.weights.length < 9')).toBe(failed);
});

test('the other object can be the receiver (#1881)', async () => {
  const other = 'other.weights = []; return 0;';
  expect(await change('this.weights.length === old(this.weights.length)', other, 'other !== this')).toBe('verified');
  expect(await change('this.weights.length === old(this.weights.length)', other)).toBe(failed);
  expect(await change('result === old(other.weights.length)', 'this.clear(); return other.weights.length;')).toBe(
    failed,
  );
});

test('only an empty array can be stored (#1881)', async () => {
  for (const value of ['[1]', 'other.weights', 'other.weights = []'])
    expect(await change('true', `this.weights = ${value}; return 0;`), value).not.toBe('verified');
});
