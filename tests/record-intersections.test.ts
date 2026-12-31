import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('return an object with fields from both declarations', async () => {
  await expectProofPair({
    source: `interface Size {
  readonly width: number
}

/** @ensures target: Object.is(result.width, size.width) */
export function withName(size: Size, name: string): Size & { readonly name: string } {
  return { width: size.width, name }
}`,
    name: 'withName',
    property: 'Object.is(result.width, size.width)',
    replacement: 'result.width === size.width',
    witness: { 'size.width': 'NaN' },
  });
});

test('functions and class methods read an intersection of optional fields', async () => {
  const source = `interface Case { readonly ignoreCase?: boolean }
interface Space { readonly ignoreSpace?: boolean }
type Options = Case & Space;

export class Tokens {
  /** @ensures same: options.ignoreCase || result === token */
  normalize(token: string, options: Options): string {
    return options.ignoreCase ? token.toLowerCase() : token;
  }
}

/** @ensures same: options.ignoreCase || result === token */
export function normalize(token: string, options: Options): string {
  return options.ignoreCase ? token.toLowerCase() : token;
}`;
  const dir = mkdtempSync(join(tmpdir(), 'vs-intersection-'));
  const file = join(dir, 'subject.ts');
  try {
    writeFileSync(file, source);
    const good = await verify([file]);
    expect(good.diagnostics).toEqual([]);
    expect(good.verified.toSorted()).toEqual(['Tokens.normalize', 'normalize']);
    writeFileSync(file, source.replaceAll('result === token', 'result !== token'));
    const bad = await verify([file]);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics).toMatchObject(
      Array(2).fill({ clause: 'same', message: 'Postcondition failed', counterexample: expect.any(Object) }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing is distinguishable from false for an optional flag', async () => {
  await expectProofPair({
    source: `interface Case { readonly ignoreCase?: boolean }
    interface Space { readonly ignoreSpace?: boolean }
    type Options = Case & Space;
    export class Tokens {
      /** @ensures target: result === (options.ignoreCase === false) */
      disabled(options: Options): boolean {
        return options.ignoreCase !== undefined && !options.ignoreCase;
      }
    }`,
    name: 'Tokens.disabled',
    property: 'result === (options.ignoreCase === false)',
    replacement: 'result === !options.ignoreCase',
    witness: {},
  });
});
