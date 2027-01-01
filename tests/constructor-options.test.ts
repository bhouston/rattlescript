import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const source = `interface PadOptions { padding?: number }
export class Pad {
  private padding = 0;
  constructor(options: PadOptions = {}) {
    this.padding = options.padding ?? 0;
  }
  /** @ensures target: Object.is(result, this.padding) */
  getPadding(): number { return this.padding; }
}`;

test('a default options literal may leave out optional properties', async () => {
  await expectProofPair({
    source,
    name: 'Pad.getPadding',
    property: 'Object.is(result, this.padding)',
    replacement: '!Object.is(result, this.padding)',
    witness: {},
  });
});

test('a default options literal must provide required fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'constructor-options-'));
  try {
    const path = join(dir, 'case.js');
    writeFileSync(
      path,
      `class PadOptions {
      /** @type {number} */
      padding = 7;
    }
    export class Pad {
      /** @param {PadOptions} options */
      constructor(options = {}) { this.padding = options.padding; }
      /** @ensures result !== undefined */
      getPadding() { return this.padding; }
    }`,
    );
    const { verified, diagnostics } = await verify([path], { isolated: true });
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toMatch(/Property 'padding' is missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
