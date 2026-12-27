import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-labels-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string, extension = 'rts') {
  const path = join(dir, 'labels' + id++ + '.' + extension);
  writeFileSync(path, code);
  return path;
}

const native = `export function identity(x: bigint): bigint
  ensures result === x;
  ensures grows: result > x;
{ return x; }`;

test('keeps names in diagnostics and in the comments of successful builds', async () => {
  const path = fixture(native);
  const d = (await compile([path])).diagnostics[0];
  expect(d).toMatchObject({ file: path, line: 3, column: 18, clause: 'grows', message: 'Postcondition failed' });
  const valid = native.replace('result > x', 'result >= x');
  const report = await compile([fixture(valid + valid.replace('identity', 'another'))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs[0]!.javascript.match(/@ensures grows: result >= x/g)).toHaveLength(2);
  expect(report.outputs[0]!.declarations.match(/@ensures grows: result >= x/g)).toHaveLength(2);
});

test('rejects duplicate, malformed and empty named clauses', async () => {
  for (const source of [
    native.replace('ensures result', 'ensures grows: result'),
    native.replace('grows:', '123:'),
    native.replace('grows: result > x', 'grows:'),
  ]) {
    expect((await verify([fixture(source)])).diagnostics).toHaveLength(1);
  }
});

const js = `/** @param {bigint} x
 * @ensures same: result === x
 * @ensures grows: result > x
 */
export function identity(x) {return x;}`;

test('maps labeled JSDoc back to the original expression and preserves replay', async () => {
  const path = fixture(js, 'js');
  const report = await verifyWithTests([path], join(dir, 'test.mjs'));
  expect(report.diagnostics[0]).toMatchObject({ clause: 'grows', line: 3, column: 20 });
  expect(report.tests).toContain('identity');
  for (const isolated of [false, true]) {
    const nested = await verify([fixture(js.replace('same:', 'same: nested:'), 'js')], { isolated });
    expect(nested.diagnostics[0]?.message).toContain('Expected one postcondition name');
    const bad = await verify([fixture(js.replace('grows:', 'same:'), 'js')], { isolated });
    expect(bad.diagnostics[0]?.message).toContain('Duplicate postcondition name');
  }
});

test('identifies the coordinate that failed in an isolated setter', async () => {
  const code = `class Point {
    /** @param {number} x
     * @param {number} y
     * @ensures result === this
     * @ensures xSet: Object.is( this.x, x )
     * @ensures ySet: Object.is( this.y, y )
     */
    set(x,y){ this.x = x; this.y = y; return this; }
  }`;
  const options = { isolated: true, numericMode: 'float64' } as const;
  expect((await verify([fixture(code, 'js')], options)).diagnostics).toEqual([]);
  const broken = code.replace('ySet: Object.is( this.y, y )', 'ySet: Object.is( this.y, x )');
  expect((await verify([fixture(broken, 'js')], options)).diagnostics[0]).toMatchObject({
    clause: 'ySet',
    message: 'Postcondition failed',
  });
}, 20000);

test('prints the name in both CLI formats', () => {
  const args = ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', fixture(native)];
  const text = spawnSync(process.execPath, args, { encoding: 'utf8' });
  expect(text.stderr).toContain('Postcondition failed [grows]');
  const json = spawnSync(process.execPath, [...args, '--json'], { encoding: 'utf8' });
  expect(JSON.parse(json.stdout).diagnostics[0].clause).toBe('grows');
}, 15000);

test('recognizes a numeric limit after the label', async () => {
  const path = fixture('function bound(): number ensures limit: Uint8.MAX_VALUE === result; { return 0; }');
  expect((await verify([path])).diagnostics[0]).toMatchObject({ clause: 'limit', message: 'Postcondition failed' });
});
