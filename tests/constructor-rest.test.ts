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
  return verify([path], { isolated });
}

const example1702 = `class Color {
    /** @param {readonly number[]} channels */
    constructor(...channels) {
        /** @type {readonly number[]} */
        this.channels = channels;
    }
}

/**
 * @param {number} v
 * @returns {Color}
 * @ensures result.channels.length === 3
 */
export function gray(v) {
    return new Color(v, v, v);
}
`;
test.each([true])('Support rest parameters in constructors (isolated %s)', async (isolated) => {
  const result = await check(example1702, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});

test('a rest array may be empty or follow fixed arguments', async () => {
  const prefixed = example1702
    .replace('@param {readonly', '@param {number} first\n     * @param {readonly')
    .replace('(...channels)', '(first,...channels)')
    .replace('=== 3', '=== 2');
  for (const program of [prefixed, example1702.replace('Color(v, v, v)', 'Color()').replace('=== 3', '=== 0')]) {
    expect((await check(program, true)).diagnostics).toEqual([]);
  }
});

test('checks the count and types of constructor arguments', async () => {
  const wrong = await check(example1702.replace('=== 3', '=== 2'), true);
  expect(wrong.diagnostics[0]?.message).toBe('Postcondition failed');
  for (const text of ['"red"', '...values']) {
    expect((await check(example1702.replace('v, v, v', text), true)).diagnostics.length).toBeGreaterThan(0);
  }
});
