import { strictEqual, ok } from 'node:assert';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

// Use the source file as well as the name. Solver order can differ from source order.
export function reviewCounts(reports, { proofs, strip = [], upstreamProofs } = {}) {
  const inventory = proofs && new Set(proofs);
  const included = new Set();
  const counts = { core: 0, conditional: 0, independent: 0, repeated: 0, loose: 0, undecided: 0 };
  for (const report of reports) {
    const id = ({ file, name }) => {
      const path = file
        .replaceAll('\\', '/')
        .replace(/^.*\/target\//, '')
        .replace(/\.ts\.js$/, '.ts');
      const source = strip.find((item) => item.output === path)?.source ?? path;
      return source + '#' + name;
    };
    const levels = new Map(report.proofLevels.map((item) => [id(item), item.level]));
    const strengths = new Map(report.strength.map((item) => [id(item), item]));
    for (const summary of report.summaries ?? report.proofLevels) {
      if (summary.postconditions !== undefined && summary.postconditions <= summary.trivialPostconditions) continue;
      const key = id(summary);
      if (
        (inventory && !inventory.has(key) && !inventory.has(key.replace(/ \(.*\)$/, ''))) ||
        (upstreamProofs && !upstreamProofs.includes(summary.name))
      )
        continue;
      ok(!included.has(key), 'Duplicate proof ' + key);
      included.add(key);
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
  return counts;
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
    if (name === 'date-fns' || name === 'es-toolkit') {
      const saved = read(join(import.meta.dirname, '../projects', name + '.json'));
      const proofs = [...saved.verified, ...saved.blocked].map(
        (item) => saved.source + '/' + item.file + '#' + item.name,
      );
      if (name === 'es-toolkit') proofs.push('src/function/noop.ts#noop', 'src/function/asyncNoop.ts#asyncNoop');
      counts[name] = reviewCounts(reports, { proofs });
    } else counts[name] = reviewCounts(reports, projects[name]);
  }
  const extra = join(dir, 'reviews');
  if (existsSync(extra)) {
    const reports = (prefix) =>
      readdirSync(extra)
        .filter((f) => f.startsWith(prefix))
        .map((f) => read(join(extra, f)));
    counts.verifyscript = reviewCounts(reports('self-'));
    const proofs = read(join(extra, 'inventory.json')).map((key) => 'src/' + key);
    counts.threejs = reviewCounts(reports('three-'), { proofs });
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(Object.assign({}, ...process.argv.slice(2).map(summarize)), null, 2));
