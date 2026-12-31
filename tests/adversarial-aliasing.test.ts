/* oxlint-disable unicorn/consistent-function-scoping -- replay helpers stay next to their fixtures */
// Mutation suites for alias reasoning, field permissions, notifications and
// runtime alias exploration (#174). Every mutant must be rejected, and a Node
// run must show it really breaks the documented property.
import { describe, expect, test } from 'vitest';
import { exploreAliases } from '../packages/cli/src/explore-aliases.js';
import { checker, evaluate, num } from './adversarial-helpers.js';

const check = checker('verifyscript-adversarial-aliasing-');
type Cex = Record<string, string> | undefined;
type Roots = Record<string, Record<string, number>>;

// Partitions of {this, a, b} into identical objects.
const partitions = [[], ['a'], ['b'], ['a=b'], ['a', 'b']];
// Per-root field values for runs without a concrete counterexample.
const values: Record<string, Record<string, number>>[] = [
  { this: { x: 1.5, y: -2.25 }, a: { x: 3, y: 7 }, b: { x: -4.5, y: 11 } },
  { this: { x: -0, y: Number.NaN }, a: { x: -0, y: Number.NaN }, b: { x: -0, y: Number.NaN } },
  { this: { x: 0.1, y: 0.2 }, a: { x: -0, y: 0.3 }, b: { x: Number.NaN, y: 5 } },
];

/** Builds the three roots for a partition, sharing objects as required. */
function build(partition: string[], fill: (root: string) => Record<string, number>): Roots {
  const self = fill('this');
  const a = partition.includes('a') ? self : fill('a');
  const b = partition.includes('b') ? self : partition.includes('a=b') ? a : fill('b');
  return { this: self, a, b };
}

/** Translates a JSDoc contract expression into JS over `old` snapshots. */
const js = (expr: string) => expr.replace(/old\((\w+)\.(\w+)\)/g, 'old["$1"].$2');

