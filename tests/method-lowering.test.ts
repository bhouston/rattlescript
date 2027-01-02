import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { solve } from '../packages/ir/src/engine.js';
import type { Expr, Fn, Stmt } from '../packages/ir/src/ir.js';
import type { MethodFields } from '../packages/core/src/field-access.js';
import { contractFiles, loadLibraries } from '../packages/core/src/library.js';
import { lowerMethod } from '../packages/core/src/method-lowering.js';
import { MethodSources } from '../packages/core/src/method-source.js';
import { checkerOptions, resolveImports } from '../packages/core/src/project.js';
import { checkSettings } from '../packages/core/src/settings.js';

const options = checkerOptions();
const settings = checkSettings({ isolated: true });
const host = ts.createCompilerHost(options, true);
resolveImports(host, options, new Map());
const read = (path: string) => host.getSourceFile(path, ts.ScriptTarget.ES2022);
const libs = loadLibraries(contractFiles('es').map((path) => read(path)!));
const sources = new MethodSources(options, host, read, () => libs);

async function check(source: string, name: string) {
  const file = ts.createSourceFile('model.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const { verified, diagnostics } = await solve(lowerMethod(file, name, sources).functions, settings);
  expect(verified).toEqual(diagnostics.length ? [] : [name.replace('.', '$')]);
  return diagnostics[0] && { ...diagnostics[0], file: diagnostics[0].file.replace('#methods', '') };
}

const point = (contract: string, body: string, returns = 'Point') => `class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  /**
   * @param {Point} p
   * @return {Point}
   * @requires p !== this
   */
  copyFrom(p) {
    this.x = p.x;
    this.y = p.y;
    return this;
  }
  /** @return {void} */
  clear() {
    this.x = 0;
  }
  /**
   * @param {Point} a
   * @param {Point} b
   * @return {${returns}}
   * ${contract.split('\n').join('\n   * ')}
   */
  change(a, b) {
    ${body}
  }
}`;

describe('two parameters that can be aliases', () => {
  const sum = '@ensures result === this\n@ensures Object.is(this.x, old(a.x) + old(b.x))';
  const swap = '@ensures Object.is(this.x, old(a.y))\n@ensures Object.is(this.y, old(a.x))';
  const larger = '@requires a !== b\n@ensures Object.is(a.x, old(b.x))\n@ensures Object.is(b.x, old(b.x))';

  test.each([
    ['a single write', sum, 'this.x = a.x + b.x; return this;'],
    ['a swap with a local', swap, 'const x = a.x; this.x = a.y; this.y = x; return this;'],
    ['a write to a parameter', larger, 'a.x = b.x; return this;'],
    ['a write in a branch', sum, 'if (a.x > 0) { this.x = a.x + b.x; return this; } this.x = a.x + b.x; return this;'],
    [
      'a merge of two branches',
      '@requires a !== this\n@ensures Object.is(a.x, old(a.x))',
      'if (a.y > 0) this.x = 1; else this.x = 2; return this;',
    ],
    ['a called method', '@requires a !== this\n@ensures Object.is(this.y, old(a.y))', 'return this.copyFrom(a);'],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(point(contract, body), 'Point.change')).toBeUndefined();
  });

  test.each([
    ['a read after the write', sum, 'this.x = a.x; this.x += b.x; return this;', { 'alias.this.b': 'true' }],
    ['a swap through the receiver', swap, 'this.x = a.y; this.y = a.x; return this;', { 'alias.this.a': 'true' }],
    ['the wrong result', sum, 'this.x = a.x + b.x; return a;', {}],
    [
      'a value without old',
      '@ensures Object.is(this.x, a.x + 1)',
      'this.x = a.x + 1; return this;',
      { 'alias.this.a': 'true' },
    ],
    [
      'a write in one branch',
      '@ensures Object.is(a.x, old(a.x))',
      'if (a.y > 0) this.x = 1; return this;',
      { 'alias.this.a': 'true' },
    ],
    [
      'the write of a called method',
      '@requires a !== this\n@ensures Object.is(b.y, old(b.y))',
      'return this.copyFrom(a);',
      { 'alias.this.b': 'true' },
    ],
  ])('rejects %s', async (_, contract, body, aliases) => {
    const failure = await check(point(contract, body), 'Point.change');
    expect(failure).toMatchObject({ file: 'model.js', message: 'Postcondition failed' });
    expect(failure!.counterexample).toMatchObject(aliases);
  });

  test('a call must meet the precondition of the method', async () => {
    const failure = await check(point('@ensures result === this', 'return this.copyFrom(a);'), 'Point.change');
    expect(failure).toMatchObject({ line: 27, message: 'Precondition failed calling Point.copyFrom' });
  });
});

const holder = (contract: string, body = 'this.n = 1; return this;', type = 'Attr') => `
class Leaf {
  constructor() {
    this.v = 0;
  }
}
class Attr {
  constructor() {
    /** @type {Leaf} */
    this.g = new Leaf();
  }
}
class Holder {
  constructor() {
    /** @type {${type}} */
    this.f = new Attr();
    this.n = 0;
  }
  /**
   * @param {Holder} third
   * @param {Attr} a
   * @returns {Holder}
   * @ensures ${contract}
   */
  touch(third, a) {
    ${body}
  }
}`;

describe('a reference field', () => {
  test.each([
    // Nothing compares third.f. See issue 410.
    ['equal owners', 'this !== third || this.f !== a || third.f.g === a.g', undefined],
    ['the stored object', 'this.f === a && old(this.f) !== this.f || old(this.f) === a', 'this.f = a; return this;'],
    ['the field through an alias', 'this !== third || third.f.g === a.g', 'this.f = a; return this;'],
    ['the old object', 'Object.is(old(this.f).g.v, old(this.f.g.v))', 'this.f = a; return this;'],
    [
      'a write to a nested object',
      'Object.is(third.f.g.v, this.f.g === third.f.g ? 7 : old(third.f.g.v))',
      'this.f.g.v = 7; return this;',
    ],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(holder(contract, body), 'Holder.touch')).toBeUndefined();
  });

  test.each([
    ['unrelated owners', 'this !== third || third.f.g === a.g', undefined],
    ['a possible alias', 'third.f === old(third.f)', 'this.f = a; return this;'],
    ['a nested alias', 'Object.is(third.f.g.v, old(third.f.g.v))', 'this.f.g.v = 7; return this;'],
  ])('rejects %s', async (_, contract, body) => {
    expect(await check(holder(contract, body), 'Holder.touch')).toMatchObject({
      message: 'Postcondition failed',
    });
  });

  // JavaScript throws before the body runs, so what the body reads does not matter.
  test.each([
    [
      'a method without a read',
      'return this.child.yes();',
      'if (this.child !== null) return this.child.yes(); return true;',
    ],
    ['a local', 'const c = this.child; return c.yes();', 'const c = this.child; return c === null || c.yes();'],
    [
      'the result of a method',
      'return this.child.self().yes();',
      'return this.child === null || this.child.self().yes();',
    ],
    ['an inherited method', 'return this.child.inherited();', 'return this.child === null || this.child.inherited();'],
    ['an argument', 'return this.call(this.child);', 'return this.child === null || this.call(this.child);'],
  ])('a call on null through %s', async (_, wrong, right) => {
    const text = (body: string) => `class Root {
  /** @returns {boolean} */
  inherited() { return true; }
}
export class Node extends Root {
  constructor() {
    super();
    /** @type {Node|null} */
    this.child = null;
  }
  /** @returns {boolean} */
  yes() { return true; }
  /** @returns {Node} */
  self() { return this; }
  /** @param {Node} other
   * @returns {boolean} */
  call(other) { return other.yes(); }
  /** @returns {boolean}
   * @ensures result */
  touch() { ${body} }
}`;
    expect(await check(text(right), 'Node.touch')).toBeUndefined();
    expect(await check(text(wrong), 'Node.touch')).toMatchObject({ message: 'The object can be null' });
  });

  test('a getter that returns the object needs a read', async () => {
    const text = (body: string) => `export class Node {
  constructor() {
    /** @type {Node|null} */
    this.child = null;
  }
  get same() { return this === this; }
  /** @returns {boolean}
   * @ensures result */
  touch() { ${body} }
}`;
    expect(await check(text('return this.same;'), 'Node.touch')).toBeUndefined();
    await expect(check(text('return this.child.same;'), 'Node.touch')).rejects.toThrow('does not read a field');
  });

  test('a field that can be null needs a check', async () => {
    const contract = 'this.f === null || Object.is(this.f.g.v, 1)';
    const guarded = 'if (this.f !== null) this.f.g.v = 1; return this;';
    expect(await check(holder(contract, guarded, 'Attr|null'), 'Holder.touch')).toBeUndefined();
    const plain = holder(contract, 'this.f.g.v = 1; return this;', 'Attr|null');
    expect(await check(plain, 'Holder.touch')).toMatchObject({ message: 'The object can be null' });
    const cleared = holder('this !== third || third.f === null', 'this.f = null; return this;', 'Attr|null');
    expect(await check(cleared, 'Holder.touch')).toBeUndefined();
  });
});

test('a numeric field type holds at entry and for each write', async () => {
  const source = (value: string) => `class Pixel {
  constructor() {
    /** @type {uint8} */
    this.r = 0;
  }
  /**
   * @param {Pixel} p
   * @return {Pixel}
   * @ensures this.r <= 255
   */
  set(p) {
    this.r = ${value};
    return this;
  }
}`;
  expect(await check(source('p.r'), 'Pixel.set')).toBeUndefined();
  expect(await check(source('p.r + 1'), 'Pixel.set')).toMatchObject({
    line: 12,
    message: 'Type invariant failed: uint8',
  });
});

// Every value is copied and never computed, so few objects suffice to refute a
// wrong contract, and running each program on all small heaps decides it.
describe('agreement with execution on every heap of four objects', () => {
  type Item = { x: number; next: Item };
  let seed = 422;
  const pick = <T>(items: readonly T[]) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return items[(seed >>> 8) % items.length]!;
  };
  const roots = ['this', 'a', 'b'];
  const object = () => pick(roots) + pick(['', '', '.next', '.next.next']);
  const programs = Array.from({ length: 40 }, () => {
    const statement = () =>
      pick([true, false]) ? `${object()}.x = ${object()}.x;` : `${object()}.next = ${object()};`;
    const body = [
      statement(),
      pick([true, false])
        ? `if (${object()} ${pick(['===', '!=='])} ${object()}) { ${statement()} ${pick(['', 'return;'])} } else { ${statement()} }`
        : statement(),
      pick(['', statement()]),
    ].join(' ');
    const guard = pick(['', `${object()} === ${object()} || `, `${object()} !== ${object()} || `]);
    const field = pick(['.x', '.next']);
    const different = `${object()} !== ${object()} && ${object()} !== ${object()}`;
    const requires = pick([
      'true',
      different,
      different + ` && ${object()} !== ${object()}`,
      `${object()} === ${object()}`,
    ]);
    const owner = object();
    const [left, right] = [owner + field, `old(${pick([owner, owner, object()])}${field})`];
    const goal = field === '.x' ? `Object.is(${left}, ${right})` : `${left} === ${right}`;
    return { requires, ensures: guard + goal, body };
  });

  function holds({ requires, ensures, body }: (typeof programs)[number]) {
    // The method and its contract with entry values read before the body runs.
    const old = /old\(([^)]*)\)/.exec(ensures)![1];
    const run = new Function(
      'a',
      'b',
      `if (!(${requires})) return true; const entry = ${old}; (() => { ${body} })(); return ${ensures.replace(/old\([^)]*\)/, 'entry')};`,
    );
    const count = 4;
    for (let code = 0; code < count ** (count + 3); code++) {
      const digit = (i: number) => Math.floor(code / count ** i) % count;
      const items = Array.from({ length: count }, (_, x) => ({ x }) as Item);
      for (const [i, item] of items.entries()) item.next = items[digit(i)]!;
      if (!run.call(items[digit(count)], items[digit(count + 1)], items[digit(count + 2)])) return false;
    }
    return true;
  }

  test('programs verify exactly when they hold', async () => {
    const outcomes = new Set<boolean>();
    for (const program of programs) {
      const source = `class Item {
  constructor() {
    this.x = 0;
    /** @type {Item} */
    this.next = this;
  }
  /**
   * @param {Item} a
   * @param {Item} b
   * @return {void}
   * @requires ${program.requires}
   * @ensures ${program.ensures}
   */
  run(a, b) {
    ${program.body}
  }
}`;
      const expected = holds(program);
      outcomes.add(expected);
      const failure = await check(source, 'Item.run');
      // No input meets some of the preconditions.
      const vacuous = failure?.message === 'Unsatisfiable preconditions';
      expect({ source, verified: !failure || vacuous }).toEqual({ source, verified: expected });
    }
    expect(outcomes.size).toBe(2);
  });
});

const pair = (contract: string, body: string, params = '@param {number} k\n@param {Pair} other') => `class Pair {
  constructor() {
    this.elements = [1, 2];
    this.scale = 1;
    /** @type {boolean} */
    this.on = true;
    /** @type {Pair|null} */
    this.link = null;
    /** @type {string} */
    this.name = '';
    /** @type {('on'|'off')} */
    this.mode = 'on';
  }
  /**
   * @return {number}
   */
  get size() {
    return 2;
  }
  /**
   * @param {number} s
   * @return {void}
   */
  rescale(s) {
    this.scale = s;
  }
  /**
   * @param {number} s
   * @return {void}
   */
  raise(s) {
    if (!(s > this.scale)) return;
    this.scale = s;
  }
  /**
   * ${params.split('\n').join('\n   * ')}
   * @return {Pair}
   * @requires this.elements.length === 2
   * ${contract.split('\n').join('\n   * ')}
   */
  change(${[...params.matchAll(/(\w+)$/gm)].map(([, name]) => name).join(', ')}) {
    ${body}
  }
}`;

describe('locals, array elements and snapshots', () => {
  const swapped =
    '@snapshot first = old(this.elements[0]);\n@ensures Object.is(this.elements[1], first)\n@ensures Object.is(this.elements[0], old(this.elements[1]))';
  const own = '@requires other !== this && other.elements !== this.elements\n@requires other.elements.length === 2';
  test.each([
    [
      'a swap of elements',
      swapped,
      'const e = this.elements; const x = e[0]; e[0] = e[1]; e[1] = x; return this;',
      'const e = this.elements; e[0] = e[1]; e[1] = e[0]; return this;',
    ],
    [
      'elements of another array',
      own + '\n@ensures Object.is(other.elements[0], old(other.elements[0]))',
      'this.elements[0] = other.elements[0]; return this;',
      'other.elements[0] = this.elements[0]; return this;',
    ],
    [
      'a let local',
      '@requires k > 0\n@ensures this.scale === (k)',
      'let s = 0; if (k > 0) s += k; this.scale = s; return this;',
      'let s = 0; if (k < 0) { s = k; } this.scale = s; return this;',
    ],
    [
      'calls of Math and Number',
      '@requires Number.isFinite(k) && !(k === Infinity || Number.isNaN(NaN) === false)\n@ensures this.scale >= 0 && this.scale <= Math.PI',
      'this.scale = Math.min(Math.abs(k), Math.PI); return this;',
      'this.scale = Math.max(Math.abs(k), Math.PI); return this;',
    ],
    [
      'a call as a statement',
      '@ensures Object.is(this.scale, k)',
      'this.rescale(k); return this;',
      'this.rescale(k); if (this === other) other.rescale(0); return this;',
    ],
    [
      'a called method with two returns',
      '@ensures Object.is(this.scale, k > old(this.scale) ? k : old(this.scale))',
      'this.raise(k); return this;',
      'this.raise(k); if (this === other) return this; other.raise(k); this.rescale(k); return this;',
    ],
    [
      'a square root',
      '@requires k === 4\n@ensures this.scale === Math.sqrt(k)',
      'this.scale = Math.sqrt(k); return this;',
      'this.scale = 3; return this;',
    ],
    [
      'a Boolean field',
      '@ensures this.on === (k > 0)',
      'this.on = k > 0; return this;',
      'if (k > 0) this.on = true; return this;',
    ],
    [
      'an unchanged value after an early return',
      '@ensures this === other || Object.is(other.scale, old(other.scale))',
      'if (this === other) return this; else this.scale = k; return this;',
      'other.scale = k; return this;',
    ],
  ])('checks %s', async (_, contract, body, wrong) => {
    expect(await check(pair(contract, body), 'Pair.change')).toBeUndefined();
    expect(await check(pair(contract, wrong), 'Pair.change')).toMatchObject({
      message: 'Postcondition failed',
    });
  });
});

test('a local can have the name of a snapshot', async () => {
  const contract = '@snapshot s = k\n@ensures Object.is(this.scale, s)';
  expect(await check(pair(contract, 'const s = k; this.scale = s; return this;'), 'Pair.change')).toBeUndefined();
  expect(await check(pair(contract, 'const s = 1; this.scale = s; return this;'), 'Pair.change')).toMatchObject({
    message: 'Postcondition failed',
  });
});

