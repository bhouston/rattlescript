import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['Set', 'ReadonlySet'])('forward a %s field through a call', async (kind) => {
  await expectProofPair({
    source: `type Rule = { hours: ${kind}<number>; every: boolean }
    /** @ensures result === (rule.every || rule.hours.has(hour)) */
    function matches(rule: Rule, hour: number): boolean {
      return rule.every || rule.hours.has(hour);
    }
    /** @ensures target: result === (rule.every || rule.hours.has(0)) */
    export function subject(rule: Rule): boolean { return matches(rule, 0); }`,
    property: 'result === (rule.every || rule.hours.has(0))',
    replacement: 'implies(rule.every, !result)',
    witness: { 'rule.every': 'true' },
  });
});

test('forward a mutable Set as a read-only argument', async () => {
  await expectProofPair({
    source: `type Rule = { hours: Set<number> }
    /** @ensures result === rule.hours.has(hour) */
    function matches(rule: Rule, hour: number): boolean { return rule.hours.has(hour) }
    /** @ensures target: result === rule.hours.has(0) */
    export function subject(rule: Rule): boolean { return matches(rule, 0) }`,
    property: 'result === rule.hours.has(0)',
    replacement: 'result !== rule.hours.has(0)',
    witness: {},
  });
});

test('a new object is not a record parameter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'set-field-'));
  try {
    const file = join(dir, 'set.ts');
    writeFileSync(
      file,
      `type Rule = { hours: ReadonlySet<number> }
    /** @ensures result === rule.hours.has(0) */
    function matches(rule: Rule): boolean { return rule.hours.has(0); }
    /** @ensures true */
    export function subject(values: ReadonlySet<number>): boolean {
      return matches({ hours: values });
    }`,
    );
    const report = await verify([file]);
    expect(report.verified).not.toContain('subject');
    expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('matching required Set fields');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
