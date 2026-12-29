import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { checkInventory } from './inventory.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'study-inventory-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
writeFileSync(join(cwd, 'a.js'), 'export const f = () => [1].map(x => x);');
writeFileSync(join(cwd, 'b.ts'), 'class B { constructor() {} get size() { return 1 } } export function f() {}');
writeFileSync(join(cwd, 'b.d.ts'), 'export declare function f(): void;');
writeFileSync(join(cwd, 'a.test.js'), 'test("example", () => {});');

const fixture = {
  roots: ['.', 'a.js'],
  total: 4,
  strip: [{ source: 'b.ts', output: 'stripped.js' }],
  proofs: ['a.js#f', 'b.ts#f'],
};
const summary = { name: 'f', postconditions: 2, trivialPostconditions: 0 };
const report = {
  diagnostics: [],
  verified: ['f', 'f', 'helper'],
  summaries: [
    { ...summary, file: join(cwd, 'a.js') },
    { ...summary, file: join(cwd, 'stripped.js') },
    { name: 'helper', postconditions: 0, trivialPostconditions: 0 },
  ],
};

test('counts distinct functions across files, including a type-erased module', () => {
  checkInventory(cwd, fixture, report);
});

test('rejects missing, repeated or trivial proofs and changed production counts', () => {
  expect(() => checkInventory(cwd, fixture, { ...report, verified: ['f'] })).toThrow(/Missing proof/);
  const first = report.summaries[0];
  expect(() => checkInventory(cwd, fixture, { ...report, summaries: [first, first] })).toThrow(/Duplicate/);
  expect(() =>
    checkInventory(cwd, fixture, {
      ...report,
      summaries: [first, { ...report.summaries[1], trivialPostconditions: 2 }],
    }),
  ).toThrow();
  expect(() => checkInventory(cwd, { ...fixture, total: 3 }, report)).toThrow(/inventory changed/);
});

test('resolves virtual TypeScript filenames only for inventoried sources', () => {
  const virtual = { ...summary, file: join(cwd, 'b.ts.js') };
  checkInventory(cwd, fixture, { ...report, summaries: [report.summaries[0], virtual] });
  const other = { ...summary, file: join(cwd, 'other.ts.js') };
  expect(() => checkInventory(cwd, fixture, { ...report, summaries: [other] })).toThrow(/outside production/);
});

test('fork manifests, reports, index and homepage agree on coverage', () => {
  const projects = JSON.parse(readFileSync(join(import.meta.dirname, 'projects.json'), 'utf8'));
  const docs = join(import.meta.dirname, '../../packages/docs');
  const page = (slug) => readFileSync(join(docs, 'docs/case-studies', slug + '.md'), 'utf8');
  const index = page('index');
  const rows = index.split('\n').filter((line) => line.startsWith('| ['));
  let verified = 0;
  for (const row of rows) {
    const [, link, integration, counts] = row.split('|').map((cell) => cell.trim());
    verified += Number(counts.split(' ')[0].replaceAll(',', ''));
    const repo = integration.match(/github\.com\/bhouston\/([^/]+)\/tree\/verifyscript-contracts/)?.[1];
    if (!repo) continue;
    const project = projects[repo];
    const slug = link.match(/\((.+)\.md\)/)[1];
    expect(counts).toBe(project.proofs.length + ' of ' + project.total.toLocaleString('en-US'));
    expect(page(slug)).toContain(counts + ' functions and methods');
  }
  for (const [repo, project] of Object.entries(projects)) {
    if (project.proofs) expect(index).toContain('/bhouston/' + repo + '/tree/verifyscript-contracts');
  }
  const formatted = verified.toLocaleString('en-US');
  expect(index).toContain(rows.length + ' studies below cover **' + formatted);
  expect(readFileSync(join(docs, 'src/pages/index.jsx'), 'utf8')).toContain(
    rows.length + ' projects and verified ' + formatted,
  );
});
