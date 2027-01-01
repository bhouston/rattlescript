import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-factory-notification-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string) {
  const path = join(dir, 'array' + ++id + '.ts');
  writeFileSync(path, body);
  return verify([path]);
}

const error = `declare function createError(code: string, text: string): new () => Error;
const LimitError = createError('LIMIT', 'The limit is not a positive number');

/** @ensures limit > 0 */
export function checkLimit(limit: number): void {
  if (!(limit > 0)) throw new LimitError();
}
`;
const warning = `declare function createWarning(code: string, text: string): (detail: string) => void;
const warnUnsafe = createWarning('UNSAFE', 'The pattern %s is not safe');

/** @ensures Object.is(result, size) */
export function warned(source: string, size: number): number {
  if (source[0] !== '^') warnUnsafe(source);
  return size;
}
`;
test.each([
  [error, 'checkLimit', 'limit > 0', 'limit > 1'],
  [warning, 'warned', 'result, size', 'result, 1'],
] as const)('checks a factory product %#', async (source, name, property, wrong) => {
  expect(await check(source)).toMatchObject({ verified: [name], diagnostics: [], mayThrow: [name] });
  expect((await check(source.replace(property, wrong))).diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});

test('a warning can throw and enter a handler', async () => {
  const caught = warning.replace(
    "if (source[0] !== '^') warnUnsafe(source);",
    'try {warnUnsafe(source);} catch {return 0;}',
  );
  expect((await check(caught)).diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
});
test('a missing first character compares unequal to a nonempty literal', async () => {
  const condition = `/** @ensures implies(source === '',result) */
 export function missing(source:string):boolean{return source[0] !== 'a';}`;
  expect(await check(condition)).toMatchObject({ verified: ['missing'], diagnostics: [] });
  expect((await check(condition.replace("!== 'a'", "=== 'a'"))).diagnostics).toMatchObject([
    { message: 'Postcondition failed' },
  ]);
  expect((await check(condition.replace("!== 'a'", "=== ''"))).diagnostics[0]?.message).toContain(
    'String index out of bounds',
  );
});
test.each([
  error.replace('throw new LimitError();', '{const e = new LimitError();throw e;}'),
  warning.replace('warnUnsafe(source);', '{const alias = warnUnsafe;alias(source);}'),
  warning.replace('size: number', 'size: number, shared: {changed: boolean}'),
  warning.replace('const warnUnsafe', 'let warnUnsafe'),
])('rejects an observable result or mutable state %#', async (source) => {
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
test('a caller cannot assume the warning has no effects', async () => {
  const report = await check(
    warning +
      `
/** @ensures result === 1 */
export function caller():number {return warned('sample',1);}`,
  );
  expect(report.verified).toEqual(['warned']);
  expect(report.diagnostics[0]?.message).toMatch(/factory can run arbitrary code/);
});
