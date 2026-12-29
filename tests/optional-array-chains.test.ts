import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-array-chains-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string) {
  const file = join(root, `m${count++}.ts`);
  writeFileSync(file, source);
  return file;
}

const type = 'interface P { readonly id: bigint }';
const param = 'xs?: readonly P[] | null';
const bound = 'result <= (xs?.length ?? 0)';
test.each([
  ['const ys = xs?.map(x => ({id:x.id})); return ys?.length ?? 0;', 'number', 'result === (xs?.length ?? 0)'],
  ['const ys = xs?.map(x => ({id:x.id})); return ys?.[0]?.id ?? 0n;', 'bigint', 'result === (xs?.[0]?.id ?? 0n)'],
  ['return xs?.filter(x=>x.id>0n).length ?? 0;', 'number', bound],
  ['return xs?.filter(x=>x.id>0n)?.length ?? 0;', 'number', bound],
  ['const ys = xs?.filter(x=>x.id>0n)?.slice(1) ?? []; return ys.length;', 'number', bound],
  ['const ys = xs?.filter(x=>x.id>0n) || []; return ys.length;', 'number', bound],
  ['return xs?.filter(x=>x.id>0n)?.slice(1) || [];', 'P[]', 'result.length <= (xs?.length ?? 0)'],
  ['const ys = xs?.map(x=>x.id)?.slice(1) || []; return ys.length;', 'number', bound],
  ['const ys = xs?.map(x=>({id:x.id}))?.slice(1); return ys?.length ?? 0;', 'number', bound],
  ['const ys = xs?.map(x => x.id)?.slice(0) || [1n]; return ys.length;', 'number', 'result === (xs?.length ?? 1)'],
])(
  'checks %s',
  async (body, result, claim) => {
    const source = (post: string) => `${type}
/** @ensures ${post} */
export function f(${param}): ${result} { ${body} }`;
    expect(await verify([save(source(claim))])).toEqual({ verified: ['f'], diagnostics: [] });
    const wrong = `!(${claim})`;
    const report = await verify([save(source(wrong))]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
    const { f, fails } = await import(
      save(source(wrong) + `\nexport function fails(result: ${result}, ${param}) { return ${wrong}; }`)
    );
    for (const xs of [undefined, null, [], [{ id: 0n }, { id: 2n }, { id: 3n }]]) expect(fails(f(xs), xs)).toBe(false);
  },
  120000,
);

test('a callback can read another array only where it exists', async () => {
  const source = (requires: string) => `${type}
/** @requires ${requires}
 * @ensures result === (xs?.length ?? 0) */
export function f(ys?: readonly P[], ${param}): number {
  const mapped = xs?.map(x => ({ id: x.id + ys![0]!.id }));
  return mapped?.length ?? 0;
}`;
  expect(await verify([save(source('!xs || (ys !== undefined && ys.length > 0)'))])).toEqual({
    verified: ['f'],
    diagnostics: [],
  });
  const report = await verify([save(source('true'))]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(/ys can be undefined|out of bounds/);
  const { f } = await import(save(source('true')));
  expect(f(undefined, null)).toEqual(0);
  expect(() => f(undefined, [{ id: 1n }])).toThrow();
});