test('a snapshot can choose between values that a branch of the body computes', async () => {
  const contract =
    '@snapshot root = Math.sqrt(k > 1 ? k : 1)\n@snapshot half = 0.5 / root\n@ensures Object.is(this.scale, half * (k + 1))';
  const body = (less: string) =>
    `if (k > 1) { this.scale = (0.5 / Math.sqrt(k)) * (k + 1); } else { this.scale = (0.5 / ${less}) * (k + 1); } return this;`;
  expect(await check(pair(contract, body('Math.sqrt(1)')), 'Pair.change')).toBeUndefined();
  expect(await check(pair(contract, body('2')), 'Pair.change')).toMatchObject({ message: 'Postcondition failed' });
});

test('a parameter of a numeric type is in its domain', async () => {
  const source = (type: string) =>
    pair('@ensures this.scale >= 0', 'this.scale = k; return this;', `@param {${type}} k`);
  expect(await check(source('uint8'), 'Pair.change')).toBeUndefined();
  expect(await check(source('int'), 'Pair.change')).toMatchObject({ message: 'Postcondition failed' });
});

test('a float32 field has a float32 value at entry', async () => {
  // No float32 is equal to 0.1.
  const source = (type: string) =>
    pair('@ensures this.scale !== 0.1', 'return this;').replace(
      '    this.scale = 1;',
      `    /** @type {${type}} */\n    this.scale = 1;`,
    );
  expect(await check(source('float32'), 'Pair.change')).toBeUndefined();
  expect(await check(source('float64'), 'Pair.change')).toMatchObject({ message: 'Postcondition failed' });
});

describe('the engine rejects IR that no lowering produces', () => {
  const loc = { file: 'model.js', line: 1, column: 1 };
  const self: Expr = { kind: 'var', name: 'this', loc };
  const one: Expr = { kind: 'literal', value: 1, floating: true, loc };
  const yes: Expr = { kind: 'literal', value: true, loc };
  const fn = (change: Partial<Fn>): Fn => ({
    name: 'f',
    loc,
    params: [{ name: 'this', sort: 'object' }],
    sort: 'boolean',
    requires: [],
    ensures: [],
    body: [{ kind: 'return', expr: yes, loc }],
    heap: [{ name: 'x', sort: 'float64' }],
    ...change,
  });
  const read = (object: Expr, field: string): Expr => ({ kind: 'field', object, field, loc });
  const statement = (stmt: Stmt) => [fn({ body: [stmt, { kind: 'return', expr: yes, loc }] })];
  const local = (expr: Expr) => statement({ kind: 'const', name: 'v', expr, loc });
  test.each<[string, Fn[], string]>([
    ['a field of a number', local(read(one, 'x')), 'Expected object for an object, got float64'],
    ['an unknown field', local(read(self, 'y')), 'Unknown field y'],
    [
      'an order of objects',
      local({ kind: 'binary', op: '<', left: self, right: self, loc }),
      'Objects support only === and !==',
    ],
    [
      'a write of another sort',
      statement({ kind: 'write', object: self, field: 'x', value: yes, loc }),
      'Expected float64 for the field x, got boolean',
    ],
    [
      'null in a function',
      [fn({ params: [], heap: undefined, body: local({ kind: 'null', loc })[0]!.body })],
      'Expected a method',
    ],
    [
      'a new object in a function',
      [fn({ params: [], heap: undefined, body: local({ kind: 'new', loc })[0]!.body })],
      'Expected a method',
    ],
    [
      'a call of a method that is not expanded',
      [
        { ...local({ kind: 'call', name: 'g', args: [self], loc })[0]!, name: 'f' },
        fn({ name: 'g', ensures: [{ result: 'result', expr: yes }] }),
      ],
      'Expected the body of g',
    ],
  ])('%s', async (_, functions, message) => {
    const { verified, diagnostics } = await solve(functions, settings);
    expect(verified).not.toContain('f');
    expect(diagnostics).toMatchObject([{ message: expect.stringContaining(message) }]);
  });

  const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const variable = (name: string): Expr => ({ kind: 'var', name, loc });
  const call = (name: string, ...args: Expr[]): Expr => ({ kind: 'call', name, args, loc });
  const no: Expr = { kind: 'literal', value: false, loc };
  const done: Stmt = { kind: 'return', expr: yes, loc };
  const ensures = (expr: Expr) => [{ result: 'result', expr }];
  const post = { message: 'Postcondition failed' };

  // A summary of g would leave the fields of the caller as they were.
  const writer = (change: Partial<Fn> = {}) =>
    fn({
      name: 'g',
      expanded: true,
      body: [{ kind: 'write', object: self, field: 'x', value: one, loc }, done],
      ...change,
    });
  const caller = (expr: Expr) =>
    fn({ body: [{ kind: 'const', name: 'v', expr: call('g', self), loc }, done], ensures: ensures(expr) });
  test('checked frames reject a summary that omits a write of the proved method', async () => {
    const actual = writer({ name: 'actual', expanded: undefined, fieldEffects: { reads: [], writes: ['this.x'] } });
    const summary = writer({ body: [done], relies: ['actual'], callFrame: { reads: [], writes: [] } });
    const report = await solve([actual, summary, caller(yes)], settings);
    expect(report.verified).toContain('actual');
    expect(report.verified).not.toContain('f');
    expect(report.diagnostics.map((d) => d.message)).toContain('Cannot confirm the field effects of actual');
  });

  const old: Expr = { kind: 'field', object: self, field: 'x', entry: true, loc };

  test('an expanded function with a postcondition still runs at each call', async () => {
    const callee = writer({ ensures: ensures(yes) });
    const unchanged = await solve([callee, caller(binary('is', read(self, 'x'), old))], settings);
    expect(unchanged).toMatchObject({ verified: [], diagnostics: [post] });
    const written = await solve([callee, caller(binary('is', read(self, 'x'), one))], settings);
    expect(written).toEqual({ verified: ['f'], diagnostics: [] });
  });

  test.each([false, true])(
    'the postcondition of an expanded function is not assumed, inlineCalls %s',
    async (inlineCalls) => {
      const report = await solve([writer({ ensures: ensures(no) }), caller(no)], { ...settings, inlineCalls });
      expect(report).toMatchObject({ verified: [], diagnostics: [post] });
    },
  );

  // A function of an integer n that calls another one with n - 1 while n > 0.
  const n = variable('n');
  const zero: Expr = { kind: 'literal', value: 0, loc };
  const countdown = (name: string, next: string, change: Partial<Fn> = {}) =>
    fn({
      name,
      params: [{ name: 'n', sort: 'number' }],
      heap: undefined,
      requires: [binary('>=', n, zero)],
      decreases: n,
      body: [
        {
          kind: 'if',
          test: binary('>', n, zero),
          yes: [{ kind: 'return', expr: call(next, binary('-', n, { kind: 'literal', value: 1, loc })), loc }],
          else: [],
          loc,
        },
        { kind: 'return', expr: no, loc },
      ],
      ...change,
    });

  test('an expanded or trusted function does not hide the others in its call group', async () => {
    const recursion = 'Recursion through g is unsupported';
    const f = countdown('f', 'g', { ensures: ensures(yes) });
    const g = countdown('g', 'f', { expanded: true });
    for (const functions of [
      [f, g],
      [g, f],
    ])
      expect(await solve(functions, settings)).toMatchObject({
        verified: [],
        diagnostics: [{ message: recursion }],
      });
    // Here f fails before it reaches g.
    const wrong = countdown('f', 'h', { ensures: ensures(yes) });
    wrong.body = [{ kind: 'assert', expr: no, loc }, ...wrong.body];
    const h = countdown('h', 'g', { ensures: ensures(yes) });
    for (const functions of [
      [wrong, h, g],
      [g, h, wrong],
    ])
      expect((await solve(functions, settings)).verified).toEqual([]);
    const trusted = countdown('g', 'f', { trusted: true, body: [], ensures: ensures(call('f', n)) });
    expect(await solve([trusted, f], settings)).toMatchObject({
      verified: [],
      diagnostics: [{ message: 'Circular induction contract or measure' }],
    });
  });

  test('recursion through an expanded function is rejected', async () => {
    const self = countdown('g', 'g', { expanded: true });
    const f = countdown('f', 'g', { decreases: undefined, ensures: ensures(yes) });
    const verdict = async (functions: Fn[]) => {
      const { verified, diagnostics } = await solve(functions, settings);
      expect(verified).toEqual([]);
      return diagnostics.map(({ message }) => message);
    };
    expect(await verdict([self, f])).toContain('Recursion through g is unsupported');
    expect(await verdict([{ ...self, decreases: undefined }, f])).toContain('Recursion through g is unsupported');
  });

  test('an expanded callback still owes its growth obligation', async () => {
    const callback = fn({
      params: [{ name: 'n', sort: 'bigint' }],
      sort: 'bigint',
      heap: undefined,
      body: [{ kind: 'return', expr: n, loc }],
      expanded: true,
      growthObligation: loc,
    });
    const { diagnostics } = await solve([callback], settings);
    expect(diagnostics[0]!.message).toContain('Callback obligation failed');
  });

  const constant = (name: string, expr: Expr): Stmt => ({ kind: 'const', name, expr, loc });
  const two: Expr = { kind: 'literal', value: 2, floating: true, loc };
  test('each return has its own locals in the postcondition', async () => {
    const early: Stmt = {
      kind: 'if',
      test: binary('>', read(self, 'x'), one),
      yes: [constant('v', one), done],
      else: [],
      loc,
    };
    const either = (value: Expr) =>
      solve(
        [fn({ body: [early, constant('v', value), done], ensures: ensures(binary('is', variable('v'), one)) })],
        settings,
      );
    expect(await either(two)).toMatchObject({ verified: [], diagnostics: [post] });
    expect(await either(one)).toEqual({ verified: ['f'], diagnostics: [] });
  });

  test('a local cannot replace a parameter or the result in the postcondition', async () => {
    const wrong = (change: Partial<Fn>) => solve([fn(change)], settings);
    const a = variable('a');
    const other = { name: 'a', sort: 'float64' } as const;
    expect(
      await wrong({
        params: [{ name: 'this', sort: 'object' }, other],
        body: [constant('a', one), done],
        ensures: ensures(binary('is', a, one)),
      }),
    ).toMatchObject({ verified: [], diagnostics: [post] });
    // An array is not in the scope of the body, so its name looks free there.
    expect(
      (
        await wrong({
          params: [
            { name: 'this', sort: 'object' },
            { name: 'a', sort: 'float64[]' },
          ],
          body: [constant('a', one), done],
          ensures: ensures(binary('is', a, one)),
        })
      ).verified,
    ).toEqual([]);
    expect(
      await wrong({
        body: [constant('result', yes), { kind: 'return', expr: no, loc }],
        ensures: ensures(variable('result')),
      }),
    ).toMatchObject({ verified: [], diagnostics: [post] });
    expect(
      await wrong({
        fields: [{ name: 'ok', sort: 'boolean' }],
        body: [constant('result.ok', yes), { kind: 'return', expr: yes, fields: [no], loc }],
        ensures: ensures(variable('result.ok')),
      }),
    ).toMatchObject({ verified: [], diagnostics: [post] });
  });
});

const same = '@ensures result === this';
test('a parameter can be an array of numbers', async () => {
  const contract = '@requires e.length === 2\n@ensures Object.is(this.elements[0], old(e[1]))';
  const source = (body: string) => pair(contract, body, '@param {(Array<number>)} e');
  const good = 'if (e === undefined) return this; this.elements[0] = e[1]; return this;';
  expect(await check(source(good), 'Pair.change')).toBeUndefined();
  expect(await check(source('e[1] = 0; ' + good), 'Pair.change')).toMatchObject({ message: 'Postcondition failed' });
  const output = pair(
    contract.replace('this.elements[0]', 'e[0]'),
    'e[0] = e[1]; return e;',
    '@param {Array<number>} e',
  );
  expect(await check(output.replace('@return {Pair}', '@return {Array<number>}'), 'Pair.change')).toBeUndefined();
});

const span = (body: string, { params = '', contract = '@ensures true', result = 'void', invariants = '' } = {}) => {
  const names = [...params.matchAll(/\} (\w+)/g)].map((match) => match[1]).join(', ');
  return `import { invariant } from '@verifyscript/core';
/** @invariant this.x >= 0 */
class Leaf {
  constructor() {
    this.x = 0;
  }
  /** @param {number} v */
  put(v) { this.x = v; }
}
class Free {
  constructor() {
    this.x = 0;
  }
}
/**
 * @invariant this.lo <= this.hi
 * ${invariants}
 */
class Span {
  constructor() {
    this.lo = 0;
    this.hi = 1;
    /** @type {Leaf} */
    this.leaf = new Leaf();
    /** @type {Free} */
    this.free = new Free();
    /** @type {Span} */
    this.next = this;
    /** @type {Span|null} */
    this.link = null;
  }
  /** @returns {number} */
  size() { return this.hi - this.lo; }
  /** @param {number} v */
  low(v) { this.lo = v; }
  /**
   * ${params.replaceAll('@', '\n   * @')}
   * ${contract.split('\n').join('\n   * ')}
   * @returns {${result}}
   */
  change(${names}) { ${body} }
}`;
};
const thrice = (body: string, rule = '') =>
  `for (let i = 0; i < 3; i++) { invariant(0 <= i && i <= 3${rule}); ${body} }`;
const [spanAtExit, spanAtCall, leafAtExit, leafAtCall] = ['Span', 'Leaf'].flatMap((name) =>
  ['exit', 'call'].map((at) => `Precondition failed calling ${name} invariant at ${at}`),
);

const otherSpan = expect.stringContaining('This can break the invariant of another Span, ');

describe('class invariants', () => {
  const bounds = { params: '@param {number} v', contract: '@requires v === v\n@ensures true' };
  const other = { params: '@param {Span} o' };
  const free = { params: '@param {Free} f' };
  const zero = { contract: '@requires this.hi === 0\n@ensures true' };
  const small = { invariants: '@invariant this.leaf.x <= 3' };
  const size = { result: 'number', contract: '@ensures !(result < 0)' };

  test.each([
    ['the invariant of the receiver at entry', 'return this.hi - this.lo;', size],
    ['the invariant of an object in a field', 'return this.leaf.x;', { ...size, contract: '@ensures result >= 0' }],
    ['the invariant of a nullable field', 'return this.link === null ? 0 : this.link.hi - this.link.lo;', size],
    ['a write that keeps the order', 'this.lo = this.hi;', {}],
    ['an invariant that does not hold for a while', 'this.lo = 9; this.hi = 9;', {}],
    ['an early return', 'this.lo = v; if (v > 3) { this.hi = v; return; } this.hi = v;', bounds],
    ['a call after a write', 'this.lo = this.hi; const s = this.size();', {}],
    ['a callee that writes', 'this.low(this.hi);', {}],
    ['a write through a nullable field', 'if (this.link !== null) this.link.lo = this.link.hi;', {}],
    ['a class without an invariant', 'this.free.x = -1;', {}],
    [
      'a replaced object',
      'this.leaf = p;',
      { ...small, params: '@param {Leaf} p', contract: '@requires p.x === 2\n@ensures true' },
    ],
    ['a loop that states the invariant', thrice('this.lo = this.hi;', ' && this.lo <= this.hi'), {}],
    ['a loop that only reads', `let o = this.next; ${thrice('o = o.next;')}`, {}],
  ])('verifies %s', async (_, body, options) => {
    expect(await check(span(body, options), 'Span.change')).toBeUndefined();
  });

  test.each([
    [
      'a wrong result',
      'return this.hi - this.lo;',
      { ...size, contract: '@ensures result > 0' },
      'Postcondition failed',
    ],
    ['a write that breaks the order', 'this.lo = this.hi + 1;', zero, spanAtExit],
    ['an early return', 'this.lo = v; if (v > 3) return; this.hi = v;', bounds, spanAtExit],
    ['NaN', 'this.lo = v; this.hi = v;', { params: '@param {number} v' }, spanAtExit],
    ['a call while it is broken', 'this.lo = 1; const s = this.size(); this.lo = this.hi;', zero, spanAtCall],
    ['a callee that breaks it', 'this.low(1); this.lo = this.hi;', zero, spanAtExit],
    ['a callee of another object', 'this.leaf.x = -1; this.leaf.put(1);', {}, leafAtCall],
    ['a parameter', 'o.lo = 1; o.hi = 0;', other, spanAtExit],
    ['an alias', 'this.lo = 0; this.hi = 0; o.lo = 1; o.hi = 2; this.hi = 0;', other, spanAtExit],
    ['an alias of another class', 'const x = this.leaf.x; f.x = -1;', free, leafAtExit],
    ['a read after a write to an alias', 'f.x = -1; return this.leaf.x;', { ...free, ...size }, 'Postcondition failed'],
    ['a stored reference', 'this.next = o; this.next.lo = 1; this.next.hi = 0;', other, spanAtExit],
    ['a nullable field', 'if (this.link !== null) { this.link.lo = 1; this.link.hi = 0; }', {}, spanAtExit],
    ['a field of an object in a field', 'this.leaf.x = 4;', small, otherSpan],
    ['an alias of an object in a field', 'p.x = 4;', { ...small, params: '@param {Leaf} p' }, otherSpan],
    ['a replaced object', 'this.leaf = p;', { ...small, params: '@param {Leaf} p' }, spanAtExit],
    ['a loop that does not state it', thrice('this.lo = this.hi;'), {}, spanAtExit],
    [
      'a break',
      thrice('this.lo = 1; if (this.hi < 1) break; this.lo = this.hi;', ' && this.lo <= this.hi'),
      {},
      spanAtExit,
    ],
    [
      'a return in a loop',
      thrice('if (this.hi === 0) { this.lo = 1; return; }', ' && this.lo <= this.hi'),
      {},
      spanAtExit,
    ],
    ['a contradiction', 'this.lo = 1;', { invariants: '@invariant this.lo > this.hi' }, 'Unsatisfiable preconditions'],
    // Only the body reaches the object.
    [
      'a contradiction in a field',
      'this.leaf.x = -1;',
      { invariants: '@invariant this.leaf.x < 0' },
      'Unsatisfiable preconditions',
    ],
  ])('rejects %s', async (_, body, options, message) => {
    const failure = await check(span(body, options), 'Span.change');
    expect(failure).toMatchObject({ message });
  });

  // The end of the method does not know every object that an iteration reached.
  test.each([
    ['in an iteration', thrice('o.lo = 1; o.hi = 0; o = o.next;')],
    ['after the loop', `${thrice('o = o.next;')} o.lo = 1; o.hi = 0;`],
    ['in a callee', `${thrice('o = o.next;')} o.leaf.put(-1);`],
    ['through a replaced field', `${thrice('this.next = this.next.next;')} this.next.lo = 1;`],
  ])('leaves a write in a method with a loop to the rewriters: %s', async (_, body) => {
    await expect(check(span(`let o = this.next; ${body}`), 'Span.change')).rejects.toThrow(
      'A write that can break the invariant of another object',
    );
  });

  test('an invariant cannot lead to an object of its own class', async () => {
    const source = span('this.lo = this.hi;', { invariants: '@invariant this.next.lo <= this.hi' });
    await expect(check(source, 'Span.change')).rejects.toThrow('leads to an object of its own class');
  });

  test('a field name has one meaning in a method', async () => {
    const source = span('f.leaf = f.leaf; this.leaf.x = 1;', free).replace(
      'class Free {\n  constructor() {',
      'class Free {\n  constructor() {\n    /** @type {Free} */\n    this.leaf = this;',
    );
    await expect(check(source, 'Span.change')).rejects.toThrow('Conflicting declared types for the field leaf');
  });

  test('a method without objects assumes no invariant', async () => {
    const source = span('return v;', { ...bounds, contract: '@ensures Object.is(result, v)', result: 'number' });
    expect(await check(source, 'Span.change')).toBeUndefined();
  });
});

