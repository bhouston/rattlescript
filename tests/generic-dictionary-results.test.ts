import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

async function check(source: string, caller?: string) {
  const folder = mkdtempSync(join(tmpdir(), 'generic-dictionary-'));
  try {
    const files = [join(folder, 'main.ts')];
    writeFileSync(files[0]!, source);
    if (caller) {
      const other = join(folder, 'caller.ts');
      writeFileSync(other, caller);
      files.push(other);
    }
    return await verify(files, { contractsOnly: true });
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}

const record = `interface Input { date?: string }
interface Output { date?: string; ok: boolean }
export function put<T extends string>(key: T, value: Output) {
  const results = {} as Record<T, Output>;
  results[key] = value;
  return results;
}
/** @ensures length: result >= 0 */
export function lengthOf(input: Input): number { return (input.date ?? "").length; }`;
const literal = `export function define<T extends string>(key: T) {
  return { [key]: "x" };
}
interface Options { enabled?: boolean }
/** @ensures matches: result === (options.enabled === true) */
export function enabled(options: Options): boolean { return options.enabled === true; }`;

test.each([
  [record, 'lengthOf', '>=', '<', 'length', 8],
  [literal, 'enabled', 'result ===', 'result !==', 'matches', 5],
] as const)(
  'a fresh dictionary cannot change an unrelated input (#4147): %s',
  async (source, name, before, after, clause, line) => {
    const good = await check(source);
    expect(good.verified, JSON.stringify(good.diagnostics)).toEqual([name]);
    const bad = await check(source.replace(before, after));
    expect(bad.diagnostics).toContainEqual(
      expect.objectContaining({ line, clause, message: 'Postcondition failed', counterexample: expect.anything() }),
    );
  },
);

test.each([
  [record + "\nlengthOf(put('date', {ok:true}) as any);", 'date'],
  [record.replace('value: Output', 'value: Output, input: Input').replace('{} as', 'input as'), 'date'],
  [record.replace('return results;', 'lengthOf(results); return results;'), 'date'],
  [record.replace('return results;', 'const alias = results; return alias;'), 'date'],
  [literal + "\nenabled(define('enabled'));", 'enabled'],
  [literal + "\nconst build = define; enabled(build('enabled'));", 'enabled'],
  [literal.replace('define<T extends string>(key: T)', 'define<T extends string>(key: T): Options'), 'enabled'],
  [
    literal,
    'enabled',
    "async function run(path:string) { const m = await import(path); m.enabled(m.define('enabled')); }",
  ],
  [literal, 'enabled', "import * as m from './main'; m.enabled(m['define']('enabled'));"],
  [literal, 'enabled', "import {define as make, enabled} from './main'; enabled(make('enabled'));"],
] as const)('a dictionary that can reach the reader still counts: %s', async (source, key, caller?: string) => {
  const report = await check(source, caller);
  expect(report.verified).toEqual([]);
  expect(
    report.diagnostics.some((d) => d.message.includes('Field ' + key + ' is given a value of another type')),
    JSON.stringify(report.diagnostics),
  ).toBe(true);
});