describe('alias-sensitive field updates', () => {
  const source = (contract: string, body: string) => `class Point {
  x = 0;
  y = 0;
  /**
   * @param {Point} a
   * @param {Point} b
   * @return {Point}
   * ${contract.trim().split('\n').join('\n   * ')}
   */
  change(a, b) {
    ${body}
    return this;
  }
}`;

  /** Runs change() on concrete roots and evaluates every clause. */
  function holds(code: string, contract: string, roots: Roots) {
    const { Point } = evaluate(code, 'Point');
    const clauses = contract
      .trim()
      .split('\n')
      .map((line) => line.trim().match(/^@(requires|ensures) (.*)$/)!);
    const old = Object.fromEntries(Object.entries(roots).map(([k, v]) => [k, { ...v }]));
    const pred = (expr: string, result?: unknown) =>
      new Function('a', 'b', 'old', 'result', 'return ' + js(expr)).call(roots.this, roots.a, roots.b, old, result);
    if (!clauses.filter(([, kind]) => kind === 'requires').every(([, , e]) => pred(e!))) return 'excluded';
    for (const root of Object.values(roots)) Object.setPrototypeOf(root, Point.prototype);
    const result = Point.prototype.change.call(roots.this, roots.a, roots.b);
    return clauses.filter(([, kind]) => kind === 'ensures').every(([, , e]) => pred(e!, result));
  }

  function replay(code: string, contract: string, cex: Cex) {
    if (cex) {
      const partition = [
        cex['alias.this.a'] === 'true' && 'a',
        cex['alias.this.b'] === 'true' && 'b',
        cex['alias.a.b'] === 'true' && 'a=b',
      ].filter((p): p is string => !!p);
      const roots = build(partition, (root) => ({
        x: num(cex, root + '.x', values[0]![root]!.x!),
        y: num(cex, root + '.y', values[0]![root]!.y!),
      }));
      return [holds(code, contract, roots)];
    }
    return partitions.flatMap((partition) =>
      values.map((value) =>
        holds(
          code,
          contract,
          build(partition, (root) => ({ ...value[root] })),
        ),
      ),
    );
  }

  const swap = '@ensures Object.is(this.x, old(a.y))\n@ensures Object.is(this.y, old(a.x))';
  test('an alias-safe swap verifies and holds for every partition', async () => {
    const body = 'const x = a.x; this.x = a.y; this.y = x;';
    expect(await check(source(swap, body))).toEqual({ verified: ['Point.change'], diagnostics: [] });
    expect(replay(source(swap, body), swap, undefined)).not.toContain(false);
  });

  test.each([
    ['swap through the receiver', swap, 'this.x = a.y; this.y = a.x;'],
    ['sum read after write', '@ensures Object.is(this.x, old(a.x) + old(b.x))', 'this.x = a.x; this.x += b.x;'],
    [
      'sum with a partial disjointness requirement',
      '@requires this !== a\n@ensures Object.is(this.x, old(a.x) + old(b.x))',
      'this.x = a.x; this.x += b.x;',
    ],
    [
      'cross product',
      '@ensures Object.is(this.x, old(a.x) * old(b.y) - old(a.y) * old(b.x))\n@ensures Object.is(this.y, old(a.x) + old(b.y))',
      'this.x = a.x * b.y - a.y * b.x; this.y = a.x + b.y;',
    ],
    ['clobbered input', '@ensures Object.is(a.x, old(a.x))', 'this.x = 1;'],
    ['clobbered second field', '@ensures Object.is(a.y, old(a.y))', 'this.y = 0;'],
    ['strict equality with NaN', '@ensures this.x === old(a.x)', 'this.x = a.x;'],
    ['signed zero', '@ensures Object.is(this.x, old(a.x) + 0)', 'this.x = a.x;'],
    ['stale second input', '@ensures Object.is(this.y, old(b.x))', 'this.x = 0; this.y = b.x;'],
  ])('rejects %s and the counterexample replays', async (_, contract, body) => {
    const code = source(contract, body);
    const report = await check(code);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toMatch(/Postcondition failed/);
    const [first] = report.diagnostics;
    expect(replay(code, contract, first?.abstract ? undefined : (first?.counterexample as Cex))).toContain(false);
  });
  // Rejections need a floating-point counterexample and take seconds each, and
  // that solver load slows unrelated timing-sensitive suites, so this probe is
  // opt-in: ADVERSARIAL_PROGRAMS=150 pnpm exec vitest run tests/adversarial-aliasing.test.ts
  test.runIf(process.env.ADVERSARIAL_PROGRAMS)(
    'random straight-line updates accepted by the checker hold for every alias partition',
    async () => {
      let seed = 174;
      const pick = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) >>> 8) % n;
      const terms = ['a.x', 'a.y', 'b.x', 'b.y', 'this.x', 'this.y', '1'];
      const requirements = ['', '@requires this !== a', '@requires this !== b', '@requires this !== a && this !== b'];
      let accepted = 0;
      const programs = Number(process.env.ADVERSARIAL_PROGRAMS);
      for (let program = 0; program < programs; program++) {
        // Contracts state the result each store would have without aliasing.
        const model: Record<string, string> = { 'this.x': 'old(this.x)', 'this.y': 'old(this.y)' };
        const value = (t: string) => model[t] ?? (t === '1' ? '1' : 'old(' + t + ')');
        let body = '';
        for (let i = 1 + pick(3); i > 0; i--) {
          const target = pick(2) ? 'this.x' : 'this.y';
          const [l, r] = [terms[pick(terms.length)]!, terms[pick(terms.length)]!];
          const op = ['+', '-', '*'][pick(3)]!;
          body += `${target} = ${l} ${op} ${r}; `;
          model[target] = `(${value(l)} ${op} ${value(r)})`;
        }
        const contract = [
          requirements[pick(requirements.length)],
          ...['x', 'y'].map((f) => `@ensures Object.is(this.${f}, ${model['this.' + f]})`),
        ]
          .filter(Boolean)
          .join('\n');
        const code = source(contract, body);
        if ((await check(code)).verified.length === 0) continue;
        accepted++;
        expect(replay(code, contract, undefined), code).not.toContain(false);
      }
      expect(accepted).toBeGreaterThan(programs / 4);
    },
    600000,
  );
});