test.each([
  ['a name that is used twice', same, 'const k = 1; return this;', 'Expected valid declarations'],
  ['an index without a known length', same, 'other.elements[0] = 1; return this;', 'Expected a constant index below'],
  ['an index that is too large', same, 'this.elements[2] = 1; return this;', 'Expected a constant index below'],
  ['an array method', same, 'this.elements.fill = 1; return this;', 'Expected the length or an element of an array'],
  ['a write of a length', same, 'this.elements.length = 1; return this;', 'Expected a field'],
  [
    'a replaced array',
    same,
    'this.elements = other.elements; return this;',
    'Expected [] as the new value of an array field',
  ],
  [
    'a replaced array local',
    same,
    'let e = this.elements; e = other.elements; return this;',
    'Expected a const for an',
  ],
  [
    'an array element with a stored reference',
    same,
    'this.link = other; this.elements[0] = 1; return this;',
    'Array elements in a method that stores a reference are unsupported',
  ],
  ['a field of a number', same, 'this.scale.x = 1; return this;', 'Cannot tell whether x is a data field'],
  ['an unknown name', same, 'this.scale = q; return this;', "Unknown or unsupported variable 'q'"],
  ['arithmetic on objects', same, 'if (this < other) this.scale = 1; return this;', 'Objects support only === and !=='],
  [
    'a test of an unknown name',
    same,
    'if (q === undefined) return this; return this;',
    "Unknown or unsupported variable 'q'",
  ],
  ['an optional field', same, 'this.scale = other?.scale; return this;', 'Optional access is unsupported here'],
  ['a call of itself', same, 'this.change(k, other); return this;', 'Recursive method call'],
  ['a comparison as a statement', same, 'this === other; return this;', 'Unsupported statement'],
  ['a write of a call', same, 'this.change(k, other) = this; return this;', 'Expected a field'],
  ['a write of this', same, 'this = other; return this;', 'Expected a field'],
  ['a replaced const', same, 'const o = this; o = other; return this;', 'Expected a let local'],
  ['a replaced parameter', same, 'other = this; return this;', 'Expected a let local'],
  [
    'a number and an object',
    same,
    'this.scale = 1 + other; return this;',
    'Field scale is given a value of another type',
  ],
  ['a negated object', same, 'this.scale = -other; return this;', 'Objects support only === and !=='],
  ['an optional call', same, 'this.rescale?.(1); return this;', 'Unsupported call'],
  ['an unknown function', same, 'this.scale = Math.half(k); return this;', 'Unsupported library method Math.half'],
  ['a call in a contract', '@ensures this.rescale(1) === true', 'return this;', 'Unsupported call of this.rescale'],
  ['a void call in an operand', same, 'const b = k > 0 && this.rescale(k); return this;', 'A void method has no value'],
  ['a call of a number', same, 'this.scale.rescale(1); return this;', 'Expected an object with a known class'],
  ['a missing argument', same, 'this.rescale(); return this;', 'Expected every argument of this.rescale'],
  [
    'a value of another class',
    same,
    'this.link = this.elements; return this;',
    'Field link is given a value of another type',
  ],
  ['a returned null', same, 'return null;', 'Expected the declared class'],
  ['a write of a const', same, 'const c = 1; c = 2; return this;', 'Assignment only supported for let locals'],
  ['a return without a value', same, 'return;', 'Return value does not match'],
  ['a var that is used too early', same, 'c = 2; var c = 1; return this;', 'The var c is used before its declaration'],
  [
    'a local without a value in a loop',
    same,
    'for (let i; ; ) return this;',
    'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
  ],
  [
    'a read of a local without a value',
    same,
    'let c; this.scale = c; return this;',
    'Field scale is given a value of another type',
  ],
  ['a local that needs itself', same, 'let c; c = c + 1; return this;', 'Unknown or unsupported variable'],
  ['an update of a local without a value', same, 'let c; c += 1; return this;', 'Assignment only supported for let'],
  [
    'a first value in a branch',
    same,
    'let c; if (k > 0) c = 1; this.scale = c; return this;',
    'Assignment only supported',
  ],
  ['a null local', same, 'const c = null; return this;', 'Expected an object of a known class'],
  ['a call in an assignment target', same, 'this.change(k, this).scale += 1; return this;', 'Unsupported call in'],
  ['another statement', same, 'k; return this;', 'Unsupported statement: ExpressionStatement'],
  [
    'a snapshot without a name',
    '@snapshot old(k)\n' + same,
    'return this;',
    'Unsupported statement: ExpressionStatement',
  ],
  ['a snapshot of a used name', '@snapshot k = 1\n' + same, 'return this;', 'Expected valid declarations'],
  [
    'a preserved reference',
    '@preserves this.link\n' + same,
    'return this;',
    'A reference is unsupported in @preserves',
  ],
  ['a preserved object', '@preserves this\n' + same, 'return this;', 'Expected paths to fields in @preserves'],
  ['a preserved field of a number', '@preserves k.x\n' + same, 'return this;', 'Expected paths to fields'],
  ['two expressions', '@ensures true; false', 'return this;', 'Expected one contract argument'],
  ['two groups', '@ensures true) + (false', 'return this;', 'Expected one contract argument'],
  ['a clause without an expression', '@ensures', 'return this;', 'Expected one contract argument'],
])('rejects %s', async (_, contract, body, message) => {
  await expect(check(pair(contract, body), 'Pair.change')).rejects.toThrow(message);
});

describe('locals without an initializer', () => {
  test.each([
    ['@ensures this.x === 3', 'let c, d; c = 1; d = c + 1; this.x = c + d;', undefined],
    ['@ensures this.x === 2', 'let c; c = 1; if (a.x > 0) c = 2; this.x = c;', 'Postcondition failed'],
    ['@ensures this.x === 1', 'var c; this.x = c === undefined ? 1 : 2;', undefined],
    ['@ensures this.x === 2', 'var c; this.x = c === undefined ? 1 : 2;', 'Postcondition failed'],
    ['@ensures this.x === 1', 'let c; c = null; this.x = c === null ? 1 : 2;', undefined],
    ['@ensures this.x === 1', 'let c; c = null; this.x = c === undefined ? 1 : 2;', 'Postcondition failed'],
    ['@ensures result === this', 'for (let i = 0, j; i < 3; i++) this.x = j === undefined ? 1 : 2;', undefined],
    ['@ensures this.x === 1', 'let c; { let c; c = 2; this.x = c; } c = 1; this.x = c;', undefined],
    [
      '@ensures this.x === 1',
      'let c; { let c; c = 2; this.y = c; } c = 1; this.x = c + this.y;',
      'Postcondition failed',
    ],
    ['@ensures this.x === 1', 'for (let i = 0; i < 2; i++) { let c; c = i; this.x = c; }', undefined],
    [
      '@ensures Object.is(this.x, old(this.y)) && Object.is(this.y, old(this.x))',
      'let c; c = this.x; this.x = this.y; this.y = c;',
      undefined,
    ],
  ])('%s: %s', async (contract, body, message) => {
    const failure = await check(point(contract, body + ' return this;'), 'Point.change');
    expect(failure?.message).toBe(message);
  });
});

describe('fields typed with the names of constants', () => {
  const sampler = (type: string, contract: string, body: string) => `const Once = 1000, Repeat = 1001;
class Sampler {
  constructor() {
    /** @type {${type}} */
    this.mode = Once;
  }
  /**
   * @param {uint8} value
   * @return {Sampler}
   * ${contract}
   */
  setMode(value) {
    ${body}
    return this;
  }
}`;

  test.each([
    ['(Once|Repeat)', '@ensures this.mode === value', 'this.mode = value;', undefined],
    ['Once|Repeat', '@ensures this.mode === value', '', 'Postcondition failed'],
  ])('%s: %s', async (type, contract, body, message) => {
    const failure = await check(sampler(type, contract, body), 'Sampler.setMode');
    expect(failure?.message).toBe(message);
  });

  // One name alone stands for a class that is not found.
  test.each(['Once', '(Once|string[])', 'Sampler|Date', 'Map<string, number>', '(Once|null)'])(
    'rejects %s',
    async (type) => {
      const source = sampler(type, '@ensures this.mode === value', 'this.mode = value;');
      await expect(check(source, 'Sampler.setMode')).rejects.toThrow(
        /^Field mode |the field mode$|Expected object, got number|only tracks whether/,
      );
    },
  );
});

describe('string fields', () => {
  const tag = (contract: string, body: string) => `class Tag {
  constructor() {
    /** @type {string} */
    this.name = '';
    /** @type {string} */
    this.kind = '';
  }
  /** @return {number} */
  reset() {
    this.kind = '';
    return 1;
  }
  /**
   * @param {number} n
   * @param {string} [name]
   * @return {Tag}
   * @reads this.name
   * @ensures this.name === name
   */
  put(n, name = this.kind) {
    this.name = name;
    return this;
  }
  /**
   * @param {Tag} other
   * @param {string} text
   * @return {Tag}
   * ${contract.split('\n').join('\n   * ')}
   */
  change(other, text) {
    ${body}
    return this;
  }
}`;
  const fromOther = '@ensures other.name === old(other.kind)';

  test.each([
    ['a copy', '@ensures this.name === old(other.name)', 'this.name = other.name;', undefined],
    ['a literal', "@ensures this.name === 'a' && this.name !== 'b'", "this.name = 'a';", undefined],
    [
      'a parameter that can be this',
      '@ensures other.name === old(other.name)',
      'this.name = text;',
      'Postcondition failed',
    ],
    ['a default', fromOther, 'other.put(1);', undefined],
    ['a default for undefined', fromOther, 'other.put(1, undefined);', undefined],
    ['a default of another object', '@ensures other.name === old(this.kind)', 'other.put(1);', 'Postcondition failed'],
    ['an argument', '@ensures other.name === text', 'other.put(1, text);', undefined],
    [
      'an argument in place of the default',
      '@reads other.name\n@writes other.name\n@ensures true',
      'other.put(1, text);',
      undefined,
    ],
  ])('%s', async (_, contract, body, message) => {
    const failure = await check(tag(contract, body), 'Tag.change');
    expect(failure?.message).toBe(message);
  });

  test.each([
    [
      'a read by a default',
      '@reads other.name\n@ensures true',
      'other.put(1);',
      'Undeclared read of other.kind in change',
    ],
    ['a default after a call', fromOther, 'other.put(other.reset());', 'Unsupported default after another call'],
    ['a default of a returned object', fromOther, 'other.put(1).put(2);', 'Unsupported default after another call'],
  ])('rejects %s', async (_, contract, body, message) => {
    await expect(check(tag(contract, body), 'Tag.change')).rejects.toThrow(message);
  });

  test('the permissions of a method cover its default', async () => {
    await expect(check(tag('@ensures true', ''), 'Tag.put')).rejects.toThrow('Undeclared read of this.kind in put');
  });
});

describe('constants of modules', () => {
  const folder = mkdtempSync(join(tmpdir(), 'verifyscript-lowering-'));
  afterAll(() => rmSync(folder, { force: true, recursive: true }));
  const library = join(folder, 'library.js');
  writeFileSync(library, "export const K = 2, D = Math.PI / 180, N = 0 * (0 - 1), S = 's';\nexport let M = 3;");
  const head = `import { K, D as degree, N, S, M } from '${relative('.', library)}';
const five = 5, eleven = five * 2 + 1, negative = -5, on = true, word = 'a', list = [5];
let changing = 5;
`;

  test.each([
    ['this.x === 2', 'this.x = K;', undefined],
    ['this.x === 3', 'this.x = K;', 'Postcondition failed'],
    ['this.x === K', 'this.x = 2;', undefined],
    ['Object.is(this.x, Math.PI / 180)', 'this.x = degree;', undefined],
    ['Object.is(this.x, -0)', 'this.x = N;', undefined],
    ['Object.is(this.x, 0)', 'this.x = N;', 'Postcondition failed'],
    ['this.x === 11', 'this.x = eleven;', undefined],
    ['this.x === five', 'this.x = 5;', undefined],
    ['this.x === -5', 'this.x = negative;', undefined],
    ['this.x === 6', 'this.x = five;', 'Postcondition failed'],
    ['this.x === 5', 'this.x = list[0];', undefined],
    ['this.x === 6', 'this.x = list[0];', 'Postcondition failed'],
    ['this.x === 1', "this.x = on && word === 'a' ? 1 : 2;", undefined],
    ['this.x === 5', 'const five = a.x; this.x = five;', 'Postcondition failed'],
    ['this.x === 2', 'const K = a.x; this.x = K;', 'Postcondition failed'],
    ['this.x === 5', 'this.x = changing;', undefined],
    ['this.x === 6', 'this.x = changing;', 'Postcondition failed'],
  ])('%s: %s', async (postcondition, body, message) => {
    const source = head + point('@ensures ' + postcondition, body + ' return this;');
    expect((await check(source, 'Point.change'))?.message).toBe(message);
  });

  test.each([
    ['this.x = M;', 'Mutable numeric import M'],
    ['this.x = S;', 'Expected float64, got string'],
    ['this.x = list[1];', 'Expected float64, got undefined'],
    ['this.x = list.at(0);', 'The code list.at in line'],
    ['five = 6;', 'Assignment only supported for let locals'],
    ['K = 6;', 'Assignment only supported for let locals'],
  ])('rejects %s', async (body, message) => {
    await expect(check(head + point('@ensures true', body + ' return this;'), 'Point.change')).rejects.toThrow(message);
  });
});

describe('two modules that name the classes of each other', () => {
  const folder = mkdtempSync(join(tmpdir(), 'verifyscript-modules-'));
  afterAll(() => rmSync(folder, { force: true, recursive: true }));
  writeFileSync(
    join(folder, 'Ball.js'),
    `class Other {
  constructor() {
    this.size = 0;
  }
}
export class Ball {
  constructor() {
    this.size = 0;
  }
  /**
   * @param {Wall} wall
   * @return {number}
   */
  reach(wall) {
    return wall.size - this.size;
  }
  /**
   * @param {Other} wall
   * @return {number}
   */
  measure(wall) {
    return wall.size;
  }
}`,
  );
  // Ball.js finds Wall in the file next to it.
  const lower = async (name: string, body: string) => {
    const path = join(folder, 'Wall.js');
    const source = `import { Ball } from './Ball.js';
class Other {
  constructor() {
    this.size = 0;
  }
}
export class Wall {
  constructor() {
    this.size = 0;
  }
  /**
   * @param {Ball} ball
   * @param {Other} other
   * @return {number}
   * @ensures Object.is(result, this.size - ball.size)
   */
  ${name}(ball, other) {
    ${body}
  }
}`;
    writeFileSync(path, source);
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    return (await solve(lowerMethod(file, 'Wall.' + name, sources).functions, settings)).diagnostics;
  };

  test('a class that is reached through another module is the same class', async () => {
    expect(await lower('reach', 'return ball.reach(this);')).toEqual([]);
    expect(await lower('reach', 'return ball.reach(this) + 1;')).toMatchObject([{ message: 'Postcondition failed' }]);
  });

  test('classes of one name in two files differ', async () => {
    await expect(lower('reach', 'return ball.measure(other);')).rejects.toThrow('Expected the declared class');
  });
});

