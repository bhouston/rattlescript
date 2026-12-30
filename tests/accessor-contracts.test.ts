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

const example1721 = `export class Settings {
  /**
   * @returns {number}
   * @ensures result === 60
   */
  static get cutoffYear() {
    return 60;
  }
}
`;
test.each([true, false])('Check static getters and setters (isolated %s)', async (isolated) => {
  const result = await check(example1721, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});
const example1730 = `export class Offset {
  /** @param {number} minutes */
  constructor(minutes) {
    /** @type {number} */
    this.minutes = minutes;
  }

  /**
   * @pure
   * @returns {string}
   * @ensures implies(this.minutes === 0, result === "UTC")
   */
  get name() {
    if (this.minutes === 0) return "UTC";
    return "other";
  }

  /**
   * @returns {string}
   * @ensures implies(this.minutes === 0, result === "UTC")
   */
  label() {
    return this.name;
  }
}
`;
test.each([true, false])(
  'Use the contract of a getter with an if statement in another method (isolated %s)',
  async (isolated) => {
    const result = await check(example1730, isolated, 'js');
    expect(result.diagnostics).toEqual([]);
    expect(result.verified.length).toBeGreaterThan(0);
  },
);
test('checks the parameter and body of a static setter', async () => {
  const src = `export class Settings {
    /** @param {number} v
      * @requires v === 60
      * @ensures v === 60 */
    static set cutoffYear(v) {}
  }`;
  expect(await check(src, true)).toEqual({ verified: ['Settings.set.cutoffYear'], diagnostics: [] });
  expect((await check(src.replace('@ensures v === 60', '@ensures v === 10'), true)).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  expect((await check(src.replace('(v) {}', '(v) { this.year = v; }'), true)).diagnostics[0]?.message).toContain(
    'static accessor',
  );
});

test('a false branch claim fails the getter and cannot prove a caller', async () => {
  const result = await check(example1730.replace('return "UTC"', 'return "GMT"'), true);
  expect(result.diagnostics.some((d) => d.message === 'Postcondition failed')).toBe(true);
  expect(result.verified).not.toContain('Offset.label');
});

test('a branch cannot run an arbitrary call', async () => {
  const result = await check(example1730.replace('return "UTC"', 'return external()'), true);
  expect(result.verified).not.toContain('Offset.label');
  expect(result.diagnostics.length).toBeGreaterThan(0);
});
