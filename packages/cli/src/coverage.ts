import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';
import { hasContract, type ContractSummary, type Project, type Report } from '@verifyscript/core';

const declaration = /\.d\.[cm]?ts$/i;

// Keep non-target files in the project for import resolution and write analysis.
// A tsconfig already makes this selection in loadProject.
export function discover(project: Project): Project {
  const files: string[] = [];
  const skipped = [...project.skipped];
  for (const file of project.files) {
    accessSync(file, constants.R_OK);
    if (declaration.test(file) || hasContract(file)) files.push(file);
    else skipped.push(file);
  }
  if (!files.some((file) => !declaration.test(file)))
    throw new Error('No source file with contracts in the selected inputs');
  return { ...project, files, skipped };
}

type Entry = { line: number; column: number; name: string; level?: 'core' | 'conditional' };
type Source = { file: string; declarations: Entry[] };
export type Coverage = { files: Source[]; total: number; verified: number; core: number };

function totals(files: Source[]): Coverage {
  let total = 0,
    verified = 0,
    core = 0;
  for (const source of files)
    for (const entry of source.declarations) {
      total++;
      if (entry.level) verified++;
      if (entry.level === 'core') core++;
    }
  return { total, verified, core, files };
}

// Overlapping groups and globs must not count the same implementation twice.
export function mergeCoverage(reports: Coverage[]): Coverage {
  const files = new Map<string, Map<string, Entry>>();
  for (const report of reports)
    for (const { file, declarations } of report.files) {
      const entries = files.get(file) ?? new Map<string, Entry>();
      files.set(file, entries);
      for (const entry of declarations) {
        const key = entry.line + ':' + entry.column;
        const previous = entries.get(key);
        if (!previous?.level || entry.level === 'conditional') entries.set(key, entry);
      }
    }
  return totals(Array.from(files, ([file, entries]) => ({ file, declarations: [...entries.values()] })));
}

export function declarationCoverage(project: Project, summaries: ContractSummary[], report: Report): Coverage {
  const paths = new Set(
    [...project.files, ...project.skipped].filter((p) => !declaration.test(p)).map((p) => resolve(p)),
  );
  const original = (path: string) => {
    const file = resolve(path);
    return !paths.has(file) && file.endsWith('.ts.js') ? file.slice(0, -3) : file;
  };
  const key = (s: Pick<ContractSummary, 'file' | 'line' | 'column' | 'name'>) =>
    JSON.stringify([original(s.file), s.line, s.column, s.name]);
  const levels = new Map(report.proofLevels?.map((p) => [key(p), p.level]));
  const proofs = new Map<string, ContractSummary[]>();
  for (const item of summaries) {
    if (item.postconditions <= item.trivialPostconditions || !levels.has(key(item))) continue;
    const path = original(item.file);
    const list = proofs.get(path) ?? [];
    list.push(item);
    proofs.set(path, list);
  }

  const files: Source[] = [];
  for (const path of paths) {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      path.endsWith('.vts') ? ts.ScriptKind.TS : undefined,
    );
    const declarations: Entry[] = [];
    const positions = new Map<number, Entry>();
    const names = new Map<string, Entry | undefined>();
    function visit(node: ts.Node) {
      if (ts.isFunctionLike(node) && 'body' in node && node.body && !ts.isConstructorDeclaration(node)) {
        const start = node.getStart(source);
        const { line, character } = source.getLineAndCharacterOfPosition(start);
        const owner = node.parent;
        const binding = ts.isVariableDeclaration(owner) || ts.isPropertyAssignment(owner) ? owner.name : undefined;
        const prefix = ts.isClassLike(owner) && owner.name ? owner.name.text + '.' : '';
        const kind = ts.isGetAccessorDeclaration(node) ? 'get.' : ts.isSetAccessorDeclaration(node) ? 'set.' : '';
        const name = node.name || binding ? prefix + kind + (node.name ?? binding)!.getText(source) : '(anonymous)';
        const entry: Entry = { line: line + 1, column: character + 1, name };
        declarations.push(entry);
        positions.set(start, entry);
        if (node.name) positions.set(node.name.getStart(source), entry);
        if (binding) positions.set(binding.getStart(source), entry);
        names.set(name, names.has(name) ? undefined : entry);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    for (const proof of proofs.get(path) ?? []) {
      const start = proof.line > 0 ? source.getLineStarts().at(proof.line - 1) : undefined;
      const entry =
        (start !== undefined ? positions.get(start + proof.column - 1) : undefined) ?? names.get(proof.name);
      if (entry) entry.level = levels.get(key(proof));
    }
    files.push({ file: relative(process.cwd(), path).replaceAll('\\', '/'), declarations });
  }
  return totals(files);
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function writeCoverage(report: Coverage, json: boolean) {
  const dir = 'coverage/verifyscript';
  const percent = report.total ? Math.floor((10000 * report.verified) / report.total) / 100 : 0;
  const summary =
    'Declaration coverage: ' + report.verified + '/' + report.total + ' (' + percent + '%), ' + report.core + ' core';
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/coverage.json', JSON.stringify(report, null, 2) + '\n');
  const sections = report.files.map(({ file, declarations }) => {
    const verified = declarations.filter((d) => d.level).length;
    return `<details><summary>${escape(file)} · ${verified}/${declarations.length}</summary><ul>${declarations
      .map(
        (d) =>
          `<li><code>${d.line}:${d.column} ${escape(d.name)}</code> · ${d.level ?? 'no verified postcondition'}</li>`,
      )
      .join('')}</ul></details>`;
  });
  writeFileSync(
    dir + '/index.html',
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>VerifyScript coverage</title>
<style>body{font:16px/1.55 system-ui;max-width:68rem;margin:3rem auto;padding:0 1rem;color:#172738}h1{font-size:1.5rem}details{padding:.65rem 0;border-top:1px solid #ccd6df;overflow-wrap:anywhere}summary{cursor:pointer;color:#165785}li{margin:.25rem 0}</style>
<h1>${summary}</h1><p>Functions and methods with a verified nontrivial postcondition. Includes callbacks and accessors. Excludes constructors and declaration files.</p>
${sections.join('\n')}`,
  );
  if (!json) console.log(summary + ' · ' + dir + '/index.html');
}
