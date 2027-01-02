import { deepStrictEqual, strictEqual, ok } from 'node:assert';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

// Use the source file as well as the name. Solver order can differ from source order.
export function reviewCounts(reports, { proofs, eligible, strip = [], upstreamProofs, self = false } = {}) {
  const inventory = proofs || eligible ? new Set(proofs ?? eligible) : undefined;
  if (proofs) strictEqual(inventory.size, proofs.length, 'Duplicate proof in inventory');
  const included = new Set();
  const counts = { core: 0, conditional: 0, independent: 0, repeated: 0, loose: 0, undecided: 0 };
  for (const report of reports) {
    const id = ({ file, name }) => {
      const path = file
        .replaceAll('\\', '/')
        .replace(self ? /^(?:.*\/)?packages\// : /^(?:.*\/)?target\//, '')
        .replace(/\.ts\.js$/, '.ts');
      const source = strip.find((item) => item.output === path)?.source ?? path;
      return source + '#' + name;
    };
    // The CLI omits proofLevels when nothing verified.
    const levels = new Map((report.proofLevels ?? []).map((item) => [id(item), item.level]));
    const strengths = new Map(report.strength.map((item) => [id(item), item]));
    for (const summary of report.summaries ?? report.proofLevels) {
      if (summary.postconditions !== undefined && summary.postconditions <= summary.trivialPostconditions) continue;
      const key = id(summary);
      const declaration = inventory && !inventory.has(key) ? key.replace(/ \(.*\)$/, '') : key;
      if (inventory && !inventory.has(declaration)) continue;
      if (upstreamProofs && !upstreamProofs.includes(summary.name)) continue;
      ok(!included.has(declaration), 'Duplicate proof ' + declaration);
      included.add(declaration);
      const level = levels.get(key);
      ok(level === 'core' || level === 'conditional', 'Missing proof level for ' + key);
      counts[level]++;
      const strength = strengths.get(key);
      ok(strength, 'Missing review for ' + key);
      if (strength.status === 'exact') counts[strength.restated ? 'repeated' : 'independent']++;
      else counts[strength.status === 'loose' ? 'loose' : 'undecided']++;
    }
  }
  strictEqual(counts.core + counts.conditional, counts.independent + counts.repeated + counts.loose + counts.undecided);
  const expected = proofs?.length ?? upstreamProofs?.length;
  if (expected !== undefined) {
    ok(included.size <= expected, 'More proofs than expected');
    counts.missing = expected - included.size;
  }
  return counts;
}

// Preserve the original scope. A proof seen only in a narrower check still
// belongs to the gap in the batch, even when the separate check is exact.
export function threeCounts(reports, inventory, comparison) {
  const counts = reviewCounts(reports, { proofs: inventory.map((key) => 'src/' + key) });
  if (comparison) {
    deepStrictEqual(
      comparison.map((row) => row.key),
      inventory,
      'Three.js comparison differs from inventory',
    );
    for (const row of comparison)
      ok(['verified', 'unverified', 'separate-only'].includes(row.status), 'Unknown Three.js comparison status');
    const verified = comparison.filter((row) => row.status === 'verified').length;
    strictEqual(verified, counts.core + counts.conditional, 'Three.js comparison differs from batch reports');
    counts.separateOnly = comparison.filter((row) => row.status === 'separate-only').length;
  }
  return counts;
}

// Formerly blocked or uncontracted exports can now have proofs. Keep the
// candidate set independent of the historical outcome of each declaration.
export function projectCandidates(name, saved) {
  const candidates = [...saved.verified, ...saved.blocked, ...(saved.noUsefulContract ?? []), ...(saved.trusted ?? [])];
  const proofs = candidates.map((item) => saved.source + '/' + item.file + '#' + item.name);
  if (name === 'es-toolkit') proofs.push('src/function/noop.ts#noop', 'src/function/asyncNoop.ts#asyncNoop');
  return proofs;
}

function summarize(dir) {
  const projects = read(join(import.meta.dirname, 'projects.json'));
  const counts = {};
  for (const name of Object.keys(projects)) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const reports = readdirSync(path)
      .filter((f) => /^strength\d*\.json$/.test(f))
      .map((f) => read(join(path, f)));
    if (!reports.length) continue;
    if (!projects[name].proofs && (name === 'date-fns' || name === 'es-toolkit')) {
      const saved = read(join(import.meta.dirname, '../projects', name + '.json'));
      const proofs = projectCandidates(name, saved);
      // These lists also contain blocked candidates. They filter helpers,
      // but do not specify how many proofs to expect.
      counts[name] = reviewCounts(reports, { eligible: proofs });
    } else counts[name] = reviewCounts(reports, projects[name]);
  }
  const extra = join(dir, 'reviews');
  if (existsSync(extra)) {
    const reports = (prefix) =>
      readdirSync(extra)
        .filter((f) => f.startsWith(prefix))
        .map((f) => read(join(extra, f)));
    const proofs = read(join(import.meta.dirname, '../../scripts/self-coverage.json')).map(
      ({ key, name }) => key + '#' + name,
    );
    counts.verifyscript = reviewCounts(reports('self-'), { proofs, self: true });
    const comparison = join(extra, 'comparison.json');
    counts.threejs = threeCounts(
      reports('three-'),
      read(join(extra, 'inventory.json')),
      existsSync(comparison) && read(comparison),
    );
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(Object.assign({}, ...process.argv.slice(2).map(summarize)), null, 2));
