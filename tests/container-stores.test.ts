import ts from 'typescript';
import { expect, test } from 'vitest';
import { checker, evaluate } from './adversarial-helpers.js';

const check = checker('vs-container-');
const array = ['xs: number[] = []', 'this.xs[0]'];
const map = ['m: Map<string, number> = new Map()', "this.m.get('a')"];
const cases = [
  ...[
    'this.xs.push(p.x)',
    'this.xs.splice(0, 0, p.x)',
    'this.xs[0] = p.x',
    'this.xs.push(...[p.x])',
    'const vs = [p.x]; this.xs.push(...vs)',
    'const vs = [p.x]; this.xs.push.apply(this.xs, vs)',
    'const vs = [p.x]; Reflect.apply(Array.prototype.push, this.xs, vs)',
    'this.xs.push(...Array.of(p.x))',
    'const item = [p.x]; this.xs.splice(0, 0, ...item)',
    'this.xs.push.call(this.xs, p.x)',
    'Array.prototype.push.call(this.xs, p.x)',
    'Array.prototype.push.apply(this.xs, [p.x])',
    'Reflect.apply(Array.prototype.push, this.xs, [p.x])',
    "this.xs['unshift'](...[p.x])",
  ].map((write) => [write, ...array]),
  ...[
    "const vs: [string, number][] = [['a', p.x]]; this.m = new Map(vs)",
    "this.m.set('a', p.x)",
    "this.m.set('a', null as unknown as number)",
    "this.m = new Map([['a', p.x]])",
  ].map((write) => [write, ...map]),
];

test.each(cases)('a reader cannot rely on the value stored by %s', async (write, field, read) => {
  const source = `class P { x: number | null = 1; }
function clear(p: P): void { p.x = null; }
export class C {
  ${field};
  f(p: P): void { if (p.x !== null) { clear(p); ${write}; } }
  /** @ensures result === true */
  ok(): boolean { ${field.startsWith('xs') ? 'if (this.xs.length === 0) return true;' : ''} const v = ${read}; return v !== null; }
}`;
  const { outputText } = ts.transpileModule(
    source + '\nfunction run(){const c = new C(); c.f(new P()); return c.ok();}',
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
  );
  expect(evaluate(outputText, 'run').run()).toBe(false);
  const { verified, diagnostics } = await check(source, {}, 'ts');
  expect(verified).not.toContain('C.ok');
  expect(diagnostics.map((d) => d.message).join('\n')).toMatch(/Field (xs|m) is given a value of another type.*null/);
});

test('Set.add checks the element after a call, while a saved value stays valid', async () => {
  const source = `class P { x: number | null = 1; }
function clear(p: P): void { p.x = null; }
export class C {
  s: Set<number> = new Set();
  f(p: P): void { if (p.x !== null) { const x = p.x; clear(p); this.s.add(p.x); } }
  /** @ensures result === true */
  ok(): boolean { return this.s.size >= 0; }
}`;
  const bad = await check(source, {}, 'ts');
  expect(bad.verified).not.toContain('C.ok');
  expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(/Field s is given a value of another type.*null/);
  const good = await check(source.replace('add(p.x)', 'add(x)'), {}, 'ts');
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('C.ok');
});
