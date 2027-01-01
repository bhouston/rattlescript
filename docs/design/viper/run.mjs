// pnpm exec tsx docs/design/viper/run.mjs /path/to/ViperTools
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verify } from '../../../packages/core/src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'permissions-'));
const tools = resolve(process.argv[2]);
console.log(dir);
const samples = [];
function pair(name, silver, js) {
  samples.push({ name, silver, js });
}

// Mark the two alternatives in the same source to keep the bodies in sync.
pair(
  'alias',
  `
field x: Int
method take(a: Ref, b: Ref)
  requires acc(a.x) && (a != b ==> acc(b.x))
  ensures acc(a.x) && (a != b ==> acc(b.x))
  ensures GOOD(a != b ==> )a.x == old(b.x)
{
  a.x := b.x
  b.x := 0
}`,
  `
export class Point {
  x = 0;
  /** @param {Point} b
   * @ensures GOOD(this === b || )Object.is(this.x, old(b.x))
   */
  take(b) { this.x = b.x; b.x = 0; }
}`,
);

pair(
  'call',
  `
field x: Int
field y: Int
method clear(a: Ref)
  requires acc(a.x)
  ensures acc(a.x) && a.x == 0
{ a.x := 0 }
method run(a: Ref)
  requires acc(a.x) && acc(a.y)
  ensures acc(a.x) && acc(a.y)
  ensures a.x == 0 && a.y GOOD(==)BAD(!=) old(a.y)
{ clear(a) }`,
  `
export class Point {
  x = 0;
  y = 0;
  /** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0)
   */
  clear() { this.x = 0; }
  /** @ensures Object.is(this.x, 0) && BAD(!)Object.is(this.y, old(this.y)) */
  run() { this.clear(); }
}`,
);

pair(
  'loop',
  `
field x: Int
method run(a: Ref, b: Ref, flag: Bool)
  requires acc(a.x) && (a != b ==> acc(b.x))
  ensures acc(a.x) && (a != b ==> acc(b.x))
  ensures GOOD(a != b ==> )b.x == old(b.x)
{
  var more: Bool := flag
  while (more)
    invariant acc(a.x)
  {
    a.x := 0
    more := false
  }
}`,
  `
export class Point {
  x = 0;
  /** @param {Point} b
   * @param {boolean} flag
   * @ensures GOOD(this === b || )Object.is(b.x, old(b.x))
   */
  run(b, flag) {
    let more = flag;
    /** @invariant true
     * @decreases more ? 1 : 0
     */
    while (more) { this.x = 0; more = false; }
  }
}`,
);

pair(
  'list',
  `
field next: Ref
predicate chain(p: Ref) {
  p != null ==> acc(p.next) && chain(p.next)
}
function size(p: Ref): Int
  requires chain(p)
{ unfolding chain(p) in (p == null ? 0 : 1 + size(p.next)) }
method prepend(p: Ref) returns (q: Ref)
  requires chain(p)
  ensures chain(q)
  ensures size(q) == old(size(p)) + GOOD(1)BAD(2)
{
  q := new(next)
  q.next := p
  fold chain(q)
}`,
  `
export class Link {
  /** @type {Link|null} */
  next = null;
  /** @returns {number} */
  size() { return this.next === null ? 1 : 1 + this.next.size(); }
  /** @returns {Link}
   * @ensures result.size() === old(this.size()) + GOOD(1)BAD(2)
   */
  prepend() { const q = new Link(); q.next = this; return q; }
}`,
);

const axes = ['x', 'y', 'z'];
const each = (fn, sep = '\n') => axes.map(fn).join(sep);
const permissions = ['lo', 'hi', 'otherLo', 'otherHi']
  .map((v, i, all) => {
    const terms = each((k) => 'acc(' + v + '.' + k + ')', ' && ');
    return i
      ? '(' +
          all
            .slice(0, i)
            .map((u) => u + ' != ' + v)
            .join(' && ') +
          ' ==> ' +
          terms +
          ')'
      : terms;
  })
  .join(' && ');
