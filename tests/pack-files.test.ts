import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { ambientContracts } from '../packages/core/src/library.js';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'pack-files-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const box = 'interface Box {\n  /** @range 0 9 */\n  readonly size: number;\n}\n';
const cup = 'interface Cup {\n  /** @range 0 5 */\n  readonly depth: number;\n}\n';
const use = `/** @ensures 0 <= result && result <= 14 */
export function total(b: Box, c: Cup): number { return b.size + c.depth; }
`;

function project(name: string, files: Record<string, string>) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'parts'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return (options = {}) =>
    verify([join(dir, 'use.ts'), join(dir, 'index.d.ts')], { numericMode: 'safe-integer', ...options });
}

test('a pack includes the files it references, and theirs', async () => {
  const files = {
    'use.ts': use,
    'index.d.ts': '/// <reference path="./parts/box.d.ts" />\n',
    'parts/box.d.ts': '/// <reference path="./cup.d.ts" />\n' + box,
    'parts/cup.d.ts': '/// <reference path="../index.d.ts" />\n' + cup,
  };
  const run = project('nested', files);
  expect(await run()).toMatchObject({ verified: ['total'], diagnostics: [] });
  // Approving a pack approves its files; leaving it out rejects all of them.
  expect((await run({ approvedContracts: [join(root, 'nested', 'index.d.ts')] })).verified).toEqual(['total']);
  const denied = await run({ approvedContracts: ['es'] });
  expect(denied.verified).toEqual([]);
  expect(denied.diagnostics).toMatchObject([
    { file: expect.stringMatching(/box/), message: 'Unapproved contract pack' },
    { file: expect.stringMatching(/cup/), message: 'Unapproved contract pack' },
    { file: expect.stringMatching(/use/) },
  ]);

  const wrong = project('wrong', { ...files, 'use.ts': use.replace('14', '13') });
  expect((await wrong()).verified).toEqual([]);
});

test('approval of one file does not extend to a pack that references it', async () => {
  const run = project('partial', {
    'use.ts': use,
    'index.d.ts': '/// <reference path="./parts/box.d.ts" />\n' + cup,
    'parts/box.d.ts': box,
  });
  const report = await run({ approvedContracts: [join(root, 'partial', 'parts/box.d.ts')] });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { file: expect.stringMatching(/index/), message: 'Unapproved contract pack' },
    { file: expect.stringMatching(/use/) },
  ]);
});

test.each([
  ['missing', '/// <reference path="./parts/none.d.ts" />\n' + box, "Cannot find name 'Cup'"],
  ['source', '/// <reference path="./use.ts" />\n' + box, "Cannot find name 'Cup'"],
  ['duplicate', '/// <reference path="./parts/box.d.ts" />\n' + box, 'Duplicate interface Box'],
  ['empty', '// nothing\n', "Cannot find name 'Box'"],
])('rejects a pack with a %s reference', async (name, index, message) => {
  const run = project(name, { 'use.ts': use, 'index.d.ts': index, 'parts/box.d.ts': box });
  const report = await run();
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

const readAmbient = (text: string) =>
  ambientContracts(ts.createSourceFile('test.d.ts', text, ts.ScriptTarget.ES2022, true));

test('ambient contracts keep their offsets across unrelated declarations', () => {
  const other = 'interface Other { name: string }\r\ntype Label = string;';
  const gap = other.replace(/[^\r\n]/g, ' ');
  const tail = '\n// end of file\n';
  expect(readAmbient(other)).toBeUndefined();
  expect(readAmbient(other + box + other + cup + other + tail)?.text).toBe(gap + box + gap + cup + gap + tail);
});
