import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-dictionary-queries-');

test('the size of a dictionary field has array bounds, even after more entries appear (#2716)', async () => {
  const source = `export class Node {
    #children: Record<string, Node> = {};
    name = '';
    /** @ensures target: result >= 0 && result <= 4294967295 */
    size(): number { return Object.keys(this.#children).length; }
  }`;
  const ok = await check(source, {}, 'ts');
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toEqual(['Node.size']);
  for (const claim of ['result === 0', 'result > 0']) {
    const bad = await check(source.replace('result >= 0 && result <= 4294967295', claim), {}, 'ts');
    expect(bad.diagnostics).toMatchObject([
      { message: 'Postcondition failed', line: 4, clause: 'target', counterexample: expect.any(Object) },
    ]);
  }
});

test('checking dictionary values can give either boolean (#2909)', async () => {
  const source = `/** @typedef {{name: string, range?: [number, number]}} Coord */
  export class Space {
    /** @param {Record<string, Coord>} coords */
    constructor(coords) { this.coords = coords; }
    /** @returns {boolean}
     * @ensures target: result || !result */
    isUnbounded() {
      return Object.values(this.coords).every((coord) => !('range' in coord));
    }
  }`;
  const ok = await check(source, {});
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toEqual(['Space.isUnbounded']);
  for (const claim of ['result', '!result']) {
    const bad = await check(source.replace('result || !result', claim), {});
    expect(bad.diagnostics).toMatchObject([
      { message: 'Postcondition failed', line: 6, clause: 'target', counterexample: expect.any(Object) },
    ]);
  }
  for (const other of [
    source.replace('Record<string, Coord>', 'Record<string, number>'),
    source.replace("!('range' in coord)", "'range' in coord"),
    source.replace('isUnbounded()', 'isUnbounded(Object)'),
  ]) {
    expect((await check(other, {})).verified).toEqual([]);
  }
});
