import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('private stateless module receiver (#2284)', async () => {
  await expectProofPair({
    source: `class Counter {
  /** @ensures length: result === text.length */
  count(text: string): number { return text.length; }
}
const counter = new Counter();
/** @ensures target: result === text.length */
export function subject(text: string): number {
  return counter.count(text);
}`,
    property: 'result === text.length',
    replacement: 'result !== text.length',
    witness: {},
  });
});

test.each(['export { counter };', 'export function get() { return counter; }', 'export { Counter };'])(
  'refuse an escaping receiver or class: %s',
  async (escape) => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-'));
    try {
      const path = join(dir, 'subject.ts');
      writeFileSync(
        path,
        `class Counter {
  /** @ensures length: result === text.length */
  count(text: string): number { return text.length; }
}
const counter=new Counter();
${escape}
/** @ensures result === text.length */
export function subject(text:string):number {return counter.count(text);}`,
      );
      const report = await verify([path]);
      expect(report.verified).not.toContain('subject');
      expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('counter is a module constant');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
