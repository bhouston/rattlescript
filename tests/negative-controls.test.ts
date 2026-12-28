import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const zero = {
  property: 'result === 0',
  replacement: 'result === 1',
  witness: { value: '0' },
};
const round = (name: string) => `/**
 * @requires value === 0
 * @ensures target: result === 0
 */
export function ${name}(value: number): number { return Math.round(value); }`;

test.each(['round', 'toolkitRound'])('Math.round inside %s retains its own binding', async (name) => {
  for (const replacement of ['result === 1', 'false'])
    await expectProofPair({ ...zero, source: round(name), replacement, name });
});

test('a shadowing parameter takes precedence over the module constant', async () => {
  await expectProofPair({
    ...zero,
    source: `const value = 1;
  /** @requires value === 0
   * @ensures target: result === 0 */
  export function subject(value:number):number { return value; }`,
  });
});

const moduleText = (n: number) => `/** @ensures result === ${n} */
export function read():number {return ${n};}`;
test.each([1, 2])('renamed import selects module %i even with the other read in scope', async (n) => {
  await expectProofPair({
    files: { 'a.ts': moduleText(1), 'b.ts': moduleText(2) },
    source: `import {read as first} from './a.js';
    import {read as second} from './b.js';
    /** @ensures target: result === ${n} */
    export function subject():number {return ${n === 1 ? 'first' : 'second'}();}`,
    property: 'result === ' + n,
    replacement: 'result === ' + (3 - n),
    witness: { $result: String(n) },
  });
});

const meter = (name: string, n: number) => `interface ${name} {
  /** @ensures result === ${n} */
  read(): number;
}`;
test.each([1, 2])('caller uses the external summary for receiver %i', async (n) => {
  await expectProofPair({
    files: { 'meters.d.ts': meter('First', 1) + meter('Second', 2) },
    packs: ['meters.d.ts'],
    source: `/** @ensures target: result === ${n} */
    export function subject(m: ${n === 1 ? 'First' : 'Second'}):number { return m.read(); }`,
    property: 'result === ' + n,
    replacement: 'result === ' + (3 - n),
    witness: { $result: String(n) },
  });
});

test('missing external summary is diagnosed separately', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rts-absent-'));
  try {
    const file = join(dir, 'subject.ts');
    writeFileSync(
      file,
      `interface First {read():number;}
    /** @ensures target: result === 1 */
    export function subject(m:First):number {return m.read();}`,
    );
    const report = await verify([file]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toMatch(/m.read .*behavior is unknown/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('safe division cannot discharge a false output property', async () => {
  await expectProofPair({
    source: `/** @requires d === 2n
   * @ensures target: result === 2n */
  export function subject(d:bigint):bigint {return 5n / d;}`,
    property: 'result === 2n',
    replacement: 'result === 3n',
    witness: { d: '2' },
  });
});

test('the controls catch a checker that accepts every program', async () => {
  await expect(
    expectProofPair({ ...zero, source: round('subject') }, async () => ({ verified: ['subject'], diagnostics: [] })),
  ).rejects.toThrow(/result === 1/);
});

test('a valid array index is independent of the value at that index', async () => {
  await expectProofPair({
    source: `/** @requires a.length === 1 && a[0] === 4n
   * @ensures target: result === 4n */
  export function subject(a:bigint[]):bigint {return a[0]!;}`,
    property: 'result === 4n',
    replacement: 'result === 3n',
    witness: { $result: '4' },
  });
});

test('an inferred loop bound does not prove the wrong final count', async () => {
  await expectProofPair({
    source: `/** @requires n === 3n
   * @ensures target: result === n */
  export function subject(n:bigint):bigint {let i=0n; while(i<n){i++;} return i;}`,
    property: 'result === n',
    replacement: 'result === n+1n',
    witness: { n: '3' },
  });
});
