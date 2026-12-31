import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// Each reader promises true. Run the witness separately so its call sites cannot help
// the verifier discover a hidden write that a caller outside the project can make.
interface Example {
  issue: number;
  reader: string;
  source: string;
  other?: string;
  isolated?: boolean;
  witness: string;
  existingReason?: RegExp;
}

const examples: Example[] = [
  ...['this.y = k.z;', 'const t = k.z; this.y = t;'].map((write) => ({
    issue: 2397,
    existingReason: /comes from a member of a value of type any/,
    reader: 'P.ok',
    source: `export class P {
  y: number = 0;
  put(k: any): void { ${write} }
  /** @ensures result === true */
  ok(): boolean { return typeof this.y === 'number'; }
}`,
    witness: 'const p = new P(); p.put({}); return p.ok();',
  })),
  {
    issue: 762,
    existingReason: /can be read before the constructor sets it/,
    reader: 'A.bad',
    source: `type Options = { size: number };
type Part = { options?: Options };
function pick(o: Part): Options { return { size: 1 }; }
function loose(o: Part): Options { return { ...o.options! }; }
let alt = pick;
export function set(): void { alt = loose; }
export class A {
  options: Options;
  constructor() { this.options = alt(this); }
  /** @ensures result === true */
  bad(): boolean { return typeof this.options.size === 'number'; }
}`,
    witness: 'set(); return new A().bad();',
  },
  {
    issue: 2038,
    existingReason: /Field m .*from a call .*build\(\)/,
    reader: 'L.bad',
    isolated: true,
    source: `/** @returns {number} */
function build() {
  // @ts-ignore
  return 'x';
}
export class L {
  /** @type {number} */ m = 0;
  /** @param {number} x
   * @returns {void} */
  set(x) { this.m = x; }
  /** @returns {boolean}
   * @ensures result === true */
  bad() { return typeof this.m === 'number'; }
}
/** @param {L} l
 * @returns {void} */
export function put(l) { l.set(build()); }`,
    witness: 'const l = new L(); put(l); return l.bad();',
  },
  {
    issue: 2077,
    existingReason: /Field n .*The call .*gives the parameter x a value of another type/,
    reader: 'N.isNumber',
    source: `export class N {
  n: number = 0;
  set(x: number): void { this.n = x; }
  /** @ensures result === true */
  isNumber(): boolean { return typeof this.n === 'number'; }
}`,
    other: `import type { N } from './a.js';
export function go(v: N): void { (v as any).set('x'); }`,
    witness: 'const n = new N(); go(n); return n.isNumber();',
  },
  {
    issue: 2168,
    existingReason: /Field xs is given a value of another type/,
    reader: 'L.bad',
    source: `export class L {
  xs: number[] = [1];
  n: number = 0;
  up(): void { this.n = this.xs[0]!; }
  /** @ensures result === true */
  bad(): boolean { return typeof this.n === 'number'; }
}`,
    other: `import type { L } from './a.js';
export function store(l: L): void { (l.xs as any)[0] = 'a'; }`,
    witness: 'const l = new L(); store(l); l.up(); return l.bad();',
  },
  {
    issue: 2170,
    reader: 'P.ok',
    source: `type Opt = { size: number };
export class P {
  options: Opt = { size: 1 };
  part(x: Partial<Opt>): void { this.options = { ...this.options, ...x }; }
  /** @ensures result === true */
  ok(): boolean { return typeof this.options.size === 'number'; }
}`,
    witness: 'const p = new P(); p.part({ size: undefined }); return p.ok();',
    existingReason: /Field options is given a value of another type/,
  },
  {
    issue: 2190,
    reader: 'Polygon.isNumber',
    source: `export class Polygon {
  points: number[];
  n: number = 0;
  constructor(flat: number[] | string[]) { this.points = flat as number[]; }
  up(): void { this.n = this.points[0]!; }
  /** @ensures result === true */
  isNumber(): boolean { return typeof this.n === 'number'; }
}`,
    witness: "const p = new Polygon(['a']); p.up(); return p.isNumber();",
    existingReason: /Field points is given a value of another type/,
  },
  {
    issue: 2220,
    reader: 'Reader.claim',
    source: `export interface Size { f: number }
export class Reader {
  /** @ensures result === true */
  claim(s: Size): boolean { return typeof s.f === 'number'; }
}
function put<O, K extends keyof O>(o: O, k: K, name: string): void { (o[k] as any)[name] = 'a'; }`,
    witness: "const s = { f: 1 }; put({ a: s }, 'a', 'f'); return new Reader().claim(s);",
  },
  {
    issue: 2220,
    reader: 'claim',
    existingReason: /Field width is given a value of another type/,
    source: `export interface Size { width: number }
/** @ensures result === true */
export function claim(s: Size): boolean { return typeof s.width !== 'string'; }
export class Parts<T> {
  readonly parts = Object.create(null) as T;
  put(name: string): void { (this.parts as any)[name] = 'a'; }
}
export const p = new Parts<{ a: number }>();
p.put('width');
const isSize = (x: object): x is Size => 'width' in x;
const a = p.parts;
export const r = isSize(a) ? claim(a) : true;`,
    witness: 'return r;',
  },
  {
    issue: 2220,
    reader: 'wide',
    existingReason: /Field width is given a value of another type/,
    source: `export class L { width: number = 1; }
/** @ensures result === true */
export function wide(l: L): boolean { return typeof l.width !== 'string'; }
export class D {
  readonly parts = Object.create(null);
  put(name: string): void { this.parts[name] = 'a'; }
}
export const d = new D();
d.put('width');
export const r = wide(d.parts);`,
    witness: 'return r;',
  },
  {
    issue: 2369,
    existingReason: /suppressions are unsupported in code that L uses/,
    reader: 'L.bad',
    source: `export class L {
  n: number = 0;
  /** @ensures result === true */
  bad(): boolean { return typeof this.n === 'number'; }
}`,
    other: `import type { L } from './a.js';
function build(): number {
  // @ts-ignore
  return 'x';
}
export function make(): number[] { return [build()]; }
export function use(l: L, b: number[]): void { l.n = b[0]!; }`,
    witness: 'const l = new L(); use(l, make()); return l.bad();',
  },
];

