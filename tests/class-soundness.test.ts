import { dom } from './platforms.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Every class or function under `falseClaims` has a contract that Node can
// violate, or uses a name in a way the verifier does not model. Most of them
// once verified. None may verify again. `trueClaims` are close variants that
// must keep verifying.
type Case = { name: string; isolated?: boolean; ext?: 'ts'; source: string; extra?: Record<string, string> };

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-class-soundness-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
function check({ isolated = false, ext, source, extra = {} }: Case) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + (ext ?? 'js'));
  writeFileSync(file, source + '\n');
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(folder, name), text);
  return verify([file], { isolated });
}

// A class with a field that holds an array of `One`.
const arrayOfInstances = (init: string, members = '', more = '', setup = '') => `export class One {
  constructor() { /** @type {number} */ this.v = 1; }
  get() { return 1; }
}
export class Sub extends One {}
export class H {
  constructor() {
    ${setup}
    /** @type {Array<One>} */
    this.list = ${init};
  }
  ${members}
  /** @returns {number}
   * @requires this.list.length === 1
   * @ensures result === 1 */
  read() { return this.list[0].get(); }
}
${more}`;
// `V` stands for the value.
const instances: [name: string, source: string][] = [
  ['array literal', arrayOfInstances('[V]')],
  ['push', arrayOfInstances('[]', 'add() { this.list.push(V); }')],
  ['splice', arrayOfInstances('[]', 'add() { this.list.splice(0, 0, V); }')],
  ['index', arrayOfInstances('[]', 'add(i) { this.list[i] = V; }')],
  ['destructuring', arrayOfInstances('[]', 'add() { [this.list[0]] = [V]; }')],
  ['alias', arrayOfInstances('[]', 'add() { const { list } = this; list.push(V); }')],
  [
    'nested array',
    arrayOfInstances(
      'this.a[0]',
      'add() { this.a[0].push(V); }',
      '',
      '/** @type {Array<Array<One>>} */\nthis.a = [[]];',
    ),
  ],
  ['readonly array', arrayOfInstances('this.a', '', '', '/** @type {readonly One[]} */\nthis.a = [V];')],
  ['declared result', arrayOfInstances('[make()]', '', '/** @returns {One} */\nfunction make() { return V; }')],
  [
    'declared parameter',
    arrayOfInstances('[]', '/** @param {One} o */\nadd(o) { this.list.push(o); }\ngo() { this.add(V); }'),
  ],
  ['conditional', arrayOfInstances('[]', 'add(o) { this.list.push(o ? new One() : V); }')],
  ['cast', arrayOfInstances('[/** @type {One} */ (V)]')],
];
const literalOne = '{ v: 1, get() { return 3; } }';
const literalForOne =
  'One is a class, and a checked method uses its member get, so this must be an object made with new, not an object literal';

/** Only a constructor in `verified` keeps its claim. */
// A class in another file, named only in a comment.
const one = `export class One {
  constructor() {
    /** @type {number} */
    this.w = 1;
  }
  get v() { return Math.random(); }
}`;
const named = (type: string, read: string, { before = '', result = read } = {}) => `${before}
export class H {
  constructor(input) {
    /** @type {${type}} */
    this.one = input;
  }
  /** @param {${type}} p
   * @returns {number}
   * @ensures Object.is(result, ${read}) */
  read(p) {
    return ${result};
  }
}`;
const importOne = "/** @import { One } from './o.js' */";
const cannotResolve = (type: string, key: string) =>
  `Cannot resolve ${type}, so ${key} may be an accessor. Import the class with \`import\` or \`@import\`, or list the fields in a \`@typedef\``;

