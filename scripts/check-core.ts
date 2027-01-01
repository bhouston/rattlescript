import { deepStrictEqual, ok } from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import type { ContractStrength, Evidence, GoalEvidence } from '@verifyscript/core';
import { analyze } from '../packages/core/dist/pipeline.js';
import { replayFeasibility, witnesses, type Witness } from './replay-feasibility.js';

import { modules } from './self-options.js';

// Count concrete named declarations and methods, including accessors. Exclude
// nested functions, constructors, callbacks, signatures and declaration files.
const inventory: Record<string, number> = {};
const proofs: {
  key: string;
  name: string;
  clauses: string[];
  requires: string[];
  mode: string;
  trusted: string[];
  queries: number;
  goals: (GoalEvidence & { witness?: Witness })[];
  checks: { linear: number; replayedSat: number; solverOnly: number };
  certified: boolean;
  level: 'core' | 'conditional';
  reasons: string[];
  strength: Pick<ContractStrength, 'status' | 'restated'>;
}[] = [];
for (const pkg of ['ir', 'core', 'cli']) {
  let declarations = 0;
  for (const path of readdirSync('packages/' + pkg + '/src', { recursive: true, encoding: 'utf8' }).toSorted()) {
    if (!/\.[jt]s$/.test(path) || path.endsWith('.d.ts')) continue;
    const key = pkg + '/src/' + path.replaceAll('\\', '/');
    const file = 'packages/' + key;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const functions = new Map<string, ts.FunctionDeclaration>();
    for (const node of source.statements) {
      if (ts.isFunctionDeclaration(node) && node.body && node.name) {
        declarations++;
        functions.set(node.name.text, node);
      }
      if (ts.isClassDeclaration(node))
        for (const member of node.members) {
          if (
            (ts.isMethodDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) &&
            member.body
          )
            declarations++;
        }
    }
    if (!/(^|\/)verified-/.test(path)) continue;
    const options = modules[key];
    ok(options, 'Missing self-check policy for ' + key);
    // Run the same pipeline as verifyWithEvidence and reviewContracts, collecting both in one pass.
    const evidence: Evidence[] = [];
    const strength: ContractStrength[] = [];
    const report = await analyze(
      [file],
      false,
      { ...options, proofLevels: true },
      {
        evidence,
        review: { cases: [], strength },
      },
    );
    deepStrictEqual(report.diagnostics, []);
    const names = [...functions.keys()].toSorted();
    deepStrictEqual(evidence.map((e) => e.name).toSorted(), names);
    deepStrictEqual(report.proofLevels?.map((p) => p.name).toSorted(), names);
    deepStrictEqual(strength.map((s) => s.name).toSorted(), names);
    for (const { name, goals, trusted, numericMode } of evidence) {
      const { level, reasons } = report.proofLevels!.find((p) => p.name === name)!;
      const { status, restated } = strength.find((s) => s.name === name)!;
      const clauses = [
        ...new Set(goals.flatMap((g) => (g.clause && g.result === 'unsat' ? [g.clause] : []))),
      ].toSorted();
      ok(clauses.length, 'Missing named guarantees for ' + name);
      const fn = functions.get(name)!;
      const requires = ts
        .getJSDocTags(fn)
        .filter((tag) => tag.tagName.text === 'requires')
        .map((tag) => ts.getTextOfJSDocComment(tag.comment)?.trim() ?? '');
      const sat = goals.filter((g) => g.result === 'sat');
      const linear = goals.filter((g) => g.method === 'checked-linear-certificate').length;
      let witness: Witness | undefined;
      if (options.requireCertificates) {
        deepStrictEqual(trusted, []);
        deepStrictEqual(
          sat.map((g) => g.violation),
          requires.length ? ['Unsatisfiable preconditions'] : [],
        );
        deepStrictEqual(linear, goals.length - sat.length);
        if (requires.length) {
          deepStrictEqual(numericMode, 'safe-integer');
          witness = witnesses[name];
          ok(witness, 'Missing feasibility witness for ' + name);
          replayFeasibility(fn, witness);
        }
      }
      const replayedSat = witness ? 1 : 0;
      proofs.push({
        key,
        name,
        clauses,
        requires,
        mode: numericMode,
        trusted: trusted.map((t) => t.name).toSorted(),
        queries: goals.length,
        goals: goals.map((g) => ({ ...g, file, witness: g.result === 'sat' ? witness : undefined })),
        checks: { linear, replayedSat, solverOnly: goals.length - linear - replayedSat },
        certified: !!options.requireCertificates,
        level,
        reasons,
        strength: { status, restated },
      });
    }
  }
  inventory[pkg] = declarations;
}
const snapshot = proofs.map(({ key, name, clauses, requires, mode, trusted, certified, checks }) => ({
  key,
  name,
  clauses,
  requires,
  mode,
  trusted,
  certified,
  checks,
}));
const baseline = 'scripts/self-coverage.json';
if (process.argv.includes('--update')) writeFileSync(baseline, JSON.stringify(snapshot, null, 2) + '\n');
deepStrictEqual(snapshot, JSON.parse(readFileSync(baseline, 'utf8')));
const goals = proofs.flatMap((p) => p.goals);
const total = goals.length;
const linear = goals.filter((g) => g.method === 'checked-linear-certificate').length;
const replayedSat = goals.filter((g) => g.witness).length;
const sat = goals.filter((g) => g.result === 'sat').length;
const external = goals.filter((g) => g.support?.used.some((p) => p.kind === 'external')).length;
const counts = { total, linear, sat, replayedSat, solverOnly: total - linear - replayedSat, external };
const totalDeclarations = Object.values(inventory).reduce((sum, n) => sum + n, 0);
const percentage = (n: number, denominator: number) => (denominator ? Math.floor((10000 * n) / denominator) / 100 : 0);
const coverage = percentage(proofs.length, totalDeclarations);
const core = proofs.filter((p) => p.level === 'core').length;
const conditional = proofs.length - core;
const independent = proofs.filter((p) => p.strength.status === 'exact' && !p.strength.restated).length;
const coreCoverage = percentage(core, totalDeclarations);
const conditionalCoverage = percentage(conditional, totalDeclarations);
const independentShare = percentage(independent, proofs.length);
const summary = [
  '### VerifyScript self-verification',
  `- Verified ${proofs.length} of ${totalDeclarations} IR, core and CLI declarations (${coverage}%)`,
  `- Of all declarations, ${core} have core proofs (${coreCoverage}%) and ${conditional} are verified under assumptions (${conditionalCoverage}%).`,
  `- Of ${proofs.length} verified contracts, ${independent} are exact without repeating the body (${independentShare}%).`,
  ...Object.entries(inventory).map(
    ([pkg, declarations]) =>
      '- ' +
      pkg +
      ' verified ' +
      proofs.filter((p) => p.key.startsWith(pkg + '/')).length +
      ' of ' +
      declarations +
      ' declarations',
  ),
  '',
  '- Excludes constructors, nested functions, arrows, signatures and declaration files. Counts cover helper bodies only, leaving translation and the overall proof checker trusted.',
  `- Of ${total} goals, ${linear} have checked linear certificates, ${replayedSat} have independently replayed feasibility witnesses and ${counts.solverOnly} rely on solver answers alone.`,
  `- Replayed ${replayedSat} of ${sat} feasibility goals. External assumptions appear in recorded support for ${external} of ${total - sat} unsatisfiable goals. Pack references include intrinsics and do not imply dependence.`,
  '',
  '| Package | Function | Proof level | Strength | Mode | Requires | Named guarantees | Goals | Linear | Replayed SAT | Solver only | Pack references |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...proofs.map((p) =>
    [
      '',
      p.key.split('/')[0],
      p.name,
      p.level,
      p.strength.status + (p.strength.restated ? ' (repeats body)' : ''),
      p.mode,
      p.requires.length,
      p.clauses.length,
      p.queries,
      p.checks.linear,
      p.checks.replayedSat,
      p.checks.solverOnly,
      p.trusted.join(', ') || 'none',
      '',
    ].join(' | '),
  ),
  '',
].join('\n');
console.log(summary);
mkdirSync('coverage/self', { recursive: true });
const metrics = { coverage, coreCoverage, conditionalCoverage, independentShare, core, conditional, independent };
writeFileSync('coverage/self/report.json', JSON.stringify({ ...metrics, inventory, counts, proofs }, null, 2));
writeFileSync('coverage/self/summary.md', summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `coverage=${coverage}\n`);