pair(
  'box',
  `
domain Double interpretation (SMTLIB: "(_ FloatingPoint 11 53)") {
  function lt(x: Double, y: Double): Bool interpretation "fp.lt"
  function nan(x: Double): Bool interpretation "fp.isNaN"
  function negative(x: Double): Bool interpretation "fp.isNegative"
}
function low(a: Double, b: Double): Double {
  nan(a) ? a : (nan(b) || lt(b,a) || (a != b && !lt(a,b) && negative(b)) ? b : a)
}
function high(a: Double, b: Double): Double {
  nan(a) ? a : (nan(b) || lt(a,b) || (a != b && !lt(b,a) && negative(a)) ? b : a)
}
${each((k) => 'field ' + k + ': Double')}
method boxUnion(lo: Ref, hi: Ref, otherLo: Ref, otherHi: Ref)
  requires ${permissions}
  requires lo != hi
  GOOD(requires lo != otherHi)
  ensures ${permissions}
  ensures ${each((k) => 'lo.' + k + ' == old(low(lo.' + k + ',otherLo.' + k + ')) && hi.' + k + ' == old(high(hi.' + k + ',otherHi.' + k + '))', ' && ')}
{
${each((k) => '  lo.' + k + ' := low(lo.' + k + ',otherLo.' + k + ')')}
${each((k) => '  hi.' + k + ' := high(hi.' + k + ',otherHi.' + k + ')')}
}`,
  `
export class Vector {
  x = 0;
  y = 0;
  z = 0;
}
export class Box {
  /** @type {Vector} */
  lo = new Vector();
  /** @type {Vector} */
  hi = new Vector();
  /** @param {Box} b
   * @requires this.lo !== this.hi
   * GOOD(@requires this.lo !== b.hi)
${each((k) => '   * @ensures Object.is(this.lo.' + k + ', Math.min(old(this.lo.' + k + '), old(b.lo.' + k + '))) && Object.is(this.hi.' + k + ', Math.max(old(this.hi.' + k + '), old(b.hi.' + k + ')))')}
   */
  union(b) {
${each((k) => '    this.lo.' + k + ' = Math.min(this.lo.' + k + ', b.lo.' + k + ');')}
${each((k) => '    this.hi.' + k + ' = Math.max(this.hi.' + k + ', b.hi.' + k + ');')}
  }
}`,
);

for (const good of [true, false])
  for (const { name, silver, js } of samples) {
    const path = join(dir, name + (good ? '-good' : '-bad'));
    const render = (s) =>
      s.replace(/(GOOD|BAD)\(([^)]*)\)/g, (_, kind, body) => ((kind === 'GOOD') === good ? body : ''));
    writeFileSync(path + '.vpr', render(silver));
    writeFileSync(path + '.js', render(js));
    const start = performance.now();
    const run = spawnSync(
      'java',
      [
        '-Xss32m',
        '-cp',
        join(tools, 'backends/viperserver.jar'),
        'viper.silicon.SiliconRunner',
        '--exhaleMode',
        '1',
        '--logLevel',
        'ERROR',
        '--z3Exe',
        join(tools, 'z3/bin/z3'),
        '--numberOfParallelVerifiers',
        '1',
        '--timeout',
        '60',
        path + '.vpr',
      ],
      { encoding: 'utf8' },
    );
    const middle = performance.now();
    console.log(path, Math.round(middle - start), run.status, run.stdout.trim(), run.stderr.trim());
    const calls = [];
    const report = await verify([path + '.js'], { isolated: true, onCheckedFrame: (site) => calls.push(site.callee) });
    console.log(
      name,
      Math.round(performance.now() - middle),
      report.verified,
      calls,
      report.diagnostics.map((d) => [d.message, d.counterexample]),
    );
  }
