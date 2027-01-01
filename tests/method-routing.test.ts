import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { type Options, verifyWithAssumptions, verifyWithTests } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-routing-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
let count = 0;

async function check(files: Record<string, string>, options?: Options) {
  const root = join(directory, String(count++));
  const paths = Object.entries(files).map(([name, text]) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  });
  const { verified, diagnostics, assumptions } = await verifyWithAssumptions(paths, options);
  // Only a method that is lowered from its source has a parameter for the receiver itself.
  const direct = assumptions
    .filter(({ parameters }) => parameters.some((p) => p.name === 'this' && p.sort === 'object'))
    .map(({ name }) => name);
  return { verified, messages: diagnostics.map((d) => d.message), direct, assumptions };
}

const cls = (...members: string[]) => ({ 'c.ts': `export class C {\nn: number = 1;\n${members.join('\n')}\n}\n` });

test('lowers each supported method from its source and leaves the others to the rewriters', async () => {
  const result = await check(
    cls(
      '/** @returns {void}\n * @ensures this.n === 2 */\nset(): void { this.n = 2; }',
      '/** @requires this.n >= 0\n * @ensures result >= 0 */\nroot(): number { return Math.sqrt(this.n); }',
      '/** @ensures Object.is(result, by) */\nstep(by: number = 1): number { return by; }',
    ),
  );
  expect(result).toMatchObject({
    verified: ['C.set', 'C.root', 'C.step'],
    messages: [],
    direct: ['C.set', 'C.root'],
  });
  // The pack states the precondition of an executable call.
  const root = '/** @ensures true */\nroot(): number { return Math.sqrt(this.n); }';
  expect((await check(cls(root))).messages).toEqual(['Precondition failed calling Math.sqrt']);
});

test('getTime on a Date field reads the same value in code and postconditions', async () => {
  const source = `export class Day {
  /** @param {number} time */
  constructor(time) {
    /** @type {Date} */
    this.date = new Date(time);
  }

  /**
   * @returns {number}
   * @ensures Object.is(result, this.date.getTime())
   */
  valueOf() {
    return this.date.getTime();
  }
}
`;
  const run = (s: string) => check({ 'day.js': s });
  const right = await run(source);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('Day.valueOf');
  const bad = await run(source.replace('Object.is', '!Object.is'));
  expect(bad.messages).toEqual(['Postcondition failed']);
  const other = await run(source + '\nclass Other extends Date { getTime() { return Math.random(); } }');
  expect(other.verified).not.toContain('Day.valueOf');
  const replaced = await run(source + '\nDate.prototype.getTime = () => Math.random();');
  expect(replaced.verified).not.toContain('Day.valueOf');
  const mutation = await run(source.replace('return this.date', 'this.date.setTime(0); return this.date'));
  expect(mutation.verified).not.toContain('Day.valueOf');
});

test('calls a function of another file', async () => {
  const files = (ensures: string) => ({
    'math.js': `/** @param {number} v @returns {number} @requires v >= 0 */
export function root(v) { return Math.sqrt(v); }`.replaceAll(' @', '\n * @'),
    'c.js': `import { root as positive } from './math.js';
export class C {
  /**
   * @param {number} v
   * @returns {number}
   * @requires v >= 1
   * @ensures ${ensures}
   */
  run(v) { return positive(v); }
}`,
  });
  expect(await check(files('result >= 1'))).toMatchObject({ verified: ['root', 'C.run'], messages: [], direct: [] });
  expect((await check(files('result > 1'))).messages).toEqual(['Postcondition failed']);
  const wrong = files('true');
  wrong['c.js'] = wrong['c.js'].replace('v >= 1', 'v <= 1');
  expect((await check(wrong)).messages).toEqual(['Precondition failed calling positive']);
});

