import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.each([true, false])('module scalar reads, imported=%s (#3143)', async (imported) => {
  const state = `export let recording = false;
export let label = "Stop";
export function setRecording(value: boolean): void { recording = value; }
export function setLabel(value: string): void { label = value; }`;
  const property = 'result === "Stop" || result === "Record"';
  await expectProofPair({
    source: `${imported ? "import { recording, label } from './state.js';" : state}
/** @ensures target: ${property} */
export function subject(): string { return recording && label === "Stop" ? "Stop" : "Record"; }`,
    files: imported ? { 'state.ts': state } : {},
    property,
    replacement: 'result === "Record"',
    witness: {},
  });
});

test('refuse a disguised write (#3143)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scalar-'));
  try {
    const file = join(dir, 'input.ts');
    writeFileSync(
      file,
      `let flag=false;
export function bad(x:any):void { flag=x; }
/** @ensures result */
export function read():boolean { return typeof flag === 'boolean'; }`,
    );
    expect((await verify([file])).diagnostics.map((d) => d.message).join(' ')).toContain('variable that can change');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  ['const x=set(JSON.parse("7"));', false],
  ['const x=set(7 as any);', true],
  ['const a={v:true};const b:{v:boolean|number}=a;const x=(b.v=1);const y=set(a.v);', false],
] as const)('reject an unchecked setter call %s', async (call, imported) => {
  const dir = mkdtempSync(join(tmpdir(), 'scalar-call-'));
  try {
    const file = join(dir, 'subject.ts');
    const state = 'export let flag=false; export function set(value:boolean):void {flag=value;}';
    if (imported) writeFileSync(join(dir, 'state.ts'), state);
    writeFileSync(
      file,
      `${imported ? "import {flag,set as change} from './state.js';" : state}
${imported ? call.replace('set(', 'change(') : call}
/** @ensures result */
export function read():boolean {return typeof flag === 'boolean';}`,
    );
    const report = await verify([file]);
    expect(report.verified).not.toContain('read');
    expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('variable that can change');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
