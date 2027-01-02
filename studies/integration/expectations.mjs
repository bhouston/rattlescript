import { relative, sep } from 'node:path';

export function select(projects, names, feature) {
  for (const name of names) if (!Object.hasOwn(projects, name)) throw new Error('Unknown integration project ' + name);
  const selected = [];
  for (const [name, project] of Object.entries(projects)) {
    if (names.length && !names.includes(name)) continue;
    if (!project.expectations.length) throw new Error('Missing expectations for ' + name);
    const expectations = project.expectations.filter((entry) => feature === undefined || entry.feature === feature);
    if (expectations.length) selected.push({ name, ...project, expectations });
  }
  if (!selected.length) throw new Error('No matching integration expectations');
  return selected;
}

// Named postconditions protect a single property. Otherwise protect all postconditions of the declaration.
export function outcome(cwd, report, { target, clause }) {
  const matches = (entry) => relative(cwd, entry.file).split(sep).join('/') + '#' + entry.name === target;
  const clauses = report.clauses.filter(
    (c) => matches(c) && c.kind === 'ensures' && (clause === undefined || clause === c.clause),
  );
  if (!clauses.length || (clause !== undefined && clauses.length !== 1)) return 'missing or ambiguous';
  const summary = report.summaries.find(matches);
  if (clauses.every((c) => c.status === 'proved')) {
    if (
      clause !== undefined ||
      (summary && summary.postconditions > summary.trivialPostconditions && report.verified.includes(summary.name))
    )
      return 'verified';
    return 'incomplete proof';
  }
  if (summary) return 'inconsistent proof';
  const refuted = clauses.filter((c) => c.status === 'refuted');
  // The diagnostic can point inside the expression. Match it to the reported
  // clause span, without storing coordinates or message text in the manifest.
  if (
    refuted.some((c) =>
      report.diagnostics.some(
        (d) =>
          d.file === c.file &&
          d.counterexample &&
          !d.abstract &&
          (c.clause === undefined || d.clause === c.clause) &&
          (d.line > c.line || (d.line === c.line && d.column >= c.column)) &&
          (d.line < c.endLine || (d.line === c.endLine && d.column <= c.endColumn)),
      ),
    )
  )
    return 'counterexample';
  if (refuted.length) return 'unverified';
  if (clauses.some((c) => c.status === 'inconclusive')) return 'unverified';
  return 'unchecked';
}

export function evaluate(cwd, report, expectation) {
  const actual = outcome(cwd, report, expectation);
  const expected = expectation.expect;
  const passed =
    expected === 'observe' ||
    (expected === 'unverified' && actual === 'counterexample') ||
    (['verified', 'counterexample', 'unverified'].includes(expected) && actual === expected);
  return { actual, passed };
}
