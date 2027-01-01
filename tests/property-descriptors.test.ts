import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';
test('proof and counterexample for isFrozen', async () => {
  await expectProofPair(
    {
      name: 'isFrozen',
      source: `/** @ensures target: implies(value === null, result) */
export function isFrozen(value: any): boolean {
  if (value === null || typeof value !== 'object') return true
  return Object.isFrozen(value)
}`,
      property: 'implies(value === null, result)',
      replacement: '!result',
      witness: {},
    },
    verifyWithAssumptions,
  );
});
test('proof and counterexample for hasGetter', async () => {
  await expectProofPair(
    {
      name: 'hasGetter',
      source: `/** @ensures target: implies(result, value !== null) */
export function hasGetter(value: any, key: string): boolean {
  if (typeof value !== 'object' || value === null) return false
  const found = Object.getOwnPropertyDescriptor(value, key)
  return found !== undefined && found.get !== undefined
}`,
      property: 'implies(result, value !== null)',
      replacement: 'result',
      witness: {},
    },
    verifyWithAssumptions,
  );
});
test('proof and counterexample for find', async () => {
  await expectProofPair(
    {
      name: 'find',
      source: `/** @ensures target: implies(value === null, result === undefined) */
export function find(value: any, key: string): PropertyDescriptor | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  return Object.getOwnPropertyDescriptor(value, key)
}`,
      property: 'implies(value === null, result === undefined)',
      replacement: 'result !== undefined',
      witness: {},
    },
    verifyWithAssumptions,
  );
});
test('proof and counterexample for frozenX', async () => {
  await expectProofPair(
    {
      name: 'frozenX',
      source: `interface Point {
  readonly x: number
}
/** @ensures target: Object.is(result, point.x) */
export function frozenX(point: Point): number {
  Object.freeze(point)
  return point.x
}`,
      property: 'Object.is(result, point.x)',
      replacement: '!Object.is(result, point.x)',
      witness: {},
    },
    verifyWithAssumptions,
  );
});

test('freezing a record prevents callers from assuming it remains writable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-frozen-'));
  try {
    const file = join(dir, 'check.ts');
    writeFileSync(
      file,
      `interface Point {readonly x:number}
 /** @ensures Object.is(result,p.x) */
 function frozen(p:Point):number{Object.freeze(p);return p.x}
 /** @ensures true */
 export function caller(p:Point):number{return frozen(p)}`,
    );
    expect((await verify([file])).diagnostics.map((d) => d.message)).toContain(
      'A function that freezes an argument must be checked on its own',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
