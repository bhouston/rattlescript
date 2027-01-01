import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// As in `vsc check` without file names. The page promises that one example of each pair is refused and that the other one verifies.
const page = readFileSync(new URL('../packages/docs/docs/patterns.md', import.meta.url), 'utf8');
const examples = [...page.matchAll(/^```ts title="([^"]+)"\n(.*?)^```$/gms)].map(([, title, code], i) => {
  const sections = page.slice(0, page.indexOf(code!)).match(/^## .*$/gm);
  return { name: `${sections!.at(-1)!.slice(3)}: ${title}`, title: title!, code: code!, i };
});
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-patterns-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('the page has a refused and a verified example for each pattern', () => {
  expect(examples.length).toBeGreaterThan(0);
  expect(examples.map(({ title }) => title)).toEqual(examples.map((_, i) => (i % 2 ? 'Verifies' : 'Does not verify')));
  expect(examples.length / 2).toBe(page.match(/^## /gm)!.length - 1);
});

test.each(examples)('$name', async ({ title, code, i }) => {
  const file = join(dir, `example${i}.ts`);
  writeFileSync(file, code);
  const { verified, diagnostics } = await verify([file], { contractsOnly: true });
  if (title === 'Verifies') {
    expect(diagnostics.map((d) => d.message)).toEqual([]);
    expect(verified.length).toBe(code.match(/@ensures/g)!.length);
  } else expect(diagnostics.length).toBeGreaterThan(0);
});
