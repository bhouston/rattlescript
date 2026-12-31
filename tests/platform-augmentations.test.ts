import { expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('an array augmented with RelativeIndexable keeps its array tag', async () => {
  await expectProofPair({
    files: {
      'globals.d.ts': `interface RelativeIndexable<T> { at(index: number): T | undefined; }
interface Array<T> extends RelativeIndexable<T> {}`,
    },
    source: `/// <reference path="./globals.d.ts" />
/** @ensures target: implies(typeof mimes !== 'string' && mimes.length === 0, !result) */
export function subject(url: string, mimes: string | string[]): boolean {
  if (Array.isArray(mimes)) {
    for (const mime of mimes) if (url.startsWith(mime)) return true;
    return false;
  }
  return url.startsWith(mimes);
}`,
    property: "implies(typeof mimes !== 'string' && mimes.length === 0, !result)",
    replacement: "implies(typeof mimes !== 'string' && mimes.length === 0, result)",
    witness: { mimes: '[]' },
  });
});

test.each(['', ' extends Element'])('an empty global HTMLElement%s leaves the DOM declaration intact', async (base) => {
  await expectProofPair(
    {
      files: { 'react.d.ts': `export type ReactNode = string; declare global { interface HTMLElement${base} {} }` },
      source: `import type { ReactNode } from './react';
export type Children = ReactNode;
/** @ensures target: result >= 0 */
export function subject(element: HTMLElement): number {
  const width = element.offsetWidth;
  return width > 0 ? width : 0;
}`,
      property: 'result >= 0',
      replacement: 'result < 0',
      witness: {},
    },
    (files) => verify(files, { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } }),
  );
});

test('a new base with the same spelling cannot acquire the DOM contract', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-dom-'));
  try {
    writeFileSync(
      join(dir, 'extra.d.ts'),
      `interface Element { custom: string }
declare global { interface HTMLElement extends Element {} }
export {};`,
    );
    const file = join(dir, 'subject.ts');
    writeFileSync(
      file,
      `import type {} from './extra';
/** @ensures result >= 0 */
export function width(element: HTMLElement): number { return element.offsetWidth; }`,
    );
    const report = await verify([file], { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toContain('HTMLElement is a built-in object');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
