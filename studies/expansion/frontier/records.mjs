import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { normalize } from '../normalize.mjs';
import { batchContext, classify, digest, instrument } from './replay.mjs';

export const manifest = JSON.parse(readFileSync(new URL('./records.json', import.meta.url), 'utf8'));
const hash = (text) => createHash('sha256').update(text).digest('hex');

// Locate the same declarations again after expansion, which can remove line breaks.
export function annotate(file, source, cases, phase) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return instrument(
    file,
    source,
    cases.map((c) => {
      const matches = ast.statements.filter((n) => ts.isFunctionDeclaration(n) && n.name?.text === c.name);
      assert.equal(matches.length, 1, c.name);
      const line = ast.getLineAndCharacterOfPosition(matches[0].getStart()).line + 1;
      if (phase === 'original') {
        assert.equal(line, c.line, c.name);
        assert.equal(hash(matches[0].getText()), c.sha256, c.name);
      }
      return { ...c, line, claim: phase === 'negated' ? '!(' + c.claim + ')' : c.claim };
    }),
  );
}

function outcome(report, c, cwd) {
  const result = classify(report, c, cwd);
  const location = (d) => relative(cwd, resolve(cwd, d.file)).replaceAll('\\', '/');
  // Earlier builds named the dependent function only in the diagnostic text.
  const dependency = report.diagnostics.find((d) =>
    d.message.startsWith(c.name + ' depends on a type that TypeScript infers'),
  );
  if (dependency)
    return { status: 'blocked', affectedBy: location(dependency), line: dependency.line, message: dependency.message };
  if (result.status !== 'proved') return result;
  const level = report.proofLevels?.find((p) => p.name === c.name && location(p) === c.file && p.line === c.start);
  return {
    ...result,
    level: level?.level ?? 'unknown',
    reasons: level?.reasons,
    uncheckedUses: report.uncheckedCalls?.filter((u) => u.name === c.name).length ?? 0,
  };
}

function run(cwd, cli, files, phase) {
  const changed = [];
  const inputs = files.map((f) => ({
    ...f,
    ...annotate(f.file, phase === 'original' ? f.source : f.expanded, f.cases, phase),
  }));
  const args = [
    'check',
    '--no-config',
    '--contracts-only',
    '--json',
    '--query-resource-limit',
    '2000000',
    ...files.map((f) => f.file),
  ];
  try {
    for (const input of inputs) {
      assert.equal(readFileSync(input.path, 'utf8'), input.source);
      writeFileSync(input.path, input.text);
      changed.push(input);
    }
    const start = performance.now();
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 450000,
      maxBuffer: 64000000,
    });
    if (result.error || ![0, 1].includes(result.status)) throw result.error ?? Error(result.stderr);
    const elapsedMs = Math.round(performance.now() - start);
    const report = JSON.parse(result.stdout);
    assert.notEqual(report.complete, false, 'Incomplete verification');
    return {
      phase,
      elapsedMs,
      inputs: digest([args, inputs.map((i) => i.text)]),
      ...batchContext(report, cwd),
      withoutContract: report.withoutContract ?? 0,
      uncheckedCalls: report.uncheckedCalls?.length ?? 0,
      rows: inputs.flatMap((i) => i.targets.map((c) => ({ id: c.file + '#' + c.name, ...outcome(report, c, cwd) }))),
    };
  } finally {
    for (const input of changed)
      if (readFileSync(input.path, 'utf8') === input.text) writeFileSync(input.path, input.source);
  }
}

function replay([root, binary, group, build]) {
  assert(['fresh', 'prior'].includes(group) && build, 'Expected detached checkout, CLI path, fresh|prior and build ID');
  const cwd = resolve(root),
    cli = resolve(binary),
    cases = manifest[group];
  const git = (...args) => execFileSync('git-dedup', args, { cwd, encoding: 'utf8' });
  assert.equal(git('rev-parse', 'HEAD').trim(), manifest.ref);
  assert.equal(git('branch', '--show-current').trim(), '', 'Use a detached worktree');
  const clean = () => assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', 'Use a clean worktree');
  clean();
  const files = Object.entries(Object.groupBy(cases, (c) => c.file)).map(([file, targets]) => {
    const path = resolve(cwd, file),
      source = readFileSync(path, 'utf8');
    assert.equal(source, git('show', 'HEAD:' + file));
    return { path, file, source, cases: targets };
  });
  const original = run(cwd, cli, files, 'original');
  clean();
  const start = performance.now();
  const { revised, edits } = normalize(cwd, manifest.config, cases);
  const normalizeMs = Math.round(performance.now() - start);
  for (const f of files) {
    f.expanded = revised.get(f.path) ?? f.source;
    // Reconstruct every edit against the pinned text, retaining existing contract comments.
    let expected = f.source;
    for (const e of edits.filter((edit) => edit.file === f.file).toSorted((a, b) => b.start - a.start)) {
      assert.equal(expected.slice(e.start, e.end), e.old);
      assert(!e.old.includes('/*') && !e.old.includes('//'), 'Refusing to remove comments');
      expected = expected.slice(0, e.start) + e.text + expected.slice(e.end);
    }
    assert.equal(f.expanded, expected);
  }
  const expanded = run(cwd, cli, files, 'expanded');
  clean();
  const negated = run(cwd, cli, files, 'negated');
  clean();
  console.log(
    JSON.stringify(
      {
        project: 't3code',
        ref: manifest.ref,
        group,
        build,
        node: process.version,
        manifest: digest(manifest),
        normalizeMs,
        edits,
        original,
        expanded,
        negated,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) replay(process.argv.slice(2));
