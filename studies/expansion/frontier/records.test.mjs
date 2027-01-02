import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { corpus } from './replay.mjs';
import { annotate, manifest } from './records.mjs';

test('record replay keeps the frozen sample separate from previously selected claims', () => {
  const names = new Set(Object.values(corpus).flatMap((p) => p.cases.map((c) => c.name)));
  expect(manifest.ref).toBe(corpus.t3code.ref);
  expect(manifest.fresh).toHaveLength(5);
  expect(manifest.prior).toHaveLength(4);
  for (const c of manifest.fresh) expect(names.has(c.name)).toBe(false);
  for (const { sha256: _sha, ...c } of manifest.prior)
    expect(corpus.t3code.cases).toContainEqual(expect.objectContaining(c));
});

test('an unchanged declaration is required and only the proposed claims are negated', () => {
  const a = 'function a(r: Row) { return r.count; }';
  const source = '/** @ensures result === 1 */\nfunction existing() { return 1; }\n' + a;
  const cases = [
    {
      name: 'a',
      file: 'a.ts',
      line: 3,
      claim: 'result === r.count',
      sha256: createHash('sha256').update(a).digest('hex'),
    },
  ];
  expect(annotate('a.ts', source, cases, 'original').targets[0].start).toBe(4);
  expect(() => annotate('a.ts', source.replace('r.count', '0'), cases, 'original')).toThrow();
  const expanded = source.replace('Row', '{ readonly count: number }');
  const negated = annotate('a.ts', expanded, cases, 'negated').text;
  expect(negated.replace('/** @ensures !(result === r.count) */\n', '')).toBe(expanded);
});
