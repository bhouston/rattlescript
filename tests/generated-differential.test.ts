import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import * as frontend from '../packages/core/src/frontend.js';
import { compile, verify } from '../packages/core/src/verify.js';

// Each case is a standalone module exporting probe. Keep the runtime oracle
// separate from the source, the lowered IR and the no-op ensures helper.
type Input = number | number[];
interface Program {
  seed: number;
  extension: 'ts' | 'vts';
  source: string;
  inputs: Input[][];
  requires: (...args: Input[]) => boolean;
  expected: (...args: Input[]) => number;
}

const integers = [0, -0, 1, -1, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
const values = [
  ...integers,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  1 + 2 ** -24,
  Number.MAX_VALUE,
  Infinity,
  -Infinity,
  NaN,
];
const arrays = [[], ...values.map((x) => [x])];

function generate(seed: number): Program[] {
  let state = seed;
  function pick<T>(items: T[]) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return items[Math.floor((state / 2 ** 32) * items.length)];
  }

  const [operator, compare] = pick([
    ['>', (x: number, y: number) => x > y],
    ['>=', (x: number, y: number) => x >= y],
    ['<', (x: number, y: number) => x < y],
    ['<=', (x: number, y: number) => x <= y],
  ] as const);
  const bound = pick([-1, 0, 1]);
  const operation = pick(['fround', 'abs'] as const);
  const fallback = pick(['-0', '0', '1']);
  const n = pick([1, 2, 3, 4]);
  const sign = pick(['', '-']);
  const condition = `a.length > 0 && a[0] ${operator} ${bound} && b.length > 0`;
  return [
    {
      seed,
      extension: 'vts',
      source: `function convert(x: float64): float64
  ensures Object.is(result, Math.${operation}(x));
{ return Math.${operation}(x); }

export function probe(a: readonly float64[], b: readonly float64[]): float64
  ensures Object.is(result, ${condition} ? Math.${operation}(b[0]) : ${fallback});
{
  if (${condition}) return convert(b[0]);
  return ${fallback};
}`,
      // Include the same array in both positions, including the empty case.
      inputs: arrays.flatMap((a) => arrays.map((b) => [a, b])),
      requires: () => true,
      expected(a, b) {
        if (!Array.isArray(a) || !Array.isArray(b)) throw Error('Expected arrays');
        if (!a.length || !b.length || !compare(a[0], bound)) return Number(fallback);
        return operation === 'abs' ? Math.abs(b[0]) : Math.fround(b[0]);
      },
    },
    {
      seed,
      extension: 'ts',
      source: `import { requires, ensures, forall, exists, assert, type int } from '@verifyscript/core';
export function probe(x: int, start: int): int {
  requires(start >= 0 && start <= ${n});
  ensures((result: int) => Object.is(result, exists(start, ${n}, i => i === start) ? ${sign}x : 0));
  assert(forall(start, ${n}, i => i >= start && i < ${n}));
  return start < ${n} ? ${sign}x : 0;
}`,
      inputs: integers.flatMap((x) => [0, -0, 1, n, -1, n + 1].map((i) => [x, i])),
      requires: (_, i) => typeof i === 'number' && i >= 0 && i <= n,
      expected(x, i) {
        if (typeof x !== 'number' || typeof i !== 'number') throw Error('Expected numbers');
        const range: number[] = [];
        for (let k = i; k < n; k++) range.push(k);
        if (!range.some((k) => k === i)) return 0;
        return sign === '-' ? -x : x;
      },
    },
  ];
}

async function replay(program: Program, dir: string) {
  const { source, seed, extension } = program;
  const file = join(dir, 'probe.' + extension);
  writeFileSync(file, source);
  const built = extension === 'vts' ? await compile([file]) : undefined;
  const report = built ?? (await verify([file]));
  const issue = report.diagnostics[0];
  if (issue) {
    const status = /inconclusive/i.test(issue.message)
      ? 'inconclusive'
      : /unsupported/i.test(issue.message)
        ? 'unsupported'
        : 'rejected';
    return { status, seed, source, issue };
  }
  expect(report.verified).toContain('probe');
  const js = built
    ? built.outputs[0].javascript
    : ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText;
  const module = join(dir, 'probe.mjs');
  writeFileSync(module, js);
  const { probe } = await import(/* @vite-ignore */ pathToFileURL(module).href);
  let count = 0;
  // Enumerate small inputs first so the first mismatch is minimal in this
  // finite corpus. Save one call and preserve aliases and special numbers.
  for (const args of program.inputs) {
    if (!program.requires(...args)) continue;
    count++;
    const expected = program.expected(...args);
    let observed: unknown;
    try {
      observed = probe(...args);
    } catch (error) {
      observed = String(error);
    }
    if (Object.is(observed, expected)) continue;
    const declarations = args.map((value, i) => {
      const first = args.indexOf(value);
      const literal = Array.isArray(value) && first < i ? 'arg' + first : inspect(value);
      return `const arg${i} = ${literal};`;
    });
    const call = `probe(${args.map((_, i) => 'arg' + i).join(', ')})`;
    const repro = [
      `// Seed ${seed}, expected ${inspect(expected)}, observed ${inspect(observed)}`,
      "import { probe } from './probe.mjs';",
      ...declarations,
      `console.log(${call});`,
    ].join('\n');
    writeFileSync(join(dir, 'replay.mjs'), repro);
    return { status: 'mismatch', seed, source, dir, repro };
  }
  expect(count).toBeGreaterThan(0);
  return { status: 'verified' };
}

function directory() {
  const root = resolve('build');
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, 'differential-'));
}

const first = Number(process.env.RATTLE_SEED ?? 191);
const rounds = Number(process.env.RATTLE_ROUNDS ?? 4);
if (!Number.isSafeInteger(first) || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 1000)
  throw Error('Expected an integer seed and 1 to 1000 rounds');
for (let i = 0; i < rounds; i++) {
  const seed = (first ^ Math.imul(i, 0x9e3779b9)) >>> 0;
  for (const program of generate(seed)) {
    test(`Node agrees with verified ${program.extension} seed ${seed}`, async () => {
      const dir = directory();
      const result = await replay(program, dir);
      if (result.status !== 'mismatch') rmSync(dir, { recursive: true, force: true });
      expect(result).toEqual({ status: 'verified' });
    });
  }
}

test('a faulty lowering can prove an incorrect return but cannot fool the runtime oracle', async () => {
  const dir = directory();
  const original = frontend.lower;
  const spy = vi.spyOn(frontend, 'lower').mockImplementationOnce((...args) => {
    const result = original(...args);
    const ret = result.functions[0].body[0];
    if (ret.kind !== 'return' || ret.expr.kind !== 'literal') throw Error('Expected literal');
    ret.expr.value = 1;
    return result;
  });
  try {
    const result = await replay(
      {
        seed: 0,
        extension: 'vts',
        source: 'export function probe(x: int): int ensures result === 1; {return 0;}',
        inputs: integers.map((x) => [x]),
        requires: () => true,
        expected: () => 1,
      },
      dir,
    );
    expect(result).toMatchObject({ status: 'mismatch', repro: expect.stringContaining('expected 1, observed 0') });
    expect(execFileSync(process.execPath, [join(dir, 'replay.mjs')], { encoding: 'utf8' }).trim()).toBe('0');
  } finally {
    spy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
