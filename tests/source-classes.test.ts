import { afterAll, expect, test, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as classes from '../packages/core/src/ts-classes.js';
import { verify, createVerificationSession } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vsc-source-classes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'counter.ts');

test.each(['bigint', 'Count'])(
  'check %s fields, parameters and results without a JavaScript class copy',
  async (type) => {
    using generated = vi.spyOn(classes, 'classesAsJavaScript');
    const session = createVerificationSession();
    function write(claim: string) {
      writeFileSync(
        file,
        `${type === 'Count' ? 'type Count = bigint;' : ''}
/** @ensures result === x */
export function id(x:bigint):bigint {return x;}
export class Counter {
  n: ${type} = 0n;
  /** @ensures value: ${claim} */
  add(x:${type}):${type} {this.n = this.n + x;return this.n;}
}`,
      );
    }
    write('result === old(this.n) + x');
    expect(await session.verify([file])).toMatchObject({ verified: ['id', 'Counter.add'], diagnostics: [] });
    expect((await session.verify([file])).reused).toBe(2);
    write('result !== old(this.n) + x');
    const report = await session.verify([file]);
    expect(report.verified).toEqual(['id']);
    expect(report.diagnostics).toMatchObject([
      {
        file,
        line: 6,
        column: 23,
        message: 'Postcondition failed',
        clause: 'value',
        counterexample: expect.any(Object),
      },
    ]);
    expect(generated).not.toHaveBeenCalled();
  },
);
test('a stale store outside a typed method still invalidates its proof', async () => {
  writeFileSync(
    file,
    `export class Counter {
   n: bigint = 0n;
   write(): void {this.n=null as unknown as bigint;}
   /** @ensures result === true */
   ok():boolean {return this.n !== null;}
 }`,
  );
  const report = await verify([file]);
  expect(report.verified).not.toContain('Counter.ok');
  expect(report.diagnostics.map((d) => d.message).join(' ')).toMatch(/Field n|not assignable/);
});

test('resolve a built-in collection and a later scalar alias at their written offsets', async () => {
  using generated = vi.spyOn(classes, 'classesAsJavaScript');
  const body = `type Count=bigint;
 export class Store {
   items: Map<string, boolean> = new Map();
   n: Count = 0n;
   /** @ensures this.items.size === 0 */
   reset(): void {this.items.clear();}
   /** @ensures value: result === old(this.n) + x */
   add(x:Count):Count {this.n=this.n+x;return this.n;}
 }`;
  writeFileSync(file, body);
  expect(await verify([file])).toMatchObject({ verified: ['Store.reset', 'Store.add'], diagnostics: [] });
  writeFileSync(file, body.replace('size === 0', 'size !== 0'));
  const report = await verify([file]);
  expect(report.verified).toEqual(['Store.add']);
  expect(report.diagnostics).toMatchObject([
    { file, line: 5, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect(generated).not.toHaveBeenCalled();
});