describe('fields with a record type', () => {
  const geometry = (contract: string, body: string) => `class Geometry {
  constructor() {
    /** @type {{start:number,count:number}} */
    this.range = { start: 0, count: Infinity };
    /** @type {{start:number,count:number}} */
    this.other = { start: 0, count: 1 };
    /** @type {{start:string}} */
    this.label = { start: '' };
    this.start = 0;
  }
  /**
   * @param {number} a
   * @return {Geometry}
   * ${contract.split('\n').join('\n   * ')}
   */
  change(a) {
    ${body}
    return this;
  }
}`;
  const other = '@ensures Object.is(this.other.start, old(this.other.start))';

  test.each([
    ['@ensures Object.is(this.range.start, a)', 'this.range.start = a;', undefined],
    [other, 'this.range.start = a;', 'Postcondition failed'],
    ['@requires this.range !== this.other\n' + other, 'const range = this.range; range.start = a;', undefined],
    ['@writes this.range.start\n@ensures true', 'this.range.start = a;', undefined],
  ])('%s: %s', async (contract, body, message) => {
    expect((await check(geometry(contract, body), 'Geometry.change'))?.message).toBe(message);
  });

  test.each([
    ['@ensures true', 'this.range.end = a;', 'Undeclared numeric record field end'],
    ['@ensures true', 'this.range = this.other;', 'Expected the declared class'],
    ['@ensures true', "this.label.start = '';", 'Cannot tell whether start is a data field of label'],
    ['@writes this.range.count\n@ensures true', 'this.range.start = a;', 'Undeclared write of this.range.start'],
  ])('rejects %s: %s', async (contract, body, message) => {
    await expect(check(geometry(contract, body), 'Geometry.change')).rejects.toThrow(message);
  });
});

describe('parameters of more than one class', () => {
  const vectors = (contract: string, body: string, type = 'Flat|Deep') => `class Flat {
  constructor() {
    this.x = 0;
  }
}
class Deep {
  constructor() {
    this.x = 0;
    this.w = 0;
    /** @type {Flat} */
    this.flat = new Flat();
  }
}
class Named {
  constructor() {
    /** @type {boolean} */
    this.x = true;
  }
}
/** @invariant this.x > 0 */
class Positive {
  constructor() {
    this.x = 1;
  }
}
class Target {
  constructor() {
    this.x = 0;
    this.w = 0;
  }
  /**
   * @param {Flat|Deep} v
   * @return {void}
   */
  take(v) {
    this.x = v.x;
  }
  /**
   * @param {${type}} v
   * @param {Flat} flat
   * @return {Target}
   * ${contract.split('\n').join('\n   * ')}
   */
  copy(v, flat) {
    ${body}
    return this;
  }
}`;
  const same = '@ensures Object.is(v.x, old(v.x))';

  test.each<[string, string, string | undefined, string?]>([
    ['@ensures Object.is(this.x, old(v.x))', 'this.x = v.x;', undefined],
    [same, 'flat.x = 1;', 'Postcondition failed'],
    [same, 'this.x = 1;', undefined, 'Flat|Deep'],
    [same, 'this.x = 1;', 'Postcondition failed', 'Flat|Target'],
    ['@ensures Array.isArray(v) || this.x === 1', 'if (!Array.isArray(v)) this.x = 1;', undefined, 'Flat|Array<Flat>'],
    [
      '@ensures Object.is(this.x, old(this.x))',
      'if (!Array.isArray(v)) this.x = 1;',
      'Postcondition failed',
      'Flat|Array<Flat>',
    ],
    ['@ensures Object.is(this.w, old(v.w))', 'this.w = v.w !== undefined ? v.w : 1;', undefined],
    ['@ensures this.w === 1', 'if (v.w === undefined) this.w = 1; else this.w = 2;', 'Postcondition failed'],
    ['@ensures Object.is(this.x, old(flat.x))', 'this.take(flat);', undefined],
  ])('%s: %s', async (contract, body, message, type?) => {
    // An object of an unrelated class is not known to be a different object.
    const apart = type === 'Flat|Deep' ? '@requires v !== this\n' : '';
    expect((await check(vectors(apart + contract, body, type), 'Target.copy'))?.message).toBe(message);
  });

  test.each([
    ['this.take(this);', 'Flat|Deep', 'Expected the declared class'],
    ['this.take(v);', 'Flat|Deep', 'Expected the declared class'],
    ['v.take(flat);', 'Flat|Target', 'Expected an object with a known class'],
    ['this.x = v.flat.x;', 'Flat|Deep', 'Field flat holds new Flat(), which is not a number'],
    ['if (v.x) return this;', 'Flat|Named', 'Expected a number in each class of a union'],
    ['', 'Flat|Positive', 'Expected a parameter with a supported JSDoc type'],
    ['this.x = v.x;', 'Flat|Array<Flat>', 'A property or method is unsupported on a value of type unknown'],
  ])('rejects %s with %s', async (body, type, message) => {
    await expect(check(vectors('@ensures true', body, type), 'Target.copy')).rejects.toThrow(message);
  });

  test('a comparison with undefined reads the field', async () => {
    const contract = '@reads v.x\n@ensures true';
    const body = 'if (v.w === undefined) return this;';
    await expect(check(vectors(contract, body), 'Target.copy')).rejects.toThrow('Undeclared read of v.w in copy');
  });
});

describe('results without a declared type', () => {
  const counter = (contract: string, body: string) => `class Counter {
  constructor() {
    this.x = 0;
    /** @type {string} */
    this.name = '';
  }
  /** @ensures true */
  reset() {
    this.x = 0;
    return this;
  }
  /** @ensures true */
  isPositive() {
    return this.x > 0;
  }
  /**
   * @param {Counter} other
   * @param {readonly number[]} list
   * @ensures ${contract}
   */
  change(other, list) {
    ${body}
  }
}`;

  test.each([
    ['result === this', 'return this;', undefined],
    ['result === other', 'return this;', 'Postcondition failed'],
    ['result === other', 'return other;', undefined],
    ['result === other', 'if (this.x > 0) return this; return other;', 'Postcondition failed'],
    ['Object.is(result, this.x)', 'return this.x;', undefined],
    ['result === (this.x > 0)', 'return this.isPositive();', undefined],
    ['result === (this.x >= 0)', 'return this.x > 0;', 'Postcondition failed'],
    ['result === this.name', 'return this.name;', undefined],
    ['result === other && other.x === 0', 'return other.reset().reset();', undefined],
  ])('%s: %s', async (postcondition, body, message) => {
    expect((await check(counter(postcondition, body), 'Counter.change'))?.message).toBe(message);
  });

  test.each([
    ['if (this.x > 0) return true; return this.x;', 'Expected boolean, got float64'],
    ['if (this.x > 0) return this; return null;', 'Expected the declared class'],
    ['return list;', 'Arrays support only .length and index'],
  ])('rejects %s', async (body, message) => {
    await expect(check(counter('true', body), 'Counter.change')).rejects.toThrow(message);
  });
});

describe('unrolled loops', () => {
  test.each([
    ['@ensures this.x === 2', 'for (let i = 0; i < 3; i++) this.x = i;', undefined],
    ['@ensures this.x === 2', 'for (let i = 1; i < 3; ++i) { const n = i; this.x = n; }', undefined],
    [
      '@ensures this.x === 6',
      'this.x = 0; for (let i = 0; i < 2; i++) for (let j = 0; j < 3; j++) this.x += 1;',
      undefined,
    ],
    ['@ensures this.x === 3', 'for (let i = 0; i < 3; i++) this.x = i;', 'Postcondition failed'],
    // An inclusive limit is not unrolled. Its bounds are inferred.
    ['@ensures result === this', 'for (let i = 0; i <= 3; i++) this.x = 1;', undefined],
    ['@ensures this.x === 2', 'for (let i = 0; i <= 3; i++) this.x = 1;', 'Postcondition failed'],
    [
      '@ensures this.x === 1',
      'for (let i = 0; i < 3; i++) { if (a.x === i) return this; this.x = 1; }',
      'Postcondition failed',
    ],
    // The number of iterations has only an upper bound, and the loop must not pass it.
    [
      '@requires a.x <= 2\n@requires a.x > 1\n@ensures this.y === 1',
      'for (let i = 0; i < a.x; i++) this.y = i;',
      undefined,
    ],
    ['@requires a.x <= 2\n@ensures this.y === 1', 'for (let i = 0; i < a.x; i++) this.y = i;', 'Postcondition failed'],
    [
      '@requires a.x <= 2\n@requires a !== this\n@ensures true',
      'a.x = 9; for (let i = 0; i < a.x; i++) this.y = i;',
      'Assertion failed',
    ],
  ])('%s: %s', async (contract, body, message) => {
    const failure = await check(point(contract, body + ' return this;'), 'Point.change');
    expect(failure?.message).toBe(message);
  });

  test('decide calls in each iteration without the arithmetic of the calls', async () => {
    const source = `class Item {
  constructor() {
    this.a = 0;
    this.b = 0;
  }
  /** @param {number} x @param {number} y @return {boolean} */
  below(x, y) {
    if (this.a * x + this.b * y < 0) return true;
    return false;
  }
}
class List {
  constructor() {
    /** @type {Array<Item>} */
    this.items = [];
    this.count = 0;
  }
  /**
   * @param {number} x
   * @param {number} y
   * @return {boolean}
   * @requires this.items.length === 2
   * @requires Number.isInteger(this.count) && this.count >= 0
   * @requires this.count <= 2
   * @ensures result === (this.count > 0 && this.items[0].a * x + this.items[0].b * y < 0 || this.count > 1 && this.items[1].a * x + this.items[1].b * y < 0)
   */
  any(x, y) {
    for (let i = 0; i < this.count; i++) {
      if (this.items[i].below(x, y)) return true;
    }
    return false;
  }
}`;
    const file = ts.createSourceFile('model.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    let resources = 0;
    const { diagnostics } = await solve(lowerMethod(file, 'List.any', sources).functions, {
      ...settings,
      onQuery: (query) => (resources += query.resources),
    });
    expect(diagnostics).toEqual([]);
    expect(resources).toBeLessThan(1_000_000);
  });
});

describe('arrays of objects', () => {
  // Any two elements can be one object, and an element can be a parameter or an object in a field.
  const lane = (contract: string, body: string) => `/** @invariant this.weight >= 0 */
class Stone {
  constructor() {
    this.weight = 1;
  }
  /** @return {Stone} */
  drop() {
    this.weight = 0;
    return this;
  }
  /** @return {number} */
  get length() {
    return 5;
  }
}
class Lane {
  constructor() {
    /** @type {Array<Stone>} */
    this.stones = [new Stone(), new Stone()];
    /** @type {Array<Array<Stone>>} */
    this.deep = [[]];
    /** @type {Array<number>} */
    this.marks = [1, 2];
    /** @type {Stone} */
    this.first = this.stones[0];
  }
  /** @return {Array<Stone>} */
  all() {
    return this.stones;
  }
  /**
   * @param {Array<Stone>} row
   * @requires row.length === 2
   * @return {void}
   */
  clear(row) {
    for (let i = 0; i < 2; i++) row[i].drop();
  }
  /**
   * @param {Stone} s
   * @param {Array<Stone>} row
   * @return {Lane}
   * @requires this.stones.length === 2
   * ${contract.split('\n').join('\n   * ')}
   */
  change(s, row) {
    ${body}
    return this;
  }
}`;
  const cleared = '@ensures this.stones[0].weight === 0 && this.stones[1].weight === 0';
  const other = '@requires this.stones[0] !== this.stones[1]\n';

  test.each([
    ['a loop', cleared, 'for (let i = 0; i < 2; i++) this.stones[i].drop();'],
    ['a call', cleared, 'this.clear(this.stones);'],
    ['a local', cleared, 'const all = this.stones; all[0].weight = 0; all[1].weight = all[0].weight;'],
    [
      'an element that is not written',
      other + '@ensures Object.is(this.stones[0].weight, old(this.stones[0].weight))',
      'this.stones[1].drop();',
    ],
    ['the length', '@ensures this.first.weight === 2', 'this.first.weight = this.stones.length;'],
    ['a permission', '@writes this.stones.1.weight\n@ensures true', 'this.stones[1].weight = 1;'],
    ['the invariant of an element', '@ensures this.stones[1].weight >= 0', ''],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(lane(contract, body), 'Lane.change')).toBeUndefined();
  });

  test.each([
    ['a loop that is too short', cleared, 'for (let i = 0; i < 1; i++) this.stones[i].drop();', 'Postcondition failed'],
    [
      'an element that can be another one',
      '@ensures Object.is(this.stones[0].weight, old(this.stones[0].weight))',
      'this.stones[1].drop();',
      'Postcondition failed',
    ],
    [
      'a parameter that can be an element',
      '@ensures Object.is(s.weight, old(s.weight))',
      'this.stones[1].drop();',
      'Postcondition failed',
    ],
    [
      'a field that can hold an element',
      '@ensures Object.is(this.first.weight, old(this.first.weight))',
      'this.stones[1].drop();',
      'Postcondition failed',
    ],
    [
      'an array that can be another one',
      '@requires row.length === 2\n@ensures Object.is(row[1].weight, old(row[1].weight))',
      'this.stones[1].drop();',
      'Postcondition failed',
    ],
    [
      'a broken invariant',
      '@ensures true',
      'this.stones[1].weight = -1;',
      'Precondition failed calling Stone invariant at exit',
    ],
  ])('rejects %s', async (_, contract, body, message) => {
    expect(await check(lane(contract, body), 'Lane.change')).toMatchObject({ message });
  });

  test.each([
    ['an index that is too large', 'this.stones[2].drop();', 'Expected a constant index below a length'],
    ['an unknown length', 'row[0].drop();', 'Expected a constant index below a length'],
    ['a new element', 'this.stones[0] = s;', 'Array elements in a method that stores a reference are unsupported'],
    ['numbers for objects', 'this.clear(this.marks);', 'Expected the declared class'],
    ['a field of an array', 'this.stones.weight = 1;', 'Expected the length or an element of an array'],
    ['an array of arrays', 'this.deep = [];', 'Unsupported type of the field deep'],
    ['a returned array', 'this.all()[0].drop();', 'Expected a constant index below a length'],
  ])('does not lower %s', async (_, body, message) => {
    await expect(check(lane('@ensures true', body), 'Lane.change')).rejects.toThrow(message);
  });
});

describe('preserved fields', () => {
  const kept = '@preserves this.scale, this.on\n' + same;

  test.each([
    ['a write of another field', kept, 'this.elements[0] = 1;'],
    ['a write to another object', '@requires other !== this\n' + kept, 'other.rescale(1);'],
    ['a guarded write', kept, 'if (other !== this) other.scale = 1;'],
    [
      'a new object in the field',
      '@requires this.link !== null && this.link !== other\n@preserves this.link.scale\n' + same,
      'this.link = other; this.link.scale = 1;',
    ],
    ['a field of a parameter', '@requires other !== this\n@preserves other.scale\n' + same, 'this.scale = 1;'],
    ['nothing', '@preserves none\n' + same, 'this.scale = 1;'],
  ])('allow %s', async (_, contract, body) => {
    expect(await check(pair(contract, body + ' return this;'), 'Pair.change')).toBeUndefined();
  });

  test.each([
    ['a write that is undone', kept, 'const s = this.scale; this.scale = 1; this.scale = s;', 'this.scale'],
    ['a write to an alias', kept, 'other.scale = 1;', 'this.scale'],
    ['a write of a callee', kept, 'other.rescale(1);', 'this.scale'],
    [
      'a write to the object at entry',
      '@requires this.link !== null && this.link !== other\n@preserves this.link.scale\n' + same,
      'const o = this.link; this.link = other; if (o !== null) o.scale = 1;',
      'this.link.scale',
    ],
  ])('reject %s', async (_, contract, body, path) => {
    expect(await check(pair(contract, body + ' return this;'), 'Pair.change')).toMatchObject({
      message: 'Cannot prove the preservation of ' + path,
    });
  });

  test('a callee preserves the fields of its own objects', async () => {
    const source = pair(same, 'other.rescale(1); return this;');
    const tagged = (path: string) =>
      source.replace('* @return {void}', '* @preserves ' + path + '\n   * @return {void}');
    expect(await check(tagged('this.on'), 'Pair.change')).toBeUndefined();
    expect(await check(tagged('this.scale'), 'Pair.change')).toMatchObject({
      message: 'Cannot prove the preservation of this.scale',
    });
  });

  test('a method without objects has nothing to preserve', async () => {
    const source = point('@preserves a.x\n@ensures true', 'return 1;', 'number').replace('change(a, b)', 'change()');
    const alone = source.replace(/ {3}\* @param {Point} [ab]\n/g, '').replace('a.x', 'this.x');
    expect(await check(alone, 'Point.change')).toBeUndefined();
  });
});

