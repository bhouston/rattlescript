import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  proofs: ['a.js#f', 'b.ts#f'],
};
const summary = { name: 'f', postconditions: 2, trivialPostconditions: 0 };
const report = {
  diagnostics: [],
  verified: ['f', 'f', 'helper'],
  summaries: [
    { ...summary, file: join(cwd, 'a.js') },
    { ...summary, file: join(cwd, 'b.ts') },
    { name: 'helper', postconditions: 0, trivialPostconditions: 0 },
  ],
};

test('counts distinct functions across original source files', () => {
  checkInventory(cwd, fixture, report);
});

test('accepts a filename qualifier only for the same source declaration', () => {
  const qualified = (name) => ({
    ...report,
    verified: ['f', name],
    summaries: [report.summaries[0], { ...report.summaries[1], name }],
  });
  checkInventory(cwd, fixture, qualified('f (b.ts)'));
  expect(() => checkInventory(cwd, fixture, qualified('f (other.ts)'))).toThrow();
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

const docs = join(import.meta.dirname, '../../packages/docs');
const studyPage = (slug) => readFileSync(join(docs, 'docs/case-studies', slug + '.md'), 'utf8');

test('fork manifests, reports, index and homepage agree', () => {
  const projects = JSON.parse(readFileSync(join(import.meta.dirname, 'projects.json'), 'utf8'));
  const index = studyPage('index');
  const checked = [];
  // Adds up the bug tables on the pages that a part of the index lists.
  const count = (text) => {
    const total = { projects: 0, buggy: 0, bugs: 0, functions: 0 };
    for (const [row, slug] of text.matchAll(/^\| \[.+?\]\((.+?)\.md\).*$/gm)) {
      const body = studyPage(slug);
      const instructions = body.split('## Run it yourself')[1].split(/^## /m)[0].trim().split('\n');
      const [, , , clone, cd, install, verify] = instructions;
      expect(instructions, slug).toEqual([
        'Check out the branch and run the verification:',
        '',
        '```sh',
        clone,
        cd,
        install,
        verify,
        '```',
      ]);
      expect(clone, slug).toMatch(
        /^git clone (?:--branch verifyscript-case-study )?https:\/\/github\.com\/bhouston\/[^/ ]+\.git$/,
      );
      expect(cd, slug).toBe('cd ' + clone.split('/').at(-1).slice(0, -4));
      expect(install, slug).toMatch(/ (?:install|ci)(?: |$)/);
      expect(verify, slug).toMatch(/^(?:(?:npm|bun) run|pnpm|yarn|node \.yarn\/releases\/yarn-[\d.]+\.cjs) verify$/);
      const [, section = ''] = body.split(/^## Bugs found$/m);
      const affected = Array.from(section.split(/^## /m)[0].matchAll(/^\| \*\*.* \| (.+?) *\|$/gm), (bug) => bug[1]);
      const functions = new Set(affected.join().match(/`[^`]+`/g)).size;
      const cells = row.split('|').map((cell) => cell.trim());
      expect(Number(cells[2]), slug).toBe(affected.length);
      if (cells.length === 6) expect(Number(cells[3]), slug).toBe(functions);
      expect(row.includes('No bugs found.'), slug).toBe(affected.length === 0);
      total.projects++;
      total.buggy += affected.length ? 1 : 0;
      total.bugs += affected.length;
      total.functions += functions;

      const introduction = body.split('## Run it yourself')[0].trim().split('\n\n');
      expect(introduction, slug).toHaveLength(3);
      const intro = introduction.at(-1);
      expect(intro, slug).toMatch(
        /^\[.+?\]\(https:\/\/[^)]+\)[^\n]+\. We used VerifyScript to formally check contracts on \*\*\d+ (?:functions and methods|methods and accessors)\*\* and found \*\*\d+ bugs?\*\*\.$/,
      );
      expect(intro, slug).toContain('**' + affected.length + (affected.length === 1 ? ' bug**' : ' bugs**'));
      expect(body, slug).not.toContain('## Comparing check settings');
      expect(body, slug).toContain('## Why coverage stops here');

      const repo = body
        .match(
          /--branch verifyscript-case-study https:\/\/github\.com\/bhouston\/(\S+)\.git|bhouston\/([^/]+)\/tree\/verifyscript-case-study/,
        )
        ?.slice(1)
        .find(Boolean);
      if (!repo) continue;
      if (repo === 'three.js') {
        // The separate historical retry list covers a different set of declarations.
        expect(slug).toBe('threejs');
        expect(intro).toContain('**920 functions and methods**');
        continue;
      }
      checked.push(repo);
      const project = projects[repo];
      expect(body, slug).not.toContain('/verifyscript-contracts/');
      expect(intro, slug).toContain('**' + project.proofs.length + ' functions and methods**');
    }
    return total;
  };
  const [forks, users] = index.split(/^## Projects that use VerifyScript$/m).map(count);
  const manifests = Object.keys(projects).filter((repo) => projects[repo].proofs);
  expect(checked).toHaveLength(manifests.length);
  expect(new Set(checked)).toEqual(new Set(manifests));

  expect(index).toContain(
    `${forks.bugs + users.bugs} bugs in ${forks.buggy + users.buggy} of ${forks.projects + users.projects} projects`,
  );
  expect(index).toContain(`These ${users.projects} projects check`);
  expect(index).toContain(`${users.bugs} bugs in ${users.buggy} of them`);
  const home = readFileSync(join(docs, 'src/pages/index.jsx'), 'utf8');
  for (const page of [index, home]) {
    const text = page.replace(/<\/?strong>|\*\*/g, '');
    expect(text).toContain(`${forks.projects} open-source projects`);
    expect(text).toContain(
      `${forks.bugs} bugs affecting ${forks.functions} functions and methods in ${forks.buggy} of them`,
    );
  }
});

const rows = (text) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .slice(1, -1)
        .trim()
        .split(/ +\| +/),
    );

test('study totals agree with the retained review evidence', () => {
  const projects = studyPage('index');
  const reviews = readFileSync(join(import.meta.dirname, 'PROOF_REVIEW.md'), 'utf8').split(
    '## Proof levels and contract strength',
  )[1];
  const entries = [...projects.matchAll(/^\| \[(.+?)\]\((.+?)\.md\)/gm)];
  const counts = rows(reviews).slice(2);
  expect(counts).toHaveLength(entries.length);
  for (const [index, [, name, slug]] of entries.entries()) {
    const body = studyPage(slug);
    // Historical evidence for the retry experiment covers its fixed input list.
    const total =
      slug === 'threejs'
        ? readFileSync(join(import.meta.dirname, 'three-baseline.txt'), 'utf8')
            .trim()
            .split('\n')
            .slice(2)
            .filter((line) => !line.startsWith('rejected:')).length
        : Number(body.match(/\*\*(\d+) (?:of |functions and methods|methods and accessors)/)[1]);
    const [title, ...values] = counts[index];
    expect(title).toBe(name);
    const breakdown = rows(body.split('## Run it yourself')[0]).at(-1);
    expect(breakdown, slug).toBeUndefined();
    expect(values, slug).toHaveLength(7);
    for (const value of values) expect(value, slug).toMatch(/^\d+$/);
    const [core, conditional, independent, repeated, loose, undecided, missing] = values.map(Number);
    expect(core + conditional + missing, slug).toBe(total);
    expect(independent + repeated + loose + undecided + missing, slug).toBe(total);
  }
});

test('use root settings and keep study checkouts free of patch overlays', () => {
  const projects = JSON.parse(readFileSync(join(import.meta.dirname, 'projects.json'), 'utf8'));
  for (const [name, project] of Object.entries(projects)) {
    for (const field of ['args', 'moreArgs', 'strip']) expect(project, name).not.toHaveProperty(field);
  }
  expect(readdirSync(import.meta.dirname, { recursive: true }).filter((path) => path.endsWith('.patch'))).toEqual([]);
});

test('study pages omit separate integration, location, sample input and guarantee sections', () => {
  const removed =
    /^#{2,6} +(?:Scope|Comparing check settings|Shared inputs to try in Node|Where the contracts and fixes are|How it was integrated|What (?:else )?the (?:contracts|checks) (?:specify|guarantee|establish|cover)) *$/im;
  for (const file of readdirSync(join(docs, 'docs/case-studies'))) {
    if (!file.endsWith('.md') || file === 'index.md') continue;
    expect(studyPage(file.slice(0, -3)).match(removed)?.[0], file).toBeUndefined();
  }
});
