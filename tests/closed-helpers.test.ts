import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-helper-consumers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'subject.js');
const other = join(dir, 'other.js');
writeFileSync(
  join(dir, 'lib.js'),
  `/** @param {unknown} value
 * @returns {boolean}
 * @ensures result === (typeof value === 'string') */
const isString = (value) => typeof value === 'string';
export default { isString };`,
);
function run(use = '', claim = 'result', closedHelperImports = true) {
  writeFileSync(
    file,
    `import checks from './lib.js';
/** @param {unknown} value
 * @returns {boolean}
 * @ensures text: implies(value === '', ${claim}) */
export function isText(value) {return checks.isString(value);}`,
  );
  writeFileSync(other, use);
  return verifyWithAssumptions([file, other], { closedHelperImports, contractsOnly: true });
}
test('checks default helpers when all consumers only call the methods', async () => {
  const report = await run("import tools from './lib.js'; function use(){return tools.isString('a');}");
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('isText');
  expect(report.assumptions).toContainEqual(expect.objectContaining({ name: 'isText', closedHelperImports: true }));
  expect((await run('', '!result')).diagnostics).toMatchObject([
    { line: 4, clause: 'text', message: 'Postcondition failed', counterexample: { value: '""' } },
  ]);
});
test.each([
  '',
  "import tools from './lib.js'; tools.isString = () => false;",
  "import tools from './lib.js'; export {tools};",
  "import tools from './lib.js'; export const alias = tools;",
  "import tools from './lib.js'; export const item = {tools};",
  "export {default as tools} from './lib.js';",
  "import * as all from './lib.js'; all.default.isString = () => false;",
  "import('./lib.js').then(m => m.default.isString = () => false);",
])('cannot assume a stable default with %s', async (use) => {
  const report = await run(use, 'result', !!use);
  expect(report.verified).not.toContain('isText');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