test('assumes that a notification keeps every field', async () => {
  const grant = '@requires preservesState(this.notify)';
  const members = (value = 'by') => [
    'notify(): void {}',
    `/** ${grant}\n * @ensures this.n === 2 */\nset(): C { this.n = 2; this.notify(); return this; }`,
    `/** ${grant}\n * @ensures Object.is(this.n, by) */\nput(by: number): C { this.set(); this.n = ${value}; return this; }`,
    // The snapshot has the name of a local, so the body has a block of its own.
    `/** ${grant}\n * @snapshot v = this.n\n * @ensures this.n === 1 && Object.is(v, old(this.n)) */
hidden(): C { const v = 1; this.n = v; this.notify(); return this; }`,
  ];
  const result = await check(cls(...members()));
  expect(result).toMatchObject({ messages: [], direct: ['C.set', 'C.put', 'C.hidden'] });
  expect(result.assumptions[0]).toMatchObject({ permissions: { notification: 'preservesState(this.notify)' } });
  expect((await check(cls(...members('2')))).messages).toEqual(['Postcondition failed']);

  const replace = (from: string, to: string) => cls(...members().map((member) => member.replace(from, to)));
  // Each caller states the assumption, about its own receiver.
  const caller = await check(replace(grant + '\n * @ensures Object', '@ensures Object'));
  expect(caller.messages).toEqual([expect.stringContaining('Caller must require the same notification')]);
  const receiver = await check(replace('put(by: number): C { this.', 'put(by: number, o: C): C { o.'));
  expect(receiver.messages).toEqual([expect.stringContaining('Caller must require the same notification')]);
  const early = await check(replace('this.n = 2; this.notify();', 'this.notify(); this.n = 2;'));
  expect(early.messages).toContainEqual(expect.stringContaining('immediately before return this'));
  const body = await check(replace('notify(): void {}', 'notify(): void { this.n = 5; }'));
  expect(body.messages).toContainEqual(expect.stringContaining('empty no-argument notification placeholder'));
});

test('a notification gives the field that it can write an unknown value', async () => {
  const members = (ensures: string, type = 'number', writes = 'this.n, this.version') =>
    cls(
      `version: ${type} = 0;\nnotify(): void {}`,
      `/** @param {C} other
 * @requires writesOnly(this.notify, this.version)
 * @ensures ${ensures} */
set(other: C): C { this.n = 2; this.version = 1; this.notify(); return this; }`,
      `/** @param {C} other
 * @requires writesOnly(this.notify, this.version)
 * @ensures this.n === 2
 * @writes ${writes} */
put(other: C): C { return this.set(other); }`,
    );
  expect(await check(members('this.n === 2'))).toMatchObject({ messages: [], direct: ['C.set', 'C.put'] });
  const apart = 'this === other || Object.is(other.version, old(other.version))';
  expect(await check(members(apart))).toMatchObject({ messages: [], direct: ['C.set', 'C.put'] });
  for (const wrong of ['this.version === 1', 'this.version === this.version', apart.slice(18)])
    expect((await check(members(wrong))).messages).toEqual(['Postcondition failed']);
  expect((await check(members('true', 'number', 'this.n'))).messages).toEqual([
    'Undeclared write of this.version in put',
  ]);
  expect(await check(members('this.version >= 0', 'uint8'))).toMatchObject({ direct: [] });
});

test('does not try the rewriters after a failed proof', async () => {
  const { verified, messages } = await check(cls('/** @ensures this.n === 3 */\nset(): void { this.n = 2; }'));
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Postcondition failed']);
});

