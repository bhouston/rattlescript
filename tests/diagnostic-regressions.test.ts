import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-diagnostic-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(name: string, text: string) {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}

test('a call that returns an array depends on the failed callee', async () => {
  const file = fixture(
    'slice.mjs',
    `/**
 * @param {string} text
 * @returns {readonly number[]}
 * @ensures result.length === 4
 */
function four(text) {
  const parts = text.split(',').map(Number);
  return parts.length === 4 ? parts : [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
}

/**
 * @param {string} text
 * @returns {readonly number[]}
 * @ensures result.length === 2
 */
export function lastTwo(text) {
  return four(text).slice(2);
}
`,
  );
  expect(await verify([file])).toMatchObject({
    verified: [],
    diagnostics: [
      { file, line: 7, message: expect.stringContaining('Expected map(') },
      { file, line: 17, message: 'Unverified callee four' },
    ],
  });
});

test('a note after a specialized function uses the original file coordinates', async () => {
  const callee = fixture(
    'callee.ts',
    `export function size(value: string): number;
export function size(value: number): number;
/** @ensures positive: result >= */
export function size(value: string | number) {
  return typeof value === "string" ? value.length : Math.abs(value);
}
`,
  );
  const caller = fixture(
    'caller.ts',
    `import { size } from "./callee";

/** @ensures same: result === value */
export const pick = <T extends "a" | "b">(value: T):
  | T
  | "a"
  | "b" => {
  return size(value) > 0 ? value : "a";
};

export const a = 1;
export const b = 2;
export const c = 3;
export const d = 4;

/** @ensures same: result === value */ export const identity = (value: number) => value;
`,
  );
  expect(await verify([callee, caller], { contractsOnly: true })).toMatchObject({
    verified: [],
    diagnostics: [
      { file: callee, line: 3, message: expect.stringContaining('Expected one expression on one line after @ensures') },
      {
        file: caller,
        line: 4,
        column: 14,
        message: expect.stringContaining('pick is not checked. A problem in callee.ts:3'),
      },
      {
        file: caller,
        line: 16,
        column: 53,
        message: expect.stringContaining('identity is not checked. A problem in callee.ts:3'),
      },
    ],
  });
});

test('cyclic defaults only report the TypeScript error', async () => {
  const file = fixture(
    'cycle.ts',
    `interface N { next: N; size: number }
export class P {
  a: N | undefined;
  n: number = 0;
  f(k: number, a: N = b.next, b: N = a.next): void { this.a = a; this.n = a.size; }
  /** @ensures result === true */
  ok(): boolean { return typeof this.n === 'number'; }
}
`,
  );
  expect((await verify([file])).diagnostics).toMatchObject([
    { file, line: 5, message: expect.stringContaining('TS2373') },
  ]);
});

test('a tested cast reports the chosen element type against the field', async () => {
  const file = fixture(
    'cast.ts',
    `interface Point { x: number }
export class Names {
  xs: string[] = [];
  n: string = '';
  constructor(points: Point[] | number[]) {
    const target: { xs: (number | string)[] } = this;
    let flat = points;
    if (typeof flat[0] !== 'number') {
      const p: number[] = [];
      for (let i = 0; i < flat.length; i++) p.push((flat[i] as Point).x);
      flat = p;
    }
    target.xs = flat as number[];
  }
  up(): void { this.n = this.xs[0]!; }
  /** @ensures result === true */
  claim(): boolean { return typeof this.n === 'string'; }
}
`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { file, message: expect.stringContaining('Type number is not assignable to type string') },
  ]);
  expect(report.diagnostics[0]!.message).not.toContain('without a test');
});

test('an unparseable import on a separate isolated root does not stop a method', async () => {
  const counter = fixture(
    'class.js',
    `class Counter {
  /** @type {boolean} */
  changed;
  constructor() { this.changed = true; }
  /**
   * @returns {void}
   * @ensures !this.changed
   */
  reset() { this.changed = false; }
}
export { Counter };
`,
  );
  const text = `import { twice } from './flow.js';
/**
 * @param {number} x
 * @returns {number}
 * @requires x > 0
 * @ensures result >= 0
 */
export function half(x) { return x / 2; }
export const four = () => twice(2);
`;
  const other = fixture('other.js', text);
  fixture(
    'flow.js',
    `type Size = {| width: number |};
export function twice(x: number): number { return 2 * x; }
`,
  );
  const result = await verify([counter, other], { isolated: true });
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.toSorted()).toEqual(['Counter.reset', 'half']);
  fixture('other.js', "import './class.js';\n" + text);
  const connected = await verify([counter, other], { isolated: true });
  expect(connected.verified).not.toContain('Counter.reset');
  expect(connected.diagnostics).toMatchObject([
    { file: counter, message: expect.stringContaining('Invalid JavaScript in') },
  ]);
});
