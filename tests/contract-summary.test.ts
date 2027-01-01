import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { createVerificationSession, verify, type ContractSummary, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'contract-summary-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('counts clauses once across return paths, exemptions and cached runs', async () => {
  const file = join(dir, 'input.vts');
  writeFileSync(
    file,
    `spec function valid(x: float64): boolean {return x >= 0;}
function empty(): void {}
export function abs(x: float64): float64
  requires x === x;
  ensures valid(result);
{if(x < 0) return -x; return x;}`,
  );
  const session = createVerificationSession();
  const summaries: ContractSummary[] = [];
  const run = () => session.verify([file], { requirePostconditions: true, onSummary: (s) => summaries.push(s) });
  expect((await run()).diagnostics).toEqual([]);
  expect(summaries).toMatchObject([
    { name: 'valid', requiresPostcondition: false },
    { name: 'empty', requiresPostcondition: false },
    { name: 'abs', file, requiresPostcondition: true, preconditions: 1, postconditions: 1 },
  ]);
  const first = summaries.splice(0);
  expect((await run()).reused).toBe(3);
  expect(summaries).toEqual(first);
});

test('isolated writes count original method tags, including literal true', async () => {
  const file = join(dir, 'methods.js');
  writeFileSync(
    file,
    `class Vector {
    /** @param {number} s
     * @ensures result === this
     * @ensures Object.is(this.x, s)
     * @ensures placeholder: (true)
     */
    set(s) { this.x = s; return this; }
  }`,
  );
  const summaries: ContractSummary[] = [];
  const report = await verify([file], {
    isolated: true,
    requirePostconditions: true,
    onSummary: (s) => summaries.push(s),
  });
  expect(report).toEqual({ verified: ['Vector.set'], diagnostics: [] });
  expect(summaries).toMatchObject([{ name: 'Vector.set', postconditions: 3, trivialPostconditions: 1 }]);
});

/** Each summary with the source text at its location. */
async function located(files: string[], options: Options = {}) {
  const found: string[][] = [];
  const report = await verify(files, {
    ...options,
    onSummary: ({ file, line, column, name }) => {
      const text = readFileSync(file, 'utf8').split('\n')[line - 1]!;
      found.push([name, basename(file), text.slice(column - 1)]);
    },
  });
  expect(report.diagnostics).toEqual([]);
  // The CLI pairs the two lists by position.
  expect(found.map(([name]) => name)).toEqual(report.verified);
  return found;
}

test('locates functions and methods of a project in the TypeScript source', async () => {
  const project = join(dir, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'tsconfig.json'), '{"compilerOptions": {"strict": true}, "include": ["*.ts"]}');
  writeFileSync(
    join(project, 'clock.ts'),
    `/** @ensures Object.is(result, x) */
export function same(x: number): number { return x }
export class Clock {
  private time: number
  /** @ensures Object.is(this.time, start) */
  constructor(start: number) { this.time = start }
  /** @ensures Object.is(result, this.time) */
  get now(): number { return this.time }
  /** @ensures Object.is(this.time, value) */
  set now(value: number) { this.time = value }
  /** @ensures Object.is(result, this.time) */
  getTime(): number { return this.time }
  /** @ensures Object.is(result, x) */
  static id(x: number): number { return x }
  /** @ensures Object.is(result, x) */
  async later(x: number): Promise<number> { return x }
}`,
  );
  writeFileSync(
    join(project, 'user.ts'),
    `import { Clock } from './clock.js'
export class User {
  /** @ensures Object.is(result, clock.now) */
  read(clock: Clock): number { return clock.now }
}`,
  );
  const { files, compilerOptions } = loadProject([], { project });
  expect(await located(files, { compilerOptions, contractsOnly: true })).toEqual([
    ['same', 'clock.ts', 'export function same(x: number): number { return x }'],
    ['Clock.constructor', 'clock.ts', 'constructor(start: number) { this.time = start }'],
    ['Clock.get.now', 'clock.ts', 'get now(): number { return this.time }'],
    ['Clock.set.now', 'clock.ts', 'set now(value: number) { this.time = value }'],
    ['Clock.getTime', 'clock.ts', 'getTime(): number { return this.time }'],
    ['Clock.id', 'clock.ts', 'static id(x: number): number { return x }'],
    ['Clock.later', 'clock.ts', 'async later(x: number): Promise<number> { return x }'],
    ['User.read', 'user.ts', 'read(clock: Clock): number { return clock.now }'],
  ]);
});

test.each([{}, { isolated: true }])('keeps the locations in a JavaScript file with %o', async (options) => {
  const file = join(dir, 'clock.js');
  writeFileSync(
    file,
    `export class Clock {
  constructor() { this.time = 0 }
  /** @ensures Object.is(result, this.time) */
  get now() { return this.time }
  /** @ensures Object.is(result, this.time) */
  getTime() { return this.time }
}`,
  );
  expect(await located([file], options)).toEqual([
    ['Clock.get.now', 'clock.js', 'get now() { return this.time }'],
    ['Clock.getTime', 'clock.js', 'getTime() { return this.time }'],
  ]);
});

test('progress publishes each result before checking the next caller', async () => {
  const file = join(dir, 'progress.ts');
  writeFileSync(
    file,
    `
    /** @ensures result === x */
    export function identity(x: bigint): bigint { return x; }
    /** @ensures result !== x */
    export function broken(x: bigint): bigint { return identity(x); }
  `,
  );
  const events: string[] = [];
  const report = await verify([file], {
    onProgress(event) {
      events.push(event.status + ' ' + event.name);
      if (event.status === 'verified') expect(event.summary.name).toBe(event.name);
    },
  });
  expect(events).toEqual(['checking identity', 'verified identity', 'checking broken', 'failed broken']);
  expect(report.verified).toEqual(['identity']);
  expect(report.diagnostics).toHaveLength(1);
});

test('summarizes inferred bounds and distinct verified body dependencies after solving', async () => {
  const file = join(dir, 'assurance.vts');
  const scan = readFileSync('examples/native/scan.vts', 'utf8').replace(/    (invariant|decreases) .*;/g, '');
  writeFileSync(
    file,
    scan +
      `
function twice(items: readonly bigint[]): int
  ensures result >= 0;
{
  const first = findNonzero(items);
  return findNonzero(items);
}
function bare(n: bigint): bigint { return n; }
function mixed(n: bigint): bigint ensures result === n; { const unused = bare(n); return n; }
`,
  );
  const summaries: ContractSummary[] = [];
  const report = await verify([file], { onSummary: (s) => summaries.push(s) });
  expect(report.diagnostics).toEqual([]);
  expect(summaries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'findNonzero', inferredLoopClauses: 2, verifiedCallees: 0 }),
      expect.objectContaining({ name: 'twice', inferredLoopClauses: 0, verifiedCallees: 1 }),
      expect.objectContaining({ name: 'mixed', verifiedCallees: 0 }),
    ]),
  );
});