describe('field permissions', () => {
  // `Slot` keeps the object of its argument, and `link` can name an object that a parameter names too.
  const permitted = (tags: string, body: string) => `class Slot {
  /**
   * @param {Pair} held
   */
  constructor(held) {
    /** @type {Pair} */
    this.held = held;
    this.held.scale = 1;
  }
}
${pair(same + '\n' + tags, body)}`;

  test.each([
    ['a write', '@writes this.scale', 'this.scale = 1;'],
    [
      'a write through a field',
      '@requires this.link !== null\n@reads this.link\n@writes this.link.scale',
      'this.link.scale = 1;',
    ],
    ['a compound assignment', '@reads this.scale\n@writes this.scale', 'this.scale += 1;'],
    ['a local name', '@writes other.scale', 'const o = other; o.scale = 1;'],
    ['a callee', '@writes other.scale', 'other.rescale(1);'],
    ['a stored reference', '@writes this.link', 'this.link = other;'],
    ['no access', '@reads none\n@writes none', ''],
  ])('allow %s', async (_, tags, body) => {
    expect(await check(permitted(tags, body + ' return this;'), 'Pair.change')).toBeUndefined();
  });

  test.each([
    ['another field', '@writes this.link', 'this.link.scale = 1;', 'Undeclared write of this.link.scale in change'],
    ['another object', '@writes this.scale', 'other.scale = 1;', 'Undeclared write of other.scale in change'],
    ['the read of a compound assignment', '@reads none', 'this.scale += 1;', 'Undeclared read of this.scale'],
    ['the read of an object', '@reads none', 'this.link.scale = 1;', 'Undeclared read of this.link'],
    ['a callee', '@writes this.scale', 'other.rescale(1);', 'Undeclared write of other.scale in change'],
    // The path no longer leads to the object that the contract means.
    [
      'a replaced object',
      '@writes this.link, this.link.scale',
      'this.link = other; this.link.scale = 1;',
      'Cannot name',
    ],
    ['a local that changes', '@writes this.scale', 'let o = this; o = other; o.scale = 1;', 'Cannot name the object'],
    [
      'a field of a new object that leads to another',
      '@writes none',
      'const s = new Slot(other); s.held.scale = 1;',
      'Cannot name',
    ],
    ['a constructor', '@writes this.scale', 'const s = new Slot(other);', 'Cannot name the object in a write of scale'],
    ['an element', '@requires this.elements.length === 2\n@writes none', 'this.elements[0] = 1;', 'in a write of 0'],
  ])('reject %s', async (_, tags, body, message) => {
    await expect(check(permitted(tags, body + ' return this;'), 'Pair.change')).rejects.toThrow(message);
  });
});

test.each([
  ['s', 'Expected a parameter with a supported JSDoc type'],
  ['{number|boolean} s', 'Expected a parameter with a supported JSDoc type'],
])('rejects a parameter %s', async (param, message) => {
  await expect(check(pair(same, 'return this;', '@param ' + param), 'Pair.change')).rejects.toThrow(message);
});

test('a class and a method must be there and be supported', async () => {
  const source = pair(same, 'return this;');
  await expect(check(source, 'Other.change')).rejects.toThrow('No class Other');
  for (const type of ['Pair|number', 'any', '0|1'])
    await expect(check(source.replace('@return {Pair}', `@return {(${type})}`), 'Pair.change')).rejects.toThrow(
      'Expected a supported @return type',
    );
  const mixed = `class Small {
  constructor() {
    /** @type {uint8} */
    this.scale = 1;
  }
}
${pair(same, 's.scale = 1; this.scale = 1; return this;', '@param {Small} s')}`;
  await expect(check(mixed, 'Pair.change')).rejects.toThrow('Conflicting declared types for the field scale');
});

test('a parameter that is there does not take its default', async () => {
  const body = 'if (a === undefined) return b; else this.x = 1; return this;';
  expect(await check(point('@ensures result === this\n@ensures this.x === 1', body), 'Point.change')).toBeUndefined();
  expect(await check(point('@ensures result === b', body), 'Point.change')).toMatchObject({
    message: 'Postcondition failed',
  });
});

test('a value that is there is not undefined', async () => {
  const body = 'if (a !== undefined) this.x = 1; const there = b !== undefined; if (there) this.y = 2; return this;';
  const contract = '@ensures this.x === 1\n@ensures this.y === ';
  expect(await check(point(contract + '2', body), 'Point.change')).toBeUndefined();
  expect(await check(point(contract + '3', body), 'Point.change')).toMatchObject({ message: 'Postcondition failed' });
  const missing = point('@ensures this.x === 1', 'this.x = a === undefined ? 2 : 1; return this;');
  expect(await check(missing, 'Point.change')).toBeUndefined();
});

test('an invariant belongs to a class', async () => {
  const method = point('@invariant this.x > 0\n@ensures true', 'return this;');
  await expect(check(method, 'Point.change')).rejects.toThrow('@invariant is unsupported here');
});

test.each(['let k;', 'let k = 9;'])('a loop assigns the counter of %s', async (local) => {
  const body = `${local} for (k = 0; k < 100; k++) this.y = 1; this.x = k; return this;`;
  expect(await check(point('@ensures this.x === 100', body), 'Point.change')).toBeUndefined();
  expect(await check(point('@ensures this.x === 99', body), 'Point.change')).toMatchObject({
    message: expect.stringMatching(/^Postcondition failed/),
  });
});

test('a local follows the object that it is given', async () => {
  const body = 'let o = a; o = b; o.x = 1; return this;';
  expect(await check(point('@ensures b.x === 1', body), 'Point.change')).toBeUndefined();
  expect(await check(point('@ensures a.x === 1', body), 'Point.change')).toMatchObject({
    message: 'Postcondition failed',
  });
});

test.each([
  ...[
    [
      'while (true) this.x = 1;',
      'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
    ],
    [
      'for (;;) this.x = 1;',
      'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
    ],
    [
      'for (let i = this.x; i < 3; i++) this.x = 1;',
      'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
    ],
    [
      'for (let i = 0; ; i++) this.x = 1;',
      'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
    ],
    [
      'for (let i = 0; i < a.x; i++) this.x = 1;',
      'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
    ],
  ].map(([loop, message]): [string, string, string] => [loop, loop + ' return this;', message]),
  [
    'a write of a counter',
    'for (let i = 0; i < 3; i++) i = 2; return this;',
    'Assignment only supported for let locals',
  ],
  [
    'a field in a callback',
    'const xs = [1]; if (xs.every((x) => a.x < x)) this.x = 1; return this;',
    'in a quantifier or a callback',
  ],
  ['the value of a void method', 'const v = this.clear(); return this;', 'A void method has no value'],
  ['a literal type', "/** @type {'a'} */\nconst s = 'b'; return this;", 'Expected plain types of locals'],
  [
    'a call in the fallback of a read',
    '/** @type {Map<number, number>} */\nconst m = new Map(); const v = m.get(1) ?? this.copyFrom(a).x; return this;',
    'Method calls in the operand of ??',
  ],
  ['a conditional reference that can be null', 'const o = a.x > 0 ? a : null; return this;', 'Objects support only'],
])('%s stays unsupported', async (_, body, message) => {
  await expect(check(point('@ensures result === this', body), 'Point.change')).rejects.toThrow(message);
});

describe('a loop that is not unrolled', () => {
  const run = (loop: string, claim: string) =>
    check(point('@ensures ' + claim, loop + ' return this;'), 'Point.change');
  test.each([
    'for (let i = 0, j = 0; i < 3; i++) this.x = 1;',
    'for (let i = 0; i < 3; i += 1) this.x = 1;',
    'for (let i = 0; i < 3; i++) if (this.x > i) break;',
    'for (let i = 0; i < 3; i++) if (this.x > i) continue;',
    'for (let i = 0; i < 65; i++) this.x = 1;',
  ])('keeps only what its invariant says: %s', async (loop) => {
    expect(await run(loop, 'result === this')).toBeUndefined();
    expect((await run(loop, 'Object.is(this.x, old(this.x) + 1)'))?.message).toBe('Postcondition failed');
  });
  test.each([
    ['for (let i = 0; i < 3; ) this.x = 1;', 'Loop measure did not strictly decrease'],
    ['for (let i = 0; i < 3; i--) this.x = 1;', 'Loop invariant not preserved'],
    ['let k = 0; for (let i = 0; i < 3; k++) this.x = 1;', 'Unsafe integer arithmetic'],
  ])('must end: %s', async (loop, message) => {
    expect((await run(loop, 'result === this'))?.message).toContain(message);
  });
});

describe('a new object', () => {
  const kept = `/** @returns {Point} */
  clone() {
    return new this.constructor(this.x, this.y);
  }`;
  const cell = `/** @param {number} n */
  constructor(n) {
    /** @type {number} */
    this.n = n;
  }`;
  const positiveCell = cell.replace('{number} n', '{number} n\n * @requires n > 0');
  /** A class whose method `make` is checked, next to a class `Cell` with the given members and tags. */
  const source = (
    contract: string,
    body: string,
    members = cell,
    tags = '',
    rest = '',
  ) => `import { invariant } from '@verifyscript/core';
${rest}
class Point {
  /**
   * @param {number} x
   * @param {number} y
   */
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
  /** @returns {Point} */
  move() {
    this.x = 5;
    return this;
  }
  ${kept}
}
/** ${tags} */
class Cell {
  ${members}
}
class Model {
  constructor() {
    /** @type {number} */
    this.size = 0;
    /** @type {Point} */
    this.at = new Point();
    /** @type {Cell|null} */
    this.cell = null;
  }
  /**
   * @param {boolean} test
   * @param {Point} p
   * @param {Model} m
   * ${contract.split('\n').join('\n   * ')}
   */
  make(test, p, m) {
    ${body}
  }
}`;
  const N = '@returns {number}\n@ensures ';
  const B = '@returns {boolean}\n@ensures ';
  const V = '@returns {void}\n@ensures ';
  const positive = '@invariant this.n >= 0';

  test.each<[string, string, string, string?, string?]>([
    ['has the arguments', N + 'result === 3', 'const q = new Point(1, 2); return q.x + q.y;'],
    ['has the defaults', N + 'result === 0', 'const q = new Point; return q.y;'],
    ['is not a parameter', B + 'result === false', 'return new Point() === p;'],
    ['is not an object that is read later', B + 'result === false', 'const q = new Point(); return q === this.at;'],
    ['is not another new one', B + 'result === false', 'return new Point() === new Point();'],
    ['is not null', B + 'result === false', 'return new Point() === null;'],
    ['leaves the others alone', V + 'Object.is(p.x, old(p.x))', 'const q = new Point(1); q.x = 2;'],
    ['can be stored', N + 'result === 9', 'const q = new Point(); this.at = q; this.at.x = 9; return q.x;'],
    ['can come from a class of an object', V + 'Object.is(this.at.y, p.y)', 'this.at = p.clone();'],
    [
      'can be made in a branch',
      N + 'result === (test ? 1 : 2)',
      'let q = p; if (test) q = new Point(1); else q = new Point(2); return q.x;',
    ],
    [
      'can be stored in a branch',
      N + 'result === (test ? 9 : 1)',
      'const q = new Point(1); if (test) this.at = q; this.at.x = 9; return q.x;',
    ],
    ['gets its arguments first', N + 'Object.is(result, old(p.x))', 'return new Point(p.x, p.move().x).x;'],
    [
      'keeps its fields in a loop',
      N + 'result === 1',
      'const q = new Point(1); for (let i = 0; i < 3; i++) { invariant(i >= 0); this.size = i; } return q.x;',
    ],
    [
      'is changed by its constructor',
      N + 'result === 2',
      'return new Cell(true).n;',
      '/** @param {boolean} b */\nconstructor(b) { this.n = 1; if (b) { this.grow(); return; } this.n = 7; }\n/** @returns {void} */\ngrow() { this.n = 2; }',
    ],
    [
      'has its declared fields first',
      N + 'result === 5',
      'return new Cell(1).n;',
      "a = 3;\nb = this.a + 1;\n'c' () {}\nstatic d = 1;\nn;\n" + cell.replace('= n;', '= n + this.b;'),
    ],
    [
      'has declared objects',
      B + 'result === false',
      'return new Cell().p === new Cell().p;',
      '/** @type {Point} */\np = new Point();\nconstructor() {}',
    ],
    ['gets an argument that its constructor allows', N + 'result === 1', 'return new Cell(1).n;', positiveCell],
    ['satisfies its invariant', N + 'result === 1', 'return new Cell(1).n;', undefined, positive],
    [
      'need not satisfy it in the constructor',
      N + 'result === 1',
      'return new Cell().n;',
      'constructor() {\nthis.n = -1;\nthis.set(); }\n/** @returns {void} */\nset() { this.n = 1; }',
      positive,
    ],
  ])('%s', async (_, contract, body, members, tags) => {
    expect(await check(source(contract, body, members, tags), 'Model.make')).toBeUndefined();
  });

  const unset = 'can have no value here';
  test.each<[string, string, string, string, string?, string?]>([
    ['can be the argument', 'Postcondition', B + 'result === true', 'return new Point() === p;'],
    [
      'can become an alias',
      'Postcondition',
      N + 'result === 1',
      'const q = new Point(1); m.at = q; this.at.x = 9; return q.x;',
    ],
    [
      'can be made in one branch only',
      'Postcondition',
      N + 'result === 1',
      'let q = p; if (test) q = new Point(1); return q.x;',
    ],
    [
      'was not there at entry',
      'The field x can have no value at entry',
      '@returns {Point}\n@ensures old(result.x) === 1',
      'return new Point(1);',
    ],
    [
      'may not have been there at entry',
      'The field x can have no value at entry',
      '@returns {Point}\n@ensures Object.is(result.x, old(result.x))',
      'if (test) return p; return new Point();',
    ],
    [
      'cannot be made in a loop',
      'A new object in a loop is unsupported',
      N + 'true',
      'let q = p; for (let i = 0; i < 3; i++) { invariant(i >= 0); q = new Point(1); } return q.x;',
    ],
    [
      'loses its fields in a loop',
      'Postcondition',
      N + 'result === 1',
      'const q = new Point(1); for (let i = 0; i < 3; i++) { invariant(i >= 0); q.x = i; } return q.x;',
    ],
    [
      'lacks a field that is read too early',
      unset,
      N + 'true',
      'return new Cell().n;',
      'constructor() { this.n = this.k; this.k = 1; }',
    ],
    [
      'lacks a field that is set in one branch',
      unset,
      N + 'true',
      'return new Cell(test).n;',
      '/** @param {boolean} b */\nconstructor(b) { if (b) this.n = 1; }',
    ],
    [
      'lacks a field without a value',
      unset,
      N + 'true',
      'return new Cell().n;',
      '/** @type {number} */\nn;\nconstructor() {}',
    ],
    [
      'can escape before it has its fields',
      unset,
      N + 'true',
      'return new Cell(this).n;',
      '/** @param {Model} o */\nconstructor(o) { o.cell = this; this.n = o.cell.n; }',
    ],
    [
      'can change an argument',
      'Postcondition',
      V + 'Object.is(p.x, old(p.x))',
      'const q = new Cell(p);',
      '/** @param {Point} o */\nconstructor(o) { this.n = 1; o.x = 2; }',
    ],
    [
      'can break its invariant',
      'The constructor of Cell does not establish the class invariant',
      V + 'true',
      'const q = new Cell(-1);',
      undefined,
      positive,
    ],
    [
      'can break its invariant later',
      'Precondition failed calling Cell invariant at exit',
      V + 'true',
      'if (test) { this.cell = new Cell(1); this.cell.n = -1; }',
      undefined,
      positive,
    ],
    [
      'can lack a field of its invariant',
      unset,
      V + 'true',
      'const q = new Cell(); this.cell = q; q.set();',
      'constructor() { this.k = 1; }\n/** @returns {void} */\nset() { this.n = 1; }',
      positive,
    ],
    [
      'cannot be made by its own constructor',
      'Recursion through Cell.constructor is unsupported',
      N + 'true',
      'return new Cell().n;',
      'constructor() { this.n = 1; this.k = new Cell().n; }',
    ],
    [
      'an argument that its constructor forbids',
      'Precondition failed calling Cell.constructor',
      N + 'true',
      'return new Cell(this.size).n;',
      positiveCell,
    ],
    [
      'a field that only the other branch sets',
      'The field n can have no value',
      N + 'true',
      'const q = new Cell(); if (test) this.size = 1; else q.n = 1; return q.n;',
      'constructor() {}\n/** @returns {void} */\nset() { this.n = 1; }',
    ],
    [
      'a precondition that reads the new object',
      'The field n can have no value',
      N + 'true',
      'return new Cell(1).n;',
      positiveCell.replace('n > 0', 'this.n > 0'),
    ],
  ])('%s', async (_, message, contract, body, members, tags) => {
    const diagnostic = await check(source(contract, body, members, tags), 'Model.make');
    expect(diagnostic?.message).toContain(message);
  });

  const made = 'const q = new Cell(1);';
  const dynamic = 'const q = p.clone();';
  const inherited = 'Cannot tell which class Point.constructor is';
  test.each<[string, string, string, string?, string?]>([
    [
      'another value of the constructor',
      'returns a value, so its instances are unknown',
      made,
      'constructor() { this.n = 1; return new Point(); }',
    ],
    ['no constructor', 'Expected a class with one constructor and no base class', made, 'n = 1;'],
    [
      'a derived class with its own field but no explicit constructor',
      'Expected a constructor in Far, which has a base class',
      'const q = new Far();',
      undefined,
      'class Far extends Point { z = 1; }',
    ],
    ['a class that is assigned', 'assigned or declared again', made, undefined, 'export function set(c) { Cell = c; }'],
    ['a class that is not known', 'Unsupported expression: NewExpression', 'const q = new UnknownClass();'],
    ['a derived class', inherited, dynamic, undefined, 'class Far extends Point {}'],
    ['a constructor that is replaced', inherited, dynamic, undefined, 'Point.prototype.constructor = Model;'],
    ['a field that is declared again', 'Expected a field with a name of its own', made, 'n = 1;\nn;\n' + cell],
    ['a field with a computed name', 'Expected a field with a name of its own', made, "['n'] = 1;\n" + cell],
    [
      'an array field with a spread',
      'Expected [] as the new value of an array field',
      made,
      '/** @type {Array<number>} */\nxs = [...[1]];\n' + cell,
    ],
    ['too many arguments', 'Unexpected argument of Cell', 'const q = new Cell(1, 2);'],
    ['too few arguments', 'Expected every argument of Cell', 'const q = new Cell();'],
  ])('%s stays unsupported', async (_, message, body, members, rest) => {
    await expect(check(source(V + 'true', body, members, '', rest), 'Model.make')).rejects.toThrow(message);
  });

  test('a method can construct a Date from the clock', async () => {
    expect(await check(source(V + 'true', 'const q = new Date();'), 'Model.make')).toBeUndefined();
  });

  test('new this.constructor needs a constructor that nothing replaces', async () => {
    const own = source(V + 'true', dynamic).replace(kept, '"constructor" = Model;\n' + kept);
    await expect(check(own, 'Model.make')).rejects.toThrow(inherited);
  });

  test('a new object of a class in a field can be cloned', async () => {
    const code = source(N + 'Object.is(result, this.at.x)', 'const q = this.at.clone(); return q.x;');
    expect(await check(code, 'Model.make')).toBeUndefined();
  });
});

