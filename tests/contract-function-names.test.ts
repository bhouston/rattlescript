import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-names-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(source: string, extension = '.js') {
  const file = join(dir, `names${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
const own = (name: string) =>
  `Contracts cannot call ${name}, because the program declares or imports a value with that name`;
async function rejects(name: string, files: string[], isolated = true) {
  const report = await verify(files, { isolated });
  expect(report.verified, name).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain(own(name));
}
const verified = async (files: string[], isolated = true) => (await verify(files, { isolated })).verified;

const range = `/** @param {number} n
 * @returns {number}
 * @requires uintRange(n, 1000)
 * @ensures result <= 1000 */
export function f(n) { return n; }
`;
const extreme = (name: string, operator: string, empty: string) => `/** @param {Array<number>} array
 * @returns {number}
 * @requires noNaN(array)
 * @ensures Object.is(result, ${name}(array)) */
export function f(array) {
  if (array.length === 0) return ${empty};
  let best = array[0];
  for (let i = 1, l = array.length; i < l; ++i) {
    if (array[i] ${operator} best) best = array[i];
  }
  return best;
}
`;
const method = (contract: string) => `export class C {
  constructor() { this.x = 0; }
  /** @param {number} v
   * @returns {void}
   ${contract} */
  set(v) { this.x = v; }
}
`;

// Each source verifies, and every function its contracts call is read by name.
const sources: Record<string, string> = {
  uintRange: range,
  'noNaN firstMinimum': extreme('firstMinimum', '<', 'Infinity'),
  'noNaN firstMaximum': extreme('firstMaximum', '>', '-Infinity'),
  someAtLeast: `/** @param {Array<number>} array
 * @returns {boolean}
 * @ensures result === someAtLeast(array, 65535) */
export function f(array) {
  for (let i = array.length - 1; i >= 0; --i) {
    if (array[i] >= 65535) return true;
  }
  return false;
}
`,
  'writableRanges appendedRange': `export class R {
  constructor() { this.updateRanges = []; }
  /** @param {number} start
   * @param {number} count
   * @requires writableRanges(this.updateRanges)
   * @requires this.updateRanges.length < Uint32.MAX_VALUE
   * @ensures appendedRange(this.updateRanges, start, count) */
  add(start, count) { this.updateRanges.push({ start, count }); }
}
`,
  'boundedSequence validCapacity appended shifted': readFileSync('examples/isolated/queue.js', 'utf8'),
  'stridedFloat64 completeRow writesRow': readFileSync('examples/isolated/strided-write.js', 'utf8'),
  'float64View disjointStorage': `export class Views {
  /** @param {float64} x
   * @requires float64View(this.a)
   * @requires float64View(this.b)
   * @requires this.a.length === 2
   * @requires this.b.length === 2
   * @requires disjointStorage(this.a, this.b)
   * @ensures Object.is(this.b[1], old(this.b[1])) */
  store(x) { this.a[1] = x; }
}
`,
  disjointFloat64: `export class Samples {
  /** @param {number} index
   * @requires disjointFloat64(this.input, this.output)
   * @requires this.input.length === 4
   * @requires this.output.length === 2
   * @requires this.stride === 2
   * @requires index === 1
   * @ensures result === this.output
   * @ensures Object.is(result[0], this.input[2]) */
  copy(index) {
    const input = this.input, output = this.output, stride = this.stride, offset = index * stride;
    for (let i = 0; i !== stride; ++i) { output[i] = input[offset + i]; }
    return output;
  }
}
`,
  preservesState: `export class C {
  notify() {}
  /** @param {number} v
   * @requires preservesState(this.notify)
   * @ensures Object.is(this.x, v) */
  set(v) { this.x = v; this.notify(); return this; }
}
`,
  old: method('* @ensures Object.is(this.x, v) || Object.is(this.x, old(this.x))'),
  implies: method('* @ensures implies(v > 0, this.x > 0)'),
  withinAbsolute: method('* @requires Number.isFinite(v)\n * @ensures withinAbsolute(this.x, v, 0)'),
};

test.each(Object.entries(sources))(
  'reads %s as contract functions only without a value of that name',
  async (names, source) => {
    expect(await verified([fixture(source)])).not.toEqual([]);
    for (const name of names.split(' '))
      await rejects(name, [fixture(`function ${name}() { return true; }\n${source}`)]);
  },
);

test.each(['uintRange', 'old', 'implies', 'withinAbsolute'])('covers every form that binds %s', async (name) => {
  const other = fixture(`export function ${name}() { return true; }\nexport default ${name};`).split(/[\\/]/).at(-1);
  for (const form of [
    `const ${name} = () => true;`,
    `var { ${name} } = { ${name}: () => true };`,
    `class ${name} {}`,
    `import { ${name} } from './${other}';`,
    `import ${name} from './${other}';`,
    `import * as ${name} from './${other}';`,
    // Another contract function under this name.
    `import { withinUlps as ${name} } from '@rattlescript/core';`,
    `globalThis.${name} = () => true;`,
    `function install() { window.${name} = () => true; }`,
  ]) {
    const source = form + '\n' + sources[name];
    await rejects(name, [fixture(source)]);
    // An ordinary check reads the contracts of classes by name.
    if (name !== 'uintRange') await rejects(name, [fixture(source)], false);
  }
  const globals = fixture(`declare function ${name}(...args: unknown[]): boolean;`, '.d.ts');
  await rejects(name, [fixture(sources[name]!), globals]);
  if (name !== 'uintRange') await rejects(name, [fixture(sources[name]!), globals], false);
});

test('a parameter takes the name in the contracts of its function', async () => {
  const contract =
    '/** @param {number} n\n * @param {number} implies\n * @returns {number}\n * @ensures implies(n > 0, result > 0) */\n';
  for (const source of [
    contract + 'export function f(n, implies) { return n; }',
    contract + 'export const f = (n, implies) => n;',
    `export class C {\n${contract}f(n, implies) { return n; }\n}`,
  ])
    for (const isolated of [false, true]) await rejects('implies', [fixture(source)], isolated);
});

test('checks the contracts of TypeScript classes', async () => {
  const source = `export class C {
  x: number = 0;
  /** @ensures implies(v > 0, this.x > 0) */
  set(v: number): void { this.x = v; }
}
`;
  expect(await verified([fixture(source, '.ts')], false)).toEqual(['C.set']);
  await rejects('implies', [fixture('function implies(): boolean { return true; }\n' + source, '.ts')], false);
});

test('checks the invariant of an imported class', async () => {
  const dependency = (form: string) =>
    fixture(`${form}\n/** @invariant implies(true, this.x <= 5) */
export class B {
  /** @type {number} */ x = 0;
}`)
      .split(/[\\/]/)
      .at(-1);
  const user = (path?: string) =>
    fixture(`import { B } from './${path}';
export class D {
  /** @param {B} b
   * @returns {number}
   * @ensures result <= 5 */
  n(b) { return b.x; }
}`);
  expect(await verified([user(dependency(''))])).toEqual(['D.n']);
  await rejects('implies', [user(dependency('class implies {}'))]);
});

test('a global value takes the name in the contracts of an imported file', async () => {
  const globals = fixture('declare function implies(a: boolean, b: boolean): boolean;', '.d.ts');
  const load = (source: string) => './' + fixture(source).split(/[\\/]/).at(-1);
  const invariant = (path: string) => `import { B } from '${path}';
export class D {
  /** @param {B} b
   * @returns {number}
   * @ensures result <= 5 */
  n(b) { return b.x; }
}`;
  const helper = (path: string) => `import { h } from '${path}';
export class D {
  /** @type {number} */ x = 0;
  /** @param {number} v
   * @requires v <= 5
   * @ensures Object.is(this.x, v) */
  n(v) { this.x = h(v); return this; }
}`;
  const field = `/** @invariant implies(true, this.x <= 5) */
export class B {
  /** @type {number} */ x = 0;
}`;
  const files = [
    invariant(load(field)),
    helper(
      load(`/** @param {number} v
 * @returns {number}
 * @requires implies(true, v <= 5) */
export function h(v) { return v; }`),
    ),
  ];
  for (const source of files) {
    expect(await verified([fixture(source)])).toEqual(['D.n']);
    for (const isolated of [true, false]) await rejects('implies', [fixture(source), globals], isolated);
  }
  // TypeScript reads the declaration beside a module, and the class checker reads the module.
  const path = load(field);
  writeFileSync(join(dir, path.replace('.js', '.d.ts')), 'export declare class B { x: number; }');
  expect(await verified([fixture(invariant(path))], false)).toEqual(['D.n']);
  await rejects('implies', [fixture(invariant(path)), globals], false);
});

test('no spelling of a call hides the name', async () => {
  for (const [name, source] of [
    ['uintRange', range],
    ['old', sources.old!],
  ] as const)
    for (const call of [
      `${name}\n * (`,
      `${name}\n (`,
      `${name} // note\n * (`,
      `(${name})(`,
      `${name}?.(`,
      `${name} (`,
      `\n * ${name}(`,
    ])
      for (const isolated of [true, false]) {
        const text = `function ${name}() { return true; }\n` + source.replace(name + '(', () => call);
        const checked = await verified([fixture(text)], isolated);
        expect(
          checked.filter((item) => item !== name),
          call,
        ).toEqual([]);
      }
});

