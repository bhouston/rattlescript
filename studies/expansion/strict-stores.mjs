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
  const blockers = new Map();
  for (const report of strict)
    for (const event of report.metrics?.events ?? []) {
      if (event.kind !== 'stores' || !lost.has(key(event))) continue;
      const reasons = blockers.get(key(event)) ?? new Set();
      for (const reason of event.reasons) reasons.add(reason);
      blockers.set(key(event), reasons);
    }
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
    blockers: Object.fromEntries([...blockers].map(([name, reasons]) => [name, [...reasons]])),
    baselineDiagnostics: known.size,
    diagnostics,
  };
}

// A selected site records lowering, even if the proof subsequently fails.
export function compareEffects(project, cwd, before, after) {
  function metrics(reports, proofs) {
    const sites = new Map();
    const groups = [];
    let retries = 0;
    let attempts = 0,
      resources = 0,
      elapsedMs = 0,
      peakRSSKiB = 0;
    for (const { metrics: m } of reports) {
      for (const event of m.events ?? []) {
        if (event.kind === 'group' && event.files.length > 1)
          groups.push({ files: event.files.map((file) => relative(cwd, file)), elapsedMs: event.elapsedMs });
      }
      for (const site of m.sites) {
        const local = { ...site, file: relative(cwd, site.file) };
        sites.set(JSON.stringify(local), local);
      }
      retries += m.retries ?? 0;
      attempts += m.attempts;
      resources += m.resources;
      elapsedMs += m.elapsedMs;
      peakRSSKiB = Math.max(peakRSSKiB, m.peakRSSKiB);
    }
    return { proofs, groups, retries, attempts, resources, elapsedMs, peakRSSKiB, sites: [...sites.values()] };
  }
  const { baseline, strict, lost, gained, diagnostics } = compareStores(project, cwd, before, after);
  return {
    project,
    before: metrics(before, baseline),
    after: metrics(after, strict),
    lost,
    gained,
    diagnostics,
    resolved: compareStores(project, cwd, after, before).diagnostics,
  };
}
