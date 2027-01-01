import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-empty-defaults-');
test('an omitted or undefined array parameter receives an empty array', async () => {
  await expectProofPair({
    source: `/** @ensures result === (omit.length === 0) */
    export function keepsAll(omit:readonly string[]=[]): boolean { return omit.length === 0; }
    /** @ensures target: result */
    export function subject(): boolean { return keepsAll() && keepsAll(undefined); }`,
    property: 'result',
    replacement: '!result',
    witness: { $result: 'true' },
  });
});

test('an explicit array can still have elements', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === (omit.length === 0) */
    export function subject(omit:readonly string[]=[]):boolean {return omit.length === 0;}`,
    property: 'result === (omit.length === 0)',
    replacement: 'result',
    witness: { 'omit.length': expect.any(String) },
  });
});

test('an unused parameter can default to a function declaration', async () => {
  await expectProofPair({
    source: `/** @ensures result >= 0 */
    function measure(text:string):number {return text.length;}
    /** @ensures target: result >= 0 */
    export function subject(text:string,by=measure):number {return measure(text);}`,
    property: 'result >= 0',
    replacement: 'result < 0',
    witness: { text: expect.any(String) },
  });
});

test('an unused parameter cannot hide a call in its initializer', async () => {
  const report = await check(
    `function f(){return () => 0;}
  /** @ensures true */
  export function g(by=f()):number{return 1;}`,
    {},
    'ts',
  );
  expect(report.diagnostics[0]?.message).toMatch(/closed constant/);
});

test('a call can omit the unused function parameter', async () => {
  const report = await check(
    `/** @ensures result >= 0 */
  function measure(text:string):number{return text.length;}
  /** @ensures result >= 0 */
  function width(text:string,by=measure):number{return measure(text);}
  /** @ensures result >= 0 */
  export function call():number{return width('abc');}`,
    {},
    'ts',
  );
  expect(report).toEqual({ verified: ['measure', 'width', 'call'], diagnostics: [] });
});
