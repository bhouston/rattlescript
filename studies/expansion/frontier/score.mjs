import { ok, strictEqual, deepStrictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { corpus } from './replay.mjs';

// Caller IDs are project + path + function. Overlapping proposals compete for the
// same callers. Recompute the remaining benefit after each selection.
export function rank(proposals) {
  const remaining = new Set(proposals),
    claimed = new Set(),
    order = [];
  for (const p of proposals) {
    ok(p.days > 0 && Number.isFinite(p.days));
    ok(Array.isArray(p.callers) && p.callers.every((id) => typeof id === 'string' && id.length));
  }
  while (remaining.size) {
    const options = [...remaining].map((p) => {
      const fresh = [...new Set(p.callers)].filter((id) => !claimed.has(id));
      return { p, fresh, rate: fresh.length / p.days };
    });
    const { p, fresh, rate } = options.toSorted((a, b) => b.rate - a.rate)[0];
    remaining.delete(p);
    for (const id of fresh) claimed.add(id);
    order.push({ name: p.name, additional: fresh, estimatedPerDay: rate });
  }
  return order;
}

const resources = (r) =>
  r.context?.length && r.context.every((c) => Number.isFinite(c.solver?.resources))
    ? r.context.reduce((sum, c) => sum + c.solver.resources, 0)
    : null;

export function compare(a, b, effort = {}) {
  for (const key of ['project', 'ref', 'inputs', 'split', 'node']) strictEqual(a[key], b[key], key + ' changed');
  const { project, ref, split } = a;
  const study = corpus[project];
  strictEqual(study.ref, ref);
  ok(a.inputs && ['train', 'holdout'].includes(split));
  const expected = study.cases
    .filter((c) => !!c.holdout === (split === 'holdout'))
    .map((c) => c.file + '#' + c.name)
    .toSorted();
  for (const r of [a, b]) {
    deepStrictEqual(r.rows.map((x) => x.id).toSorted(), expected, 'Missing or duplicate results');
    ok(r.rows.every((x) => ['proved', 'blocked', 'file blocker', 'unmeasured'].includes(x.status)));
  }
  const result = {
    solverResources: [resources(a), resources(b)],
    project,
    split,
    before: a.build,
    after: b.build,
    elapsedMs: [a.elapsedMs, b.elapsedMs],
    retained: [],
    gains: [],
    regressions: [],
    changed: [],
    unmeasured: [],
    blocked: [],
  };
  for (const x of a.rows) {
    const y = b.rows.find((r) => r.id === x.id);
    if ([x.status, y.status].includes('unmeasured')) result.unmeasured.push(x.id);
    else if (x.status === 'proved' && y.status === 'proved') {
      (x.requires === y.requires ? result.retained : result.changed).push(x.id);
    } else if (x.status === 'proved') result.regressions.push(x.id);
    else if (y.status === 'proved') result.gains.push(x.id);
    else if (x.message !== y.message || x.status !== y.status) result.changed.push(x.id);
    else result.blocked.push(x.id);
  }
  const { days, approved } = effort;
  if (days !== undefined) ok(Number.isFinite(days) && days > 0);
  if (approved !== undefined)
    ok(
      Array.isArray(approved) &&
        new Set(approved).size === approved.length &&
        approved.every((id) => result.gains.includes(id)),
    );
  return { ...result, approvedPerDay: days && approved && !result.unmeasured.length ? approved.length / days : null };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, 'utf8')));
  ok(args.length >= 1 && args.length <= 3);
  console.log(JSON.stringify(args.length === 1 ? rank(args[0]) : compare(...args), null, 2));
}