const falseClaims: (Case & { message: string; verified?: string[] })[] = [
  ...[true, false].map((isolated) => ({
    name: 'this.constructor in a class with a derived class' + (isolated ? ', isolated' : ''),
    isolated,
    source: `export class P {
  /** @param {number} x */
  constructor(x = 0) { this.x = x; }
  /** @returns {P}
   * @ensures Object.is(result.x, this.x) */
  clone() { return new this.constructor(this.x); }
}
export class Q extends P {
  constructor() { super(9); }
}`,
    message: 'Cannot tell which class P.constructor is',
  })),
  ...instances.map(([name, source]) => ({
    name: `object literal for an instance: ${name}`,
    isolated: true,
    source: source.replace('V', literalOne),
    message: literalForOne,
  })),
  {
    name: 'getter over a field the method writes',
    source: `export class Cart {
  quantity = 1;
  price = 5;

  get total() {
    return this.quantity;
  }

  /**
   * @param {number} quantity
   * @returns {number}
   * @ensures Object.is(result, old(this.total))
   */
  setQuantity(quantity) {
    this.quantity = quantity;
    return this.total;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'typescript getter over a field the method writes',
    ext: 'ts',
    source: `export class Cart {
  quantity: number = 1;
  price: number = 5;
  get total(): number {
    return this.quantity;
  }

  /** @ensures Object.is(result, old(this.total)) */
  setQuantity(quantity: number): number {
    this.quantity = quantity;
    return this.total;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter in a postcondition',
    source: `export class Temp {
  f = 0;
  get doubled() {
    return this.f * 2;
  }

  /**
   * @param {number} v
   * @ensures result === this
   * @ensures Object.is(this.doubled, old(this.doubled))
   */
  put(v) {
    this.f = v;
    return this;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'setter that discards its value',
    source: `export class Temp {
  f = 0;
  get f2() {
    return 5;
  }
  set f2(v) {}

  /**
   * @param {number} v
   * @requires v === v
   * @ensures result === this
   * @ensures this.f2 === v
   */
  put(v) {
    this.f2 = v;
    return this;
  }
}`,
    message: 'Getter Temp.f2 is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'getter with a side effect',
    source: `export class T {
  n = 0;
  get next() {
    this.n += 1;
    return this.n;
  }

  /**
   * @returns {boolean}
   * @requires this.next === this.next
   * @ensures result
   */
  same() {
    return this.next === this.next;
  }
}`,
    message: 'Getter T.next is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'inherited setter that discards its value',
    isolated: true,
    source: `class Base {
  get x() {
    return 7;
  }
  set x(v) {}
}
export class D extends Base {
  /**
   * @param {number} v
   * @requires v === v
   * @ensures result === this
   * @ensures this.x === v
   */
  put(v) {
    this.x = v;
    return this;
  }
}`,
    message: 'Getter D.x is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'constructor replaces a method',
    source: `export class Q {
  constructor() {
    this.a = () => 2;
  }

  /** @returns {number}
   * @ensures result === 1 */
  a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'local function named String',
    isolated: true,
    source: `/** @param {int} n
 * @returns {string} */
function String(n) {
  return 'x';
}
/** @param {int} n
 * @returns {string}
 * @requires n === 7
 * @ensures result === "7" */
export function m2(n) {
  return String(n);
}`,
    message: 'Shadowed intrinsics are unsupported. Rename the variable String',
  },
  {
    name: 'import named String',
    isolated: true,
    source: `import { floor as String } from './e5h.js';
/** @param {int} n
 * @returns {string}
 * @requires n === 7
 * @ensures result === "7" */
export function m1(n) {
  return String(n);
}`,
    extra: {
      'e5h.js': `export function floor(x) {
  return 'nine';
}`,
    },
    message: 'Shadowed intrinsics are unsupported. Rename the variable String',
  },
  {
    name: 'function assigned after its declaration',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */
export function re(n) {
  return 1;
}
re = () => 2;`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'nested false',
    isolated: true,
    source: `class A {
  constructor() {
    this.n = 1;
  }
  get b() {
    return this.n;
  }
}
export class C {
  constructor() {
    /** @type {A} */ this.a = new A();
  }
  /** @param {number} v
   * @ensures Object.is(result, old(this.a.b)) */ f(v) {
    this.a.n = v;
    return this.a.b;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'nested inherited',
    isolated: true,
    source: `class B {
  constructor() {
    this.n = 1;
  }
  get b() {
    return this.n;
  }
}
class A extends B {}
export class C {
  constructor() {
    /** @type {A} */ this.a = new A();
  }
  /** @param {number} v
   * @ensures Object.is(result, old(this.a.b)) */ f(v) {
    this.a.n = v;
    return this.a.b;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'nested method',
    isolated: true,
    source: `class A {
  b() {
    return 1;
  }
}
export class C {
  constructor() {
    /** @type {A} */ this.a = new A();
  }
  /**
   * @ensures Object.is(result, 1) */ f() {
    return this.a.b;
  }
}`,
    message: 'A.b may be a method or a computed member of A, not a data field',
  },
  {
    name: 'reflect set',
    isolated: true,
    source: `export class Q {
  constructor() {
    Reflect.set(this, 'a', () => 2);
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'delete method',
    isolated: true,
    source: `class B {
  a() {
    return 2;
  }
}
export class Q extends B {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}
delete Q.prototype.a;`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'rest write',
    isolated: true,
    source: `export class Q {
  constructor() {
    [...this.a] = [1];
    ({ ...this.a } = { x: 1 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'global this patch',
    isolated: true,
    source: `globalThis.Math = { abs: () => -1 };
/** @param {number} n
 * @returns {number}
 * @requires n === 1
 * @ensures result === 1 */ export function f(n) {
  return Math.abs(n);
}`,
    message: 'Shadowed intrinsics are unsupported. This may replace Math or one of its members',
  },
  {
    name: 'define prop math',
    isolated: true,
    source: `Object.defineProperty(Math, 'abs', { value: () => -1 });
/** @param {number} n
 * @returns {number}
 * @requires n === 1
 * @ensures result === 1 */ export function f(n) {
  return Math.abs(n);
}`,
    message: 'Shadowed intrinsics are unsupported. This may replace Math or one of its members',
  },
  {
    name: 'old function',
    isolated: true,
    source: `function old(x) {
  return x;
}
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */ export function f(x) {
  return x;
}`,
    message: 'The name old would be confused with the contract function old',
  },
  {
    name: 'var destructure',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ function re(n) {
  return 1;
}
var {
  re,
  q: [zz],
} = { re: () => 2, q: [1] };
module.exports = { re };`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'js sub expr',
    source: `export class A {
  h() {
    return 1;
  }
  /** @returns {number}
   * @ensures result === 1 */ f() {
    return this.h();
  }
}
export const D = class extends A {
  h() {
    return 2;
  }
};`,
    message: 'A.h is overridden in a class expression',
  },
  {
    name: 'bigint field',
    source: `export class C {
  constructor(a, b) {
    /** @type {bigint} */ this.a = a;
    /** @type {bigint} */ this.b = b;
  }
  /** @requires this.a > 0 && this.b > 0
   * @ensures result > 0 */ r() {
    return this.a / this.b;
  }
}`,
    message: 'Expected bigint, got float64',
  },
  {
    name: 'ts bigint field',
    ext: 'ts',
    source: `export class C {
  a: bigint = 1n;
  b: bigint = 2n;
  /** @requires this.a > 0 && this.b > 0
   * @ensures result > 0 */ r() {
    return this.a / this.b;
  }
}`,
    message: 'Expected bigint, got float64',
  },
  {
    name: 'ts uint8 alias',
    ext: 'ts',
    source: `type uint8 = number;
export class C {
  x: uint8 = 300;
  /** @ensures result <= 255 */ r(): number {
    return this.x;
  }
}`,
    message: 'Shadowed numeric type uint8 is unsupported in isolated mode',
  },
  {
    name: 'ts uint8 import',
    ext: 'ts',
    source: `import type { uint8 } from './t.js';
export class C {
  x: uint8 = 300;
  /** @ensures result <= 255 */ r(): number {
    return this.x;
  }
}`,
    extra: { 't.ts': `export type uint8 = number;` },
    message: 'Shadowed numeric type uint8 is unsupported in isolated mode',
  },
  {
    name: 'static string field',
    isolated: true,
    source: `export class C {
  /** @type {string} */ static s = 'a';
  constructor() {
    this.s = NaN;
  }
  /** @ensures result === true */ r() {
    return this.s === this.s;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'quoted string field',
    source: `export class C {
  /** @type {string} */ s = 'a';
  /** @requires this.s > 0 || this.s < 0 || this.s === 0 || true
   * @ensures Object.is(result, result) */ r() {
    return this.s;
  }
}`,
    message: 'Expected string, got float64',
  },
  {
    name: 'inherited string',
    isolated: true,
    source: `class B {
  constructor() {
    /** @type {string} */ this.s = 'b';
  }
}
export class C extends B {
  /** @requires this.s === this.s
   * @ensures result <= 0 || result >= 0 */ r() {
    return this.s;
  }
}`,
    message: 'Expected string, got float64',
  },
  {
    name: 'ts inner getter',
    ext: 'ts',
    source: `class Inner {
  n: number = 0;
  get count(): number {
    this.n = this.n + 1;
    return this.n;
  }
}
export class C {
  data: Inner = new Inner();
  /** @ensures Object.is(result, this.data.count) */ r(): number {
    return this.data.count;
  }
}`,
    message: 'Getter Inner.count is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'ts imported getter',
    ext: 'ts',
    source: `import { Inner } from './inner.js';
export class C {
  data: Inner = new Inner();
  /** @ensures Object.is(result, this.data.count) */ r(): number {
    return this.data.count;
  }
}`,
    extra: {
      'inner.ts': `export class Inner {
  n: number = 0;
  get count(): number {
    this.n = this.n + 1;
    return this.n;
  }
}`,
    },
    message: 'Getter Inner.count is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'ts interface alias',
    ext: 'ts',
    source: `interface HasTotal {
  total: number;
}
export class Cart {
  q: number = 1;
  get total(): number {
    return this.q * 5;
  }
  /** @ensures Object.is(result, old(o.total)) */ up(o: HasTotal, q: number): number {
    this.q = q;
    return o.total;
  }
}`,
    message: 'total is an accessor of Cart. Declare the class of the object it is read from',
  },
  {
    name: 'ts alias class',
    ext: 'ts',
    source: `class Inner {
  n: number = 0;
  get count(): number {
    this.n = this.n + 1;
    return this.n;
  }
}
type P = Inner;
export class C {
  /** @ensures Object.is(result, p.count) */ r(p: P): number {
    return p.count;
  }
  mk(): Inner {
    return new Inner();
  }
}`,
    message: 'Cannot resolve P, so count may be an accessor',
  },
  {
    name: 'ts proto write',
    ext: 'ts',
    source: `export class Q {
  /** @ensures result === 1 */ a(): number {
    return 1;
  }
}
Q.prototype.a = () => 2;`,
    message: 'Q.a may be replaced: m.ts writes a property a',
  },
  {
    name: 'ts fn patch',
    ext: 'ts',
    source: `export class Q {
  /** @ensures result === 1 */ a(): number {
    return 1;
  }
}
export function patch(q: Q): Q {
  q.a = () => 2;
  return q;
}`,
    message: 'Q.a may be replaced: m.ts writes a property a',
  },
  {
    name: 'proto assign',
    source: `export class Q {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}
Q.prototype.a = () => 2;`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'def prop',
    source: `export class Q {
  constructor() {
    Object.defineProperty(this, 'a', { value: () => 2 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'obj assign this',
    source: `export class Q {
  constructor() {
    Object.assign(this, { a: () => 2 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'obj assign proto',
    source: `export class Q {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}
Object.assign(Q.prototype, {
  a() {
    return 2;
  },
});`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'method write',
    source: `export class Q {
  swap() {
    this.a = () => 2;
    return this;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'ctor return',
    source: `export class Q {
  constructor() {
    return { a: () => 2 };
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'The constructor of Q returns a value, so its instances are unknown',
  },
  {
    name: 'ctor return proxy',
    source: `export class Q {
  constructor() {
    return new Proxy(this, { get: () => () => 2 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'The constructor of Q returns a value, so its instances are unknown',
  },
  {
    name: 'destruct write',
    source: `export class Q {
  constructor() {
    [this.a] = [() => 2];
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'destruct obj write',
    source: `export class Q {
  constructor() {
    ({ b: this.a } = { b: () => 2 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'nullish',
    source: `export class Q {
  constructor() {
    this.a &&= () => 2;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'callee replaced',
    source: `export class Q {
  constructor() {
    this.h = () => 2;
  }
  h() {
    return 1;
  }
  /** @ensures result === 1 */ a() {
    return this.h();
  }
}`,
    message: 'Q.h may be replaced: m.js writes a property h',
  },
  {
    name: 'callee field',
    source: `export class Q {
  h = () => 2;
  h() {
    return 1;
  }
  /** @ensures result === 1 */ a() {
    return this.h();
  }
}`,
    message: 'Expected a unique instance method Q.h',
  },
  {
    name: 'base ctor replaces',
    isolated: true,
    source: `class B {
  constructor() {
    this.a = () => 2;
  }
}
export class Q extends B {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'base field replaces',
    isolated: true,
    source: `class B {
  a = () => 2;
}
export class Q extends B {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a is replaced by a field of B',
  },
  {
    name: 'base other file',
    isolated: true,
    source: `import { B } from './b.js';
export class Q extends B {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    extra: {
      'b.js': `export class B {
  constructor() {
    this.a = () => 2;
  }
}`,
    },
    message: 'Q.a may be replaced: b.js writes a property a',
  },
  {
    name: 'base mixin',
    isolated: true,
    source: `const mix = (X) =>
  class extends X {
    a = () => 2;
  };
class B {}
export class Q extends mix(B) {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Cannot resolve mix(B), the base class of Q, which may redefine its members',
  },
  {
    name: 'class reassign',
    isolated: true,
    source: `export let R;
class Q {
  /** @ensures result === 1 */ a() {
    return 1;
  }
}
Q = class {
  a() {
    return 2;
  }
};
R = Q;`,
    message: 'Q is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'sub override',
    isolated: true,
    source: `export class Q {
  h() {
    return 1;
  }
  /** @ensures result === 1 */ a() {
    return this.h();
  }
}
export class S extends Q {
  h() {
    return 2;
  }
}`,
    message: 'Q.h is overridden in S',
  },
  {
    name: 'sub accessor',
    isolated: true,
    source: `export class Q {
  constructor() {
    this.n = 0;
  }
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.n = v;
    return this.n;
  }
}
export class S extends Q {
  get n() {
    return 7;
  }
  set n(v) {}
}`,
    message: 'Q.n is overridden in S',
  },
  {
    name: 'sub field over accessor',
    isolated: true,
    source: `class B {
  get x() {
    return 7;
  }
  set x(v) {}
}
export class S extends B {
  constructor() {
    super();
    this.x = 1;
  }
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'Accessor S.x cannot be written or listed as a field',
  },
  {
    name: 'fn assigned2',
    isolated: true,
    source: `/** @param {number} n
 * @ensures result === 1 */ export function re(n) {
  return 1;
}
[re] = [() => 2];`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'fn for of',
    isolated: true,
    source: `/** @param {number} n
 * @ensures result === 1 */ export function re(n) {
  return 1;
}
for (re of [() => 2]);`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'fn dup',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ function re(n) {
  return 1;
}
function re(n) {
  return 2;
}
module.exports = { re };`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'fn var',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ function re(n) {
  return 1;
}
var re = () => 2;
module.exports = { re };`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'fn block',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ function re(n) {
  return 1;
}
{
  function re(n) {
    return 2;
  }
}
module.exports = { re };`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'helper reassign',
    isolated: true,
    source: `function h(x) {
  return 1;
}
h = () => 2;
export class Q {
  /** @ensures result === 1 */ a() {
    return h(1);
  }
}`,
    message: 'h is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'math patch',
    isolated: true,
    source: `Math.abs = () => -1;
/** @param {number} n
 * @returns {number}
 * @requires n === 1
 * @ensures result === 1 */ export function f(n) {
  return Math.abs(n);
}`,
    message: 'Shadowed intrinsics are unsupported. This may replace Math or one of its members',
  },
  {
    name: 'math patch class',
    source: `Math.abs = () => -1;
export class Q {
  /** @param {number} n
   * @requires n === 1
   * @ensures result === 1 */ a(n) {
    return Math.abs(n);
  }
}`,
    message: 'Shadowed intrinsics are unsupported. This may replace Math or one of its members',
  },
  {
    name: 'import map',
    isolated: true,
    source: `import { M as Map } from './o.js';
/** @param {int} n
 * @returns {boolean}
 * @ensures result === true */ export function f(n) {
  const m = new Map();
  m.set(1, n);
  return m.has(1);
}`,
    extra: {
      'o.js': `export class M {
  set() {}
  has() {
    return false;
  }
}`,
    },
    message: 'Shadowed intrinsics are unsupported. Rename the variable Map',
  },
  {
    name: 'import big int',
    isolated: true,
    source: `import { b as BigInt } from './o.js';
/** @param {int} n
 * @returns {bigint}
 * @requires n === 1
 * @ensures result === 1n */ export function f(n) {
  return BigInt(n);
}`,
    extra: { 'o.js': `export const b = () => 2n;` },
    message: 'Shadowed intrinsics are unsupported. Rename the variable BigInt',
  },
  {
    name: 'pack global',
    isolated: true,
    source: `import { g as performance } from './o.js';
/** @returns {number}
 * @ensures result >= 0 */ export function f() {
  return performance.now();
}`,
    extra: { 'o.js': `export const g = { now: () => -1 };` },
    message: 'Expected a closed numeric import, or one that is a string or boolean literal',
  },
  {
    name: 'implies user',
    isolated: true,
    source: `function implies(a, b) {
  return a && b;
}
/** @param {number} x
 * @returns {number}
 * @ensures implies(x > 0, result > 0) */ export function f(x) {
  return x;
}`,
    message: 'Contracts cannot call implies, because the program declares or imports a value with that name',
  },
  {
    name: 'proto to string',
    source: `export class C {
  /** @ensures Object.is(result, this.toString) || result === 0 */ a() {
    return 0;
  }
}`,
    message: 'Expected a data field, but every object inherits toString',
  },
  {
    name: 'getter invariant',
    source: `/** @invariant this.size <= 10 */ export class C {
  n = 0;
  get size() {
    return this.n;
  }
  /** @param {number} v
   * @ensures result === this */ a(v) {
    this.n = v;
    return this;
  }
}`,
    message: 'Expected numeric field initializers that establish the class invariant',
  },
  {
    name: 'getter helper',
    source: `export class C {
  n = 0;
  get size() {
    return this.half();
  }
  half() {
    this.n += 1;
    return this.n;
  }
  /** @ensures Object.is(result, this.size) */ a() {
    return this.size;
  }
}`,
    message: 'Unsupported call of this.half outside executable code',
  },
  {
    name: 'getter random',
    source: `export class C {
  get size() {
    return Math.random();
  }
  /** @ensures Object.is(result, this.size) */ a() {
    return this.size;
  }
}`,
    message: 'Getter C.size is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'getter random twice',
    source: `export class C {
  get size() {
    return Math.random();
  }
  /** @ensures result === true */ a() {
    return this.size === this.size;
  }
}`,
    message: 'Getter C.size is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'getter cond',
    source: `export class C {
  n = 1;
  get size() {
    return this.n > 0 ? this.n : 0;
  }
  /** @param {number} v
   * @ensures Object.is(this.size, v)
   * @ensures result === this */ a(v) {
    this.n = v;
    return this;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter other',
    source: `export class C {
  n = 1;
  get size() {
    return this.n * 2;
  }
  /** @param {C} o
   * @param {number} v
   * @ensures Object.is(o.size, old(o.size)) */ a(o, v) {
    this.n = v;
    return o.size;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter object',
    source: `export class V {
  constructor() {
    this.x = 0;
  }
}
export class C {
  get v() {
    return new V();
  }
  /** @ensures result === true */ a() {
    return this.v === this.v;
  }
}`,
    message: 'Getter C.v is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'getter ref',
    source: `export class V {
  constructor() {
    this.x = 0;
  }
}
export class C {
  constructor() {
    /** @type {V} */ this._v = new V();
  }
  get v() {
    return this._v;
  }
  /** @param {number} q
   * @ensures Object.is(this._v.x, old(this.v.x)) */ a(q) {
    this.v.x = q;
    return this;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter string',
    source: `export class C {
  constructor() {
    /** @type {string} */ this.s = 'a';
  }
  get t() {
    return this.s;
  }
  /** @ensures result === 'b' */ a() {
    return this.t;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter and field',
    source: `export class C {
  x = 1;
  get x() {
    return 2;
  }
  /** @ensures result === 2 */ a() {
    return this.x;
  }
}`,
    message: 'Expected a data field, but C.x is an accessor without a single getter',
  },
  {
    name: 'getter defined',
    source: `export class C {
  n = 0;
  constructor() {
    Object.defineProperty(this, 'x', {
      get() {
        return 7;
      },
      set() {},
    });
  }
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'C.x may be redefined as an accessor: m.js writes a property x',
  },
  {
    name: 'getter defined props',
    source: `export class C {
  constructor() {
    Object.defineProperties(this, { x: { get: () => 7, set: () => {} } });
  }
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'C.x may be redefined as an accessor: m.js writes a property x',
  },
  {
    name: 'getter legacy',
    source: `export class C {
  constructor() {
    this.__defineGetter__('x', () => 7);
    this.__defineSetter__('x', () => {});
  }
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'C.x may be redefined as an accessor: m.js writes a property x',
  },
  {
    name: 'proto literal',
    source: `const base = {
  get x() {
    return 7;
  },
  set x(v) {},
};
export class C {
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}
Object.setPrototypeOf(C.prototype, base);`,
    message: 'C.a may be replaced: m.js changes members of C without naming them',
  },
  {
    name: 'computed accessor',
    isolated: true,
    source: `const k = 'x';
export class C {
  get [k]() {
    return 7;
  }
  set [k](v) {}
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'Duplicate or potentially shadowed method in isolated class',
  },
  {
    name: 'literal computed accessor',
    isolated: true,
    source: `export class C {
  get ['x']() {
    return 7;
  }
  set ['x'](v) {}
  /** @param {number} v
   * @ensures Object.is(result, v) */ a(v) {
    this.x = v;
    return this.x;
  }
}`,
    message: 'Accessor C.x cannot be written or listed as a field',
  },
  {
    name: 'method as value',
    source: `export class C {
  x() {
    return 1;
  }
  /** @ensures result === false */ a() {
    return this.x !== this.x;
  }
  /** @ensures result >= 0 || result < 0 || result !== result */ b() {
    return this.x;
  }
}`,
    message: 'C.x may be a method or a computed member of C, not a data field',
  },
  {
    name: 'nested undeclared',
    source: `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export class C {
  constructor() {
    this.d = new I();
  }
  /** @ensures Object.is(result, this.d.c) */ a() {
    return this.d.c;
  }
}`,
    message: 'Cannot tell whether c is a data field of new I(). Declare the field with a class that can be found',
  },
  {
    name: 'union param',
    isolated: true,
    source: `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export class J {
  c = 1;
}
export class C {
  /** @param {I|J} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    message: 'Accessor I.c cannot be written or listed as a field',
  },
  {
    name: 'imported typedef',
    isolated: true,
    source: `/** @typedef {import('./o.js').I} I */ export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}`,
    },
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'pkg import',
    isolated: true,
    source: `import { I } from 'nopkg';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'bit getter',
    isolated: true,
    source: `export class C {
  m = 1;
  get mask() {
    return this.m;
  }
  /** @param {number} v
   * @ensures (this.mask & 1) === (old(this.mask) & 1) */ a(v) {
    this.m = v | 0;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'bit setter',
    isolated: true,
    source: `export class C {
  get mask() {
    return 5;
  }
  set mask(v) {}
  /** @param {number} v
   * @ensures (this.mask & 1) === (v & 1) */ a(v) {
    this.mask = v | 0;
  }
}`,
    message: 'Getter C.mask is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'switch getter',
    isolated: true,
    source: `export class C {
  get x() {
    return 5;
  }
  set x(v) {}
  y = 0;
  /** @param {number} i
   * @param {number} v
   * @requires i === 0
   * @ensures Object.is(this.x, v) */ a(i, v) {
    switch (i) {
      case 0:
        this.x = v;
        break;
      case 1:
        this.y = v;
        break;
      default:
        throw new Error();
    }
    return this;
  }
}`,
    message: 'Getter C.x is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'size of null getter',
    isolated: true,
    source: `export class C {
  get p() {
    return 1;
  }
  y = 0;
  /** @requires (this.p === null)
   * @ensures result === 0 */ a() {
    if (this.p !== null) {
      this.y = 1;
    }
    return 0;
  }
}`,
    message: 'Getter C.p is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'accessor entry inherited',
    isolated: true,
    source: `class B {
  n = 0;
  get x() {
    this.n += 1;
    return this.n;
  }
}
export class C extends B {
  /** @ensures Object.is(result, this.x) */ get y() {
    return this.x;
  }
}`,
    message: 'Getter C.x is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'accessor replaced',
    source: `export class C {
  n = 1;
  /** @ensures Object.is(result, this.n) */ get y() {
    return this.n;
  }
}
Object.defineProperty(C.prototype, 'y', {
  get() {
    return 7;
  },
});`,
    message: 'C.y may be replaced: m.js writes a property y',
  },
  {
    name: 'setter field replaced',
    source: `export class C {
  n = 1;
  y = 3;
  /** @ensures Object.is(result, this.n) */ get y() {
    return this.n;
  }
}`,
    message: 'Duplicate or potentially shadowed method in isolated class',
  },
  {
    name: 'string enum num',
    ext: 'ts',
    source: `enum E {
  A = 'x',
}
export class C {
  e: E = E.A;
  /** @ensures result === false */ a(): boolean {
    return this.e !== this.e;
  }
  /** @ensures result <= 0 || result > 0 || result !== result */ b() {
    return this.e;
  }
}`,
    message:
      'Cannot compare a value whose type may name a number, null or undefined by identity. The verifier cannot establish that E is an object type',
  },
  {
    name: 'js brace',
    source: `export class C { /** @type {bigint} */ a = 1n;
 /** @type {bigint} */
 b = 2n;
 /** @requires this.a > 0 && this.b === 2
  * @ensures result > 0 */
 r() { return this.a / 2; } }`,
    message: 'Put the @type comment of a on its own line',
  },
  {
    name: 'js brace ctor',
    source: `export class C { constructor(){ /** @type {string} */ this.s = 'b'; }
 /** @requires this.s === this.s
  * @ensures result <= 0 || result >= 0 */
 r(){ return this.s; } }`,
    message: 'Put the @type comment of this.s on its own line',
  },
  {
    name: 'perm getter',
    isolated: true,
    source: `export class C {
  n = 1;
  m = 0;
  get v() {
    return this.n;
  }
  /** @returns {C}
   * @reads this.v
   * @writes this.m
   * @ensures Object.is(this.m, this.n)
   * @ensures result === this */ f() {
    this.m = this.v;
    return this;
  }
}`,
    message: 'Undeclared read of this.n in f',
  },
  {
    name: 'getter mutual',
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {number} v
   * @ensures Object.is(result, old(this.a)) */ f(v) {
    const x = this.a;
    this.n = v;
    return this.a - x + x;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter capture',
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {number} v
   * @ensures Object.is(result, this.a) */ f(v) {
    const x = this.a;
    this.n = v;
    return x;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter snapshot',
    isolated: true,
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {number} v
   * @snapshot s = this.a
   * @ensures Object.is(s, this.a)
   * @ensures result === this */ f(v) {
    this.n = v;
    return this;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter branch',
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {number} v
   * @ensures Object.is(this.a, v) || Object.is(this.a, old(this.a) + 1)
   * @ensures result === this */ f(v) {
    if (v > 0) {
      this.n = v;
    } else {
      this.n = 7;
    }
    return this;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter nullable',
    source: `export class C {
  constructor() {
    /** @type {number|null} */
    this.n = null;
  }
  get a() {
    return this.n;
  }
  /** @ensures result === false */ f() {
    return this.a === null;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter div zero',
    source: `export class C {
  n = 0;
  get a() {
    return 1 / this.n;
  }
  /** @requires this.n === 0
   * @ensures Object.is(result, Infinity) */ f() {
    return this.a;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'getter numeric return',
    source: `export class C {
  n = 300;
  /** @returns {uint8} */
  get a() {
    return this.n;
  }
  /** @ensures result <= 255 */ f() {
    return this.a;
  }
}`,
    message:
      'The result type uint8 of getter C.a is not checked, because the getter has no contract. Add one, such as @ensures true, or use number',
  },
  {
    name: 'static getter',
    source: `export class C {
  a = 1;
  static get a() {
    return 2;
  }
  /** @ensures result === 2 */ f() {
    return this.a;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'alias param',
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {C} o
   * @param {number} v
   * @ensures Object.is(result, v) */ f(o, v) {
    this.n = v;
    return o.a;
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'arg getter',
    isolated: true,
    source: `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export class C {
  /** @param {number} x */
  h(x) {
    return x;
  }
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ f(p) {
    return this.h(p.c);
  }
}`,
    message: 'Getter I.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'local nested',
    isolated: true,
    source: `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export class C {
  constructor() {
    /** @type {I} */
    this.d = new I();
  }
  /** @ensures Object.is(result, this.d.c) */ f() {
    const d = this.d;
    return d.c;
  }
}`,
    message: 'Getter I.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'scratch getter',
    isolated: true,
    source: `class V {
  constructor() {
    this.x = 0;
  }
  get y() {
    return 7;
  }
  set y(v) {}
}
/** @scratch */
const s = new V();
export class C {
  /** @param {number} v
   * @ensures Object.is(result, v) */ f(v) {
    s.y = v;
    return s.y;
  }
}`,
    message: 'Accessor V.y cannot be written or listed as a field',
  },
  {
    name: 'helper getter',
    isolated: true,
    source: `/** @param {number} a */ function id(a) {
  return a;
}
export class C {
  n = 0;
  get c() {
    return this.n;
  }
  /** @param {number} v
   * @ensures Object.is(result, old(this.c)) */ f(v) {
    this.n = v;
    return id(this.c);
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'local const',
    isolated: true,
    source: `const K = 5;
export class C {
  get a() {
    return K;
  }
  /** @param {number} K
   * @ensures Object.is(result, K) */ f(K) {
    return this.a;
  }
}`,
    message: 'Getter C.a is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'array len getter',
    isolated: true,
    source: `class L {
  n = 0;
  get length() {
    this.n += 1;
    return this.n;
  }
}
export class C {
  constructor() {
    /** @type {L} */
    this.l = new L();
  }
  /** @ensures Object.is(result, this.l.length) */ f() {
    return this.l.length;
  }
}`,
    message: 'Getter L.length is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'param store method',
    isolated: true,
    source: `export class C {
  constructor() {
    this.k = 1;
  }
  f2() {}
  /** @param {number} v
   * @ensures Object.is(this.f2, v)
   * @ensures result === this */ f(v) {
    this.f2 = v;
    return this;
  }
}`,
    message: 'C.f2 may be a method or a computed member of C, not a data field',
  },
  {
    name: 'eval fn',
    isolated: true,
    source: `/** @param {number} n
 * @ensures result === 1 */ export function f(n) {
  return 1;
}
export function g() {
  eval('f = () => 2');
}`,
    message:
      'eval is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function',
  },
  {
    name: 'setter entry',
    source: `export class C {
  n = 0;
  /** @param {number} v
   * @ensures Object.is(this.n, v) */ set x(v) {
    this.n = v;
  }
  constructor() {
    Object.defineProperty(this, 'n', { get: () => 3, set: () => {} });
  }
}`,
    message: 'C.n may be redefined as an accessor: m.js writes a property n',
  },
  {
    name: 'invariant getter bad',
    source: `/** @invariant this.size <= 10 */
export class C {
  n = 0;
  get size() {
    return this.n;
  }
  constructor() {
    this.n = 0;
  }
  /** @param {number} v
   * @requires v <= 11
   * @ensures result === this */ f(v) {
    this.n = v;
    return this;
  }
}`,
    verified: ['C.get.size', 'C.constructor'],
    message: 'Precondition failed calling C invariant at exit',
  },
  {
    name: 'sub extends two',
    isolated: true,
    source: `export class A {
  h() {
    return 1;
  }
  /** @ensures result === 1 */ f() {
    return this.h();
  }
}
class B extends A {}
export class D extends B {
  h() {
    return 2;
  }
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'sub expr',
    isolated: true,
    source: `export class A {
  h() {
    return 1;
  }
  /** @ensures result === 1 */ f() {
    return this.h();
  }
}
export const D = class extends A {
  h() {
    return 2;
  }
};`,
    message: 'A.h is overridden in a class expression',
  },
  {
    name: 'sub entry',
    isolated: true,
    source: `export class A {
  /** @ensures result === 1 */ f() {
    return 1;
  }
  /** @ensures result === 1 */ g() {
    return this.f();
  }
}
export class D extends A {
  f() {
    return 2;
  }
}`,
    verified: ['A.f'],
    message: 'A.f is overridden in D, where it has no contract. Give it one to check it against A.f',
  },
  {
    name: 'sub in fn',
    isolated: true,
    source: `export class A {
  h() {
    return 1;
  }
  /** @ensures result === 1 */ f() {
    return this.h();
  }
}
export function mk() {
  class D extends A {
    h() {
      return 2;
    }
  }
  return new D();
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'js sub',
    source: `export class A {
  /** @returns {number} */ h() {
    return 1;
  }
  /** @returns {number}
   * @ensures result === 1 */ f() {
    return this.h();
  }
}
export class D extends A {
  h() {
    return 2;
  }
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'js sub fn',
    source: `export class A {
  /** @returns {number} */ h() {
    return 1;
  }
  /** @returns {number}
   * @ensures result === 1 */ f() {
    return this.h();
  }
}
export function mk() {
  class D extends A {
    h() {
      return 2;
    }
  }
  return new D();
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'js sub getter',
    source: `export class A {
  n = 1;
  get v() {
    return this.n;
  }
  /** @returns {number}
   * @ensures Object.is(result, this.n) */ f() {
    return this.v;
  }
}
export class D extends A {
  get v() {
    return 9;
  }
}`,
    message: 'A.v is overridden in D',
  },
  {
    name: 'ts sub',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class D extends A {
  h() {
    return 2;
  }
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts sub expr',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export const D = class D extends A {
  h() {
    return 2;
  }
};`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts sub fn',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export function mk() {
  class D extends A {
    h() {
      return 2;
    }
  }
  return new D();
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts sub entry',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
  /** @ensures result === 1 */ g(): number {
    return this.f();
  }
}
export class D extends A {
  f() {
    return 2;
  }
}`,
    verified: ['A.f'],
    message: 'A.f is overridden in D, where it has no contract. Give it one to check it against A.f',
  },
  {
    name: 'ts sub field',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class D extends A {
  constructor() {
    super();
    this.h = () => 2;
  }
}`,
    message: 'A.h may be replaced: m.ts writes a property h',
  },
  {
    name: 'ts mixin',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export const mix = (B: new () => A) =>
  class extends B {
    h() {
      return 2;
    }
  };`,
    message: 'A.h is overridden in Anonymous',
  },
  {
    name: 'ts sub two',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
class P extends A {}
export class D extends P {
  h() {
    return 2;
  }
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts sub getter',
    ext: 'ts',
    source: `export class A {
  n: number = 1;
  get v(): number {
    return this.n;
  }
  /** @ensures Object.is(result, this.n) */ f(): number {
    return this.v;
  }
}
export class D extends A {
  get v() {
    return 9;
  }
}`,
    message: 'A.v is overridden in D',
  },
  {
    name: 'ts sub computed',
    ext: 'ts',
    source: `const k = 'h';
export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class D extends A {
  [k]() {
    return 2;
  }
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts eval',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export function g() {
  eval('A.prototype.h = () => 2');
}`,
    message:
      'eval is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function',
  },
  {
    name: 'lost arr',
    isolated: true,
    source: `export class C { constructor() { /** @type {number[]} */ this.e = [1,2]; }
/** @returns {number}
 * @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Expected float64, got object',
  },
  {
    name: 'no arr',
    isolated: true,
    source: `export class C { constructor() {
 this.e = [1,2]; }
/** @returns {number}
 * @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Expected float64, got object',
  },
  {
    name: 'no str',
    isolated: true,
    source: `export class C { constructor() {
 this.e = 'b'; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'no str d',
    source: `export class C { constructor() {
 this.e = 'b'; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'no str field',
    source: `export class C { e = 'b';
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'no obj',
    isolated: true,
    source: `export class C { constructor() {
 this.e = {}; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Field e holds {}, which is not a number. Declare its type',
  },
  {
    name: 'str param',
    isolated: true,
    source: `export class C {
 /** @param {string} v */
 constructor(v) {
 this.e = v; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Expected string, got float64',
  },
  {
    name: 'late str',
    isolated: true,
    source: `export class C { constructor() {
 this.e = 0; }
 set(){ this.e = 'b'; return this; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'undef',
    isolated: true,
    source: `export class C { constructor() {
 this.e = undefined; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Field e holds undefined, which is not a number. Declare its type',
  },
  {
    name: 'bare',
    isolated: true,
    source: `export class C { e;
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: 'Field e is undefined until something assigns it. Declare its type',
  },
  {
    name: 'inh str',
    isolated: true,
    source: `class B { constructor() { this.e = 'b'; } } export class C extends B {
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'nested str',
    isolated: true,
    source: `class B { constructor() { this.e = 'b'; } } export class C {
 constructor() {
 /** @type {B} */
 this.d = new B(); }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.d.e; } }`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'default import getter',
    isolated: true,
    source: `import I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `export default class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}`,
    },
    message: 'Getter I.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'default exported name getter',
    isolated: true,
    source: `import I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `class J {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export default J;`,
    },
    message: 'Getter I.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'default exported expression',
    isolated: true,
    source: `import I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `export default (class {
  get c() {
    return 1;
  }
});`,
    },
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'not exported',
    isolated: true,
    source: `import { I } from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}`,
    },
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'missing export',
    isolated: true,
    source: `import { I } from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: { 'o.js': `export const x = 1;` },
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'namespace import',
    isolated: true,
    source: `import * as I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: { 'o.js': `export const x = 1;` },
    message: 'Cannot resolve I, so c may be an accessor',
  },
  {
    name: 'side effect import',
    isolated: true,
    source: `import './o.js';
export class C {
  /** @param {Missing} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}
class Z {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}`,
    extra: { 'o.js': `export const x = 1;` },
    message: 'c is an accessor of Z. Declare the class of the object it is read from',
  },
  {
    name: 'jsdoc import',
    isolated: true,
    source: `/** @import {I} from './o.js' */
const zz = 1;
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `export class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}`,
    },
    message: 'Getter I.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'class union',
    isolated: true,
    source: `class Once {}
export class C {
  constructor() {
    /** @type {(Once|Repeat)} */
    this.mode = new Once();
  }
  /** @ensures result <= 0 || result >= 0 || result !== result */ f() {
    return this.mode;
  }
}`,
    message:
      'Field mode has the type (Once|Repeat), which is not modeled as a number. If it lists numeric constants, import their names with `import` or `@import`',
  },
  {
    name: 'parenthesized string',
    isolated: true,
    source: `export class C {
  constructor() {
    this.e = 'b';
  }
  /** @ensures result <= 0 || result >= 0 || result !== result */ f() {
    return this.e;
  }
}`,
    message: "Field e holds 'b', which is not a number. Declare its type",
  },
  {
    name: 'reference getter',
    isolated: true,
    source: `class V {
  constructor() {
    this.x = 0;
  }
}
export class C {
  constructor() {
    /** @type {V} */
    this.v = new V();
  }
}
export class D extends C {
  get v() {
    return new V();
  }
  /** @param {V} q
   * @ensures this.v === q */ set(q) {
    this.v = q;
    return this;
  }
}`,
    message: 'Getter D.v is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'intrinsic assigned',
    isolated: true,
    source: `parseFloat = () => 1;
/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ export function f(n) {
  return 1;
}`,
    message: 'Shadowed intrinsics are unsupported. This may replace parseFloat or one of its members',
  },
  {
    name: 'destruct default',
    isolated: true,
    source: `export class Q {
  constructor() {
    [this.a = 1] = [() => 2];
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'shorthand write',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */ export function re(n) {
  return 1;
}
({ re } = { re: () => 2 });`,
    message: 're is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'define props method',
    isolated: true,
    source: `export class Q {
  constructor() {
    Object.defineProperties(this, { a() {}, ['a']: { value: () => 2 } });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'assign call',
    isolated: true,
    source: `const me = (x) => x;
export class Q {
  constructor() {
    Object.assign(this, { a: () => 2 });
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  {
    name: 'getter of union',
    isolated: true,
    source: `class I {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
class J {
  n = 0;
  get c() {
    this.n += 1;
    return this.n;
  }
}
export class C {
  /** @param {I|J} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    message: 'Accessor I.c cannot be written or listed as a field',
  },
  {
    name: 'getter itself',
    isolated: true,
    source: `export class C {
  get a() {
    return this.a;
  }
  /** @ensures result === 1 */ f() {
    return this.a;
  }
}`,
    message: 'Getter C.a reads itself',
  },
  {
    name: 'scratch setter',
    isolated: true,
    source: `class V {
  constructor() {
    this.x = 0;
  }
  get y() {
    return 7;
  }
  set y(v) {}
  set(v) {
    this.y = v;
    return this;
  }
}
/** @scratch */
const s = new V();
export class C {
  /** @param {number} v
   * @ensures Object.is(result, v) */ f(v) {
    s.set(v);
    return s.y;
  }
}`,
    message: 'Expected a parameter with a supported JSDoc type',
  },
  {
    name: 'lost type without braces',
    isolated: true,
    source: `export class C { constructor() { /** @type string */ this.e = 0; }
 /** @ensures Object.is(result, this.e) */
 f() { return this.e; } }`,
    message: 'Put the @type comment of this.e on its own line',
  },
  {
    name: 'decorated base',
    ext: 'ts',
    source: `function d(x: any) {
  return x;
}
@d
class I {
  c: number = 1;
}
export class C {
  /** @ensures Object.is(result, p.c) */ a(p: I): number {
    return p.c;
  }
}`,
    verified: ['d'],
    message:
      'Cannot resolve I, so c may be an accessor. In TypeScript, a method can only use a class without decorators, computed names, static blocks, parameter properties and optional fields',
  },
  {
    name: 'ts default and namespace',
    ext: 'ts',
    source: `import D from './o.js';
import * as N from './o.js';
import './o.js';
export class C {
  /** @ensures Object.is(result, p.c) */ a(p: D): number {
    return p.c;
  }
}`,
    extra: {
      'o.ts': `export default class D {
  get c(): number {
    return 1;
  }
}`,
    },
    message: 'Getter D.c is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'ts method interface',
    ext: 'ts',
    source: `interface P {
  x(): number;
}
export class C {
  /** @ensures Object.is(result, p.x) */ c(p: P) {
    return p.x;
  }
}`,
    message: 'Cannot resolve P, so x may be an accessor',
  },
  {
    name: 'ts readonly accessor defined',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
class B {
  x: number = 1;
  /** @ensures Object.is(result, this.x) */ g(): number {
    return this.x;
  }
}
Object.defineProperty(B.prototype, 'x', { get: () => 3 });
Object.defineProperty(A.prototype, (() => 'x')(), { get: () => 3 });`,
    message: 'A.f may be replaced: m.ts changes members of A without naming them',
  },
  {
    name: 'ts class reassigned',
    ext: 'ts',
    source: `export let R: any;
class Q {
  /** @ensures result === 1 */ a(): number {
    return 1;
  }
}
// @ts-ignore
Q = class {
  a() {
    return 2;
  }
};
R = Q;`,
    message: 'Q is assigned or declared again in this file, so its declaration may not run',
  },
  {
    name: 'ts derived field',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class D extends A {
  h = () => 2;
}`,
    message: 'A.h is overridden in D',
  },
  {
    name: 'ts derived namespace',
    ext: 'ts',
    source: `import * as N from './o.js';
export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class D extends N.B {
  h() {
    return 2;
  }
}`,
    extra: { 'o.ts': `export class B {}` },
    message: 'Cannot resolve N.B, the base class of D, which may redefine its members',
  },
  {
    name: 'union pure getter',
    isolated: true,
    source: `class I {
  constructor() {
    this.n = 1;
  }
  get c() {
    return this.n;
  }
}
class J {
  constructor() {
    this.n = 1;
  }
  get c() {
    return this.n + 1;
  }
}
export class C {
  /** @param {I|J} p
   * @ensures Object.is(result, p.n) */ a(p) {
    return p.c;
  }
  mk() {
    return new J();
  }
}`,
    message: 'Accessor I.c cannot be written or listed as a field',
  },
  {
    name: 'union pure getter write',
    isolated: true,
    source: `class I {
  constructor() {
    this.n = 1;
  }
  get c() {
    return this.n;
  }
}
class J {
  constructor() {
    this.n = 1;
  }
  get c() {
    return this.n + 1;
  }
}
export class C {
  k = 0;
  /** @param {I|J} p
   * @ensures Object.is(this.k, p.n)
   * @ensures result === this */ a(p) {
    this.k = p.c;
    return this;
  }
  mk() {
    return new J();
  }
}`,
    message: 'Accessor I.c cannot be written or listed as a field',
  },
  {
    name: 'scratch object setter',
    isolated: true,
    source: `class V {
  constructor() {
    this.x = 0;
  }
  get y() {
    return 7;
  }
  set y(v) {}
  /** @param {number} v */ put(v) {
    this.y = v;
    return this;
  }
}
/** @scratch */
const s = new V();
export class C {
  k = 0;
  /** @param {number} v
   * @ensures Object.is(this.k, v)
   * @ensures result === this */ f(v) {
    s.put(v);
    this.k = s.y;
    return this;
  }
}`,
    message: 'Accessor V.y cannot be written or listed as a field',
  },
  {
    name: 'decorated class in javascript',
    isolated: true,
    source: `const d = (x) => x;
@d
class I {
  constructor() {
    this.c = 1;
  }
}
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    message: 'Decorated class I is unsupported in isolated mode',
  },
  {
    name: 'default class method replaced',
    isolated: true,
    source: `export default class {
  constructor() {
    this.a = () => 2;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Expected a contract on a function or instance method',
  },
  {
    name: 'cast string',
    isolated: true,
    source: `export class C {
  constructor() {
    this.e = /** @type {any} */ ('b');
  }
  /** @ensures result <= 0 || result >= 0 || result !== result */ f() {
    return this.e;
  }
}`,
    message: "Field e holds ('b'), which is not a number. Declare its type",
  },
  {
    name: 'parenthesized path',
    isolated: true,
    source: `class I {
  get mask() {
    return 5;
  }
  set mask(v) {}
}
export class C {
  constructor() {
    /** @type {I} */
    this.d = new I();
  }
  /** @param {number} v
   * @ensures ((this.d).mask & 1) === (v & 1) */ a(v) {
    this.d.mask = v | 0;
  }
}`,
    message: 'Getter I.mask is not a single return of an expression over fields, so it cannot be expanded',
  },
  {
    name: 'ts getter with a type assertion',
    ext: 'ts',
    source: `class O {
  x: number = 1;
  get y(): number {
    return this.x as number;
  }
}
export class C {
  /** @ensures Object.is(result, p.x + 1) */ a(p: O): number {
    return p.y;
  }
  mk(): O {
    return new O();
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'ts getter with a sum of a type assertion',
    ext: 'ts',
    source: `class O {
  x: number = 1;
  get y(): number {
    return (this.x as number) + 1;
  }
}
export class C {
  /** @ensures Object.is(result, p.x) */ a(p: O): number {
    return p.y;
  }
  mk(): O {
    return new O();
  }
}`,
    message: 'Postcondition failed',
  },
  {
    name: 'computed descriptor',
    isolated: true,
    source: `const k = 'get';
export class C {
  constructor() {
    Object.defineProperty(this, 'x', { [k]: () => 7 });
  }
  /** @ensures Object.is(result, this.x) */ a() {
    return this.x;
  }
}`,
    message: 'C.x may be redefined as an accessor: m.js writes a property x',
  },
  {
    name: 'destructured method default',
    isolated: true,
    source: `export class Q {
  constructor() {
    [[this.a]] = [[() => 2]];
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    message: 'Q.a may be replaced: m.js writes a property a',
  },
  ...(
    [
      ['field', named('One', 'this.one.v'), cannotResolve('One', 'v')],
      ['parameter', named('One', 'p.v'), cannotResolve('One', 'v')],
      ['union', named('One|Two', 'p.v'), cannotResolve('One', 'v')],
      ['contract only', named('One', 'p.v', { result: '1' }), cannotResolve('One', 'v')],
      [
        'getter found by @import',
        named('One', 'p.v', { before: importOne }),
        'Getter One.v is not a single return of an expression over fields, so it cannot be expanded',
      ],
      ['wrong claim with @import', named('One', 'p.w', { before: importOne, result: '2' }), 'Postcondition failed'],
      [
        'type from an import() alias',
        named('One', 'p.w', { before: "/** @typedef {import('./o.js').One} One */" }),
        'Cannot resolve One, so w may be an accessor',
      ],
      ['browser method', named('GainNode', 'p.connect'), cannotResolve('GainNode', 'connect')],
      ['project class with the name of a browser type', named('Node', 'p.uuid'), cannotResolve('Node', 'uuid')],
      ['other member of a typed array', named('TypedArray', 'p.count'), cannotResolve('TypedArray', 'count')],
    ] as const
  ).map(([name, source, message]) => ({
    name: `unresolved name: ${name}`,
    isolated: true,
    source,
    extra: { 'o.js': one },
    message,
  })),
];

test.each(falseClaims)('does not verify: $name', async (item) => {
  const report = await check(item);
  expect(report.verified).toEqual(item.verified ?? []);
  expect(report.diagnostics.map((d) => d.message)).toContain(item.message);
});

const trueClaims: (Case & { verified: string[] })[] = [
  ...(
    [
      ['data of a class found by @import', named('One', 'p.w + this.one.w', { before: importOne })],
      ['renamed @import', named('T', 'p.w', { before: "/** @import { One as T } from './o.js' */" })],
      ['no read through it', named('One', '1')],
      ['typedef', named('P', 'p.w', { before: '/** @typedef {{ w: number }} P */' })],
      ['browser type', named('GainNode', 'this.one.gain.value + p.channelCount')],
      ['length of a typed array', named('TypedArray', 'p.length')],
    ] as const
  ).map(([name, source]) => ({
    name: `unresolved name: ${name}`,
    isolated: true,
    source,
    extra: { 'o.js': one },
    verified: ['H.read'],
  })),
  ...instances.map(([name, source]) => ({
    name: `instance: ${name}`,
    isolated: true,
    source: source.replace('V', 'new One()'),
    verified: ['H.read'],
  })),
  {
    name: 'values that may be instances',
    isolated: true,
    source: arrayOfInstances(
      '[new Sub()]',
      `/** @param {One} o */
  add(o) { this.list.push(o); }
  /** @param {One} o */
  addSub(o) { this.subs.push(o, Object.assign(new Sub(), { q: 1 })); this.list = this.subs; }
  addUntyped(o) { this.list.push(o, /** @type {One} */ (this.shape)); }
  /** @template {Sub} T
   * @param {T} t */
  addAny(t) { this.list.push(t); }
  addDerived() { this.list.push(new Mixed()); }`,
      `/** @param {One | { v: number }} o */
function f(o) {}
f({ v: 1 });
/** @template {new (...args: any[]) => {}} T
 * @param {T} Base */
function mix(Base) { return class extends Base {}; }
class Mixed extends mix(One) {}`,
      `/** @type {Array<Sub>} */
    this.subs = [];
    /** @type {{ v: number, get: () => number }} */
    this.shape = ${literalOne};
    Object.defineProperties(this, {
      /** @type {One} */ two: { get() { return new One(); } },
      /** @type {One} */ three: { value: new One() } });`,
    ),
    verified: ['H.read'],
  },
  {
    name: 'getter value under a precondition',
    source: `export class Temp {
  f = 0;
  get doubled() {
    return this.f * 2;
  }

  /**
   * @returns {number}
   * @requires this.f === 1
   * @ensures result === 2
   */
  read() {
    return this.doubled;
  }
}`,
    verified: ['Temp.read'],
  },
  {
    name: 'ok nested getter',
    isolated: true,
    source: `class A {
  constructor() {
    this.n = 1;
  }
  get b() {
    return this.n;
  }
}
export class C {
  constructor() {
    /** @type {A} */ this.a = new A();
  }
  /** @param {number} v
   * @ensures Object.is(result, v)
   * @ensures Object.is(this.a.b, v) */ f(v) {
    this.a.n = v;
    return this.a.b;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok param getter',
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @param {C} o
   * @returns {number}
   * @ensures Object.is(result, o.n) */ f(o) {
    return o.a;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok ts getter',
    ext: 'ts',
    source: `export class Cart {
  quantity: number = 1;
  price: number = 5;
  get total(): number {
    return this.quantity * this.price;
  }
  /** @ensures Object.is(result, quantity * this.price) */ setQuantity(quantity: number): number {
    this.quantity = quantity;
    return this.total;
  }
}`,
    verified: ['Cart.setQuantity'],
  },
  {
    name: 'ok unused setter',
    source: `export class Temp {
  f = 0;
  get f2() {
    return 5;
  }
  set f2(v) {}
  /** @param {number} v
   * @ensures result === this
   * @ensures Object.is(this.f, v) */ put(v) {
    this.f = v;
    return this;
  }
}`,
    verified: ['Temp.put'],
  },
  {
    name: 'ok base field',
    isolated: true,
    source: `class Base {
  constructor() {
    this.x = 7;
  }
}
export class D extends Base {
  /** @param {number} v
   * @ensures result === this
   * @ensures Object.is(this.x, v) */ put(v) {
    this.x = v;
    return this;
  }
}`,
    verified: ['D.put'],
  },
  {
    name: 'ok ctor field',
    source: `export class Q {
  constructor() {
    this.b = 2;
  }
  /** @returns {number}
   * @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok string',
    isolated: true,
    source: `/** @param {int} n
 * @returns {string}
 * @requires n === 7
 * @ensures result === "7" */
export function m1(n) {
  return String(n);
}`,
    verified: ['m1'],
  },
  {
    name: 'ok function',
    isolated: true,
    source: `/** @param {number} n
 * @returns {number}
 * @ensures result === 1 */
export function re(n) {
  return 1;
}
export let other = 0;
other = 2;`,
    verified: ['re'],
  },
  {
    name: 'ok index write',
    isolated: true,
    source: `export class Q {
  /** @param {number} n
   * @returns {number}
   * @ensures Object.is(result, n) */ a(n) {
    return n;
  }
  /** @param {Array<number>} list
   * @param {string} i */ fill(list, i) {
    list[i] = 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok instance method return',
    isolated: true,
    source: `export class Q {
  constructor(r) {
    this.r = 0;
    return this.set(r);
  }
  set(r) {
    this.r = r;
    return this;
  }
  /** @param {number} r
   * @returns {Q}
   * @ensures Object.is(this.r, r)
   * @ensures result === this */ put(r) {
    this.r = r;
    return this;
  }
}`,
    verified: ['Q.put'],
  },
  {
    name: 'ts ok',
    ext: 'ts',
    source: `import type { P } from './p.js';
interface V {
  x: number;
  y?: number;
}
export class C {
  n: number = 1;
  /** @param o
   * @ensures Object.is(result, o.x) */ b(o: V): number {
    return o.x;
  }
  /** @ensures Object.is(result, p.x) */ c(p: P): number {
    return p.x;
  }
}`,
    extra: {
      'p.ts': `export interface P {
  x: number;
  s: string;
}`,
    },
    verified: ['C.b', 'C.c'],
  },
  {
    name: 'js ok',
    isolated: true,
    source: `import { V } from './v.js';
export class C {
  /** @param {V} o
   * @ensures Object.is(result, o.x) */ b(o) {
    return o.x;
  }
}`,
    extra: {
      'v.js': `export class V {
  constructor() {
    this.x = 1;
  }
}`,
    },
    verified: ['C.b'],
  },
  {
    name: 'ok getter',
    source: `export class C {
  q = 1;
  p = 5;
  get total() {
    return this.q * this.p;
  }
  /** @param {number} q
   * @returns {number}
   * @ensures Object.is(result, q * this.p)
   * @ensures Object.is(this.total, result) */ set(q) {
    this.q = q;
    return this.total;
  }
}`,
    verified: ['C.set'],
  },
  {
    name: 'ok bool',
    source: `export class C {
  n = 1;
  get pos() {
    return this.n > 0;
  }
  /** @returns {boolean}
   * @ensures result === (this.n > 0) */ f() {
    return this.pos;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok nested',
    source: `export class C {
  n = 1;
  get a() {
    return this.n * 2;
  }
  get b() {
    return this.a;
  }
  /** @returns {number}
   * @ensures Object.is(result, this.n * 2) */ f() {
    return this.b;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok bind',
    source: `export class C {
  constructor() {
    this.f = this.f.bind(this);
  }
  /** @returns {number}
   * @ensures result === 1 */ f() {
    return 1;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok base accessor',
    isolated: true,
    source: `class B {
  constructor() {
    this.n = 1;
  }
  get v() {
    return this.n;
  }
}
export class C extends B {
  /** @returns {number}
   * @ensures Object.is(result, this.n) */ f() {
    return this.v;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok permission',
    isolated: true,
    source: `export class C {
  n = 1;
  m = 0;
  get v() {
    return this.n;
  }
  /** @returns {C}
   * @reads this.n
   * @writes this.m
   * @ensures Object.is(this.m, this.n)
   * @ensures result === this */ f() {
    this.m = this.v;
    return this;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ts unrelated',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
class P {
  h() {
    return 3;
  }
}
export class D extends P {
  h() {
    return 2;
  }
}`,
    verified: ['A.f'],
  },
  {
    name: 'ok num',
    isolated: true,
    source: `export class C { constructor() {
 this.e = -1; }
/** @ensures result <= 0 || result >= 0 || result !== result */
 f() { return this.e; } }`,
    verified: ['C.f'],
  },
  {
    name: 'ok default import',
    isolated: true,
    source: `import I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `export default class I {
  constructor() {
    this.c = 1;
  }
}`,
    },
    verified: ['C.a'],
  },
  {
    name: 'ok default exported name',
    isolated: true,
    source: `import I from './o.js';
export class C {
  /** @param {I} p
   * @ensures Object.is(result, p.c) */ a(p) {
    return p.c;
  }
}`,
    extra: {
      'o.js': `class J {
  constructor() {
    this.c = 1;
  }
}
export default J;`,
    },
    verified: ['C.a'],
  },
  {
    name: 'ok constant union',
    isolated: true,
    source: `const Once = 1, Repeat = 2;
export class C {
  constructor() {
    /** @type {(Once|Repeat)} */
    this.mode = 1;
  }
  /** @param {number} m
   * @ensures Object.is(this.mode, m)
   * @ensures result === this */ set(m) {
    this.mode = m;
    return this;
  }
}`,
    verified: ['C.set'],
  },
  {
    name: 'ok return this',
    isolated: true,
    source: `export class C {
  constructor() {
    this.x = 1;
    return this;
  }
  /** @ensures Object.is(result, this.x) */ f() {
    return this.x;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ok reflect get',
    isolated: true,
    source: `export class Q {
  k() {
    return Reflect.ownKeys(this);
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok parenthesized getter',
    isolated: true,
    source: `export class C {
  n = 1;
  get a() {
    return this.n;
  }
  /** @ensures Object.is(result, this.n) */ f() {
    return this.a;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'quoted field',
    isolated: true,
    source: `export class C {
  /** @type {string} */
  [Symbol.iterator] = 'b';
  e = 0;
  /** @ensures Object.is(result, this.e) */ f() {
    return this.e;
  }
}`,
    verified: ['C.f'],
  },
  {
    name: 'ts imported interface',
    ext: 'ts',
    source: `import type { P } from './p.js';
export class C {
  /** @ensures Object.is(result, p.x) */ c(p: P): number {
    return p.x;
  }
}`,
    extra: {
      'p.ts': `import type { uint8 } from '@verifyscript/core';
export interface P {
  x: number;
  s: 'a' | 'b';
  n: 1;
  u: uint8;
}`,
    },
    verified: ['C.c'],
  },
  {
    name: 'ts overloads',
    ext: 'ts',
    source: `export class A {
  h(): number {
    return 1;
  }
  /** @ensures result === 1 */ f(): number {
    return this.h();
  }
}
export class Z {
  k(a: number): number;
  k(a: string): string;
  k(a: any): any {
    return a;
  }
}`,
    verified: ['A.f'],
  },
  {
    name: 'helper only arrays',
    isolated: true,
    source: `function fill(list, k) {
  list[k] = 1;
}
export const go = () => fill([], 'a');
export class Q {
  constructor() {}
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'numeric index',
    isolated: true,
    source: `function put(q, n) {
  for (let i = 0; i < n; i++) q[i] = 1;
}
export class Q {
  constructor() {
    put(this, 3);
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'key number param',
    isolated: true,
    source: `/** @param {number} i */
function put(q, i) {
  q[i] = 1;
}
export class Q {
  constructor() {
    put(this, 0);
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'dictionary',
    isolated: true,
    source: `const table = {};
export function add(k) {
  table[k] = 1;
}
export class Q {
  constructor() {
    this.map = {};
    this.map[String(1)] = 1;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'function returns table',
    isolated: true,
    source: `function get() {
  const t = {};
  return t;
}
export class Q {
  constructor() {
    const s = get();
    s[String(1)] = 1;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'field numeric key',
    isolated: true,
    source: `export class Q {
  constructor() {
    this.i = 0;
    const l = {};
    l.x = this;
    this[this.i] = () => 2;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'math key',
    isolated: true,
    source: `export class Q {
  constructor() {
    this[Math.floor(1.5)] = () => 2;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'clone fields',
    isolated: true,
    source: `export class Q {
  constructor() {}
  clone() {
    return Object.assign(new this.constructor(), this);
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok field table',
    isolated: true,
    source: `export class Q {
  constructor() {
    this.table[String(1)] = 1;
  }
  table = {};
  empty;
  clear() {
    this.table = {};
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok prefix key',
    isolated: true,
    source: `export class Q {
  constructor() {
    let i = 0;
    this[++i] = () => 2;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok cycles',
    isolated: true,
    source: `function make(n) {
  const t = {};
  return n ? make(n - 1) : t;
}
function loop() {
  return loop();
}
export class Q {
  constructor() {
    let s = {};
    let r = s;
    s = r;
    s[String(1)] = 1;
    const f = loop;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok function cycle',
    isolated: true,
    source: `function make() {
  return make();
}
export class Q {
  constructor() {
    const s = make();
    if (this.never) s[String(1)] = 1;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok float array',
    isolated: true,
    source: `export class Q {
  constructor() {
    const p = new Float64Array(2);
    p[String(1)] = 1;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'ok slice',
    isolated: true,
    source: `export class Q {
  constructor() {
    const p = [1, 2].slice();
    p[String(1)] = 1;
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
  {
    name: 'helper missing argument',
    isolated: true,
    source: `function put(k, q) {
  if (q) q[k] = 1;
}
export class Q {
  constructor() {
    put('a');
    put('b', {});
  }
  /** @ensures result === 1 */ a() {
    return 1;
  }
}`,
    verified: ['Q.a'],
  },
];

test.each(trueClaims)('verifies: $name', async (item) => {
  expect((await check(item)).verified).toEqual(item.verified);
});

test.each([
  ['js', '@param {One} o\n   * @returns {number}\n   * ', '', ''],
  ['ts', '', ': One', ': number'],
])('reports an object literal for an instance at its place in a .%s file', async (ext, comment, type, result) => {
  const literal = '{ get() { return 3; } }';
  const code = (value: string) => `/** ${ext === 'js' ? '@returns {number}\n * ' : ''}@ensures result === 1 */
export function one()${result} { return 1; }
export class One {
  /** ${ext === 'js' ? '@returns {number}\n   * ' : ''}@ensures result === 1 */
  get()${result} { return 1; }
}
export class H {
  use() { return this.read(${value}); }
  /** ${comment}@ensures result === 1 */
  read(o${type})${result} { return o.get(); }
}`;
  const file = join(directory, 'place.' + ext);
  const report = (value: string) => {
    writeFileSync(file, code(value));
    return verify([file]);
  };
  expect(await report('new One()')).toMatchObject({ verified: ['one', 'One.get', 'H.read'], diagnostics: [] });
  expect(await report(literal)).toMatchObject({
    verified: ['one'],
    diagnostics: [{ file, line: ext === 'js' ? 10 : 8, column: 28, message: literalForOne }],
  });
});

test('does not verify an import that has the name of a library type', async () => {
  const file = join(directory, 'library.js');
  writeFileSync(
    file,
    `import { FileList } from './other.js';
/** @param {FileList} files
 * @returns {number}
 * @ensures result >= 0 */
export function count(files) { return files.length; }`,
  );
  const report = await verify([file], { isolated: true, compilerOptions: dom });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Shadowed library type FileList is unsupported in isolated mode');
});

test('an imported library name counts in types, code and contracts but not in prose', async () => {
  const file = join(directory, 'library-uses.js');
  writeFileSync(join(directory, 'uses-other.js'), 'export class FileList {}');
  const run = async (type: string, clause: string, body: string) => {
    writeFileSync(
      file,
      `import { FileList } from './uses-other.js';
/** Takes a FileList.
 * @param {${type}} n
 * @returns {number}
 * @ensures ${clause} */
export function f(n) { ${body} }`,
    );
    return verify([file], { isolated: true, compilerOptions: dom });
  };
  expect((await run('number', 'result === 0', '// FileList\n return 0;')).verified).toEqual(['f']);
  expect((await run('number', 'result === 0', '// FileList\n return 1;')).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  for (const [type, clause, body] of [
    ['typeof FileList', 'result === 0', 'return 0;'],
    ['number', 'result === FileList.length', 'return 0;'],
    ['number', 'result === 0', 'return FileList.length;'],
  ] as const)
    expect((await run(type, clause, body)).diagnostics[0]?.message).toBe(
      'Shadowed library type FileList is unsupported in isolated mode',
    );
});

test.each([
  ['js', '', '/** @param {number} n\n * @returns {number}\n * @ensures Object.is(result, n) */', 'n'],
  ['ts', ': number', '/** @ensures Object.is(result, n) */', 'n: number'],
])('verifies a %s class that has the name of a library type', async (ext, type, doc, parameter) => {
  const file = join(directory, `range-class.${ext}`);
  const source = (body: string) =>
    `export class Range {\n  constructor() { this.end = 0; }\n${ext === 'ts' ? '  end: number;\n' : ''}  ${doc}\n  put(${parameter})${type} { ${body} }\n}\n`;
  writeFileSync(file, source('this.end = n; return this.end;'));
  expect((await verify([file], { compilerOptions: dom })).verified).toEqual(['Range.put']);
  writeFileSync(file, source('this.end = n; return 0;'));
  expect((await verify([file], { compilerOptions: dom })).verified).toEqual([]);
});

test.each([
  ['/** @typedef {number} Num */', 'Num', 'k === k', false],
  ['/** @typedef {number} Num */', 'Num', '!(k !== k)', false],
  ['/** @typedef {number} Num */', 'Num | B', 'k === k', false],
  ['/** @typedef {number | undefined} Num */', 'Num', 'k === k', false],
  ['/** @typedef {number} A */\n/** @typedef {A} Num */', 'Num', 'k === k', false],
  ['/** @typedef {number | B} A */\n/** @typedef {A} Num */', 'Num', 'k === k', false],
  ["/** @typedef {import('./x.js').Num} Num */", 'Num', 'k === k', false],
  ['', 'Number', 'k === k', false],
  ['', 'B', 'k === k', true],
  ['', 'B | C', 'k === k', true],
])('compares by identity only what is no number: %s %s %s', async (alias, type, result, valid) => {
  const file = join(directory, 'identity.js');
  writeFileSync(
    file,
    `${alias}
export class B {
  constructor() { this.n = 0; }
}
export class C {
  constructor() { this.n = 0; }
  /** @param {${type}} k
   * @returns {boolean}
   * @ensures result */
  same(k) { this.n = 1; return ${result}; }
}`,
  );
  for (const isolated of [true, false])
    expect((await verify([file], { isolated })).verified).toEqual(valid ? ['C.same'] : []);
});

test('does not give a class the fields of a library type with the same name', async () => {
  const file = join(directory, 'own-file-list.js');
  writeFileSync(
    file,
    `export class FileList {
  constructor() { this.length = -1; }
}
/** @param {FileList} files
 * @returns {number}
 * @ensures result >= 0 */
export function count(files) { return files.length; }`,
  );
  for (const isolated of [true, false])
    expect((await verify([file], { isolated, compilerOptions: dom })).verified).toEqual([]);
});

const kept = (member: string) => `/** @invariant this.a > 0 */
export class A {
  constructor() { this.a = 1; }
${member}
  /** @ensures result > 0 */
  get() { return this.a; }
}`;

test.each([
  ['a method', '/** @param {number} n */\nset(n) { this.a = n; }'],
  ['a getter', 'get b() { this.a = 0; return 1; }'],
  ['a setter', 'set b(/** @type {number} */ v) { this.a = v; }'],
  ['an async method', 'async s() { this.a = 0; }'],
])('%s without a contract cannot break the class invariant', async (_, member) => {
  const { verified, diagnostics } = await check({ name: 'kept', source: kept(member) });
  expect(verified).toEqual(['A.constructor', 'A.get']);
  expect(diagnostics.map((d) => [d.line, d.message])).toEqual([
    [member.startsWith('/**') ? 5 : 4, 'Precondition failed calling A invariant at exit'],
  ]);
});

test.each([
  ['*s() { this.a = 0; yield 1; }', 4],
  ["'s'() { this.a = 0; }", 4],
  ['/** @param {() => void} f */\ns(f) { f(); }', 5],
])('reports a member that may break the invariant and checks the others: %s', async (member, line) => {
  const { verified, diagnostics } = await check({ name: 'kept', source: kept(member) });
  expect(verified).toEqual(['A.constructor', 'A.get']);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({
    line,
    message: expect.stringMatching(/^Cannot check that this member keeps the class invariant\. /),
  });
});

test('members without a contract that keep the invariant verify', async () => {
  const source = kept(`/** @param {number} n */
  set(n) { if (n > 0) this.a = n; }
  get b() { return this.a; }`);
  const { verified, diagnostics } = await check({ name: 'kept', source });
  expect(diagnostics).toEqual([]);
  expect(verified).toHaveLength(4);
});

const rate = `export class Rate {
  n = 1;
  /** @ensures result === 1 */
  get(): number { return 1; }
}
export class Fast extends Rate {}
export class Cart {
  rate: Rate = new Rate();
  /** @ensures result === 1 */
  read(rate: Rate): number { return rate.get(); }
}
`;
const useRate = "import { Cart, Fast, Rate } from './rate.js';\n";
const literalRate = '{ n: 1, get: () => 3 }';
const classes = ['Rate.get', 'Cart.read'];
async function withRate(code: string, declared = rate) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const files = Object.entries({ 'rate.ts': declared, 'use.ts': useRate + code }).map(([name, text]) => {
    writeFileSync(join(folder, name), text + '\n');
    return join(folder, name);
  });
  const { verified, diagnostics } = await verify(files);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test.each([
  ['a parameter', `new Cart().read(${literalRate});`],
  ['parentheses', `new Cart().read((${literalRate}));`],
  ['as', `new Cart().read(${literalRate} as Rate);`],
  ['satisfies', `new Cart().read(${literalRate} satisfies Rate);`],
  ['a conditional', `const read = (b: boolean) => new Cart().read(b ? new Rate() : ${literalRate});`],
  ['a field', `new Cart().rate = ${literalRate};`],
  ['a class field', `class Other { rate: Rate = ${literalRate}; }`],
  ['a variable', `const r: Rate = ${literalRate};`],
  ['a union with null', `const r: Rate | null = ${literalRate};`],
  ['an optional parameter', `const f = function (r?: Rate) {};\nf(${literalRate});`],
  ['a subclass', `const r: Fast = ${literalRate};`],
  ['an array element', `const r: Rate[] = [${literalRate}];`],
  ['a map', `const m = new Map<string, Rate>([['a', ${literalRate}]]);`],
  ['a result', `function make(): Rate { return ${literalRate}; }`],
  ['Readonly', `const r: Readonly<Rate> = ${literalRate};`],
  ['Pick of every member', `const r: Pick<Rate, 'n' | 'get'> = ${literalRate};`],
  [
    'an interface that extends the class',
    `interface Named extends Rate { name: string }\nconst r: Named = { name: 'a', ...{}, n: 1, get: () => 3 };`,
  ],
])('rejects an object literal in another file for an instance: %s', async (_, code) => {
  const { verified, messages } = await withRate(code);
  // A function that returns the literal keeps its own claims.
  expect(verified.filter((name) => name !== 'make')).toEqual([]);
  expect(messages).toContainEqual(expect.stringMatching(/^(Rate|Fast) is a class, .* not an object literal$/));
});
// TypeScript compares types by shape, so it accepts all of these.
const shapes = `interface Shape { n: number; get(): number }
class Other { n = 1; get(): number { return 3; } }
type Tree = Tree[] | Shape;
export function use(s: Shape, o: Other, r: Rate, all: Shape[], map: Map<string, Shape>, cart: Cart, any: any, fast: Fast) {
`;
test.each([
  ['an interface', 'cart.read(s);'],
  ['an unrelated class', 'cart.read(o);'],
  ['a union', 'const u: Rate | Shape = s;\ncart.read(u);'],
  ['a generic function', 'const id = <T>(x: T) => x;\ncart.read(id(s));'],
  ['a type parameter', 'const f = <T extends Shape>(x: T) => cart.read(x);'],
  ['a field', 'cart.rate = s;'],
  ['a result', 'const f = (): Rate => s;'],
  ['a result of an async function', 'async function f(): Promise<Rate> { return s; }'],
  ['a property', 'const rate = s;\nconst c: { rate: Rate } = { rate };'],
  ['an array', 'const a: readonly Rate[] = all;'],
  ['a spread array', 'const a: Rate[] = [...all];'],
  ['a map', 'const m: Map<string, Rate> = map;'],
  ['an inferred literal', 'const a: Rate[] = [1, 2].map(() => ({ n: 1, get: () => 3 }));'],
])('rejects a value of another type for an instance: %s', async (_, code) => {
  const { verified, messages } = await withRate(`${shapes}${code}\n}`);
  expect(verified.filter((name) => classes.includes(name))).toEqual([]);
  expect(messages).toContainEqual(
    expect.stringMatching(/^Rate is a class, .* must be an object made with new, not a value of type /),
  );
});
test.each([
  ['a subclass', 'cart.read(fast);'],
  ['a base class whose methods the subclass keeps', 'const f: Fast = r;'],
  ['a type parameter', 'const f = <T extends Rate>(x: T) => cart.read(x);'],
  ['Readonly', 'const f = (x: Readonly<Rate>) => cart.read(x);'],
  ['a check', 'if (s instanceof Rate) cart.read(s);'],
  ['a cast', 'cart.read((s) as Rate);'],
  ['any', 'cart.read(any);'],
  ['an interface', 'const x: Shape = r;\nconst y: Rate | Shape = s;'],
  ['a type that contains itself', 'const f = (t: Tree) => { const x: Tree = [t]; return x; };'],
])('accepts for an instance: %s', async (_, code) => {
  expect((await withRate(`${shapes}${code}\n}`)).verified).toEqual(expect.arrayContaining(classes));
});
test('a value of another type counts only for what a checked method uses', async () => {
  const declared = (invariant = '') => `${invariant}
export class Rate { x = 1; }
export class Fast {}
export class Cart {
  /** @ensures Object.is(result, r.x) */
  read(r: Rate): number { return r.x; }
}`;
  const code = (member: string) => `export const use = (cart: Cart, s: { ${member} }) => cart.read(s);`;
  expect((await withRate(code('x: number'), declared())).verified).toEqual(['Cart.read']);
  expect((await withRate(code('get x(): number'), declared())).verified).toEqual([]);
  expect((await withRate(code('x: number'), declared('/** @invariant this.x === 1 */'))).verified).toEqual([]);
});
test('a function that takes the class is checked beside such a literal', async () => {
  const { verified, messages } = await withRate(`function f(r?: Rate) {}\nf(${literalRate});`);
  expect(verified).toEqual(['f']);
  expect(messages).toContainEqual(expect.stringMatching(/^Rate is a class, .* not an object literal$/));
});

test.each([
  ['an instance', 'new Cart().read(new Rate());'],
  ['an instance of a subclass', 'const r: Rate = new Fast();'],
  ['an interface', 'interface Shape { get(): number }\nconst r: Shape = { get: () => 3 };'],
  ['a record', 'const r: { get(): number } = { get: () => 3 };'],
  ['a union with a record', 'const r: Rate | { get(): number } = { get: () => 3 };'],
  ['Pick', "const r: Pick<Rate, 'get'> = { get: () => 3 };"],
  ['Partial', 'const r: Partial<Rate> = { get: () => 3 };'],
  [
    'a method named like a field that a contract reads',
    'class Rope { n(): number { return 1; } }\nconst r: Rope = { n() { return 2; } };',
  ],
  [
    'a class that no checked method uses',
    'class Point { x = 1; norm() { return 1; } }\nconst p: Point = { x: 2, norm: () => 3 };',
  ],
])('accepts beside a checked class: %s', async (_, code) => {
  expect((await withRate(code)).verified).toEqual(classes);
});

test.each([
  ['a generic class', 'export class Rate<T = number> {', 'rate: Rate'],
  ['an abstract class', 'export abstract class Rate {', 'rate: Rate'],
])('rejects an object literal for %s', async (_, declaration, parameter) => {
  const declared = `${declaration}
  /** @ensures result === 1 */
  get(): number { return 1; }
}
export class Fast {}
export class Cart {
  /** @ensures result === 1 */
  read(${parameter}): number { return rate.get(); }
}`;
  expect((await withRate('', declared)).verified).toEqual(classes);
  const { verified, messages } = await withRate('new Cart().read({ get: () => 3 });', declared);
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringMatching(/^Rate is a class, /));
});

test.each([
  ['a method', 'read: new Cart().read'],
  ['a method of the prototype', 'read: Cart.prototype.read'],
  ['a variable', 'read', 'const { read } = new Cart();'],
  ['a spread', '...r', 'const r = { read: new Cart().read };'],
])('rejects an object literal that borrows a checked method: %s', async (_, member, before = '') => {
  const borrowed = (invariant: string, body: string) => `${invariant}
export class Cart {
  w = 1;
  size(): number { return 1; }
  /** @ensures result === 1 */
  read(): number { return ${body}; }
}
export class Rate {}
export class Fast {}`;
  const code = `${before}\nconst c: Cart = { w: 5, size: () => 9, ${member} };`;
  for (const declared of [borrowed('', 'this.size()'), borrowed('/** @invariant this.w === 1 */', 'this.w')]) {
    const { verified, messages } = await withRate(code, declared);
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringMatching(/^Cart is a class, and a checked method uses its member /));
    const own = await withRate('const c: Cart = { w: 5, size: () => 9, read: () => 7 };', declared);
    expect(own.verified).toContain('Cart.read');
  }
});

test('an object literal counts only for what a checked method uses of another object', async () => {
  const box = (invariant = '') => `${invariant}
export class Rate { x = 1; y = 1; }
export class Fast {}
export class Cart {
  w = 1;
  size(): number { return this.w; }
  /** @ensures Object.is(result, r.x) */
  read(r: Rate): number { return r.x; }
  /** @ensures Object.is(result, this.w) */
  twice(): number { return this.size(); }
}`;
  const plain = 'const y = { y: 2 };\nnew Cart().read({ x: 2, y: 2 });\nnew Cart().read({ x: 3, ...y });';
  const all = ['Cart.read', 'Cart.twice'];
  expect((await withRate(plain, box())).verified).toEqual(all);
  // Only `this` uses the methods of the class.
  expect(
    (await withRate('const c: Cart = { w: 1, size: () => 2, read: () => 3, twice: () => 4 };', box())).verified,
  ).toEqual(all);
  const getter = 'new Cart().read({ get x() { return Math.random(); }, y: 2 });';
  for (const [code, invariant] of [
    [getter, ''],
    ["const x = 'x';\nnew Cart().read({ get [x]() { return Math.random(); }, y: 2 });", ''],
    ['new Cart().read({ y: 2 } as Rate);', ''],
    [plain, '/** @invariant this.x === 1 */'],
  ] as const) {
    const { verified, messages } = await withRate(code, box(invariant));
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(
      expect.stringMatching(/^Rate is a class, and a checked method uses its member x, /),
    );
  }
});

const readsPoint = `
export class A {
  /**
   * @param {Point} p
   * @returns {boolean}
   * @ensures result === true
   */
  m(p) { return Object.is(p.x, p.x); }
}`;
const siblings = {
  'Point.js': 'export class Point { constructor() { /** @type {number} */ this.x = 0; } }',
  'index.js': "export { Point } from './getter.js';",
  'getter.js': 'let n = 0;\nexport class Point { get x() { return n++; } }',
  'getters.js': "let n = 0;\nexport const getters = (o) => Object.defineProperty(o, 'x', { get() { return n++; } });",
};

test.each([
  "import { Point } from './index.js';",
  "import { Other as Point } from './index.js';",
  "import * as Point from './index.js';",
  "import { Point } from 'package';",
  "/** @import { Point } from './index.js' */",
  "/** @typedef {import('./index.js').Point} Point */",
  "/** @typedef {import('./Point.js').Point | null} Point */",
  "import { getters } from './getters.js';\n/** @constructor */\nexport function Point() { getters(this); }",
])('does not take a sibling class for the one of %s', async (declared) => {
  for (const isolated of [true, false]) {
    const report = await check({ name: '', isolated, source: declared + readsPoint, extra: siblings });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContainEqual(
      // A named re-export leads to the class with the getter.
      expect.stringMatching(
        declared.includes("{ Point } from './index.js")
          ? /^Getter Point.x is not a single return/
          : /^(?:Cannot resolve Point, so x may be an accessor|The types that A uses are not known: Point cannot be found)/,
      ),
    );
  }
});

test.each(['', "/** @typedef {import('./Point.js').Point} Point */", "/** @import { Point } from './Point.js' */"])(
  'finds a class of a sibling module: %s',
  async (declared) => {
    const report = await check({ name: '', isolated: true, source: declared + readsPoint, extra: siblings });
    expect(report).toMatchObject({ verified: ['A.m'], diagnostics: [] });
  },
);

// A file system that ignores case also finds this file for `Point.js`.
test('does not find a class in a sibling module whose name differs in case', async () => {
  const extra = { 'point.js': siblings['Point.js'] };
  const report = await check({ name: '', isolated: true, source: readsPoint, extra });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(/^Cannot resolve Point/));
});

const sizedPoint = `export class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /** @returns {number} */
  len() { return this.x; }
}`;
const globalPoint = 'interface Point { x: number; len(): number }';
const callsLen = `export class A {
  /** @ensures Object.is(result, p.x) */
  m(p: Point): number { return p.len(); }
}`;

// `{ x: 0, len: () => 7 }` is a Point of the global scope.
test.each<[string, Omit<Case, 'name'>]>([
  ['an interface', { ext: 'ts', source: `declare global { ${globalPoint} }\n${callsLen}` }],
  [
    'a type',
    {
      ext: 'ts',
      source: `declare global { type Point = { x: number; len(): number } }\n${callsLen}`,
    },
  ],
  ['a class', { ext: 'ts', source: `declare global { class Point { x: number; len(): number } }\n${callsLen}` }],
  [
    'an interface of another file',
    {
      ext: 'ts',
      source: `import { one } from './g.js';\n${callsLen}\nexport const two = one;`,
      extra: { 'g.ts': `declare global { ${globalPoint} }\nexport const one = 1;` },
    },
  ],
  [
    'an interface, in JavaScript',
    {
      source: `import { one } from './g.js';
export class A {
  /**
   * @param {Point} p
   * @returns {number}
   * @ensures Object.is(result, p.x)
   */
  m(p) { return p.len(); }
}
export const two = one;`,
      extra: { 'g.ts': `declare global { ${globalPoint} }\nexport const one = 1;` },
    },
  ],
])('does not take a sibling class for %s of the global scope', async (_, item) => {
  const report = await check({ ...item, name: '', extra: { ...item.extra, 'Point.js': sizedPoint } });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringMatching(/^Cannot resolve Point, so x may be an accessor/),
  );
});

test('isolated checks reject an unrelated class even when it lacks another required method', async () => {
  const source = (argument: string) => `export class B {
  /** @returns {number}
   * @ensures result === 1 */
  v() { return 1; }
  /** @returns {number}
   * @ensures result === 2 */
  w() { return 2; }
}
export class H {
  /** @param {B} b
   * @returns {number}
   * @ensures result === 1 */
  f(b) { return b.v(); }
}
class Other { v() { return -7; } }
export const run = () => new H().f(new ${argument}());`;
  const ordinary = await check({ name: 'class argument', source: source('Other') });
  expect(ordinary.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('TS2345'));
  expect(ordinary.verified).toContain('H.f');
  const bad = await check({ name: 'class argument', isolated: true, source: source('Other') });
  expect(bad.diagnostics).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('a value of type Other') }),
  );
  expect(bad.verified).not.toContain('H.f');
  const good = await check({
    name: 'unrelated call outside the projection',
    isolated: true,
    source:
      source('B') +
      `
class Unchecked {
  /** @param {B} b */
  ignore(b) {}
}
new Unchecked().ignore(new Other());`,
  });
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('H.f');
});

test('a constant key or a literal union can replace a method that a proof calls', async () => {
  const lamp = `export class Lamp {
  on: boolean = false;
  /** @ensures this.on */
  light(): void { this.on = true; }
  other(): void {}
}
export class Room {
  lamp: Lamp = new Lamp();
  /** @ensures this.lamp.on */
  enter(): void { this.lamp.light(); }
}`;
  const run = (key: string) =>
    check({
      name: 'method replacement',
      ext: 'ts',
      source:
        lamp +
        `
export function run(room: Room, pick: boolean): boolean {
  ${key}
  room.lamp[name] = () => {};
  room.enter();
  return room.lamp.on;
}`,
    });
  const good = await run("const name = 'other';");
  expect(good.verified).toContain('Room.enter');
  for (const key of [
    "const name = 'light';",
    "const name: 'light' = 'light';",
    "const name: 'light' | 'other' = pick ? 'light' : 'other';",
  ]) {
    const bad = await run(key);
    expect(bad.verified).not.toContain('Room.enter');
    expect(bad.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Lamp.light may be replaced'));
  }
});

test('a write through a constant key can replace a Set method', async () => {
  const run = (write: string) =>
    check({
      name: 'Set method replacement',
      ext: 'ts',
      source: `export class Room {
  names: Set<string> = new Set();
  /** @ensures this.names.has(name) */
  enter(name: string): void { this.names.add(name); }
}
export function run(room: Room): boolean {
  ${write}
  room.enter('a');
  return room.names.has('a');
}`,
    });
  expect((await run('')).verified).toContain('Room.enter');
  const bad = await run("const key: 'has' = 'has'; room.names[key] = () => false;");
  expect(bad.verified).not.toContain('Room.enter');
  expect(bad.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringContaining('can replace a method of a Set'),
  );
});

// Two reads of `a` can give different values in all of these. `G` stands for the literal, and `M` for one with another member.
const plainTypes = 'type B = { a: number }; type Tree = { v: number; b: B };';
const interfaces = 'interface B { a: number } interface Tree { v: number; b: B }';
const storedGetters: [store: string, members: string, outside?: string][] = [
  [
    'a named literal passed through any',
    't: Tree = { v: 1, b: w };',
    "const o = { get a() { return 'x' + Math.random(); } }; const w: any = o;",
  ],
  [
    'a named literal returned through any',
    't: Tree = { v: 1, b: make() };',
    "const o = { get a() { return 'x' + Math.random(); } }; function make(): any { return o; }",
  ],
  [
    'a named literal in an argument of type any',
    't: Tree = { v: 1, b: pass(o) };',
    "const o = { get a() { return 'x' + Math.random(); } }; function pass(x: any): B { return x; }",
  ],
  [
    'nested calls to Object.assign with written types',
    't: { b: { a: number; c: number } } = { b: Object.assign<{a: number}, {c: number}>(Object.assign<{a: number; unit: string}, {e: number}>(M, {e: 1}), {c: 1}) };',
  ],
  [
    'Object.assign after a logical operator',
    't: { b: { a: number; c: number } } = { b: Object.assign<{a: number; unit: string}, {c: number}>(true && M, {c: 1}) };',
  ],
  [
    'a mapped result of a merge',
    't: { b: { a: number; c: number } } = { b: merge(M, {c: 1}) };',
    'function merge<X extends object, Y>(x: X, y: Y): { [K in keyof (X & Y)]: (X & Y)[K] } { return Object.assign(x, y); }',
  ],
  [
    'a named prototype',
    't: Tree = { v: 1, b: w };',
    "const o = { get a() { return 'x' + Math.random(); } }; const w: any = {}; w.__proto__ = o;",
  ],
  ['a field initializer', 't: Tree = { v: 1, b: G };'],
  ['a constructor', 't: Tree; constructor() { this.t = { v: 1, b: G }; }'],
  ['a method', 't: Tree = { v: 1, b: { a: 1 } }; set(): void { this.t.b = G; }'],
  ['a conditional', 't: Tree = { v: 1, b: Math.random() > 2 ? { a: 1 } : G };'],
  ['a cast', 't: Tree = { v: 1, b: G as unknown as B };'],
  ['a getter of another type behind a cast', "t: Tree = { v: 1, b: { get a() { return 'x'; } } as unknown as B };"],
  [
    'a literal without the member c behind a cast',
    't: { b: { a: number; c: number } } = { b: G as B & { c: number } };',
  ],
  ['any', 't: Tree = { v: 1, b: { get a() { return 1; }, c: 1 } as any };'],
  [
    'a constant with one more member',
    't: Tree = { v: 1, b: { a: 1 } }; set(): void { this.t.b = more; }',
    `const more = M;`,
  ],
  ['a member of a constant', 't: Tree = { v: 1, b: more.q };', `const more = { q: M };`],
  ['a result with one more member', 't: Tree = { v: 1, b: make() };', 'function make() { return M; }'],
  [
    'a generic function',
    "t: Tree = { v: 1, b: make('s') };",
    'function make<X>(x: X) { return { get a() { return Math.random(); }, x }; }',
  ],
  [
    'a getter of a type parameter',
    't: Tree = { v: 1, b: lazy(() => Math.random()) };',
    'function lazy<X>(f: () => X) { return { get a() { return f(); } }; }',
  ],
  [
    'a generic function with a declared result',
    't: Tree = { v: 1, b: lazy(() => Math.random()) };',
    'function lazy<X>(f: () => X): { readonly a: X } { return { get a(): X { return f(); } }; }',
  ],
  [
    'a function that gets its type parameter from its context',
    't: Tree = { v: 1, b: lazy(() => Math.random()) };',
    'const lazy: <X>(f: () => X) => { readonly a: X } = (f) => ({ get a() { return f(); } });',
  ],
  [
    'a generic class',
    't: Tree = { v: 1, b: new Lazy(() => Math.random()).view() };',
    'class Lazy<X> { constructor(public f: () => X) {} view() { const { f } = this; return { get a() { return f(); } }; } }',
  ],
  [
    'a member of the type this',
    't: { b: { a: number; owner: Sub } } = { b: new Sub().view() };',
    `class Owner { view() { return { get a() { return Math.random(); }, owner: this }; } }
class Sub extends Owner { z: number = 1; }`,
  ],
  [
    'Object.defineProperty in a generic function',
    't: Tree = { v: 1, b: lazy([1, 2], () => Math.random()) };',
    "function lazy<X>(xs: X[], f: () => X) { return Object.defineProperty({ a: xs[0]! }, 'a', { get: f }); }",
  ],
  ['Object.freeze', 't: Tree = { v: 1, b: Object.freeze(M) };'],
  ['an element', 't: Tree = { v: 1, b: [M][0]! };'],
  ['a variable of type any', 't: Tree = { v: 1, b: { a: 1 } }; set(): void { const o: any = M; this.t.b = o; }'],
  ['a prototype', 't: Tree = { v: 1, b: Object.create(M) };'],
  ['Object.create', 't: Tree = { v: 1, b: Object.create(null, { a: { get() { return Math.random(); } } }) };'],
  [
    'a literal in __proto__',
    't: { b: { a: number; c: number } } = { b: { __proto__: M, c: 1 } as unknown as { a: number; c: number } };',
  ],
  ['Object.setPrototypeOf', 't: { b: { a: number; c: number } } = { b: Object.setPrototypeOf({ c: 1 }, M) };'],
  [
    'a constant that Object.assign extends',
    't: { b: { a: number; c: number } } = { b: Object.assign(more, { c: 1 }) };',
    'const more = M;',
  ],
  [
    'a constant that a function extends',
    't: { b: { a: number; c: number } } = { b: merge(more, { c: 1 }) };',
    'const more = M; function merge<X extends object, Y>(x: X, y: Y): X & Y { return Object.assign(x, y); }',
  ],
  [
    'a cast of a constant',
    't: { b: { a: number; c: number } } = { b: more as unknown as { a: number; c: number } };',
    'const more = M;',
  ],
  [
    'a getter of another type in a variable of type any',
    't: Tree = { v: 1, b: other };',
    "const other: any = { get a() { return 'x'; } };",
  ],
  [
    'a getter of another type in a result of type any',
    't: Tree = { v: 1, b: make() };',
    "function make(): any { return { get a() { return 'x'; } }; }",
  ],
  ['a cast of a larger literal', "t: Tree = { v: 1, b: { get a() { return 'x'; } } } as unknown as Tree;"],
  ...[
    '{ v: 1, b: false || X }',
    '{ v: 1, b: true && X }',
    '{ v: 1, b: (0, X) }',
    '{ ...{ v: 1, b: X } }',
    'Object.assign({ v: 1 }, { b: X })',
    '[{ v: 1, b: X }][0]',
  ].map((literal): (typeof storedGetters)[number] => [
    `a cast of ${literal}`,
    `t: Tree = ${literal.replace('X', "{ get a() { return 'x'; } }")} as unknown as Tree;`,
  ]),
  [
    'Object.assign with written types',
    't: { b: { a: number; c: number } } = { b: Object.assign<{ a: number; unit: string }, { c: number }>(M, { c: 1 }) };',
  ],
  ...['unknown as { a: number; c: number }', 'any'].map((type): (typeof storedGetters)[number] => [
    `a cast to ${type} of Object.assign with written types`,
    `t: { b: { a: number; c: number } } = { b: Object.assign<{ a: number; unit: string }, { e: number }>(M, { e: 1 }) as ${type} };`,
  ]),
  ...['{ readonly a: number; unit: string } = M', "Pick<typeof more, 'a'> = more", 'Readonly<typeof more> = more'].map(
    (lit): (typeof storedGetters)[number] => [
      `a constant of a written type that Object.assign extends: ${lit}`,
      't: { b: { a: number; c: number } } = { b: Object.assign(lit, { c: 1 }) };',
      `const more = M; const lit: ${lit};`,
    ],
  ),
  [
    'Object.defineProperty with a constant key',
    't: Tree = { v: 1, b: Object.defineProperty({ a: 1 }, key, { get: () => Math.random() }) };',
    "const key = 'a';",
  ],
  [
    'Object.create with constant descriptors',
    't: Tree = { v: 1, b: Object.create(null, members) };',
    'const members = { a: { get: () => Math.random() } };',
  ],
  [
    'Object.defineProperties with constant descriptors',
    't: Tree = { v: 1, b: Object.defineProperties({ a: 1 }, members) };',
    'const members = { a: { get: () => Math.random() } };',
  ],
  ['a spread', 't: Tree = { v: 1, ...{ b: G } };'],
  ['a default', 't: Tree = { v: 1, b: { a: 1 } }; set(b: B = G): void { this.t.b = b; }'],
  ['a computed name', 't: Tree = { v: 1, b: { a: 1, get [name]() { return Math.random(); } } };'],
  ['Object.assign with a getter', 't: Tree = { v: 1, b: Object.assign({ get a() { return 1; }, c: 1 }, { d: 1 }) };'],
  ['code outside', 't: Tree = { v: 1, b: { a: 1 } };', 'export function g(c: C): void { c.t = { v: 1, b: G }; }'],
  ['an argument', 't: Tree; constructor(b: B) { this.t = { v: 1, b }; }', 'export const c = new C(G);'],
  ['a constant', 't: Tree = { v: 1, b: { a: 1 } };', 'const o = G; export function g(c: C): void { c.t.b = o; }'],
  ['a result', 't: Tree = { v: 1, b: make() };', 'function make(): B { return G; }'],
  [
    'Object.assign',
    't: Tree = { v: 1, b: { a: 1 } };',
    'export function g(c: C): void { Object.assign(c.t, { b: G }); }',
  ],
  [
    'Object.defineProperty',
    't: Tree = { v: 1, b: { a: 1 } };',
    "export function g(c: C): void { Object.defineProperty(c.t.b, 'a', { get() { return Math.random(); } }); }",
  ],
  [
    'Object.defineProperty on any',
    't: Tree = { v: 1, b: make() };',
    "function make(): B { const o: any = {}; Object.defineProperty(o, 'a', { get: () => Math.random() }); return o; }",
  ],
  [
    '__defineGetter__',
    't: Tree = { v: 1, b: make() };',
    "function make(): B { const o: any = {}; o.__defineGetter__('a', () => Math.random()); return o; }",
  ],
];
const readsTwice = (types: string, members: string, outside = '') =>
  `declare const name: string;
${types}
export class C {
  ${members}
  /** @ensures result === true */
  f(): boolean { return Object.is(this.t.b.a, this.t.b.a); }
}
/** @ensures result === true */
export function read(c: C): boolean { return Object.is(c.t.b.a, c.t.b.a); }
${outside}`;
const withGetter = (source: string) =>
  source
    .replaceAll(/\bG\b/g, '{ get a() { return Math.random(); } }')
    .replaceAll(/\bM\b/g, "{ get a() { return Math.random(); }, unit: 'px' }");

test.each(
  storedGetters.flatMap(([store, members, outside]) =>
    [plainTypes, interfaces].map((types) => [store, types, members, outside] as const),
  ),
)('a getter in a literal is no data field: %s, %s', async (_, types, members, outside) => {
  const { verified } = await check({ name: '', ext: 'ts', source: withGetter(readsTwice(types, members, outside)) });
  expect(verified).not.toContain('C.f');
  expect(verified).not.toContain('read');
});

test.each([
  ['a list', 't: B[] = [G];', 'this.t.length > 0 ? Object.is(this.t[0]!.a, this.t[0]!.a) : true'],
  ['a field that can be null', 't: B | null = G;', 'this.t ? Object.is(this.t.a, this.t.a) : true'],
  ['an inline type', 't: { a: number } = G;', 'Object.is(this.t.a, this.t.a)'],
])('a getter in a literal is no data field of %s', async (_, field, value) => {
  const source = `${plainTypes}
export class C {
  ${field}
  /** @ensures result === true */
  f(): boolean { return ${value}; }
}`;
  expect((await check({ name: '', ext: 'ts', source: withGetter(source) })).verified).toEqual([]);
  const data = await check({ name: '', ext: 'ts', source: source.replaceAll(/\bG\b/g, '{ a: 1 }') });
  expect(data.verified).toEqual(['C.f']);
});

// None of these objects can be a `B`, or it has a value for `a`.
test.each([
  ['a getter of another type', "export const x = { get a() { return 'x'; } };"],
  ['a getter of another type with one more member', "export const x = { get a() { return 'x'; }, unit: 'px' };"],
  ['a getter for another member', 'export const x = { a: 1, get q() { return 1; } };'],
  [
    'a getter for another member in a generic function',
    'export function lazy<X>(f: () => X) { return { a: 1, get q() { return f(); } }; }',
  ],
  [
    'a getter of another type behind a cast to another type',
    "export const x = { get a() { return 'x'; } } as unknown as { a: string; c: number };",
  ],
  ['a getter of another type in a larger literal', "export const x = { b: { get a() { return 'x'; } } };"],
  [
    'constant descriptors for another member',
    'const members = { q: { get: () => 1 } }; export const x = Object.create(null, members);',
  ],
  [
    'a value with one more member',
    "const x = { a: 1, unit: 'px' }; export function g(c: C): void { c.t = { v: 1, b: x }; }",
  ],
  ['a descriptor with a value', 'export const x: B = Object.create(null, { a: { value: 1 } });'],
  [
    'a getter that Object.create defines for another member',
    'export const x = Object.create(null, { q: { get: () => 1 } });',
  ],
])('a proof stays valid beside %s', async (name, outside) => {
  const source = readsTwice(plainTypes, 't: Tree = { v: 1, b: { a: 1 } };', outside);
  const { verified } = await check({ name: '', ext: 'ts', source });
  expect(verified).toEqual(expect.arrayContaining(['C.f', 'read']));
});

test('the error about a getter in an unrelated literal says what to do', async () => {
  const source = readsTwice(plainTypes, 't: Tree = { v: 1, b: { a: 1 } };', 'export const x = M;');
  const { diagnostics } = await check({ name: '', ext: 'ts', source: withGetter(source) });
  expect(diagnostics.map(({ message }) => message)).toContainEqual(
    expect.stringMatching(/gets one in line \d+ of .*If that object never gets here, rename the member/),
  );
});

test('a record that is passed to a function has no getter', async () => {
  const source = `${plainTypes}
/** @ensures result === true */
export function same(b: B): boolean { return Object.is(b.a, b.a); }
/** @ensures result === true */
export function direct(): boolean { return same(G); }
const o: B = G;
/** @ensures result === true */
export function constant(): boolean { return same(o); }`;
  expect((await check({ name: '', ext: 'ts', source: withGetter(source) })).verified).toEqual(['same']);
});

test.each([false, true])('a getter in a literal is no data field of a typedef (isolated %s)', async (isolated) => {
  const source = (init: string, more = '') => `/** @typedef {{a: number}} B */
export class C {
  /** @param {B} b */
  constructor(b) {
    /** @type {B} */
    this.b = ${init};
  }
  /** @returns {boolean}
   * @ensures result === true */
  f() { return Object.is(this.b.a, this.b.a); }
}
${more}`;
  const run = async (text: string) => (await check({ name: '', isolated, source: withGetter(text) })).verified;
  expect(await run(source('b', 'export const c = new C({ a: 1 });'))).toEqual(['C.f']);
  expect(await run(source('b', 'export const c = new C(G);'))).toEqual([]);
  expect(await run(source('G'))).toEqual([]);
  expect(await run(source('make()', '/** @returns {B} */\nfunction make() { return G; }'))).toEqual([]);
});

// The check goes by the name of the member here, for a typedef and for a type that is written out.
test.each(
  ['B', '{ a: number }'].flatMap((type) =>
    [
      ['a constant', 'w', 'const w = G;'],
      ['a constant with one more member', 'w', 'const w = M;'],
      ['Object.defineProperty', "Object.defineProperty({ a: 1 }, 'a', { get: () => Math.random() })"],
      ['Object.defineProperties', 'Object.defineProperties({ a: 1 }, { a: { get: () => Math.random() } })'],
      ['Object.create', 'Object.create(null, { a: { get: () => Math.random() } })'],
      [
        'a chain of constant keys',
        'Object.defineProperty({ a: 1 }, key, { get: () => Math.random() })',
        "const k = 'a'; const key = k;",
      ],
      ['a constant key', 'Object.defineProperty({ a: 1 }, key, { get: () => Math.random() })', "const key = 'a';"],
      ['constant descriptors', 'Object.create(null, members)', 'const members = { a: { get: () => Math.random() } };'],
      [
        'Reflect.defineProperty',
        'w',
        "const w = { a: 1 }; Reflect.defineProperty(w, 'a', { get: () => Math.random() });",
      ],
      ['__defineGetter__', 'w', "/** @type {any} */ const w = { a: 1 }; w.__defineGetter__('a', () => Math.random());"],
    ].map(([store, value, before = '']) => [store!, type, value!, before] as const),
  ),
)('isolated: a getter from %s is no data field of %s', async (_, type, value, before) => {
  const source = (init: string, more: string) => `/** @typedef {{a: number}} B */
${more}
export class C {
  /** @type {${type}} */
  t = ${init};
  /** @returns {boolean}
   * @ensures result === true */
  f() { return Object.is(this.t.a, this.t.a); }
}`;
  const run = async (text: string) => (await check({ name: '', isolated: true, source: withGetter(text) })).verified;
  expect(await run(source(value, before))).toEqual([]);
  expect(await run(source('{ a: 1 }', 'export const x = { b: 1, get c() { return 1; } };'))).toEqual(['C.f']);
});

test.each([
  ['Object.defineProperty({ a: 1 }, k, { get: () => Math.random() })', "export const k = 'a';", false],
  ['Object.defineProperty({ a: 1 }, k, { value: 2 })', "export const k = 'a';", true],
  ['Object.defineProperty({ a: 1 }, k, { get: () => Math.random() })', "export const k = 'other';", true],
  [
    'Object.defineProperty({ a: 1 }, k.a, { get: () => Math.random() })',
    "export const k = { a: 'a' } as const;",
    false,
  ],
  ['Object.defineProperties({ a: 1 }, k)', 'export const k = { a: { get: () => Math.random() } };', false],
  ['Object.create(null, { ...k })', 'export const k = { a: { get: () => Math.random() } };', false],
  ['Object.create(null, { ...k })', 'export const k = { a: { value: 1 } };', true],
] as const)('checks a descriptor or key from another file: %s %s', async (value, extra, valid) => {
  const source =
    `import { k } from './key.js';
` + readsTwice(plainTypes, `t: Tree = { v: 1, b: ${value} };`);
  const { verified } = await check({ name: '', ext: 'ts', source, extra: { 'key.ts': extra } });
  expect(verified.toSorted()).toEqual(valid ? ['C.f', 'read'] : []);
});

const indirectAccessors = [
  ['a type alias parameter', `type B = { a: number };
/** @ensures result === true */
export function same(b: B): boolean { return Object.is(b.a, b.a); }
export const lit: B = { GET };`, 'same'],
  ['an inline method parameter', `export class C {
  /** @ensures result === true */
  same(b: { a: number }): boolean { return Object.is(b.a, b.a); }
}
export const lit = { GET, d: 1 };
export const r = (): boolean => new C().same(lit);`, 'C.same'],
  ...[
    ['a descriptor added later', 'const members: PropertyDescriptorMap = {}; members.a = { PROP };', 'Object.create(null, members)'],
    ['a key parameter', "function build(key: keyof B) { return Object.defineProperty({ a: 1, c: 1 }, key, { PROP }); }", "build('a')"],
    ['an arrow result', "const mk = () => ({ GET, c: 1 }); const w: any = mk();", 'w'],
    ['a cast through an array', 'const lit = { GET, d: 1 };', '([lit] as unknown as B[])[0]!'],
    ['a guard', 'const lit = { GET, d: 1 }; function isB(x: object): x is B { return true; }', 'isB(lit) ? lit : { a: 1, c: 1 }'],
    ['a cast of a function result', 'type A = { a: number; d: number }; function mk(): A & { e: number } { return Object.assign<A, { e: number }>({ GET, d: 1 }, { e: 1 }); }', 'mk() as unknown as B'],
  ].map(([name, before, value]) => [name, `type B = { a: number; c: number };
${before}
export class C {
  b: B = ${value};
  /** @ensures result === true */
  same(): boolean { return Object.is(this.b.a, this.b.a); }
}`, 'C.same']),
];
test.each(indirectAccessors)('finds a getter through %s (#2298)', async (_, program, name) => {
  const run = async (getter: boolean) => {
    const source = 'let n = 0;\n' + program!.replace('GET', getter ? 'get a() { return n++; }' : 'a: 1').replace('PROP', getter ? 'get: () => n++' : 'value: 1');
    const { verified } = await check({ name: '', ext: 'ts', source });
    return verified.includes(name!);
  };
  expect(await run(true)).toBe(false);
  expect(await run(false)).toBe(true);
});
