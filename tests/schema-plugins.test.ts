import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = resolve(mkdtempSync('schema-plugins-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'orders.ts');
writeFileSync(
  file,
  `import { z } from 'zod';
import { Schema } from 'effect';
const A = z.object({ quantity: z.number().min(1) });
const B = Schema.Struct({ quantity: Schema.Number.pipe(Schema.greaterThanOrEqualTo(1)) });
/** @ensures result >= 1 */
export function fromA(a:z.infer<typeof A>):number {return a.quantity;}
/** @ensures result >= 1 */
export function fromB(b:typeof B.Type):number {return b.quantity;}
/** @ensures result >= 1 */
export function parseA(input:unknown):number {const a=A.parse(input); return a.quantity;}
/** @ensures result >= 1 */
export function parseB(input:unknown):number {return Schema.decodeUnknownSync(B)(input).quantity;}
/** @ensures result === 1 */
export function plain():number {return 1;}
`,
);

test('each provider can be enabled alone, independently of approval', async () => {
  for (const plugin of ['zod', 'effect'] as const) {
    const result = await verify([file], { schemaPlugins: [plugin], approvedContracts: ['es', 'zod', 'effect'] });
    expect(result.verified.toSorted()).toEqual(
      plugin === 'zod' ? ['fromA', 'parseA', 'plain'] : ['fromB', 'parseB', 'plain'],
    );
    expect(result.diagnostics.map((d) => d.message)).toEqual(
      Array(2).fill('The ' + (plugin === 'zod' ? 'effect' : 'zod') + ' schema plugin is disabled'),
    );
  }
}, 60000);

test('changing providers invalidates cached proofs and retains ordinary checks', async () => {
  const session = createVerificationSession();
  const plugins: ('zod' | 'effect')[] = ['zod', 'effect'];
  const options = { schemaPlugins: plugins };
  const first = await session.verify([file], options);
  expect(first.diagnostics).toEqual([]);
  expect(first.verified).toHaveLength(5);
  plugins.length = 0;
  const second = await session.verify([file], options);
  expect(second.reused).toBe(0);
  expect(second.verified).toEqual(['plain']);
  expect(second.diagnostics).toHaveLength(4);
}, 60000);
