import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-asserted-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;

async function check(body: string, claim = 'this.n', field = 'number') {
  const file = join(directory, `m${++count}.ts`);
  writeFileSync(
    file,
    `
function nul(): number | null { return null; }
export class P {
  n: ${field} = 0;
  options: { size: number } = { size: 0 };
  set(n: number): void { this.n = n; }
  part(x: { size?: number }, v: number | null, xs: number[], map: ReadonlyMap<string, number>): void {
    ${body}
  }
  /** @ensures result === true */
  ok(): boolean { return ${field === 'number' ? '' : 'this.n === undefined || '}typeof ${claim} === 'number'; }
}`,
  );
  return verify([file], { compilerOptions: { noUncheckedIndexedAccess: true } });
}

test.each([
  ['this.n = x.size!;'],
  ["this.n = x['size']!;"],
  ['this.n = v!;'],
  ['this.n = nul()!;'],
  ['this.n = (x.size)!!;'],
  ['const custom = { get: nul }; this.n = custom.get()!;'],
  ['const s = x.size!; this.n = s;'],
  ['this.set(x.size!);'],
  ['this.options = { size: x.size! };', 'this.options.size'],
  ['this.n = v!;', 'this.n', 'number | undefined'],
])('a non-null assertion can hide a missing field value in %s', async (body, claim?: string, field?: string) => {
  const { verified, diagnostics } = await check(body, claim, field);
  expect(verified).not.toContain('P.ok');
  expect(diagnostics.map((d) => d.message).join('\n')).toMatch(/assertion|number \| undefined/);
});

test.each([
  ['if (x.size !== undefined) this.n = x.size!;'],
  ['if (v === null) return; this.n = v!;'],
  ['const s = x.size!; if (s !== undefined) this.n = s;'],
  ['this.n = x.size! ?? 0;'],
  ['this.n = v! || 0;'],
  ['this.n = xs[0]!;'],
  ["this.n = map.get('size')!;"],
  ['this.n = x.size!;', 'number | undefined'],
])('a checked, replaced, trusted or allowed value in %s', async (body, field?: string) => {
  const { verified, diagnostics } = await check(body, 'this.n', field);
  expect(verified, diagnostics.map((d) => d.message).join('\n')).toContain('P.ok');
});
