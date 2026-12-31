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

const example1728 = `export class Day {
  /** @param {number} ts */
  constructor(ts) {
    /** @type {number} */
    this.ts = ts;
  }

  /**
   * @returns {number}
   * @ensures Object.is(result, this.ts)
   */
  valueOf() {
    return this.ts;
  }

  /**
   * @param {Day} other
   * @returns {boolean}
   * @ensures result === (this.ts < other.ts)
   */
  isBefore(other) {
    return +this < +other;
  }
}
`;
test.each([true, false])('Compare objects by their valueOf (isolated %s)', async (isolated) => {
  const result = await check(example1728, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});
const example1729 = `class Zone {
  /** @returns {string} */
  get type() {
    return "none";
  }
}

export class SystemZone extends Zone {
  /**
   * @returns {string}
   * @ensures result === "system"
   */
  get type() {
    return "system";
  }

  /**
   * @param {Zone} other
   * @returns {boolean}
   * @ensures result === (other.type === "system")
   */
  equals(other) {
    return other.type === "system";
  }
}
`;
test.each([true, false])('Read a getter that a subclass overrides (isolated %s)', async (isolated) => {
  const result = await check(example1729, isolated, 'js');
  expect(result.verified).toContain('SystemZone.equals');
  if (isolated) expect(result.diagnostics).toEqual([]);
});

test('the dynamic getter value cannot be assumed to equal its base implementation', async () => {
  const result = await check(example1729.replace('result === (other.type === "system")', 'result === false'), true);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('an effectful override cannot stand for a stable value', async () => {
  const result = await check(example1729.replace('return "system";', 'this.n++; return "system";'), true);
  expect(result.verified).not.toContain('SystemZone.equals');
});
test('checks the valueOf contract before relying on it', async () => {
  const result = await check(example1728.replace('return this.ts;', 'return this.other;'), true);
  expect(result.verified).not.toContain('Day.isBefore');
});
test('the opposite comparison fails', async () => {
  const result = await check(example1728.replace('+this < +other', '+this > +other'), true);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('a primitive conversion hook takes priority over valueOf', async () => {
  const result = await check(
    example1728.replace('class Day {', 'class Day { [Symbol.toPrimitive]() { return 0; }'),
    true,
  );
  expect(result.verified).not.toContain('Day.isBefore');
});

test('retains the inferred number of a defaulted method parameter', async () => {
  const source = `export class Limits {
    /** @ensures implies(size <= 0, result) */
    fits(size: number, limit = Number.POSITIVE_INFINITY): boolean {
      return size <= 0 || size <= limit;
    }
  }`;
  expect(await check(source, false, 'ts')).toEqual({ verified: ['Limits.fits'], diagnostics: [] });
  expect((await check(source.replace(', result)', ', !result)'), false, 'ts')).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect(
    (await check(source.replace('limit = Number.POSITIVE_INFINITY', 'limit'), false, 'ts')).diagnostics.length,
  ).toBeGreaterThan(0);
});

test('refuses an infinity default read from a local object', async () => {
  const source = `const Number = {get POSITIVE_INFINITY(){ throw new Error(); }};
    export class Limits {
      /** @ensures result */
      fits(limit: number = Number.POSITIVE_INFINITY): boolean { return true; }
    }`;
  expect((await check(source, false, 'ts')).diagnostics.length).toBeGreaterThan(0);
});
