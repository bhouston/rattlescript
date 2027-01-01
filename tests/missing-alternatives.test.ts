import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// With `let own = old ? undefined : []`, a missing `own` shows that `old` is there.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-alternative-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(body: string) {
  const file = join(dir, `${++index}.ts`);
  writeFileSync(
    file,
    `export class Box { size: number; items: number[]; constructor(size: number, items: number[]) { this.size = size; this.items = items; } }
function update(given: Box | undefined, other: Box | undefined, lists: number[][], n: number): Box { ${body} }
export class Cache {
  private box: Box = new Box(0, []);
  refresh(given: Box | undefined, other: Box | undefined, n: number): void { this.box = update(given, other, [], n); }
  /** @ensures Object.is(result, this.box.size) */
  shown(): number { return this.box.size; }
}`,
  );
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const old = 'const old = given?.size === n ? given : undefined;';
const start = `${old} let own: number[] | undefined = old ? undefined : [];`;
const made = 'return new Box(n, own);';

test.each([
  `${start} if (!own) return old!; ${made}`,
  `${start} if (own) ${made} return old!;`,
  `${start} if (own) { ${made} } else { return old!; }`,
  `${start} for (let i = 0; i < n; i++) { if (own) own.push(i); else if (i > 2) own = old!.items.slice(0, i); } if (!own) return old!; ${made}`,
])('a missing variable shows that the other one is there: %s', async (body) => {
  const { verified, messages } = await check(body);
  expect(messages.filter((message) => message.startsWith('Field'))).toEqual([]);
  expect(verified).toContain('Cache.shown');
});

test.each([
  `${start} if (own) return old!; return new Box(n, []);`,
  `${start} if (!own) return other!; ${made}`,
  `${start} if (n > 0) own = undefined; if (!own) return old!; ${made}`,
  `${start} if (n > 0) own = lists[0]; if (!own) return old!; ${made}`,
  `${start} if (n > 0) own = lists.find((x) => x.length > n)!; if (!own) return old!; ${made}`,
  `${start} if (n > 0) own = lists.pop() as number[]; if (!own) return old!; ${made}`,
  `${start} if (n > 0) [own] = lists; if (!own) return old!; ${made}`,
  `${start} if (n > 0) own &&= undefined; if (!own) return old!; ${made}`,
  `${start} const clear = () => { own = undefined; }; clear(); if (!own) return old!; ${made}`,
  `${old} let own: number[] | undefined = old ? [] : undefined; if (!own) return old!; ${made}`,
  `${old} let own = old ? undefined : lists[0]!; if (!own) return old!; ${made}`,
  `${old} let own: number[] | undefined = other ? undefined : []; if (!own) return old!; ${made}`,
  `let old = given; let own: number[] | undefined = old ? undefined : []; old = other; if (!own) return old!; ${made}`,
  `${old} let own: number[] | undefined; if (!own) return old!; ${made}`,
  `${old} let own: number[] | undefined = old ? undefined : []; { let own: number[] | undefined; if (!own) return old!; } ${made.replace('own', '[]')}`,
])('a missing value can still get out: %s', async (body) => {
  const { verified, messages } = await check(body);
  expect(verified).not.toContain('Cache.shown');
  expect(messages).toContainEqual(expect.stringContaining('can return the value of a field that holds one'));
});
