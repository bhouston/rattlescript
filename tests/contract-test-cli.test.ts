import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, afterAll } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'generated-contract-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function run(file: string, ...flags: string[]) {
  return runWith('12', file, ...flags);
}
function runWith(inputs: string, file: string, ...flags: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'packages/cli/src/cli.ts',
      'test',
      join(dir, file),
      '--inputs',
      inputs,
      '--seed',
      '77',
      ...flags,
    ],
    { encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  return { status, stdout };
}
test.each(['js', 'ts'])('real %s import, then fixed helper', (ext) => {
  const file = 'highest.' + ext;
  const helper = join(dir, 'floor.' + ext);
  writeFileSync(helper, 'export function largest(values){return Math.max(0,...values)}');
  writeFileSync(
    join(dir, file),
    `import {largest} from './floor.${ext}';
/** @param {readonly number[]} scores
 * @requires scores.length > 0
 * @requires scores.every(score => -100 <= score && score <= 100)
 * @ensures scores.includes(result) */
export function highest(scores${ext === 'ts' ? ':readonly number[]' : ''}){return largest(scores)}`,
  );
  const failure = run(file);
  expect(failure.status).toBe(1);
  expect(failure.stdout).toMatch(/-1.*@ensures scores.includes\(result\).*result = 0.*seed 77/);
  writeFileSync(helper, 'export function largest(values){return Math.max(...values)}');
  expect(run(file)).toMatchObject({ status: 0, stdout: expect.stringContaining('no failure in 12 inputs') });
  expect(run('high*.' + ext)).toMatchObject({ status: 0, stdout: expect.stringContaining('no failure in 12 inputs') });
});
test('preserve old arguments, deterministic samples, unsupported types and impossible guards', () => {
  writeFileSync(
    join(dir, 'values.ts'),
    `type Point={x:number};
 /** @ensures p.x === old(p.x) + 1 || Number.isNaN(p.x) */
 export function update(p:Point,flag:boolean,n:bigint,s:string,kind:'one'|'two',opt?:number){p.x++;return flag}
 /** @ensures result */
 export function callback(f:()=>boolean){return f()}
 /** @requires n > 3 && n < 1
  * @ensures result */
 export function impossible(n:number){return true}
 /** @ensures unknownClause(n) */
 export function unsupported(n:number){return n}
 `,
  );
  const result = run('values.ts', '--json');
  expect(result).toEqual(run('values.ts', '--json'));
  expect(JSON.parse(result.stdout)).toMatchObject({ seed: 77, summary: { tested: 1, skipped: 3, failed: 0 } });
  expect(result.stdout).toContain('too few');
  expect(result.stdout).toContain('unsupported parameter type');
  expect(result.stdout).toContain('unsupported contract call');
});
test('a thrown error and a timeout include their inputs', () => {
  writeFileSync(
    join(dir, 'bad.ts'),
    `/** @ensures result */
 export function throws(n:number){throw new Error('oops')}
 /** @ensures result */
 export function hangs(n:number){while(true){}}
 `,
  );
  const result = run('bad.ts', '--timeout', '1.5s');
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/threw \[ 0 \].*oops/);
  expect(result.stdout).toContain('timeout [ 0 ]');
});

test('interface records, bigint literal unions, exported aliases and default arguments', () => {
  writeFileSync(
    join(dir, 'aliases.ts'),
    `
interface Point {x:number}
/** @ensures Object.is(result, p.x) */
function point(p:Point, size: 3n | -5n) { return p.x }
export {point as coordinate}
/** @ensures Object.is(result, x) */
export function defaults(x:number=12) {return x}
/** @ensures x++ > 0 */
export function mutating(x:number) { return x }
`,
  );
  const result = run('aliases.ts', '--json');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    results: [
      { name: 'coordinate', status: 'complete' },
      { name: 'defaults', status: 'complete' },
      { name: 'mutating', status: 'skipped' },
    ],
    summary: { tested: 2, skipped: 1 },
  });
  expect(result.stdout).toContain('unsupported mutation');
});

