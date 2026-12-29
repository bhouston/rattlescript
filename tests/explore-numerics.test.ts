import { test, expect } from 'vitest';
import { exploreNumerics, numericTests, literal } from '../packages/cli/src/explore-numerics.js';
test('replays concrete witnesses and enforces the domain even while shrinking', async () => {
  const p = {
    name: 'negative zero',
    accepts: (x: number) => Object.is(x, -0),
    holds: (x: number) => {
      expect(Object.is(x, -0)).toBe(true);
      return false;
    },
    symbolic: {
      source: `/**
 * @param {number} x
 * @requires Object.is(x,-0)
 * @ensures result === 1
 */
function f(x){return x;}`,
      parameter: 'x',
    },
  };
  const r = await exploreNumerics([p], 42, 64);
  expect(r.results[0]).toMatchObject({ minimized: '-0', symbolic: { status: 'replayed' } });
  expect(numericTests(r, './test.mjs')).toContain('const x=-0');
});
test('exercises distinct overflow families reproducibly', async () => {
  const accepts = (x: number) => x > 0 && x / 2 > 0 && (x / 2) * 2 === x;
  const runtime = [
    { name: 'product', accepts, holds: (x: number) => ((x / 2) * x) / x === x / 2 },
    { name: 'ratio', accepts, holds: (x: number) => x / (x + x) === 0.5 },
    { name: 'midpoint', accepts, holds: (x: number) => (x + x) / 2 === x },
    { name: 'stable midpoint', accepts, holds: (x: number) => x / 2 + x / 2 === x },
  ];
  const run = () => exploreNumerics(runtime, 114, 64);
  const r = await run();
  expect(r).toEqual(await run());
  expect(r.results.slice(0, 3).map((p) => p.examples)).toMatchObject(
    r.results.slice(0, 3).map((_, i) => expect.arrayContaining([i === 0 ? '1e+200' : '1e+308'])),
  );
  expect(r.results[3].failures).toBe(0);
});
test('special inputs require opt-in and keep their JS spellings', async () => {
  const p = { name: 'finite', accepts: () => true, holds: Number.isFinite };
  const r = await exploreNumerics([p, { ...p, name: 'all', nonfinite: true }], 0, 64);
  expect(r.results.map((x) => x.failures)).toEqual([0, 3]);
  expect(r.results[1].examples).toEqual([NaN, Infinity, -Infinity].map(literal));
});

test('rejects malformed numeric fixtures and exploration limits', async () => {
  const p = { name: 'finite', accepts: () => true, holds: Number.isFinite };
  for (const [seed, budget] of [
    [-1, 1],
    [2 ** 32, 1],
    [1, 0],
    [1, 0.5],
  ])
    await expect(exploreNumerics([p], seed, budget)).rejects.toThrow(/uint32/);
  await expect(exploreNumerics([p, p], 1, 1)).rejects.toThrow(/Duplicate/);
  await expect(exploreNumerics([{ ...p, holds: () => undefined as unknown as boolean }], 1, 1)).rejects.toThrow(
    /synchronous boolean/,
  );
});

test('distinguishes symbolic proof, no eligible code and unreplayable counterexamples', async () => {
  const source = `/**
 * @param {number} x
 * @requires x === 2
 * @ensures result === 1
 */
function f(x){return x;}`;
  const probe = (name: string, code = source, parameter = 'x') => ({
    name,
    accepts: () => true,
    holds: () => true,
    symbolic: { source: code, parameter },
  });
  const report = await exploreNumerics(
    [
      probe('proved', source.replace('result === 1', 'result === 2')),
      probe('no eligible code', '// empty'),
      probe('unknown parameter', source, 'y'),
      probe('passes at runtime'),
      { ...probe('out of domain'), accepts: () => false },
      { ...probe('smaller witness'), holds: (x: number) => x < 1 },
    ],
    0,
    1,
  );
  expect(report.results.map((r) => r.symbolic?.status)).toEqual([
    'proved',
    'unreplayable',
    'unreplayable',
    'unreplayable',
    'unreplayable',
    'replayed',
  ]);
  expect(report.results.at(-1)?.minimized).toBe('1');
});
