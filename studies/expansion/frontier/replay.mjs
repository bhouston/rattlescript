import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { strictEqual, ok } from 'node:assert';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const corpus = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function instrument(file, source, cases) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lines = source.split('\n');
  const annotations = [];
  for (const c of cases) {
    const node = ast.statements.find(
      (n) =>
        ts.isFunctionDeclaration(n) &&
        n.name?.text === c.name &&
        ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1 === c.line,
    );
    ok(node, 'Source mismatch ' + c.name);
    ok(!node.getFullText(ast).split(node.getText(ast))[0].includes('@ensures'), c.name + ' already contracted');
    const end = ast.getLineAndCharacterOfPosition(node.end).line + 1;
    annotations.push({ ...c, end });
  }
  annotations.sort((a, b) => a.line - b.line);
  for (const c of annotations.toReversed()) lines.splice(c.line - 1, 0, '/** @ensures ' + c.claim + ' */');
  return {
    text: lines.join('\n'),
    targets: annotations.map((c, i) => ({ ...c, start: c.line + i + 1, end: c.end + i + 1 })),
  };
}

export function classify(report, c, cwd) {
  const location = (d) => relative(cwd, resolve(cwd, d.file)).replaceAll('\\', '/');
  const here = (d) => location(d) === c.file;
  const inside = (d) => here(d) && d.line >= c.start && d.line <= c.end;
  const matches = report.summaries.filter((s) => inside(s) && s.name.split(' (')[0] === c.name);
  // The injected one-line contract sits immediately above the declaration.
  const direct = report.diagnostics.find((d) => inside(d) || (here(d) && d.line === c.start - 1));
  const affected = report.diagnostics.find((d) =>
    d.affected?.some((a) => inside(a) && a.name.split(' (')[0] === c.name),
  );
  const summary = matches[0];
  if (
    matches.length === 1 &&
    summary.postconditions > summary.trivialPostconditions &&
    report.verified.includes(summary.name) &&
    !direct &&
    !affected
  ) {
    return { status: 'proved', requires: summary.preconditions };
  }
  const problem = direct ?? affected ?? report.diagnostics.find(here);
  if (!problem) return { status: 'unmeasured' };
  return {
    status: direct || affected ? 'blocked' : 'file blocker',
    ...(problem === affected && !direct ? { affectedBy: location(problem) } : {}),
    line: problem.line,
    message: problem.message.replaceAll(cwd + '/', ''),
  };
}

export function batchContext(report, cwd) {
  const { attempts, retries, resources } = report.metrics ?? {};
  const d = report.diagnostics[0];
  return {
    diagnostics: report.diagnostics.length,
    unchecked: report.unchecked ?? null,
    first: d
      ? { file: relative(cwd, resolve(cwd, d.file)), line: d.line, message: d.message.replaceAll(cwd + '/', '') }
      : null,
    solver: report.metrics ? { attempts, retries, resources } : null,
  };
}

function replay([project, root, binary, split, build, metrics]) {
  ok(metrics === undefined || metrics === '--study-metrics');
  const { ref, cases } = corpus[project];
  ok(
    ['train', 'holdout'].includes(split) && build,
    'Expected project, disposable checkout, CLI path, train|holdout, build ID',
  );
  const cwd = resolve(root),
    cli = resolve(binary);
  const gitRead = (...args) => execFileSync('git-dedup', args, { cwd, encoding: 'utf8' });
  strictEqual(gitRead('rev-parse', 'HEAD').trim(), ref);
  strictEqual(gitRead('branch', '--show-current').trim(), '', 'Use detached worktree');
  const groups = Object.groupBy(
    cases.filter((c) => Boolean(c.holdout) === (split === 'holdout')),
    (c) => c.file,
  );
  const files = Object.keys(groups);
  const inputs = files.map((file) => {
    const path = resolve(cwd, file);
    const source = readFileSync(path, 'utf8');
    strictEqual(source, gitRead('show', 'HEAD:' + file), 'Modified file ' + file);
    return { path, source, ...instrument(file, source, groups[file]) };
  });
  const batches = Object.values(
    Object.groupBy(files, (file) =>
      file.startsWith('understand-anything-plugin/src/')
        ? 'plugin'
        : file.startsWith('packages/eslint-')
          ? 'eslint'
          : file.startsWith('compiler/')
            ? 'compiler'
            : file.includes('/dashboard/')
              ? 'dashboard'
              : file.endsWith('.js')
                ? 'js'
                : 'other',
    ),
  );
  const args = batches.map((batch) => [
    'check',
    '--no-config',
    ...(metrics ? [metrics] : []),
    '--json',
    '--query-resource-limit',
    '2000000',
    ...(batch[0].endsWith('.js') ? ['--isolated'] : []),
    ...batch,
  ]);
  const version = execFileSync(process.execPath, [cli, '--version'], { cwd, encoding: 'utf8' }).trim();
  const changed = [];
  try {
    for (const input of inputs) {
      writeFileSync(input.path, input.text);
      changed.push(input);
    }
    const start = performance.now();
    const context = [];
    const rows = args.flatMap((batch, index) => {
      const run = spawnSync(process.execPath, [cli, ...batch], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64000000,
        timeout: 600000,
      });

      const targets = inputs
        .filter((input) => batches[index].includes(relative(cwd, input.path)))
        .flatMap((input) => input.targets);
      if (run.error?.code === 'ETIMEDOUT') {
        context.push({ files: batches[index], timeoutMs: 600000 });
        return targets.map((c) => ({ id: c.file + '#' + c.name, status: 'unmeasured', reason: 'timeout' }));
      }
      if (run.error || ![0, 1].includes(run.status)) throw run.error ?? Error(run.stderr);
      let report;
      try {
        report = JSON.parse(run.stdout);
      } catch {
        throw Error(run.stderr + run.stdout.slice(0, 500));
      }
      context.push({ files: batches[index], ...batchContext(report, cwd) });
      return targets.map((c) => ({ id: c.file + '#' + c.name, ...classify(report, c, cwd) }));
    });
    const elapsedMs = Math.round(performance.now() - start);
    console.log(
      JSON.stringify(
        {
          project,
          ref,
          split,
          build,
          version,
          elapsedMs,
          node: process.version,
          context,
          inputs: digest([ref, args, groups]),
          rows,
        },
        null,
        2,
      ),
    );
    if (context.some((group) => group.timeoutMs)) process.exitCode = 2;
  } finally {
    for (const input of changed)
      if (readFileSync(input.path, 'utf8') === input.text) writeFileSync(input.path, input.source);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) replay(process.argv.slice(2));