describe('field permissions and @preserves', () => {
  const span = `/** @invariant this.lo <= this.hi */
class Span {
  lo = 0;
  hi = 0;
  /** @param {number} lo
   * @param {number} hi
   * @requires lo <= hi
   * @ensures result === this
   */
  set(lo, hi) { this.lo = lo; this.hi = hi; return this; }
  /** @param {Span} target
   * @requires target !== this
   * @preserves this.lo, this.hi
   * @reads this.lo, this.hi
   * @writes target.lo, target.hi
   * @ensures result === target
   * @ensures Object.is(target.lo, old(this.lo))
   * @ensures Object.is(target.hi, old(this.hi))
   */
  copyTo(target) {
    target.lo = this.lo;
    target.hi = this.hi;
    return target;
  }
}`;
  const contract = (code: string, tag: string) =>
    code
      .slice(code.indexOf('@param {Span} target'))
      .split('\n')
      .find((line) => line.includes('@' + tag + ' '))
      ?.replace(/.*@\w+ /, '')
      .split(', ')
      .map((s) => s.trim());

  /**
   * Runs copyTo with one labeled proxy per reference and reports accesses
   * outside @reads/@writes, any store to a @preserves slot and failed ensures.
   */
  function violations(code: string, sameTarget: boolean) {
    const { Span } = evaluate(code, 'Span');
    const self = Object.assign(new Span(), { lo: -1.5, hi: 2.5 });
    const other = sameTarget ? self : Object.assign(new Span(), { lo: 4, hi: 8 });
    const preserved = (contract(code, 'preserves') ?? []).map((p) => p.split('.')[1]!);
    const found: string[] = [];
    const wrap = (target: object, label: string): object =>
      new Proxy(target, {
        get(o, key, receiver) {
          const value = Reflect.get(o, key, receiver);
          if (typeof value === 'number') {
            const reads = contract(code, 'reads');
            if (reads && !reads.includes(label + '.' + String(key))) found.push('read ' + label + '.' + String(key));
          }
          return value;
        },
        set(o, key, value) {
          const writes = contract(code, 'writes');
          if (writes && !writes.includes(label + '.' + String(key))) found.push('write ' + label + '.' + String(key));
          if (o === self && preserved.includes(String(key))) found.push('store to preserved this.' + String(key));
          return Reflect.set(o, key, value);
        },
      });
    const old = { lo: self.lo, hi: self.hi };
    const target = wrap(other, 'target');
    const result = Span.prototype.copyTo.call(wrap(self, 'this'), target);
    if (!sameTarget || !code.includes('@requires target !== this')) {
      if (result !== target || !Object.is(other.lo, old.lo) || !Object.is(other.hi, old.hi)) found.push('ensures');
    }
    return found;
  }

  test('the original verifies and respects its permissions at runtime', async () => {
    expect(await check(span)).toEqual({ verified: ['Span.set', 'Span.copyTo'], diagnostics: [] });
    expect(violations(span, false)).toEqual([]);
    const helper = span.replace(
      /target\.lo = this\.lo;\s*target\.hi = this\.hi;\s*return target;/,
      'return target.set(this.lo, this.hi);',
    );
    expect((await check(helper)).diagnostics).toEqual([]);
    expect(violations(helper, false)).toEqual([]);
  });

  const body = /target\.lo = this\.lo;\s*target\.hi = this\.hi;/;
  test.each([
    ['missing disjointness', span.replace('* @requires target !== this\n', ''), true],
    ['restoring store', span.replace(body, 'this.lo = this.lo; target.lo = this.lo; target.hi = this.hi;'), false],
    [
      'store through a local alias',
      span.replace(body, 'const self = this; self.hi = self.hi; target.lo = this.lo; target.hi = this.hi;'),
      false,
    ],
    [
      'store through a helper',
      span.replace(body, 'this.set(this.lo, this.hi); target.lo = this.lo; target.hi = this.hi;'),
      false,
    ],
    ['undeclared read', span.replace(body, 'const t = target.lo; target.lo = this.lo; target.hi = this.hi;'), false],
    ['undeclared write', span.replace('@writes target.lo, target.hi', '@writes target.lo'), false],
    ['no reads granted', span.replace('@reads this.lo, this.hi', '@reads none'), false],
    ['swapped fields', span.replace(body, 'target.lo = this.hi; target.hi = this.lo;'), false],
  ])('rejects %s and a runtime run violates it', async (_, code, sameTarget) => {
    expect(code).not.toBe(span);
    const report = await check(code);
    expect(report.verified).not.toContain('Span.copyTo');
    expect(report.diagnostics.length).toBeGreaterThan(0);
    expect(violations(code, sameTarget)).not.toEqual([]);
  });
});

