import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const point = 'interface Point { x: number; y: number }';

test('an object writer checks the absent case of another object parameter', async () => {
  const property = 'implies(anchor === undefined, target.x === 0)';
  await expectProofPair({
    source: `${point}
    /** @ensures target: ${property} */
    export function subject(target: Point, anchor: Point | undefined): void {
      target.x = anchor === undefined ? 0 : anchor.x;
    }`,
    property,
    replacement: 'implies(anchor === undefined, target.x === 1)',
    witness: { anchor: 'undefined' },
  });
});

test('a present parameter may refer to the object being written', async () => {
  const property = 'implies(undefined !== anchor, anchor.x === 7 || Object.is(anchor.x, old(anchor.x)))';
  await expectProofPair({
    source: `${point}
    /** @requires anchor !== undefined && anchor.x === 1
     * @ensures target: ${property} */
    export function subject(target: Point, anchor: Point | undefined): void {
      target.x = 7;
    }`,
    property,
    replacement: 'implies(undefined !== anchor, anchor.x === 1)',
    witness: { 'anchor.x': '1' },
  });
});

test.each([
  ['a non-null assertion', 'Point | undefined', 'target.x = anchor!.x;', 'anchor can be undefined'],
  ['a call through a non-null assertion', 'Point | undefined', 'target.x = read(anchor!);', 'anchor can be undefined'],
  ['two distinct missing values', 'Point | undefined | null', 'target.x = 0;', 'Pass the values of anchor'],
])('an object writer refuses %s', async (_, type, body, message) => {
  const dir = mkdtempSync(join(tmpdir(), 'optional-writer-'));
  try {
    const file = join(dir, 'write.ts');
    writeFileSync(
      file,
      `${point}
    function read(p: Point): number { return p.x; }
    /** @ensures true */
    export function wrong(target: Point, anchor: ${type}): void { ${body} }`,
    );
    const report = await verify([file]);
    expect(report.verified).not.toContain('wrong');
    expect(report.diagnostics).toMatchObject([{ message: expect.stringContaining(message) }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('negating an optional object guards the following field read', async () => {
  await expectProofPair({
    source: `${point}
    /** @ensures target: implies(anchor === undefined, target.x === 0)
     * @ensures implies(anchor !== undefined, Object.is(target.x, old(anchor.x))) */
    export function subject(target: Point, anchor: Point | undefined): void {
      if (!anchor) { target.x = 0; return; }
      target.x = anchor.x;
    }`,
    property: 'implies(anchor === undefined, target.x === 0)',
    replacement: 'implies(anchor === undefined, target.x === 1)',
    witness: { anchor: 'undefined' },
  });
});

test('a writer can use a helper that guards a possibly absent object', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'optional-helper-'));
  try {
    const file = join(dir, 'guard.ts');
    writeFileSync(
      file,
      `${point}
    /** @ensures implies(label === undefined, !result) */
    function overlaps(label: Point | undefined, bounds: Point): boolean {
      if (!label) return false;
      return label.x === bounds.x;
    }
    /** @ensures target.y === 1 */
    export function mark(target: Point, other: Point): void {
      target.y = 1;
      overlaps(other, target);
    }`,
    );
    const report = await verify([file]);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(expect.arrayContaining(['overlaps', 'mark']));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
