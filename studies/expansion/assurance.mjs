import { deepStrictEqual, ok } from 'node:assert';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const key = ({ file, name }) => file.replaceAll('\\', '/') + '#' + name;

// The same function can meet multiple criteria. Count it once within each row.
// A partial report cannot establish a total for a criterion it doesn't record.
export function assurance(reports) {
  ok(reports.length, 'Expected one or more vsc check --review --json reports');
  const seen = new Set();
  const rows = [];
  for (const report of reports) {
    const summaries = report.summaries ?? [];
    deepStrictEqual(
      summaries.map((s) => s.name).toSorted(),
      report.verified.toSorted(),
      'Expected a summary for each verified function',
    );
    const levels = new Map((report.proofLevels ?? []).map((item) => [key(item), item.level]));
    const strengths = new Map((report.strength ?? []).map((item) => [key(item), item]));
    for (const s of summaries) {
      const id = key(s);
      ok(!seen.has(id), 'Duplicate verified function ' + id);
      seen.add(id);
      ok(s.safetyChecksPassed === true, 'Missing safety result for ' + id);
      ok(Number.isInteger(s.postconditions) && Number.isInteger(s.trivialPostconditions), 'Missing clauses for ' + id);
      const functional = s.postconditions > s.trivialPostconditions;
      const strength = strengths.get(id);
      const exact = functional && (strength ? strength.status === 'exact' : undefined);
      rows.push({
        level: levels.get(id),
        safety: true,
        inferredLoop: s.inferredLoopClauses === undefined ? undefined : s.inferredLoopClauses > 0,
        returnRefinement: s.returnRefinements === undefined ? undefined : s.returnRefinements > 0,
        functional,
        exact,
        exactWithoutRestatement: exact && (strength.restated === undefined ? undefined : !strength.restated),
        composed: functional && (s.verifiedCallees === undefined ? undefined : s.verifiedCallees > 0),
      });
    }
  }
  function count(field) {
    const counts = { total: 0, core: 0, conditional: 0, unclassified: 0 };
    for (const row of rows) {
      if (row[field] === undefined) return null;
      if (!row[field]) continue;
      counts.total++;
      counts[row.level === 'core' || row.level === 'conditional' ? row.level : 'unclassified']++;
    }
    return counts;
  }
  return {
    safety: count('safety'),
    inferredLoop: count('inferredLoop'),
    returnRefinement: count('returnRefinement'),
    functional: count('functional'),
    exact: count('exact'),
    exactWithoutRestatement: count('exactWithoutRestatement'),
    composed: count('composed'),
    uncheckedCallSites: reports.reduce((total, r) => total + (r.uncheckedCalls?.length ?? 0), 0),
    diagnostics: reports.reduce((total, r) => total + r.diagnostics.length, 0),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const reports = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, 'utf8')));
  console.log(JSON.stringify(assurance(reports), null, 2));
}
