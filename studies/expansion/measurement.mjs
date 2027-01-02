import { ok } from 'node:assert/strict';
import { isAbsolute, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assurance } from './assurance.mjs';

const byName = (a, b) => a.localeCompare(b);

// Keep the source ID independent of the runner, check groups and the
// CLI's display suffix for functions that share a name across files.
export function measure(project, config, cwd, report, mode = 'default') {
  const { ref, manager, setup } = config;
  function source(file) {
    return (isAbsolute(file) ? relative(cwd, file) : file).replaceAll('\\', '/').replace(/\.ts\.js$/, '.ts');
  }
  const id = ({ file, name }) => source(file) + '#' + name.replace(/ \(.*\)$/, '');
  const counterexamples = new Set();
  const abstract = new Set();
  const otherDiagnostics = new Set();
  const strength = new Map();
  ok(report.complete !== false, 'Incomplete report');
  const totals = assurance([report]);
  for (const d of report.diagnostics) {
    const category = d.counterexample ? (d.abstract ? abstract : counterexamples) : otherDiagnostics;
    category.add(source(d.file) + ':' + d.line + ':' + d.column + (d.clause ? '#' + d.clause : ''));
  }
  const reviews = new Map((report.strength ?? []).map((s) => [id(s), s]));
  const levels = new Map((report.proofLevels ?? []).map((s) => [id(s), s.level]));
  for (const item of report.summaries ?? []) {
    const key = id(item);
    if (item.postconditions <= item.trivialPostconditions) continue;
    const review = reviews.get(key);
    ok(review, 'Missing contract review for ' + key);
    const { status, restated } = review;
    strength.set(key, { status, restated, level: levels.get(key) });
  }
  const proofs = [...strength.keys()].toSorted(byName);
  const reviewed = (status) => proofs.filter((key) => strength.get(key).status === status);
  return {
    project,
    ref,
    mode,
    complete: true,
    settings: JSON.stringify({ manager, setup }),
    proofs,
    counterexamples: [...counterexamples].toSorted(byName),
    abstract: [...abstract].toSorted(byName),
    otherDiagnostics: [...otherDiagnostics].toSorted(byName),
    unsupported: reviewed('unsupported'),
    inconclusive: reviewed('inconclusive'),
    strength: Object.fromEntries(strength),
    assurance: totals,
  };
}

export function compareMeasurements(previous, current) {
  function comparisonStatus() {
    if (!current?.complete) return 'incomplete';
    if (!previous?.complete) return 'initial';
    if (current.project !== previous.project || current.ref !== previous.ref) return 'source-changed';
    if (current.mode !== previous.mode || current.settings !== previous.settings) return 'settings-changed';
    return 'compared';
  }
  const status = comparisonStatus();
  const difference = (key) => {
    if (status !== 'compared') return { gained: [], lost: [] };
    const before = new Set(previous[key]);
    const after = new Set(current[key]);
    return { gained: [...after.difference(before)], lost: [...before.difference(after)] };
  };
  const changed = (key) =>
    status === 'compared'
      ? Object.keys(current[key])
          .filter(
            (name) => Object.hasOwn(previous[key], name) && !isDeepStrictEqual(current[key][name], previous[key][name]),
          )
          .toSorted(byName)
      : [];
  return {
    status,
    ...difference('proofs'),
    counterexamples: difference('counterexamples'),
    abstract: difference('abstract'),
    otherDiagnostics: difference('otherDiagnostics'),
    unsupported: difference('unsupported'),
    inconclusive: difference('inconclusive'),
    strength: changed('strength'),
    assurance: changed('assurance'),
  };
}