describe('notifications', () => {
  const preserving = '@requires preservesState( this.notify )';
  const source = (notify = 'notify() {}', grant = preserving) => `class Vector {
  x = 0;
  ${notify}
  /** @param {number} n
   * ${grant}
   * @ensures result === this
   * @ensures Object.is(this.x,n)
   */
  set(n) { this.x = n; this.notify(); return this; }
  /** ${grant}
   * @ensures Object.is(this.x,0)
   */
  reset() { return this.set(0); }
}`;
  /** Runs reset() and set(5) with the given installed callback. */
  function run(code: string, callback?: (v: Record<string, number>) => void) {
    const { Vector } = evaluate(code, 'Vector');
    const v = new Vector();
    v.x = 3;
    v.version = 1;
    if (callback) v.notify = () => callback(v);
    const reset = v.reset();
    const after = v.x;
    const set = v.set(5);
    return reset === v && set === v && Object.is(after, 0) && Object.is(v.x, 5);
  }

  test('the original verifies and holds with preserving callbacks', async () => {
    expect(await check(source())).toEqual({ verified: ['Vector.set', 'Vector.reset'], diagnostics: [] });
    expect(run(source())).toBe(true);
    expect(run(source(), () => {})).toBe(true);
    const grant = '@requires writesOnly(this.notify, this.version)';
    expect((await check(source('notify() {}', grant))).diagnostics).toEqual([]);
    expect(run(source('notify() {}', grant), (v) => (v.version = 7))).toBe(true);
  });

  const writesOnly = '@requires writesOnly(this.notify, this.version)';
  const clobber = (v: Record<string, number>) => (v.x = 9);
  test.each([
    ['wrong reset value', source().replace('this.set(0)', 'this.set(1)'), (code: string) => run(code)],
    ['non-empty placeholder', source('notify() { this.x = 9; }'), (code: string) => run(code)],
    [
      'reset without the requirement',
      source().replace(/\/\*\* @requires preservesState\( this\.notify \)\n/, '/**\n'),
      (code: string) => run(code, clobber),
    ],
    [
      'set without the requirement',
      source().replace('* @requires preservesState( this.notify )\n   * @ensures result', '* @ensures result'),
      (code: string) => run(code, clobber),
    ],
    [
      'notification before the store',
      source().replace('this.x = n; this.notify();', 'this.notify(); this.x = n;'),
      (code: string) => {
        // An observer installed as the notification sees the stale value.
        const seen: number[] = [];
        run(code, (v) => seen.push(v.x));
        return seen.join() === '0,5';
      },
    ],
    [
      'callback writes outside its grant',
      source('notify() { const self = this; self.x = 1; }', writesOnly),
      (code: string) => run(code),
    ],
    [
      'granted field claimed unchanged',
      source('notify() { const self = this; self.version = 2; }', writesOnly).replace(
        '@ensures Object.is(this.x,0)',
        '@ensures Object.is(this.version, old(this.version))',
      ),
      (code: string) => {
        const { Vector } = evaluate(code, 'Vector');
        const v = Object.assign(new Vector(), { version: 1 });
        v.reset();
        return v.version === 1;
      },
    ],
  ])('rejects %s and a runtime callback breaks it', async (_, code, holds) => {
    expect((await check(code)).diagnostics.length).toBeGreaterThan(0);
    expect(holds(code)).toBe(false);
  });
});