test.each([
  ['needs only the fields that its constructor reads', 'this.n = q.x;', [{ root: 'p', read: ['x'], write: [] }]],
  // The object in the field was there before.
  ['can have a constructor with unknown needs', 'this.q = q; this.q.x = 1;', undefined],
])('a new object %s', (_, body, fields) => {
  const code = `class Point {
  constructor() {
    this.x = 1;
  }
}
class Cell {
  /** @param {Point} q */
  constructor(q) {
    /** @type {Point|null} */
    this.q = null;
    ${body}
  }
}
class Model {
  /**
   * @param {Point} p
   * @returns {void}
   * @ensures true
   */
  make(p) {
    const cell = new Cell(p);
  }
}`;
  const usage: MethodFields = new Map();
  const file = ts.createSourceFile('model.js', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  lowerMethod(file, 'Model.make', sources, undefined, usage);
  expect(usage.get('Model$make')).toEqual(fields);
});

describe('a private object of the module', () => {
  const source = (contract: string, body: string, rest = '') => `import { invariant } from '@verifyscript/core';
class Point {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
  /**
   * @param {number} x
   * @returns {Point}
   */
  set(x) {
    this.x = x;
    return this;
  }
}
class Pair {
  constructor(n) {
    /** @type {boolean} */
    this.n = n;
  }
}
class Share {
  constructor(n) {
    /** @type {NormalizedFloat} */
    this.n = n;
  }
}
/** @scratch */
const temp = new Point();
/** @scratch */
const other = new Point();
/** @fixed x y */
const axis = new Point(1, 1_000);
/** @fixed n */
const flag = new Pair(1);
/** @fixed n */
const part = new Share(1);
const plain = new Point();
${rest}
class Model {
  constructor() {
    /** @type {Point} */
    this.at = new Point();
    /** @type {number} */
    this.size = 0;
  }
  /**
   * @param {Point} p
   * @returns {void}
   */
  keep(p) {
    this.at = p;
  }
  /**
   * @param {Point} p
   * @returns {number}
   */
  twice(p) {
    temp.set(2);
    return temp.x * p.x;
  }
  /**
   * @param {boolean} test
   * @param {Point} p
   * ${contract.split('\n').join('\n   * ')}
   */
  use(test, p) {
    ${body}
  }
}`;
  const N = '@returns {number}\n@ensures ';
  const B = '@returns {boolean}\n@ensures ';
  const V = '@returns {void}\n@ensures ';
  const P = '@returns {Point}\n@ensures ';
  const loop = 'for (let i = 0; i < 3; i++) { invariant(i >= 0 && i <= 3 && temp.x === 1); this.size = i; }';

  // The shape of Ray.distanceSqToPoint in Three.js.
  const again = (second: string) => `const x = temp.set(p.x).x; if (x < 0) return 0; ${second} return temp.x;`;

  test.each([
    ['keeps what the method writes', N + 'result === 3', 'temp.set(3); return temp.x;'],
    ['is none of the other objects', B + '!result', 'return temp === this.at || p === temp || temp === other;'],
    ['leaves the others alone', V + 'Object.is(p.x, old(p.x))', 'temp.set(1); other.x = 2;'],
    [
      'can be written in each branch',
      N + 'result === (test ? 1 : 2)',
      'if (test) temp.x = 1; else temp.x = 2; return temp.x;',
    ],
    ['is the same one in a called method', N + 'result === 4', 'temp.set(9); return this.twice(temp);'],
    ['can be read in a loop', N + 'result === 1', `temp.x = 1; ${loop} return temp.x;`],
    ['can hold constants', N + 'result === 1001', 'return axis.x + axis.y;'],
    [
      'can be written again after an early return',
      N + 'p.x < 0 ? result === 0 : Object.is(result, this.at.x)',
      again('temp.set(this.at.x);'),
    ],
    [
      'can be written first after an early return',
      N + 'result === 1 || test',
      'if (test) return 0; temp.x = 1; return temp.x;',
    ],
    ['need not be the result', P + 'result === p', 'let q = temp.set(1); q = p; return q;'],
  ])('%s', async (_, contract, body) => {
    expect(await check(source(contract, body), 'Model.use')).toBeUndefined();
  });

  test.each([
    ['starts without fields', 'The field x can have no value here', N + 'true', 'return temp.x;'],
    [
      'can be written in one branch only',
      'The field x can have no value here',
      N + 'true',
      'if (test) temp.x = 1; return temp.x;',
    ],
    [
      'can be written in the other branch only',
      'The field x can have no value here',
      N + 'true',
      'if (!test) temp.x = 1; else other.x = 1; return temp.x;',
    ],
    [
      'does not get a field of another one',
      'The field x can have no value here',
      N + 'true',
      'other.x = 1; return temp.x;',
    ],
    [
      'is changed by a called method',
      'Postcondition failed',
      N + 'result === 9',
      'temp.x = 9; this.twice(p); return temp.x;',
    ],
    [
      'keeps the first write if there is no second one',
      'Postcondition failed',
      N + 'p.x < 0 ? result === 0 : Object.is(result, this.at.x)',
      again(''),
    ],
    [
      'is not written on a path after an early return',
      'The field x can have no value here',
      N + 'true',
      'if (this.size < 0) return 0; if (test) temp.x = 1; return temp.x;',
    ],
    [
      'gets nothing from the path that returns',
      'The field x can have no value here',
      N + 'true',
      'if (test) { temp.x = 1; return temp.x; } return temp.x;',
    ],
    [
      'cannot be the result',
      'Cannot return a scratch object',
      P + 'true',
      'let q = p; if (test) q = temp.set(1); return q;',
    ],
    ['cannot be stored', 'Cannot store a scratch object in a field', V + 'true', 'this.keep(temp);'],
    [
      'cannot be stored in one branch',
      'Cannot store a scratch object in a field',
      V + 'true',
      'let q = p; if (test) q = temp.set(1); this.at = q;',
    ],
    ['cannot change its constants', 'Cannot mutate a @fixed object', V + 'true', 'this.scale(axis);'],
    ['has only its constants', 'Postcondition failed', N + 'result === 1', 'return axis.y;'],
  ])('%s', async (_, message, contract, body) => {
    const code = source(contract, body).replace(
      'class Model {',
      'class Model {\n/** @param {Point} q\n * @returns {void} */\nscale(q) { q.x = 5; }',
    );
    expect((await check(code, 'Model.use'))?.message).toContain(message);
  });

  test.each<[string, string, string, string, string?]>([
    ['a constant without a tag', 'Expected a readonly array', N + 'true', 'return plain.x;'],
    ['a use in the contract', 'A scratch object is unsupported in a contract', V + 'temp.x === 1', 'temp.x = 1;'],
    ['a constant that is no number', 'Expected numbers in a @fixed object', B + 'true', 'return flag.n;'],
    ['a constant with a range', 'Expected numbers in a @fixed object', N + 'true', 'return part.n;'],
    ['another object for it', 'Expected a let local', V + 'true', 'temp = p;'],
    [
      'an object that the file returns',
      'cannot escape',
      N + 'true',
      'return temp.set(1).x;',
      'function leak() { return temp; }',
    ],
  ])('%s stays unsupported', async (_, message, contract, body, rest) => {
    await expect(check(source(contract, body, rest), 'Model.use')).rejects.toThrow(message);
  });
});

test('a callee that calls itself is rejected', async () => {
  const code = point('@ensures true', 'return a.again(b);').replace(
    '/** @return {void} */',
    `/**
   * @param {Point} p
   * @return {Point}
   */
  again(p) {
    this.x = p.x;
    return this.again(p);
  }
  /** @return {void} */`,
  );
  const diagnostic = await check(code, 'Point.change');
  expect(diagnostic?.message).toContain('Recursion through Point.again is unsupported');
});

describe('a call in only one operand or branch', () => {
  const contract = '@requires a !== this\n@ensures ';
  const kept = contract + 'Object.is(this.x, old(this.x))';
  const copied = contract + 'Object.is(this.x, a.x)';
  const source = (rule: string, body: string) =>
    point(rule, body, 'boolean').replace(
      '  /** @return {void} */',
      `  /**
   * @param {Point} p
   * @return {boolean}
   */
  take(p) {
    this.x = p.x;
    return true;
  }
  /** @return {void} */`,
    );
  test.each([
    ['&& is taken', '@requires a.y > 0\n' + copied, 'return a.y > 0 && this.take(a);'],
    ['&& is not taken', '@requires a.y < 0\n' + kept, 'return a.y > 0 && this.take(a);'],
    ['|| is taken', '@requires a.y < 0\n' + copied, 'return a.y > 0 || this.take(a);'],
    ['|| is not taken', '@requires a.y > 0\n' + kept, 'return a.y > 0 || this.take(a);'],
    ['the left operand of || always runs', copied, 'return this.take(a) || a.y > 0;'],
    ['a number stands in for 0', '@requires a.x === 0\n' + kept, 'const v = a.x || this.x; return v === this.x;'],
    [
      'a number does not stand in for 1',
      '@requires a.x === 1\n' + kept,
      'const v = a.x || this.copyFrom(a).x; return v === 1;',
    ],
    [
      'both branches return the same object',
      copied,
      'const o = a.y > 0 ? this.copyFrom(a) : this.copyFrom(a); o.y = 2; return this.y === 2;',
    ],
    [
      'a branch keeps the fields of its own object',
      '@requires b !== this\n@requires b !== a\n' + contract + 'a.y > 0 ? Object.is(b.x, old(b.x)) : b.x === 3',
      'const o = a.y > 0 ? this : b; o.x = 3; return true;',
    ],
  ])('verifies: %s', async (_, rule, body) => {
    expect(await check(source(rule, body), 'Point.change')).toBeUndefined();
  });
  test.each([
    ['&& need not run', copied, 'return a.y > 0 && this.take(a);'],
    ['&& can run', kept, 'return a.y > 0 && this.take(a);'],
    ['|| need not run', copied, 'return a.y > 0 || this.take(a);'],
    ['|| can run', kept, 'return a.y > 0 || this.take(a);'],
    ['the left operand of || always runs', kept, 'return this.take(a) || a.y > 0;'],
    ['a number stands in for NaN', kept, 'const v = a.x || this.copyFrom(a).x; return v === 1;'],
    ['one branch writes', kept, 'const o = a.y > 0 ? this.copyFrom(a) : this; return true;'],
    ['a write goes to either object', kept, 'const o = a.y > 0 ? this : a; o.x = 3; return true;'],
  ])('rejects: %s', async (_, rule, body) => {
    expect(await check(source(rule, body), 'Point.change')).toMatchObject({ message: 'Postcondition failed' });
  });
  test('a precondition holds where the call runs', async () => {
    const body = 'return a !== this && this.copyFrom(a) === this;';
    expect(await check(source('@ensures result === (a !== this)', body), 'Point.change')).toBeUndefined();
    expect(await check(source('@ensures true', body.replace('a !== this', 'a !== b')), 'Point.change')).toMatchObject({
      message: 'Precondition failed calling Point.copyFrom',
    });
  });
});

describe('a function that a method calls', () => {
  const helpers = `
/** @param {number} v @param {number} lo @param {number} hi @returns {number} */
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
/** @param {number} v @returns {number} @requires v >= 0 @ensures result === 12 */
function root(v) { return Math.sqrt(v); }
/** @param {number} v @returns {boolean} */
function inside(v) { return 0 <= v && v <= 1; }
/** @param {uint8} v @returns {uint8} */
function next(v) { return v + 1; }
/** @param {Point} p @returns {number} */
function width(p) { return p.x; }
/** @param {number} v @returns {number} */
function again(v) { return again(v); }
/** @param {number} v @returns {number} */
function two(v) { if (v > 0) return v; return 0; }
/** @param {number} v @returns {number} */
function steps(v) { let sum = 0; v = v + 1; for (let i = 0; i < 3; i++) sum += 1; return sum + v; }
/** @param {number} v @returns {number} */
function calls(v) { const w = two(v); return w + two(1); }
/** @param {Point} p @returns {number} */
function cleared(p) { p.clear(); return p.x; }
let total = 0;
/** @param {number} v @returns {number} */
function count(v) { total = total + v; return total; }
/** @param {number} v @returns {number} */
function nested(v) { function inner() { return v; } return inner(); }
/** @param {number} v */
function untyped(v) { return v; }
/** @param {number} v @param {number} [by=2] @returns {number} */
function times(v, by = 2) { return v * by; }
/** @param {number} v @returns {number} */
function receiver(v) { return this.x; }
`;
  const source = (contract: string, body: string) =>
    point(contract.replaceAll('; ', '\n'), body, 'boolean') + helpers.replaceAll(' @', '\n * @');
  test('a numeric helper retains its range beside a core API import', async () => {
    const run = (value: number) =>
      check(
        "import { verify } from '@verifyscript/core';\n" +
          source('@ensures result', `return next(${value}) === ${value + 1};`),
        'Point.change',
      );
    expect(await run(254)).toBeUndefined();
    expect((await run(255))?.message).toContain('uint8');
  });
  test.each([
    ['its body', '@requires a.x > 3; @ensures this.x === 3', 'this.x = clamp(a.x, 2, 3); return true;'],
    [
      'arguments before a write',
      '@requires a.x < 9; @ensures result',
      'const v = clamp(a.x, 1, 2); this.x = 5; a.x = 5; return v < 3;',
    ],
    ['its precondition', '@requires a.x > 1; @ensures result', 'return root(a.x) >= 1;'],
    ['a branch', '@ensures result === a.x >= 4', 'return a.x >= 4 && root(a.x) > 1;'],
    ['two calls', '@ensures result', 'return inside(1) && !inside(2);'],
    ['a numeric type', '@ensures result', 'return next(254) === 255;'],
    ['an object', '@ensures result', 'this.x = 1; a.x = 2; return width(a) === 2;'],
    ['no result type', '@ensures result', 'return untyped(1) > 0;'],
    ['a default', '@ensures result', 'return times(3) === 6 && times(3, 1) === 3;'],
    ['two returns', '@ensures result', 'return two(3) === 3 && two(-3) === 0;'],
    [
      'a local, a changed parameter and a loop',
      '@requires a.x === 1; @ensures result && a.x === 1',
      'return steps(a.x) === 5;',
    ],
    ['a function that calls others', '@ensures result', 'return calls(3) === 4;'],
    ['a method call in a function', '@requires a !== this; @ensures result && a.x === 0', 'return cleared(a) === 0;'],
  ])('verifies: %s', async (_, rule, body) => {
    expect(await check(source(rule, body), 'Point.change')).toBeUndefined();
  });
  test.each([
    [
      'its body',
      '@requires a.x > 3; @ensures this.x === 2',
      'this.x = clamp(a.x, 2, 3); return true;',
      'Postcondition',
    ],
    ['its own postcondition says nothing', '@ensures result', 'return root(4) === 12;', 'Postcondition'],
    ['its precondition', '@requires a.x > -1; @ensures true', 'return root(a.x) >= 0;', 'Precondition'],
    ['NaN', '@ensures result', 'return inside(clamp(a.x, 0, 1));', 'Postcondition'],
    ['two returns', '@ensures result', 'return two(a.x) === a.x;', 'Postcondition'],
    ['a loop', '@requires a.x === 1; @ensures result', 'return steps(a.x) === 4;', 'Postcondition'],
    [
      'a method call in a function',
      '@requires a !== this; @ensures Object.is(a.x, old(a.x))',
      'return cleared(a) === 0;',
      'Postcondition',
    ],
    ['recursion', '@ensures true', 'return again(1) > 0;', 'Recursion through again is unsupported'],
    ['a branch', '@ensures true', 'return a.x < 0 && root(a.x) > 1;', 'Precondition'],
    ['a numeric type', '@ensures true', 'return next(255) === 256;', ''],
    ['an object', '@ensures result', 'this.x = 1; a.x = 2; return width(this) === 1;', 'Postcondition'],
  ])('rejects: %s', async (_, rule, body, message) => {
    const found = await check(source(rule, body), 'Point.change');
    expect(found?.message).toContain(message);
    if (message === 'Precondition') expect(found!.message).toBe('Precondition failed calling root');
  });
  test.each([
    ['a local with its name', 'const root = 1; return root(1) > 0;', 'Only direct calls'],
    ['a later local with its name', 'const v = clamp(1, 2, 3); const clamp = 1; return v > 0;', 'Only direct calls'],
    ['a missing argument', 'return clamp(1, 2) > 0;', 'Expected every argument of clamp'],
    ['a receiver', 'return receiver(1) > 0;', 'this is unsupported outside a class'],
    ['a module variable', 'return count(1) > 0;', 'can run as a script'],
    ['a nested function', 'return nested(1) > 0;', 'Expected a top-level function: inner'],
  ])('stays unsupported: %s', async (_, body, message) => {
    await expect(check(source('@ensures true', body), 'Point.change')).rejects.toThrow(message);
  });
});

const cart = (contract: string, body: string, members = '', after = '') => `class Cart {
  constructor() {
    this._price = 1;
    this.count = 1;
    /** @type {Cart} */
    this.other = this;
    /** @type {Cart|null} */
    this.link = null;
  }
  get price() { return this._price; }
  set price(v) { this._price = v; this.count = 0; }
  /** @ensures Object.is(result, this._price * this.count) */
  get total() { return this._price * this.count; }
  get safe() { return this.count > 0 && this._price > 0; }
  /** @returns {Cart} */
  self() { return this; }
  ${members}
  /**
   * @param {Cart} o
   * @returns {boolean}
   * ${contract.replaceAll('; ', '\n   * ')}
   */
  run(o) { ${body} }
}
${after}`;

describe('a getter in a method', () => {
  test.each([
    ['its value', '@ensures result', 'this._price = 2; this.count = 3; return this.total === 6;'],
    [
      'a contract',
      '@ensures Object.is(this.total, old(o.total))',
      'this._price = o._price; this.count = o.count; return true;',
      '@requires o !== this; ',
    ],
    [
      'a read before a write',
      '@requires this.count === 2; @ensures result',
      'const t = this.count; this.count = 5; return t === 2;',
    ],
    ['an alias', '@ensures implies(o === this, this.price === 3)', 'o._price = 3; return true;'],
    ['a path', '@ensures result', 'this.other._price = 4; return this.other.price === 4;'],
    ['a branch', '@requires this.count > 0; @requires this._price > 0; @ensures result', 'return this.safe;'],
    [
      'no write through a null link',
      '@ensures true',
      'const l = this.link; if (l === null) return true; return l.price > 0;',
    ],
  ])('verifies: %s', async (_, rule, body, first = '') => {
    expect(await check(cart(first + rule, body), 'Cart.run')).toBeUndefined();
  });
  test.each([
    ['its value', '@ensures result', 'this._price = 2; this.count = 3; return this.total === 5;', 'Postcondition'],
    [
      'a stale value',
      '@ensures result',
      'const t = this.total; this.count = 5; return t === this.total;',
      'Postcondition',
    ],
    [
      'the entry value',
      '@ensures Object.is(this.total, old(this.total))',
      'this.count = 5; return true;',
      'Postcondition',
    ],
    [
      'an alias',
      '@requires this._price === 1; @ensures this.price === 1',
      'o._price = 3; return true;',
      'Postcondition',
    ],
    ['null', '@ensures true', 'const l = this.link; return l.price > 0;', 'null'],
  ])('rejects: %s', async (_, rule, body, message) => {
    expect((await check(cart(rule, body), 'Cart.run'))?.message).toContain(message);
  });
  test('a write to a property calls the setter and sees its other stores', async () => {
    const body = 'this.price = 2; return true;';
    const rule = '@ensures this._price === 2; @ensures this.count === 0';
    expect(await check(cart(rule, body), 'Cart.run')).toBeUndefined();
    expect((await check(cart(rule.replace('count === 0', 'count === 1'), body), 'Cart.run'))?.message).toContain(
      'Postcondition',
    );
    await expect(check(cart(rule, body.replace('= 2', '= true')), 'Cart.run')).rejects.toThrow();
  });
  const uses = 'return this.bad > 0;';
  test.each([
    ['a compound write', 'this.price += 2; return true;', '', '', 'Accessor Cart.price cannot be written'],
    [
      'a constant, which needs no object',
      uses,
      'get bad() { return 1; }',
      '',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    [
      'a read on one path',
      uses,
      'get bad() { return 1 > 2 && this.count; }',
      '',
      'Getter Cart.bad does not read a field on every path',
    ],
    [
      'a call',
      uses,
      'get bad() { return Math.abs(this.count); }',
      '',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    [
      'a module name',
      uses,
      'get bad() { return this.count + k; }',
      'const k = 1;',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    [
      'a precondition',
      uses,
      '/** @requires this.count > 0 */ get bad() { return this.count; }',
      '',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    [
      'two statements',
      uses,
      'get bad() { this.count = 1; return this.count; }',
      '',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    ['an update', uses, 'get bad() { return this.count++; }', '', 'Unsupported'],
    [
      'itself',
      uses,
      'get bad() { return this.bad; }',
      '',
      'Getter Cart.bad is not a single return of an expression over fields',
    ],
    [
      'a call before it',
      'return this.self().total > 0;',
      '',
      '',
      'Getter Cart.total is not a single return of an expression over fields',
    ],
    [
      'an override',
      uses,
      'get bad() { return this.count; }',
      'class D extends Cart { get bad() { return 0; } }',
      'overridden in D',
    ],
    [
      'a replacement',
      uses,
      'get bad() { return this.count; }',
      "Object.defineProperty(Cart.prototype, 'bad', { get: () => 1 });",
      'bad',
    ],
  ])('stays unsupported: %s', async (_, body, members, after, message) => {
    await expect(check(cart('@ensures true', body, members, after), 'Cart.run')).rejects.toThrow(message);
  });
  test('a getter of a base class', async () => {
    const derived = (
      ensures: string,
      own = '',
    ) => `class A { constructor() { this.n = 1; } get twice() { return this.n * 2; } }
class B extends A {
  ${own}
  /** @returns {number}
   * @ensures ${ensures} */
  run() { this.n = 4; return this.twice; }
}`;
    expect(await check(derived('result === 8'), 'B.run')).toBeUndefined();
    expect(await check(derived('result === 4', 'get twice() { return this.n; }'), 'B.run')).toBeUndefined();
    expect((await check(derived('result === 8', 'get twice() { return this.n; }'), 'B.run'))?.message).toBe(
      'Postcondition failed',
    );
  });
});

describe('a chained assignment', () => {
  const source = (contract: string, body: string) =>
    cart(contract, body).replace(
      '  get price',
      '  /** @type {uint8} */ byte = 0;\n  /** @type {Cart} */ cart = this;\n  get price',
    );
  test.each([
    ['one value', '@ensures this.count === 3; @ensures o.count === 3', 'this.count = o.count = 1 + 2; return true;'],
    [
      'a value that reads a target',
      '@ensures Object.is(this.count, old(o.count) + 1)',
      'this.count = o.count = o.count + 1; return true;',
    ],
    [
      'the left object is found first',
      '@requires o !== this; @requires o.cart !== this; @requires o.cart !== o; @requires o.cart === this.cart; @ensures old(this.cart).count === 7',
      'this.cart.count = o.count = 7; this.cart = o; return true;',
    ],
    [
      'both objects are found before a write',
      '@requires o === this; @ensures old(this.cart).count === 7',
      'o.cart.count = this.count = 7; return true;',
    ],
    [
      'the last write is on the left',
      '@requires o === this; @ensures this.count === 2',
      'this.count = o.count = 2; return true;',
    ],
    [
      'a numeric type on the right',
      '@ensures this.byte === 5 && this.count === 5',
      'this.count = this.byte = 5; return true;',
    ],
    [
      'a positive sign',
      '@ensures this.count === Infinity; @ensures Object.is(this._price, old(this._price))',
      'this.count = o.count = + Infinity; this._price = +this._price; return true;',
    ],
  ])('verifies: %s', async (_, rule, body) => {
    expect(await check(source(rule, body), 'Cart.run')).toBeUndefined();
  });
  test.each([
    [
      'one value',
      '@ensures this.count === 3; @ensures o.count === 2',
      'this.count = o.count = 3; return true;',
      'Postcondition failed',
    ],
    [
      'a value that reads a target',
      '@ensures Object.is(this.count, old(o.count) + 2)',
      'this.count = o.count = o.count + 1; return true;',
      'Postcondition failed',
    ],
    ['a numeric type on the right', '@ensures true', 'this.count = this.byte = 256; return true;', 'uint8'],
    ['a numeric type on the left', '@ensures true', 'this.byte = this.count = 256; return true;', 'uint8'],
  ])('rejects: %s', async (_, rule, body, message) => {
    expect(JSON.stringify(await check(source(rule, body), 'Cart.run'))).toContain(message);
  });
  test.each([
    ['a local on the left', 'let c = o; c = this.cart = o; return true;', 'Expected only fields'],
    ['a local on the right', 'let n = 1; this.count = n = 2; return true;', 'Expected a field'],
    ['a compound update on the right', 'this.count = o.count += 2; return true;', 'Unsupported'],
    ['a compound update on the left', 'this.count += o.count = 2; return true;', 'Unsupported'],
    ['a minus before a boolean', 'this.count = -true; return true;', 'Unsupported unary operation'],
  ])('stays unsupported: %s', async (_, body, message) => {
    await expect(check(source('@ensures true', body), 'Cart.run')).rejects.toThrow(message);
  });
});

describe('a field that is counted up or down', () => {
  const source = (contract: string, body: string) =>
    cart(contract, body).replace(
      '  get price',
      "  /** @type {string} */ label = '';\n  /** @type {uint8} */ byte = 0;\n  get price",
    );
  test.each([
    [
      'an alias',
      '@ensures Object.is(this.count, o === this ? old(this.count) + 1 + 1 : old(this.count) + 1)',
      'this.count++; ++o.count; return true;',
      '@ensures Object.is(this.count, old(this.count) + 1)',
    ],
    [
      'down',
      '@ensures Object.is(o.count, old(o.count) - 1)',
      'o.count--; return true;',
      '@ensures Object.is(o.count, old(o.count) + 1)',
    ],
  ])('verifies: %s', async (_, rule, body, wrong) => {
    expect(await check(source(rule, body), 'Cart.run')).toBeUndefined();
    expect((await check(source(wrong, body), 'Cart.run'))?.message).toBe('Postcondition failed');
  });
  test('stays in its type', async () => {
    expect(JSON.stringify(await check(source('@ensures true', 'this.byte++; return true;'), 'Cart.run'))).toContain(
      'uint8',
    );
  });
  test.each([
    ['a string becomes a number', 'this.label++; return true;', 'Field label is given a value of another type'],
    ['the value of an update', 'return this.count++ > 0;', 'Unsupported ++ as a value'],
    ['an accessor', 'this.price--; return true;', 'Accessor Cart.price cannot be written'],
  ])('stays unsupported: %s', async (_, body, message) => {
    await expect(check(source('@ensures true', body), 'Cart.run')).rejects.toThrow(message);
  });
});

describe('a default and a stated index', () => {
  const source = (body: string, contract = '@ensures Object.is(result, a[1])', more = '') =>
    `class C {
  constructor() { this.n = 0; }
  /** @param {Array<number>} a @param {number} [i=0] @returns {number}
   * @requires i === 1
   * @requires a.length === 3 */
  at(a, i = 1) { return a[i]; }
  /** @param {number} k @param {number} [by=2] @param {boolean} [twice=false] @returns {number} */
  add(k, by = 2, twice = false) { return twice ? k + by + by : k + by; }
  /** @param {uint8} [k=300] @returns {number} */
  wrong(k = 300) { return k; }
  /** @param {number} k @param {number} [by=k] @returns {number} */
  earlier(k, by = k) { return k + by; }
  /** @param {Array<number>} a @returns {number} @requires a.length === 0 */
  empty(a = []) { return a.length; }
  ${more}
  /** @param {Array<number>} a
   * @param {number} [i=0]
   * @returns {number}
   * @requires i === 1
   * @requires a.length === 3
   * ${contract} */
  run(a = [], i = 0) { ${body} }
}`.replaceAll(/ (@(?:param|returns|requires)) /g, '\n * $1 ');
  test.each([
    ['a parameter', 'return a[i];'],
    ['a sum', 'return a[i + 1];', '@ensures Object.is(result, a[2])'],
    ['an index in the contract', 'a[i + 1] = 5; return a[2];', '@ensures result === 5 && a[i + 1] === 5'],
    ['an omitted argument', 'return this.at(a);'],
    ['undefined as an argument', 'return this.at(a, undefined);'],
    ['two defaults', 'return this.add(1);', '@ensures result === 3'],
    ['one default', 'return this.add(1, undefined, true);', '@ensures result === 5'],
    ['no default', 'return this.add(1, 1, true);', '@ensures result === 3'],
    [
      'a default from an earlier argument',
      'return this.earlier(a[1] + 1);',
      '@ensures Object.is(result, a[1] + 1 + (a[1] + 1))',
    ],
  ])('verifies: %s', async (_, body, contract?: string) => {
    expect(await check(source(body, contract), 'C.run')).toBeUndefined();
  });
  test.each([
    ['another element', 'return a[i + 1];', undefined, 'Postcondition failed'],
    ['a default from an earlier argument', 'return this.earlier(3);', '@ensures result === 3', 'Postcondition failed'],
    ['a default that the body does not use', 'return this.add(1);', '@ensures result === 2', 'Postcondition failed'],
    ['an index that breaks the precondition', 'return this.at(a, 2);', undefined, 'Precondition failed calling C.at'],
    ['a default outside its type', 'return this.wrong();', '@ensures true', 'Precondition failed calling C.wrong'],
  ])('rejects: %s', async (_, body, contract, message) => {
    expect(JSON.stringify(await check(source(body, contract), 'C.run'))).toContain(message);
  });
  test.each([
    ['an index that changes', 'i = 2; return a[i];', 'Expected a constant index'],
    ['an index that is counted up', 'i++; return a[i];', 'Expected a constant index'],
    ['an index past the end', 'return a[i + 2];', 'Expected a constant index'],
    ['another operator', 'return a[i / 1];', 'Expected a constant index'],
    ['a local', 'const j = 1; return a[j];', 'Expected a constant index'],
    ['a sum with a local', 'const j = 1; return a[i + j];', 'Expected a constant index'],
    ['a fraction', 'return a[0.5];', 'Expected a constant index'],
    ['an argument too many', 'return this.at(a, 1, 2);', 'Unexpected argument of this.at'],
    ['no argument and no default', 'return this.at();', 'Expected every argument of this.at'],
    ['a dependent default after a call', 'return this.earlier(this.add(1));', 'Unsupported default after another call'],
    ['a new array', 'return this.empty();', 'Unsupported expression'],
  ])('stays unsupported: %s', async (_, body, message) => {
    await expect(check(source(body), 'C.run')).rejects.toThrow(message);
  });
  test('a default of the checked method reads an earlier parameter', async () => {
    const more = (claim: string) =>
      `/** @param {number} k\n * @param {number} [by=k]\n * @returns {number}\n * @ensures ${claim} */\nown(k, by = k * 2) { return by; }`;
    const own = (claim: string) => check(source('return a[i];', undefined, more(claim)), 'C.own');
    expect(await own('Object.is(result, by)')).toBeUndefined();
    expect((await own('Object.is(result, k * 2)'))?.message).toBe('Postcondition failed');
  });
  test('a default that is no constant', async () => {
    const more = '/** @param {number} [k=1] @returns {number} */\ncall(k = Math.random()) { return k; }';
    await expect(check(source('return this.call();', undefined, more), 'C.run')).rejects.toThrow('parameter default');
  });
  test('a stated value that is no index', async () => {
    const half = source('return a[i];').replaceAll('i === 1', 'i === 0.5');
    await expect(check(half, 'C.run')).rejects.toThrow('Expected a constant index');
  });
});

test('a return is compared with its own branch of the postcondition', async () => {
  const difference = '(this.x - this.y)';
  const source = (first: string) => `class P {
  constructor() { this.x = 0; this.y = 0; }
  /** @returns {number}
   * @ensures Object.is(result, ${difference} === 0 ? 2 : this.x > 1 ? 3 : this.x / ${difference}) */
  run() { const d = ${difference}; if (d === 0) return ${first}; if (this.x > 1) return 3; return this.x / d; }
}`;
  expect(await check(source('2'), 'P.run')).toBeUndefined();
  expect((await check(source('1'), 'P.run'))?.message).toBe('Postcondition failed');
});

test('a switch that selects a field', async () => {
  const source = (ensures: string, requires = 'i === 0 || i === 1', stop = 'break;') => `class P {
  constructor() { this.x = 0; this.y = 0; }
  /** @param {number} i
   * @returns {number}
   * @requires ${requires}
   * @ensures ${ensures} */
  get(i) { switch (i) { case 0: return this.x; case 1: return this.y; default: throw new Error(); } }
  /** @param {number} i
   * @param {number} v
   * @returns {P}
   * @requires ${requires}
   * @ensures ${ensures} */
  set(i, v) { switch (i) { case 0: this.x = v; ${stop} case 1: this.y = v; break; default: throw new Error(); } return this; }
  /** @returns {number}
   * @ensures true */
  use() { return this.get(3); }
}`;
  expect(await check(source('Object.is(result, i === 0 ? this.x : this.y)'), 'P.get')).toBeUndefined();
  expect(await check(source('Object.is(this.x, i === 0 ? v : old(this.x))'), 'P.set')).toBeUndefined();
  for (const [ensures, name] of [
    ['Object.is(result, this.y)', 'P.get'],
    ['Object.is(this.x, v)', 'P.set'],
  ] as const)
    expect((await check(source(ensures), name))?.message).toBe('Postcondition failed');
  // The default throws.
  expect((await check(source('true', 'i === 0 || i === 2'), 'P.get'))?.message).toBe('Assertion failed');
  expect((await check(source('true', 'i === 0 || i === 2'), 'P.set'))?.message).toBe('Assertion failed');
  expect((await check(source('true'), 'P.use'))?.message).toBe('Precondition failed calling P.get');
  // Without the first break both cases write y.
  expect(await check(source('Object.is(this.y, v)', undefined, ''), 'P.set')).toBeUndefined();
  expect((await check(source('Object.is(this.y, i === 0 ? old(this.y) : v)', undefined, ''), 'P.set'))?.message).toBe(
    'Postcondition failed',
  );
});

test('without a result type a method returns a number on every path', async () => {
  const source = (body: string) => `class C {
  constructor() { this.n = 1; }
  /** @ensures result === 2 */
  run() { ${body} }
}`;
  expect(await check(source('return this.n > 0 ? 2 : 1 + 1;'), 'C.run')).toBeUndefined();
  expect((await check(source('if (this.n > 0) return 2;'), 'C.run'))?.message).toBe('Missing return');
  for (const body of ['if (this.n > 0) return; return 2;', 'return this;', 'return true;'])
    await expect(check(source(body), 'C.run')).rejects.toThrow(/Expected|return/);
});

test('an accessor with a contract', async () => {
  const source = (ensures: string, body: string, modifier = '') => `class C {
  constructor() { this.n = 1; this.m = 1; }
  /** @ensures result === this.n + 1 */
  get next() { return this.n + 1; }
  /** @param {number} v
   * @requires v > 0
   * @ensures ${ensures} */
  ${modifier}set n2(v) { ${body} }
}`;
  expect(await check(source('this.n === v', 'this.m = v; this.n = this.m;'), 'C.set$n2')).toBeUndefined();
  expect(await check(source('this.n === v', ''), 'C.get$next')).toMatchObject({ message: 'Postcondition failed' });
  // The setter writes another field too.
  expect(await check(source('this.m === old(this.m)', 'this.m = v; this.n = v;'), 'C.set$n2')).toMatchObject({
    message: 'Postcondition failed',
  });
  expect(await check(source('true', '', 'static '), 'C.set$n2')).toBeUndefined();
});

const counter = (
  contract: string,
  body: string,
  members = '',
) => `import { decreases, invariant } from '@verifyscript/core';
class Counter {
  constructor() {
    /** @type {int} */
    this.n = 0;
    /** @type {uint8} */
    this.byte = 0;
    this.x = 0;
    this.cells = [0, 0];
    /** @type {Counter} */
    this.next = this;
    /** @type {Counter|null} */
    this.link = null;
  }
  /**
   * @param {int} by
   * @return {void}
   */
  add(by) {
    this.n += by;
  }
  /** @return {void} */
  indirect() {
    this.add(1);
  }
  /** @return {void}
   * @ensures true */
  unlink() {
    this.next = this.link;
  }
  /**
   * @param {int} k
   * @return {boolean}
   */
  fill(k) {
    for (let i = 0; i < k; i++) {
      invariant(0 <= i && (i === 0 || this.n === 5));
      this.n = 5;
      if (this.link === null) return true;
    }
    return false;
  }
  ${members}
  /**
   * @param {Counter} o
   * @param {int} k
   * @param {number} v
   * @return {Counter}
   * @requires 0 <= k && k <= 100 && 0 <= this.n && this.n <= 100
   * ${contract.split('\n').join('\n   * ')}
   */
  run(o, k, v) {
    ${body}
  }
}`;
/** Runs the statements k times. The invariant follows the bounds of i. */
const times = (rule: string, body: string) =>
  `for (let i = 0; i < k; i++) { invariant(0 <= i && i <= k${rule && ' && ' + rule}); ${body} }`;
const start = 'const s = this.n;';

describe('a loop that writes fields', () => {
  test.each([
    [
      'an invariant over a field',
      '@ensures this.n === old(this.n) + 2 * k',
      `${start} ${times('this.n === s + 2 * i', 'this.n += 2;')} return this;`,
    ],
    [
      'a field that the loop does not write',
      '@ensures Object.is(o.x, old(o.x)) && this.n === 0',
      `this.n = 0; ${times('this.n === 0', 'o.n = 0; this.n = 0;')} return this;`,
    ],
    [
      'another object',
      '@requires o !== this\n@ensures o.n === old(o.n)',
      `const s = o.n; ${times('o.n === s', 'this.n = i;')} return this;`,
    ],
    [
      'a field in the test and the measure',
      '@ensures this.n === 0',
      'while (this.n > 0) { invariant(this.n >= 0); decreases(this.n); this.n -= 1; } return this;',
    ],
    [
      'a called method',
      '@ensures this.n === old(this.n) + k',
      `${start} ${times('this.n === s + i', 'this.indirect();')} return this;`,
    ],
    ['a loop in a called method', '@requires k > 0\n@ensures this.n === 5', 'this.fill(k); return this;'],
    [
      'an early return and a break',
      '@requires o !== this\n@ensures this.n === (result === o ? 1 : 2) || this.n === 3',
      `this.n = 3; ${times('this.n === 3', 'if (i === 4) { this.n = 1; return o; } if (i > v) { this.n = 2; break; }')} return this;`,
    ],
    [
      'nested loops and continue',
      '@ensures 0 <= this.n && this.n <= 3 * k',
      `this.n = 0; ${times('0 <= this.n && this.n <= 3 * i', 'if (i === 2) continue; for (let j = 0; j < 3; j++) { invariant(0 <= j && j <= 3 && 0 <= this.n && this.n <= 3 * i + j); this.n += 1; }')} return this;`,
    ],
    ['the type of a forgotten field', '@ensures this.byte <= 255', `${times('', 'o.byte = 7;')} return this;`],
    [
      'a forgotten reference that cannot be null',
      '@ensures this.next !== null',
      `${times('', 'if (this.link !== null) this.next = this.link;')} this.next.x = 1; return this;`,
    ],
    [
      'a local that moves to another object',
      '@ensures result !== null',
      `let c = this; ${times('c !== null', 'if (c.link !== null) c = c.link; c.x = 1;')} return c;`,
    ],
    [
      'NaN',
      '@ensures Object.is(this.x, v)',
      `this.x = v; ${times('Object.is(this.x, v)', 'this.x = v;')} return this;`,
    ],
    [
      'an array element',
      '@requires this.cells.length === 2\n@ensures Object.is(this.cells[0], old(this.cells[0]))',
      `${times('', 'this.cells[1] = v;')} return this;`,
    ],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(counter(contract, body), 'Counter.run')).toBeUndefined();
  });

  const post = 'Postcondition failed';
  const kept = 'Loop invariant not preserved';
  const unchanged = '@ensures this.n === old(this.n)';
  test.each([
    ['a stale value', unchanged, times('', 'this.n = 7;'), post],
    ['a write through another name', unchanged, times('', 'const p = o; p.n = 7;'), post],
    ['a write to a possible alias', '@ensures o.n === old(o.n)', times('', 'this.n = 7;'), post],
    ['an invariant that an alias breaks', '@ensures true', `const s = o.n; ${times('o.n === s', 'this.n = 7;')}`, kept],
    ['a write in a called method', unchanged, times('0 <= this.n && this.n <= 100 + i', 'this.indirect();'), post],
    ['a write in a loop of a called method', unchanged, 'this.fill(k);', post],
    [
      'a write in a nested loop',
      unchanged,
      times('', 'for (let j = 0; j < 2; j++) { invariant(0 <= j && j <= 2); this.n = 7; }'),
      post,
    ],
    [
      'an array element',
      '@requires this.cells.length === 2\n@ensures Object.is(this.cells[1], old(this.cells[1]))',
      times('', 'this.cells[1] = v;'),
      post,
    ],
    ['no iteration', '@ensures this.n === 7', times('', 'this.n = 7;'), post],
    [
      'a break',
      '@ensures this.n === 0',
      `this.n = 0; ${times('this.n === 0', 'if (i > 2) { this.n = 7; break; }')}`,
      post,
    ],
    [
      'an early return',
      '@ensures this.n === 0',
      `this.n = 0; ${times('this.n === 0', 'if (i > 2) { this.n = 7; return o; }')}`,
      post,
    ],
    ['NaN', '@ensures this.x === v', `this.x = v; ${times('Object.is(this.x, v)', 'this.x = v;')}`, post],
    [
      'a false start',
      '@ensures true',
      `this.n = 1; ${times('this.n === 0', 'this.n = 0;')}`,
      'Loop invariant failed on entry',
    ],
    ['a wrong step', '@ensures true', `this.n = 0; ${times('this.n === 0', 'this.n = i;')}`, kept],
    [
      'a wrong step before continue',
      '@ensures true',
      `this.n = 0; ${times('this.n === 0', 'if (i > 2) { this.n = 7; continue; }')}`,
      kept + ' at continue',
    ],
    [
      'a measure that an alias changes',
      '@ensures true',
      'while (this.n > 0) { invariant(this.n >= 0); decreases(this.n); this.n -= 1; o.n = 7; }',
      'Loop measure did not strictly decrease',
    ],
    [
      'a write outside the numeric type',
      '@ensures true',
      times('', 'this.byte = i + 200;'),
      'Type invariant failed: uint8',
    ],
    [
      'a null reference',
      '@ensures true',
      `this.link = this; ${times('', 'this.link = null;')} this.link.x = 1;`,
      'The object can be null',
    ],
    ['a null reference in an invariant', '@ensures true', times('this.link.n >= 0', ''), 'The object can be null'],
    [
      'a local that becomes null',
      '@ensures true',
      `let c = this; ${times('', 'c = c.link;')}`,
      'The object can be null',
    ],
    // Without these checks, a field would hold a value that its type excludes.
    [
      'null in a field of another type without a loop',
      '@ensures true',
      'this.next = this.link;',
      'The value can be null',
    ],
    ['null in a field of another type', '@ensures true', times('', 'this.next = this.link;'), 'The value can be null'],
    [
      'such a write before the loop',
      '@ensures true',
      `this.next = this.link; ${times('', 'this.next = this;')}`,
      'The value can be null',
    ],
    ['such a write in a called method', '@ensures true', times('', 'this.unlink();'), 'The value can be null'],
  ])('rejects %s', async (_, contract, body, message) => {
    const failure = await check(counter(contract, body + ' return this;'), 'Counter.run');
    expect(failure).toMatchObject({ message });
  });

  test('a counterexample has the fields at the start of the iteration', async () => {
    const source = counter('@ensures true', `this.n = 0; ${times('this.n <= 2', 'this.n += 1;')} return this;`);
    const failure = await check(source, 'Counter.run');
    expect(failure).toMatchObject({ message: kept, counterexample: { 'this.n (iteration start)': '2' } });
  });

  test('old has no value in a loop annotation', async () => {
    // The annotation runs, and nothing declares old there.
    const source = counter('@ensures true', `${times('old(this.n) === 0', '')} return this;`);
    await expect(check(source, 'Counter.run')).rejects.toThrow('Only direct calls to verified functions');
  });
});

describe('arrays and collections in a method that uses objects', () => {
  const source = (type: string, contract: string, body: string, returns = 'void') =>
    counter(
      '@ensures true',
      'return this;',
      `/**
   * @param {${type}} xs
   * @return {${returns}}
   * ${contract.split('\n').join('\n   * ')}
   */
  read(xs) {
    ${body}
  }`,
    );
  const ints = 'readonly int[]';
  test.each([
    [
      'for...of',
      source(
        ints,
        '@ensures this.n === xs.length',
        'this.n = 0; for (const [i, x] of xs.entries()) { invariant(this.n === i); this.n += 1; }',
      ),
      source(ints, '@ensures this.n === 0', 'this.n = 0; for (const x of xs) { invariant(this.n >= 0); this.n = 1; }'),
    ],
    [
      'an array result with fields',
      source(ints, '@ensures result.length === 1 && this.n === 4', 'this.n = 4; return [this.n];', ints),
      source(ints, '@ensures this.n === old(this.n)', 'this.n = 4; return [this.n];', ints),
    ],
    [
      'a Set',
      source(
        'int',
        '@ensures this.n === 1',
        '/** @type {Set<int>} */\nconst s = new Set(); s.add(xs); this.n = s.size;',
      ),
      source(
        'int',
        '@ensures this.n === 0',
        '/** @type {Set<int>} */\nconst s = new Set(); s.add(xs); this.n = s.size;',
      ),
    ],
  ])('checks %s', async (_, right, wrong) => {
    expect(await check(right, 'Counter.read')).toBeUndefined();
    expect(await check(wrong, 'Counter.read')).toMatchObject({ message: 'Postcondition failed' });
  });

  test('a write to an array element can change a readonly array', async () => {
    const contract = '@requires xs.length === 1\n@requires this.cells.length === 1\n@ensures Object.is(result, 0)';
    const aliased = source('readonly number[]', contract, 'this.cells[0] = 9; return xs[0];', 'number');
    await expect(check(aliased, 'Counter.read')).rejects.toThrow('in a method with a readonly array');
  });
});

test('checked frames specialize a direct SameValue guarantee, leaving weaker guarantees abstract', () => {
  const text = `class Point {
  x=0;
  /** @param {Point} rhs
   * @ensures Object.is(this.x, old(rhs.x)) */
  copy(rhs){ this.x=rhs.x; }
  /** @param {Point} rhs
   * @ensures Object.is(this.x, old(rhs.x)) */
  run(rhs){ this.copy(rhs); }
}`;
  const inspect = (body: string) => {
    const file = ts.createSourceFile('model.js', body, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const withFrames = Object.assign(new MethodSources(options, host, read, () => libs), { frames: {} });
    const summary = lowerMethod(file, 'Point.run', withFrames).functions.find((fn) => fn.callFrame);
    const store = summary?.body.find((stmt) => stmt.kind === 'write');
    expect(store).toBeDefined();
    return store?.value;
  };
  expect(inspect(text)).toMatchObject({ kind: 'field', object: { kind: 'var', name: 'rhs' }, field: 'x', entry: true });
  const setter = text
    .replaceAll('@param {Point}', '@param {number}')
    .replaceAll('old(rhs.x)', 'rhs')
    .replace('this.x=rhs.x;', 'this.x=rhs;');
  expect(inspect(setter)).toMatchObject({ kind: 'var', name: 'rhs' });
  expect(inspect(text.replace('Object.is(this.x, old(rhs.x))', 'this.x === old(rhs.x)'))).toBeUndefined();
});
