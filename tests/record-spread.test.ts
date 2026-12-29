import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'float-ranges-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
async function check(source: string) {
  const file = join(directory, ++id + '.ts');
  writeFileSync(file, source);
  return (await verify([file])).diagnostics;
}

const reducer = `type State = { count: number; active: boolean };
/** @ensures result.active === state.active */
export function reducer(state: State, count: number): State {
  return { ...state, count };
}`;
test('copies fields and lets the explicit value win', async () => {
  expect(await check(reducer)).toEqual([]);
  expect(await check(reducer.replace('result.active === state.active', 'Object.is(result.count, count)'))).toEqual([]);
  expect(
    (await check(reducer.replace('...state, count', '...state, count, active: !state.active')))[0]?.message,
  ).toContain('Postcondition failed');
});
test('uses the last complete record and rejects copying optional fields', async () => {
  expect(
    await check(reducer.replace('count: number):', 'other: State):').replace('...state, count', '...other, ...state')),
  ).toEqual([]);
  expect((await check(reducer.replace('active: boolean', 'active?: boolean')))[0]?.message).toContain('Spread');
});