test.each(examples.flatMap((example) => [false, true].map((storeIdentity) => ({ ...example, storeIdentity }))))(
  'strict stores refuse $reader (#$issue), storeIdentity=$storeIdentity',
  async ({ issue, reader, source, other, isolated, witness, existingReason, storeIdentity }) => {
    const { outputText } = ts.transpileModule(`${source}\n${other ?? ''}\nfunction run() { ${witness} }`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    expect(evaluate(outputText, 'run').run()).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'verifyscript-strict-'));
    try {
      const files = [join(dir, isolated ? 'a.js' : 'a.ts')];
      writeFileSync(files[0], source);
      if (other) {
        files.push(join(dir, 'b.ts'));
        writeFileSync(files[1], other);
      }
      const { verified, diagnostics } = await verify(files, { isolated, strictStores: true, storeIdentity });
      expect(verified).not.toContain(reader);
      // Some examples also have diagnostics in the writer. Only the reader's own refusal counts.
      const name = reader.slice(reader.lastIndexOf('.') + 1);
      const line = source.split('\n').findIndex((text) => text.includes(name + '(')) + 1;
      const messages = diagnostics.filter((d) => d.file === files[0] && d.line === line).map((d) => d.message);
      // A hidden error is reported at the suppression and names each class that depends on it.
      if (issue === 2369)
        messages.push(...diagnostics.filter((d) => d.file === files[1] && d.line === 3).map((d) => d.message));
      expect(messages.join('\n')).toMatch(existingReason ?? /^Strict stores:/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
