import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  'for (const item of items) item.score = 1;',
  'for (let i = 0; i < items.length; i++) { items[i].score = 1; }',
])('reset the field of every element with %s', async (body) => {
  const property = 'items.every((item) => item.score === 1)';
  await expectProofPair({
    source: `interface Item { id:number; score:number }
   /** @ensures target: ${property} */
   export function subject(items:Item[]):void { ${body} }`,
    property,
    replacement: 'items.every((item) => item.score === 2)',
    witness: {},
  });
});

test('two positions can name the same object during the reset', async () => {
  const property = 'items[0].score === 1 && items[1].score === 1';
  await expectProofPair({
    source: `interface Item {score:number}
 /** @requires items.length === 2 && items[0] === items[1]
 * @ensures target: ${property} */
 export function subject(items: Item[]):void {for(const item of items) item.score=1;}`,
    property,
    replacement: 'items[0].score === 2',
    witness: {},
  });
});

test('quantified reads distinguish different objects and agree with indexed reads', async () => {
  const property = 'items.some(item => item.id === 1)';
  await expectProofPair({
    source: `interface Item {score:number; id:number}
 /** @requires items.length === 2 && items[0].id === 1 && items[1].id === 2
 * @ensures target: ${property} */
 export function subject(items: Item[]):void {for(const item of items) item.score=1;}`,
    property,
    replacement: 'items.every(item => item.id === 1)',
    witness: {},
  });
});

test('a shorter traversal cannot establish the full reset', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-short-reset-'));
  try {
    const path = join(dir, 'short.ts');
    writeFileSync(
      path,
      `interface Item {score:number}
 /** @ensures items.every(item=>item.score===1) */
 export function skipLast(items:Item[]):void {for(let i=0;i<items.length-1;i++)items[i].score=1;}`,
    );
    const report = await verify([path]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join()).toContain('is changed here');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