test('a global implies does not take the meaning of the native contract function', async () => {
  const native = fixture(
    'export function f(x: int): int ensures implies(x === 1, result === 1); { return x; }',
    '.rts',
  );
  expect(await verified([native], false)).toEqual(['f']);
  await rejects(
    'implies',
    [native, fixture('declare const implies: (a: boolean, b: boolean) => boolean;', '.d.ts')],
    false,
  );
});

test('leaves names alone that no contract in scope calls', async () => {
  // A binding inside a function is not in scope of a contract.
  const local = 'export function other() {\n  const uintRange = 1;\n  return uintRange;\n}\n';
  expect(await verified([fixture(local + range)])).toEqual(['f']);
  // A contract that does not call the name, and a property of that name.
  const unused =
    '/** @param {number} n\n * @returns {number}\n * @ensures Object.is(result, n) */\nexport function f(n) { return n; }\n';
  expect(await verified([fixture('function uintRange() {}\nconst o = { noNaN: 1 };\n' + unused)])).toEqual(['f']);
  // The genuine contract function, imported for use in code or an editor.
  const core = "import { withinAbsolute } from '@rattlescript/core';\n" + sources.withinAbsolute;
  for (const isolated of [false, true]) expect(await verified([fixture(core)], isolated)).toEqual(['C.set']);
  // Without a call to it, a global function of any name is harmless.
  const globals = fixture('declare function uintRange(): void;', '.d.ts');
  expect(await verified([fixture(unused), globals])).toEqual(['f']);
});

const text = (claim: string, value: string) => `export class C {
  /** @param {string} s
   * @returns {string}
   * @ensures ${claim} */
  f(s) { return ${value}; }
}
/** @param {string} s */
export function bind(s) { return s; }
`;

test.each([
  ["result === 'bind( ' + s", "'bind( ' + s"],
  ["result === 'it\\'s bind( ' + s", "'it\\'s bind( ' + s"],
  ['result === `bind( ${s} bind(`', '`bind( ${s} bind(`'],
  ["/bind(a)/.test(s) || result === 'b'", "/bind(a)/.test(s) ? 'a' : 'b'"],
])('a literal in a contract calls nothing: %s', async (claim, value) => {
  expect(await verified([fixture(text(claim, value))])).toEqual(['C.f']);
  expect(await verified([fixture(text("result === 'c'", value))])).toEqual([]);
});

test.each([
  "result === 'a' + bind(s)",
  'result === `a${bind(s)}`',
  "/'/.test(s) || bind(s) === 'b'",
  "'(' + bind(s) + ')'",
  "result === 'a' and bind(s)",
])('a call next to a literal is still a call: %s', (claim) => rejects('bind', [fixture(text(claim, 's'))]));
