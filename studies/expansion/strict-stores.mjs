import { relative } from 'node:path';

const id = (d) => JSON.stringify([d.file, d.line, d.column, d.message]);

// A successful check can also include uncontracted helpers. Count only
// declarations with a nontrivial postcondition as in checkInventory.
export function compareStores(project, cwd, baseline, strict) {
  const key = ({ file, name }) => relative(cwd, file) + '#' + name;
  function proofs(reports) {
    return new Set(
      reports.flatMap((report) => report.summaries.filter((s) => s.postconditions > s.trivialPostconditions).map(key)),
    );
  }
  const before = proofs(baseline);
  const after = proofs(strict);
  const lost = before.difference(after);
  // Some studies have pre-existing diagnostics. Keep them separate from
  // new errors, including failures unrelated to the store check.
  const known = new Set(baseline.flatMap((report) => report.diagnostics.map(id)));
  const diagnostics = strict
    .flatMap((report) => report.diagnostics)
    .filter((d) => !known.has(id(d)))
    .map((d) => ({
      file: relative(cwd, d.file),
      line: d.line,
      column: d.column,
      message: d.message,
      reason: /Strict stores: ([^.]+)/.exec(d.message)?.[1] ?? 'Other',
      affected: (d.affected ?? []).map(key).filter((name) => lost.has(name)),
    }));
  return {
    project,
    baseline: before.size,
    strict: after.size,
    lost: [...lost],
    gained: [...after.difference(before)],
    baselineDiagnostics: known.size,
    diagnostics,
  };
}
