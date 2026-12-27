import { cpSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { withinAbsolute, withinRelative, withinUlps, withinMidpoint } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'error-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const options = { numericMode: 'float64', isolated: true } as const;
async function method(body: string, condition: string, pre = 'true') {
  const path = join(dir, 'span.js');
  writeFileSync(
    path,
    `class Span {
 /** @return {number}
  * @requires ${pre}
  * @ensures budget: ${condition}
  */
 center(){return ${body};}
}`,
  );
  return verify([path], options);
}
test('the midpoint of any span in [-2,2] is finite and within 2^-51', async () => {
  const pre = '-2 <= this.lo && this.lo <= this.hi && this.hi <= 2';
  const post = 'withinMidpoint(result, this.lo, this.hi, 4.440892098500626e-16)';
  expect(await method('(this.lo+this.hi)*0.5', post, pre)).toEqual({ verified: ['Span.center'], diagnostics: [] });
  const bad = await method('(this.lo+this.hi)*0.25', post, 'this.lo === 1 && this.hi === 2');
  expect(bad.diagnostics[0]).toMatchObject({ clause: 'budget', message: 'Postcondition failed' });
});
test('absolute, relative and ULP error obligations match the exact runtime predicates', async () => {
  const cases = [
    ['withinAbsolute(result,1,1)', '-5e-324', withinAbsolute(-Number.MIN_VALUE, 1, 1)],
    ['withinAbsolute(result,1,0.25)', '1.25', withinAbsolute(1.25, 1, 0.25)],
    ['withinRelative(result,5e-324,0.75)', '1e-323', withinRelative(2 * Number.MIN_VALUE, Number.MIN_VALUE, 0.75)],
    ['withinRelative(result,-1,0.25)', '-0.75', withinRelative(-0.75, -1, 0.25)],
    ['withinRelative(result,0,1)', '0', withinRelative(0, 0, 1)],
    ['withinUlps(result,-0,0)', '0', withinUlps(0, -0, 0)],
    ['withinUlps(result,-5e-324,3)', '5e-324', withinUlps(Number.MIN_VALUE, -Number.MIN_VALUE, 3)],
    ['withinMidpoint(result,0,5e-324,0)', '0', withinMidpoint(0, 0, Number.MIN_VALUE, 0)],
    ['withinMidpoint(result,0,5e-324,5e-324)', '0', withinMidpoint(0, 0, Number.MIN_VALUE, Number.MIN_VALUE)],
  ] as const;
  for (const [post, value, pass] of cases) {
    const checked = await method(value, post);
    if (pass) expect(checked, post).toEqual({ verified: ['Span.center'], diagnostics: [] });
    else expect(checked.diagnostics[0], post).toMatchObject({ clause: 'budget', message: 'Postcondition failed' });
  }
});
test('rejects implicit or invalid budgets', async () => {
  for (const post of [
    'withinAbsolute(result,1,this.lo)',
    'withinRelative(result,1,-1)',
    'withinUlps(result,1,0.5)',
    'withinAbsolute(result,1,1e999)',
    'withinMidpoint(result,0,1)',
  ]) {
    expect((await method('1', post)).diagnostics.length, post).toBeGreaterThan(0);
  }
});
test('pinned Box2.getCenter with a named, independent two-axis postcondition', async () => {
  const math = 'submodules/three.js/src/math';
  cpSync(math, dir, { recursive: true });
  const path = join(dir, 'Box2.js');
  const source = readFileSync(path, 'utf8');
  const marker = ' */\n\tgetCenter( target )';
  expect(source).toContain(marker);
  for (const [a, b, budget, pass] of [
    ['1', '1.0000000000000002', '1.1102230246251565e-16', true],
    ['1', '1.0000000000000002', '0', false],
    ['0', '5e-324', '0', false],
    ['1e308', '1e308', '1', false],
    ['-1e308', '-1e308', '1', false],
  ] as const) {
    const annotated = source.replace(
      marker,
      ` * @requires Object.is(this.min.x,${a}) && Object.is(this.max.x,${b})
 * @requires Object.is(this.min.y,0) && Object.is(this.max.y,0)
 * @ensures horizontal: withinMidpoint(target.x,old(this.min.x),old(this.max.x),${budget})
 * @ensures vertical: withinMidpoint(target.y,old(this.min.y),old(this.max.y),0)
${marker}`,
    );
    writeFileSync(path, annotated);
    const report = await verify([path], options);
    if (pass) {
      expect(report.diagnostics).toEqual([]);
      expect(report.verified).toContain('Box2.getCenter');
    } else {
      expect(report.diagnostics[0], a).toMatchObject({ clause: 'horizontal', message: 'Postcondition failed' });
      expect(report.diagnostics[0]?.counterexample).toBeDefined();
    }
  }
  // Five isolated verifications of all of Box2.js; the cost grows with every
  // newly supported Three.js method and exceeded 60 s on CI (#214).
}, 180_000);

// The contract of a top-level function reads the predicates like a method does: no import, so nothing of this
// package runs. The wrong twin of each function is one rounding step or one quarter too far.
const toplevel = (js: boolean) => {
  const fn = (name: string, params: string[], clauses: string, value: string) =>
    `/**${js ? [...params.map((p) => ` @param {number} ${p}\n *`), ' @returns {number}\n *'].join('') : ''} ${clauses} */\n` +
    `export function ${name}(${params.map((p) => (js ? p : p + ': number')).join(', ')})${js ? '' : ': number'} {\n  return ${value};\n}\n`;
  const midpoint =
    '@requires -2 <= lo && lo <= hi && hi <= 2\n * @ensures withinMidpoint(result, lo, hi, 4.440892098500626e-16)';
  return (
    fn('center', ['lo', 'hi'], midpoint, '(lo + hi) * 0.5') +
    fn('centerWrong', [], '@ensures withinMidpoint(result, 1, 3, 0.5)', '2.5000000000000004') +
    fn('absolute', [], '@ensures withinAbsolute(result, 1, 0.25)', '1.25') +
    fn('absoluteWrong', [], '@ensures withinAbsolute(result, 1, 0.25)', '1.2500000000000002') +
    fn('relative', [], '@ensures withinRelative(result, -1, 0.25)', '-0.75') +
    fn('relativeWrong', [], '@ensures withinRelative(result, -1, 0.25)', '-0.7499999999999999') +
    fn('ulps', [], '@ensures withinUlps(result, 1, 2)', '1.0000000000000004') +
    fn('ulpsWrong', [], '@ensures withinUlps(result, 1, 1)', '1.0000000000000004') +
    // Code that runs has no such function without an import, so a call is refused.
    fn('runs', [], '@ensures result === 1', 'withinAbsolute(1, 1, 0) ? 1 : 1')
  );
};
test.each([
  ['ts', {}],
  ['js', {}],
  ['js', { isolated: true }],
] as const)('a top-level function of a .%s file uses the predicates without an import with %o', async (ext, mode) => {
  const path = join(dir, 'toplevel.' + ext);
  const text = toplevel(ext === 'js');
  expect(text).not.toContain('import');
  writeFileSync(path, text);
  const { verified, diagnostics } = await verify([path], mode);
  expect(verified).toEqual(['center', 'absolute', 'relative', 'ulps']);
  expect(diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Expected a binary64 proof context',
    ...Array.from({ length: 4 }, () => 'Postcondition failed'),
  ]);
});

test('runtime budgets reject nonfinite inputs and invalid tolerances', () => {
  for (const invalid of [NaN, Infinity, -Infinity]) {
    for (const check of [withinAbsolute, withinRelative, withinUlps]) {
      expect(check(invalid, 1, 0)).toBe(false);
      expect(check(1, invalid, 0)).toBe(false);
      expect(() => check(1, 1, invalid)).toThrow('tolerance');
    }
    expect(withinMidpoint(0, invalid, 1, 0)).toBe(false);
    expect(() => withinMidpoint(0, 0, 1, invalid)).toThrow('tolerance');
  }
  expect(() => withinMidpoint(0, 0, 1, -1)).toThrow('tolerance');
  expect(() => withinUlps(1, 1, 0.5)).toThrow('safe integer');
});