test('lowers a loop over fields and does not try the rewriters after it fails', async () => {
  const loop = (ensures: string) => ({
    'c.js': `import { invariant } from '@verifyscript/core';
export class C {
  /** @type {int} */
  n = 1;
  /** @param {int} k
   * @requires 0 <= k && k <= 9
   * @returns {void}
   * @ensures ${ensures} */
  count(k) {
    this.n = 0;
    for (let i = 0; i < k; i++) { invariant(0 <= i && i <= k && this.n === i); this.n += 1; }
  }
}
`,
  });
  expect(await check(loop('this.n === k'))).toMatchObject({ verified: ['C.count'], messages: [], direct: ['C.count'] });
  expect(await check(loop('this.n === 0'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('lowers a loop in a TypeScript class, and a counter is an integer without numeric types', async () => {
  const loop = (ensures: string) => ({
    'c.ts': `import { invariant } from '@verifyscript/core';
export class C {
  private x: number = 0;
  /** @requires n >= 0
   * @ensures ${ensures} */
  add(n: number): void {
    this.x = 0;
    for (let i = 0; i < 3; i++) { invariant(0 <= i && i <= 3 && this.x >= 0); this.x += n; }
  }
}
`,
  });
  expect(await check(loop('this.x >= 0'))).toMatchObject({ verified: ['C.add'], messages: [], direct: ['C.add'] });
  expect(await check(loop('this.x > 0'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('an arrow reads a class parameter through its getter', async () => {
  const source = `export class Box {
  size = 'small'
  /** @ensures result === this.size */
  get label(): string { return this.size }
}
/** @ensures result === (box.size === 'small') */
export const isSmall = (box: Box): boolean => box.label === 'small'
`;
  const run = (s: string) => check({ 'box.ts': s });
  const good = await run(source);
  expect(good.messages).toEqual([]);
  expect(good.verified).toContain('isSmall');
  expect((await run(source.replace('box.label ===', 'box.label !=='))).messages).toContain('Postcondition failed');
  const changed = await run(source + "\nexport class Big extends Box { get label(): string { return 'big'; } }");
  expect(changed.verified).not.toContain('isSmall');
});

test('lists the fields that the annotations of a loop read, because they run', async () => {
  const { assumptions } = await check(
    js(
      '@returns {void}\n@ensures this.byte <= 255',
      'f()',
      'for (let i = 0; i < 3; i++) { invariant(0 <= i && i <= 3 && this.byte >= 0); this.n = 1; }',
      "import { invariant } from '@verifyscript/core';",
    ),
    { isolated: true },
  );
  expect(assumptions[0]!.fields).toEqual([{ root: 'this', read: ['byte'], write: ['n'] }]);
});

test('records the declarations that a method trusts through a callee', async () => {
  const floor = 'low(): number { return Math.floor(this.n); }';
  const get = '/** @ensures Object.is(result, Math.floor(this.n)) */\nget(): number { return this.low(); }';
  const { direct, assumptions } = await check(cls(floor, get));
  expect(direct).toEqual(['C.get']);
  expect(assumptions[0]!.callees).toEqual([]);
  expect(assumptions[0]!.trusted.map((t) => t.name)).toEqual(['Math.floor']);
});

test('keeps callees apart in two files with a class of one name', async () => {
  const get = '/** @ensures result === 5 */\nget(): number { return this.five(); }';
  const { verified, messages } = await check({
    'a/c.ts': cls('five(): number { return 5; }', get)['c.ts'],
    'b/c.ts': cls('five(): number { return 6; }', get)['c.ts'],
  });
  expect(verified).toEqual(['C.get (a/c.ts)']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('keeps callees apart that one method reaches in two classes of one name', async () => {
  const part = (value: number) => `/// <reference types="missing" />
export class Part {
  constructor() { this.n = 0; }
  /** @returns {number} */
  value() { return this.n * 0 === 0 ? ${value} : ${value}; }
}
`;
  const files = (result: number) => ({
    'a.js': part(5),
    'b.js': `${part(6)}export class Box {
  constructor() {
    /** @type {Part} */
    this.part = new Part();
  }
  /** @returns {number} */
  value() { return this.part.value(); }
}
`,
    'c.js': `import { Part } from './a.js';
import { Box } from './b.js';
export class C {
  constructor() { this.n = 0; }
  /** @param {Part} part
   * @param {Box} box
   * @returns {number}
   * @ensures result === ${result} */
  sum(part, box) { return part.value() + box.value(); }
}
`,
  });
  expect(await check(files(11), { isolated: true })).toMatchObject({ verified: ['C.sum'], direct: ['C.sum'] });
  for (const wrong of [10, 12]) expect((await check(files(wrong), { isolated: true })).verified).toEqual([]);
});

test('keeps the invariants apart of two classes of one name', async () => {
  const part = (invariant: string) => `/** @invariant ${invariant} */
export class Part {
  constructor() { this.n = 6; }
}
`;
  const files = (requires: string, result: string) => ({
    'a.js': part('this.n >= 5'),
    'b.js': `${part('this.n >= 6')}export class Box {
  constructor() {
    /** @type {Part} */
    this.part = new Part();
  }
}
`,
    'c.js': `import { Part } from './a.js';
import { Box } from './b.js';
export class C {
  /** @param {Part} part
   * @param {Box} box
   * @returns {number}
   * @requires ${requires}
   * @ensures ${result} */
  least(part, box) { return Math.min(part.n, box.part.n); }
}
`,
  });
  const options = { isolated: true };
  expect(await check(files('true', 'result >= 5'), options)).toMatchObject({
    verified: ['C.least'],
    direct: ['C.least'],
  });
  expect(await check(files('part === box.part', 'result >= 6'), options)).toMatchObject({ verified: ['C.least'] });
  expect((await check(files('true', 'result >= 6'), options)).messages).toContain('Postcondition failed');
});

test('reports a failure inside a getter at the getter', async () => {
  const file = {
    'c.js': `export class Part {
  constructor() { this.n = 0; }
  /** @returns {number} */
  get twice() { return this.n * 2; }
}
export class C {
  constructor() {
    /** @type {Part|null} */
    this.part = null;
  }
  /** @returns {number}
   * @ensures Object.is(result, this.part.n * 2)
   */
  read() { return this.part.twice; }
}
`,
  };
  const { verified, messages } = await check(file, { isolated: true });
  expect(verified).toEqual([]);
  expect(messages).toContain('The object can be null');
});

test('multiplication and division by one keep NaN and the sign of zero', async () => {
  const get = (value: string) => `/** @ensures Object.is(result, this.n) */\nget(): number { return ${value}; }`;
  for (const value of ['this.n * 1', '1 * this.n', 'this.n / 1'])
    expect((await check(cls(get(value)))).verified).toEqual(['C.get']);
  expect((await check(cls(get('1 / this.n')))).verified).toEqual([]);
});

test('does not mistake a type of the file for a numeric type', async () => {
  const { verified, messages } = await check({
    'c.js': `/** @typedef {string} float64 */
export class C {
  /** @param {float64} x
   * @returns {float64}
   * @ensures Object.is(result, x) */
  same(x) { return x; }
}
`,
  });
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Shadowed numeric type float64 is unsupported in isolated mode']);
});

test('writes a regression test for a failure that leaves out the values that do not matter', async () => {
  const source = join(directory, 'replay.mjs');
  const output = join(directory, 'replay.test.mjs');
  const code = `export class P {
  constructor() { this.x = 0; this.y = 0; }
  /** @param {P} a
   * @returns {P}
   * @ensures this.y === 2 || this !== a */
  set(a) { this.x = 1; this.y = 3; return this; }
}
`;
  writeFileSync(source, code);
  const { diagnostics, tests } = await verifyWithTests([source], output, { isolated: true, numericMode: 'float64' });
  expect(diagnostics[0]!.counterexample).toEqual({ 'alias.this.a': 'true' });
  writeFileSync(output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', output]).status;
  expect(run()).toBe(1);
  writeFileSync(source, code.replace('this.y = 3', 'this.y = 2'));
  expect(run()).toBe(0);
});

/** A JavaScript class with a method f. The tags of f are on lines of their own. */
const js = (tags: string, signature: string, body: string, before = '', members = '') => ({
  'c.js': `${before}
export class C {
/** @type {number} */
n = 1;
/** @type {uint8} */
byte = 1;
/** @type {C|null} */
link = null;
${members}
/**
 * ${tags.split('\n').join('\n * ')}
 */
${signature} {
${body}
}
}
`,
});

// Nobody reports the type errors of the program that the methods are lowered from.
test.each<[string, Record<string, string>]>([
  ['a result out of range', js('@param {int} a\n@returns {uint8}\n@ensures true', 'f(a)', 'this.n = 1; return a;')],
  ['a field write out of range', js('@param {int} a\n@returns {void}\n@ensures true', 'f(a)', 'this.byte = a;')],
  [
    'a local out of range',
    js(
      '@param {int} a\n@returns {int}\n@ensures true',
      'f(a)',
      'this.n = 1;\n/** @type {uint8} */\nconst b = a;\nreturn b;',
    ),
  ],
  [
    'an argument out of range',
    js(
      '@returns {int}\n@ensures true',
      'f()',
      'return this.g(300);',
      '',
      '/** @param {uint8} a\n * @returns {int} */\ng(a) { return a; }',
    ),
  ],
  [
    'the result of a callee out of range',
    js(
      '@returns {int}\n@ensures true',
      'f()',
      'return this.g(300);',
      '',
      '/** @param {int} a\n * @returns {uint8} */\ng(a) { return a; }',
    ),
  ],
  ['a missing return', js('@param {C} a\n@returns {C}\n@ensures result === a', 'f(a)', 'if (a.n > 0) return a;')],
  [
    'the value of a void method',
    js(
      '@returns {boolean}\n@ensures result',
      'f()',
      'const v = this.g(); return v;',
      '',
      '/** @returns {void} */\ng() { this.n = 2; }',
    ),
  ],
  [
    'a string outside its literal union',
    js("@param {string} s\n@returns {('a'|'b')}\n@ensures this.n === 1", 'f(s)', 'this.n = 1; return s;'),
  ],
  ['a parameter of type any', js('@param {any} k\n@returns {boolean}\n@ensures result', 'f(k)', 'return k === k;')],
  [
    'a field that is null after all',
    js(
      '@param {C} o\n@returns {C}\n@ensures result === this.link',
      'f(o)',
      'if (this.link !== null) { o.link = null; return this.link ?? o; } return this;',
    ),
  ],
  ['old in the body', js('@returns {number}\n@ensures result === 1', 'f()', 'this.n = 2; return old(this.n);')],
  [
    'a forward snapshot in a precondition',
    js('@requires s === 1\n@snapshot s = this.n\n@ensures result === 1', 'f()', 'return this.n;'),
  ],
  ['a snapshot in the body', js('@snapshot s = this.n\n@ensures result === s', 'f()', 'this.n = 5; return s;')],
  [
    'a local with the name of a snapshot',
    js(
      '@returns {number}\n@requires this.n === 1\n@ensures result === s\n@snapshot s = this.n',
      'f()',
      'const s = 7; this.n = 5; return s;',
    ),
  ],
  [
    'two declarations of one name',
    js('@param {number} a\n@returns {number}\n@ensures result === 1', 'f(a)', 'const a = 1; return a;'),
  ],
  [
    'a parameter that is assigned',
    js('@param {number} a\n@returns {number}\n@ensures Object.is(result, a)', 'f(a)', 'this.n = a; a = 3; return a;'),
  ],
  [
    'a string method that the file replaces',
    js(
      "@param {string} s\n@returns {boolean}\n@ensures !result || s !== ''",
      'f(s)',
      "return s.startsWith('a');",
      'function patch(p) { p.startsWith = () => true; }',
    ),
  ],
  [
    'an array that a readonly parameter can share',
    js(
      '@param {readonly number[]} s\n@returns {number}\n@requires s.length === 1 && this.e.length === 1\n@ensures Object.is(result, s[0])',
      'f(s)',
      'const v = s[0]; this.e[0] = 9; return s[0];',
      '',
      '/** @type {Array<number>} */\ne = [1];',
    ),
  ],
  [
    'a write to a readonly array',
    js(
      '@param {readonly int[]} s\n@returns {int}\n@requires s.length > 0\n@ensures result === 3',
      'f(s)',
      's[0] = 3; return s[0];',
    ),
  ],
  [
    'an exact quotient',
    js(
      '@param {int} a\n@returns {int}\n@requires a >= 0\n@ensures 2 * result < a',
      'f(a)',
      'this.n = 1; return Math.floor(a / 2);',
    ),
  ],
  [
    'a precondition of a callee that calls Math.sqrt',
    js(
      '@returns {number}\n@ensures true',
      'f()',
      'return this.g();',
      '',
      '/** @returns {number} */\ng() { return Math.sqrt(this.n); }',
    ),
  ],
])('rejects %s', async (_, files) => {
  expect((await check(files, { isolated: true })).verified).toEqual([]);
});

test('lowers integers, exact quotients, strings and typed locals from the source', async () => {
  const quotient = js(
    '@param {int} a\n@returns {int}\n@requires a >= 0\n@ensures 2 * result <= a && 2 * result >= a - 1',
    'f(a)',
    'this.n = 1;\n/** @type {uint32} */\nconst half = Math.max(0, Math.floor((a % 9) / 2));\nreturn half + Math.floor(a / 2) - half;',
  );
  const text = js(
    '@param {string} s\n@returns {string}\n@ensures result.length <= 1 && this.n >= 0',
    'f(s)',
    'this.n = s.length; return s.slice(0, 1);',
  );
  for (const files of [quotient, text])
    expect(await check(files, { isolated: true })).toMatchObject({ verified: ['C.f'], messages: [], direct: ['C.f'] });
});

test('reports a clause and a statement on the line of a brace at their own positions', async () => {
  const at = async (contract: string, body: string) => {
    const path = join(directory, `at${count++}.js`);
    writeFileSync(path, `export class C {\n n = 1;\n /** @returns {uint8}\n  * ${contract} */ f() { ${body} }\n}\n`);
    const { diagnostics } = await verifyWithAssumptions([path], { isolated: true });
    return diagnostics.map(({ line, column, message }) => [line, column, message]);
  };
  const body = 'this.n = 1; return Math.sqrt(this.n - 2);';
  expect(await at('@ensures   result   ===   2', 'this.n = 1; return 1;')).toEqual([[4, 16, 'Postcondition failed']]);
  const contract = '@ensures true';
  const start = `  * ${contract} */ f() { `.length + 1;
  expect(await at(contract, body)).toContainEqual([
    4,
    start + body.indexOf('Math'),
    'Precondition failed calling Math.sqrt',
  ]);
});

test('the error checks of a contract are known in a method, unless the file has its own', async () => {
  const near = (claim: string) =>
    cls(`/** @requires this.n >= 0 && this.n <= 1\n * @ensures ${claim} */\nnear(): number { return this.n; }`);
  expect(await check(near('withinAbsolute(result, 0, 1)'))).toMatchObject({ verified: ['C.near'], direct: ['C.near'] });
  expect((await check(near('withinAbsolute(result, 0, 0.5)'))).messages).toEqual(['Postcondition failed']);
  const own = near('withinAbsolute(result, 0, 0.5)')['c.ts'];
  const shadowed = await check({
    'c.ts': own + 'function withinAbsolute(a: number, b: number, c: number) { return true; }',
  });
  expect(shadowed.verified).toEqual([]);
});

test('a method independent of its receiver can coexist with a string index (#2196)', async () => {
  const source = `export class Context {
    [name: string]: unknown
    /** @ensures target: result === (name === 'webgl') */
    hasExtension(name: string): boolean { return name === 'webgl'; }
  }`;
  await expectProofPair({
    source,
    name: 'Context.hasExtension',
    property: "result === (name === 'webgl')",
    replacement: "result !== (name === 'webgl')",
    witness: {},
  });
  for (const other of [
    source.replace("return name === 'webgl'", 'return this[name] === true'),
    source.replace('target: result', 'target: this[name] === result'),
  ]) {
    const report = await check({ 'indexed.ts': other });
    expect(report.messages).toContainEqual(expect.stringContaining('has an index signature'));
  }
});

test('preconditions use earlier scalar snapshots both at entry and at calls', async () => {
  const source = (v: string) =>
    js(
      '@returns {number}\n@snapshot s = this.n\n@snapshot t = s + 1\n@requires t === 2\n@ensures result === 2',
      'f()',
      'return this.n + 1;',
      '',
      `
 /** @returns {number}
  * @ensures result === 2 */
 g() { this.n = ${v}; return this.f(); }`,
    );
  const options = { isolated: true };
  const ok = await check(source('1'), options);
  expect(ok.messages).toEqual([]);
  expect(ok.verified.toSorted()).toEqual(['C.f', 'C.g']);
  const wrong = await check(source('2'), options);
  expect(wrong.messages.join(' ')).toMatch(/Precondition failed/);
});

test('a later requirement cannot justify the division in an entry snapshot', async () => {
  const files = (before: boolean) =>
    js(
      '@param {bigint} n\n@param {bigint} d\n@returns {bigint}\n' +
        (before ? '@requires d !== 0n\n@snapshot q = n / d' : '@snapshot q = n / d\n@requires d !== 0n') +
        '\n@requires q > 0n\n@ensures result > 0n',
      'f(n,d)',
      'return n / d;',
    );
  expect((await check(files(true), { isolated: true })).messages).toEqual([]);
  expect((await check(files(false), { isolated: true })).messages.join(' ')).toContain('Division by zero');
});

test('a caller cannot use the entry state it has overwritten to discharge a snapshot', async () => {
  const source = js(
    '@returns {number}\n@snapshot s = this.n\n@requires s === 1\n@ensures result === 1',
    'f()',
    'return this.n;',
    '',
    `
 /** @returns {number}
  * @requires this.n === 1
  * @ensures result === 1 */
 g() { this.n = 2; return this.f(); }`,
  );
  expect((await check(source, { isolated: true })).messages.join(' ')).toMatch(/Precondition failed/);
});

test('private listener lists can be filled or notified without observing their effects', async () => {
  const push = `#listeners: (()=>void)[] = [];
 /** @ensures true */
 listen(cb:()=>void):void { this.#listeners.push(cb) }`;
  const dispatch = `#listeners: (()=>void)[] = [];
 /** @ensures true */
 abort():void { this.#listeners.forEach(s=>s()) }`;
  for (const [source, name] of [
    [push, 'C.listen'],
    [dispatch, 'C.abort'],
  ] as const) {
    expect(await check(cls(source))).toMatchObject({ verified: [name], messages: [] });
    expect((await check(cls(source.replace('ensures true', 'ensures false')))).verified).toEqual([]);
    expect(
      (await check(cls(source.replace('ensures true', 'ensures Object.is(this.n, old(this.n))')))).verified,
    ).toEqual([]);
  }
  expect((await check(cls(dispatch.replace('s=>s()', 's=>{s();this.n=4;}')))).verified).toEqual([]);
  expect(
    (await check(cls(dispatch, '/** @ensures Object.is(this.n, old(this.n)) */\ncall():void {this.abort()}'))).verified,
  ).not.toContain('C.call');
});

test('a constructor supplied predicate can short circuit or return either boolean', async () => {
  const source = `private readonly runners:{readonly [K in 'read'|'write']:(path:string)=>boolean};
 constructor(read:(path:string)=>boolean){this.runners={read, write:read};}
 /** @ensures implies(path==='',!result) */
 read(path:string):boolean {
   const { runners }=this;
   return path!=='' && runners.read(path);
 }`;
  expect(await check(cls(source))).toMatchObject({ verified: ['C.read'], messages: [] });
  for (const other of [
    source.replace("path!==''", "path===''"),
    source.replace("implies(path==='',!result)", '!result'),
    source.replace("implies(path==='',!result)", 'Object.is(this.n,old(this.n))'),
    source
      .replace("path!=='' && runners.read(path)", 'runners.read(path)===runners.read(path)')
      .replace("implies(path==='',!result)", 'result'),
    source.replace('private readonly runners', 'runners'),
    source.replace('write:read', 'write:()=>false'),
  ]) {
    expect((await check(cls(other))).verified, other).toEqual([]);
  }
});

test('renaming a view in a binding pattern still checks the index', async () => {
  const result = await check(
    cls(
      'a = new Uint32Array(4);',
      '/** @ensures result >= 0 */\nfirst(): number { const { a: b } = this; return b[0]!; }',
    ),
  );
  expect(result.messages).toEqual(['Array index out of bounds']);
});

test('a private static method and its caller each check the body', async () => {
  const source = `export class Limits {
    /** @requires !Number.isNaN(value)
     * @ensures result >= 0 */
    static #clamp(value: number): number { return Math.max(0, value); }
    /** @requires !Number.isNaN(value)
     * @ensures result >= 0 */
    static limit(value: number): number { return Limits.#clamp(value); }
  }`;
  const run = (text: string) => check({ 'limits.ts': text });
  const result = await run(source);
  expect(result.messages).toEqual([]);
  expect(result.verified).toEqual(['Limits.#clamp', 'Limits.limit']);
  const bad = await run(source.replace('Math.max', 'Math.min'));
  expect(bad.verified).toEqual([]);
  expect(bad.messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  const inherited = await run(source.replace('Limits.#clamp', 'this.#clamp'));
  expect(inherited.messages).toEqual(['Call the private static method through its declaring class']);
});
