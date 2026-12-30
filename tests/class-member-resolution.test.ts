import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-members-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean, ext = 'js') {
  const path = join(dir, 'example' + id++ + '.' + ext);
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}

const example1720 = `export class Span {
  start;
  constructor(config: any) {
    this.start = config.start;
  }

  /**
   * @requires Number.isFinite(+this.start)
   * @ensures result === (this.start === other.start)
   */
  sameStart(other: Span): boolean {
    return +this.start === +other.start;
  }
}
`;
test.each([true, false])(
  'A field set from a property of an any value is taken as a number without a message (isolated %s)',
  async (isolated) => {
    const result = isolated
      ? await check(
          example1720
            .replace('constructor(config: any)', '/** @param {any} config */\n constructor(config)')
            .replace('other: Span): boolean', 'other)')
            .replace('@requires', '@param {Span} other\n * @returns {boolean}\n * @requires'),
          true,
        )
      : await check(example1720, false, 'ts');
    expect(result.diagnostics[0]?.message).toContain('config.start');
  },
);
const example1722 = `export class Shape {
  /**
   * @param {string} s
   * @returns {boolean}
   * @ensures result === (s === "square")
   */
  static isSquare(s) {
    return s === "square";
  }
}

/**
 * @param {string[]} keys
 * @returns {Record<string, number>}
 */
export function countKeys(keys) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const key of keys) counts[key] = 1;
  return counts;
}
`;
test.each([true])(
  'A write to a calculated key of another object stops every static method of the file (isolated %s)',
  async (isolated) => {
    const result = await check(example1722, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
const example1734 = `export class Span {
  /** @param {number} length */
  constructor(length) {
    /** @type {number} */
    this.length = length;
  }

  /**
   * @returns {number}
   * @ensures Object.is(result, this.length)
   */
  size() {
    return this.length;
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "Span";
  }
}
`;
test.each([true, false])('Accept a class with a member that is named by a symbol (isolated %s)', async (isolated) => {
  const result = await check(example1734, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});

test.each(['let counts = {}', 'const counts = Shape'])(
  'a potential write through %s still blocks a static method',
  async (init) => {
    const result = await check(example1722.replace('const counts = {}', init), true);
    expect(result.diagnostics[0]?.message).toContain('computed write');
  },
);

test.each(['Symbol.for(key)', 'lookup("span")'])('reject a computed member named by %s', async (name) => {
  const result = await check(example1734.replace('Symbol.for("nodejs.util.inspect.custom")', name), true);
  expect(result.diagnostics[0]?.message).toContain('shadowed method');
});

test('a property of a typed numeric record can initialize a numeric field', async () => {
  const result = await check(example1720.replace('config: any', 'config: { start: number }'), false, 'ts');
  expect(result.diagnostics).toEqual([]);
});