describe('explore-aliases runtime exploration', () => {
  class Vec {
    constructor(
      public x = 0,
      public y = 0,
      public z = 0,
    ) {}
  }
  const fixture = (op: (self: Vec, a: Vec, b: Vec) => void, expected: (a: Vec, b: Vec) => number[]) => ({
    create: () => ({ receiver: new Vec(1, 2, 3), a: new Vec(4, -5, 6), b: new Vec(-7, 8, 9) }),
    // oxlint-disable-next-line typescript/no-misused-spread -- a plain data copy is the snapshot
    snapshot: ({ a, b }: Record<string, unknown>) => expected({ ...(a as Vec) }, { ...(b as Vec) }),
    invoke: ({ receiver, a, b }: Record<string, unknown>) => op(receiver as Vec, a as Vec, b as Vec),
    check: (before: unknown, { receiver }: Record<string, unknown>) => {
      const r = receiver as Vec;
      return [r.x, r.y, r.z].every((v, i) => Object.is(v, (before as number[])[i]));
    },
  });
  const cross = (a: Vec, b: Vec) => [a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x];

  test('an alias-safe cross product passes every explored alias', () => {
    const report = exploreAliases(
      fixture((s, a, b) => {
        const [x, y, z] = cross(a, b);
        s.x = x!;
        s.y = y!;
        s.z = z!;
      }, cross),
    );
    expect(report.cases.length).toBeGreaterThan(3);
    expect(report.cases.every((c) => c.passed)).toBe(true);
  });

  test.each([
    [
      'in-place cross product',
      (s: Vec, a: Vec, b: Vec) => {
        s.x = a.y * b.z - a.z * b.y;
        s.y = a.z * b.x - a.x * b.z;
        s.z = a.x * b.y - a.y * b.x;
      },
      cross,
    ],
    [
      'in-place sum read after write',
      (s: Vec, a: Vec, b: Vec) => {
        s.x = a.x + b.x;
        s.y = a.y + b.x;
        s.z = a.z + b.x;
      },
      (a: Vec, b: Vec) => [a.x + b.x, a.y + b.x, a.z + b.x],
    ],
    [
      'rotation through the receiver',
      (s: Vec, a: Vec) => {
        s.x = a.y;
        s.y = a.z;
        s.z = a.x;
      },
      (a: Vec) => [a.y, a.z, a.x],
    ],
  ])('finds and replays the alias failure in %s', (_, op, expected) => {
    const report = exploreAliases(fixture(op, expected));
    const failed = report.cases.filter((c) => !c.passed);
    expect(failed.length).toBeGreaterThan(0);
    expect(report.cases.find((c) => c.alias === null)?.passed).toBe(true);
    // Replay the reported alias by hand, independently of the explorer.
    const { alias } = failed[0]!;
    const f = fixture(op, expected);
    const roots: Record<string, unknown> = f.create();
    roots[alias!.target[0]!] = roots[alias!.source[0]!];
    const before = f.snapshot(roots);
    f.invoke(roots);
    expect(f.check(before, roots)).toBe(false);
  });
});

test('checked frames preserve unrelated fields and respect receiver aliases', async () => {
  const source = `export class Point {
  x=0;
  y=0;
  /** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0) */
  clear(){ this.x=0; }
  /** @param {Point} b
   * @requires b.x === 1
   * @ensures Object.is(b.x,old(b.x)) */
  run(b){ this.clear(); }
}`;
  const verifyCall = async (code: string) => {
    const calls: string[] = [];
    const report = await check(code, {
      isolated: true,
      checkedFrames: true,
      onCheckedFrame: (site) => calls.push(site.callee),
    });
    expect(calls).toEqual(['Point.clear']);
    return report;
  };
  for (const valid of [
    source.replace('b.x,old(b.x)', 'b.y,old(b.y)'),
    source.replace('@ensures Object.is(b.x', '@requires this !== b\n   * @ensures Object.is(b.x'),
  ]) {
    expect((await verifyCall(valid)).diagnostics).toEqual([]);
  }
  const report = await verifyCall(source);
  expect(report.verified).toEqual(['Point.clear']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'alias.this.b': 'true', 'b.x': '1' } },
  ]);
  const { Point } = evaluate(source, 'Point');
  const p = new Point();
  p.x = 1;
  p.run(p);
  expect(p.x).toBe(0);
});
