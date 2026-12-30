// `@typedef {object} T` with a `@property` tag for each field (#1868).
import { expect, test } from 'vitest';
import type { Options } from '../packages/core/src/verify.js';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-property-tags-');
const modes: Options[] = [{}, { isolated: true }];
const types = `/**
 * @typedef {object} Point
 * @property {number} x The first coordinate
 * @property {string} [name]
 */
/**
 * @typedef {Object} Line
 * @prop {Point} from
 * @prop {readonly number[]} parts
 * @prop {number=} width
 * @prop {string | null} label
 */
/**
 * @typedef {object} Box
 * @property {object} size
 * @property {number} size.width
 * @property {boolean} [size.fixed]
 */
`;

// Each program with a claim that holds and one that does not.
test.each<[what: string, params: string[], returns: string, body: string, right: string, wrong: string]>([
  ['a new object', ['{number} x'], 'Point', 'return { x };', 'Object.is(result.x, x)', 'result.x === x'],
  ['a field of a parameter', ['{Point} p'], 'number', 'return p.x;', 'Object.is(result, p.x)', 'result === p.x'],
  [
    'an optional field',
    ['{Point} p'],
    'string',
    "return p.name ?? '';",
    "p.name === undefined ? result === '' : result === p.name",
    'result === p.name',
  ],
  [
    'a field with an object',
    ['{Line} line'],
    'number',
    'return line.width === undefined ? line.from.x : 0;',
    'line.width !== undefined || Object.is(result, line.from.x)',
    'Object.is(result, line.from.x)',
  ],
  [
    'a field with an array',
    ['{Line} line'],
    'number',
    'return line.parts.length;',
    'result === line.parts.length',
    'result > 0',
  ],
  [
    'a field that can be null',
    ['{Line} line'],
    'boolean',
    'return line.label === null;',
    'result === (line.label === null)',
    '!result',
  ],
  [
    'nested tags',
    ['{Box} box'],
    'number',
    'return box.size.fixed ? 1 : box.size.width;',
    'box.size.fixed ? result === 1 : Object.is(result, box.size.width)',
    'Object.is(result, box.size.width)',
  ],
])('%s', async (_, params, returns, body, right, wrong) => {
  const names = params.map((param) => param.split(' ').at(-1)!);
  const source = (claim: string) =>
    `${types}/**\n${params.map((param) => ` * @param ${param}\n`).join('')} * @returns {${returns}}\n * @ensures ${claim}\n */\nexport function f(${names.join(', ')}) { ${body} }`;
  for (const options of modes) {
    const good = await check(source(right), options);
    expect(good.diagnostics).toEqual([]);
    expect(good.verified).toEqual(['f']);
    const bad = await check(source(wrong), options);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  }
});

test('a numeric type in a tag is an obligation of the caller', async () => {
  const report = await check(
    `/**
 * @typedef {object} Pixel
 * @property {uint8} red
 */
/**
 * @param {Pixel} p
 * @returns {number}
 * @ensures result >= 0 && result <= 255
 */
export function red(p) { return p.red; }
/**
 * @param {int} x
 * @returns {number}
 * @ensures true
 */
export function pass(x) { return red({ red: x }); }`,
    {},
  );
  expect(report.verified).toEqual(['red']);
  expect(report.diagnostics).toMatchObject([{ message: expect.stringContaining('Precondition failed calling red') }]);
});

test('an array of nested tags and nested @param tags are refused', async () => {
  const report = await check(
    `/**
 * @typedef {object} List
 * @property {object[]} rows
 * @property {number} rows.x
 */
/** @param {List} list
 * @returns {number}
 * @ensures true */
export function f(list) { return list.rows.length; }
/** @param {object} o
 * @param {number} o.x
 * @returns {number}
 * @ensures true */
export function g(o) { return o.x; }`,
    {},
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('Nested @param tags and an array of nested @property tags are unsupported'),
    expect.stringContaining('Nested @param tags and an array of nested @property tags are unsupported'),
  ]);
});