test('tries noninteger, string, bigint and array length boundaries from preconditions', () => {
  writeFileSync(
    join(dir, 'bounds.ts'),
    `
/** @requires x === 0.25
 * @ensures result */
export function decimal(x:number){return false}
/** @requires x === 'puzzle'
 * @ensures result */
export function word(x:string){return false}
/** @requires x === -9876543210123456789n
 * @ensures result */
export function large(x:bigint){return false}
/** @requires xs.length > 20
 * @ensures result */
export function more(xs:boolean[]){return false}
/** @ensures result */
export function alias(a: number[], b: number[]){return a !== b}`,
  );
  const result = run('bounds.ts', '--json');
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ summary: { tested: 5, failed: 5, skipped: 0 } });
  expect(result.stdout).toContain('0.25');
  expect(result.stdout).toContain('puzzle');
  expect(result.stdout).toContain('b === a');
  expect(result.stdout).toContain('-9876543210123456789n');
});

test('draws numbers inside the limits of the preconditions', () => {
  writeFileSync(
    join(dir, 'lerp.js'),
    `/** @param {number} a
 * @param {number} b
 * @param {number} t
 * @requires 0 <= a && a <= b
 * @requires (b <= 1000 && 0 <= t && t <= 1)
 * @ensures result <= b */
export function lerp(a, b, t) { return a + (b - a) * t; }
/** @param {number} i
 * @param {number} n
 * @requires Number.isInteger(i) && -3 <= i && i < n && n <= 7
 * @ensures Number.isInteger(result) && result < 7 */
export function index(i, n) { return i; }`,
  );
  const { status, stdout } = runWith('5000', 'lerp.js');
  expect(status).toBe(1);
  const [, a, b, t, result] = /lerp  failed \[ (.*), (.*), (.*) \] @ensures result <= b result = (\S+)/.exec(stdout)!;
  expect(t).toBe('1');
  expect(Number(a) + (Number(b) - Number(a)) * 1).toBe(Number(result));
  expect(Number(result)).toBeGreaterThan(Number(b));
  expect(stdout).toContain('index  no failure in 5000 inputs');
});

test('implication guards both kinds of clauses and reports the original failing claim', () => {
  writeFileSync(
    join(dir, 'implies.ts'),
    `/** @ensures implies(count === 0, result === 1) */
export function next(count: number) { return count + 1 }
 /** @requires implies(p !== undefined, p.x === 0)
  * @ensures implies(p !== undefined, implies(old(p.x) === 0, p.x === 1)) */
export function update(p?: { x:number }) { if (p) p.x++ }
 /** @ensures implies(count === 0, result === 1) */
export function wrong(count: number) { return count }
 /** @ensures implies(true) */
export function malformed() { return true }`,
  );
  const { status, stdout } = run('implies.ts', '--json');
  expect(status).toBe(1);
  expect(JSON.parse(stdout)).toMatchObject({
    results: [
      { name: 'next', status: 'complete' },
      { name: 'update', status: 'complete' },
      { name: 'wrong', status: 'failed' },
      { name: 'malformed', status: 'skipped' },
    ],
  });
  expect(stdout).toContain('implies(count === 0, result === 1)');
});

test('uses sums, absolute values and constant factors to limit nested record fields', () => {
  writeFileSync(
    join(dir, 'field.ts'),
    `
  /** @requires 0.91 < p.x && Math.abs(p.x) < 0.92
   * @requires p.y.z > 9.07 && p.x + p.y.z <= 10
   * @requires p.y.z <= 2 * t && t < 4.55
   * @ensures result */
  export function check(p:{x:number,y:{z:number}}, t:number){return true}`,
  );
  expect(run('field.ts')).toMatchObject({ status: 0, stdout: expect.stringContaining('no failure in 12 inputs') });
});
