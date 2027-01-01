import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('module-cache-');
const source = `const lengths = new Map<string,number>();
/** @ensures target: result === text.length */
export function subject(text: string): number {
 lengths.delete(text);
 lengths.set(text,text.length);
 return text.length;
}`;
test('a private cache update says nothing about the return value', async () => {
  await expectProofPair({
    source,
    property: 'result === text.length',
    replacement: 'result > text.length',
    witness: {},
  });
});
test.each(['export const alias = lengths;', 'const size = lengths.size;', 'const prior = lengths.get("x");'])(
  'rejects observable contents with %s',
  async (extra) => {
    expect((await check(source + extra, {}, 'ts')).diagnostics[0]?.message).toMatch(/contents are unknown/);
  },
);
test('checks arguments to discarded writes', async () => {
  const report = await check(
    source.replace('text,text.length', 'text,read(text)') +
      `
/** @requires text.length > 0 */
function read(text:string):number { return text.length; }`,
    {},
    'ts',
  );
  expect(report.diagnostics[0]?.message).toMatch(/Precondition failed/);
});

const reset = `/** @type {{ dirs: string[], lastStarted: number }} */
const config = { dirs: [], lastStarted: 1 };
/**
 * @returns {void}
 * @ensures resetTime: config.lastStarted === 0
 */
export function reset() {
  config.dirs = [];
  config.lastStarted = 0;
}`;
test('a private reset establishes the stored time on every call', async () => {
  expect(await check(reset.replace('config.lastStarted === 0', 'true'), {})).toMatchObject({
    verified: ['reset'],
    diagnostics: [],
  });
  expect(await check(reset, {})).toMatchObject({ verified: ['reset'], diagnostics: [] });
  expect(await check(reset.replace('=== 0', '=== 1'), {})).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed', line: 5, clause: 'resetTime', counterexample: {} }],
  });
});

test.each([
  ['exposed constant', reset + '\nexport { config };'],
  ['escaped alias', reset + '\nconst alias = config;'],
  ['a missing store', reset.replace('config.lastStarted = 0;', '')],
  ['a conditional store', reset.replace('config.dirs = [];', 'if (config.lastStarted) config.dirs = [];')],
  ['an entry read', reset.replace('config.lastStarted === 0', 'old(config.lastStarted) === 0')],
  ['a setter', reset.replace('lastStarted: 1', 'set lastStarted(/** @type {number} */ value) {}')],
])('refuses a reset with %s', async (_, text) => {
  const report = await check(text, {});
  expect(report.verified).not.toContain('reset');
  expect(report.diagnostics[0]?.message).toMatch(/contents are unknown/);
});
