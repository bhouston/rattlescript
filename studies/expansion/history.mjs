import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compareMeasurements } from './measurement.mjs';

// Retain the last complete measurement per project across outages. The comparison
// records what actually ran this time, independently of the next run's baseline.
export function survey(targets, previous, results, verifier) {
  const history = {};
  const changes = {};
  const lines = [
    '## Study coverage',
    '',
    'Only rows marked compared contribute to the totals. Inspect lost proofs and disappearing counterexamples before drawing conclusions.',
    '',
    '| Project | Status | Previous | Current | Gained | Lost | Counterexamples added / removed | Strength changes |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
  ];
  let gained = 0,
    lost = 0,
    compared = 0,
    incomplete = 0;
  for (const { name, ref } of targets) {
    const before = previous[name];
    const after = results[name];
    if (after && (after.project !== name || after.ref !== ref)) throw new Error('Unexpected input for ' + name);
    const delta = compareMeasurements(before, after);
    changes[name] = { ref, previousRef: before?.ref, previousVerifier: before?.verifier, ...delta };
    if (after?.complete) history[name] = { ...after, verifier };
    else {
      incomplete++;
      if (before) history[name] = before;
    }
    let counts = ['—', '—', '—', '—'];
    if (delta.status === 'compared') {
      compared++;
      gained += delta.gained.length;
      lost += delta.lost.length;
      counts = [
        delta.gained.length,
        delta.lost.length,
        delta.counterexamples.gained.length + ' / ' + delta.counterexamples.lost.length,
        delta.strength.length,
      ];
    }
    lines.push(
      '| ' +
        [name, delta.status, before?.proofs.length ?? '—', after?.complete ? after.proofs.length : '—', ...counts].join(
          ' | ',
        ) +
        ' |',
    );
  }
  lines.push(
    '',
    `${compared} compared, ${incomplete} incomplete. Proofs gained across comparable projects ${gained}, lost ${lost}.`,
    '',
  );
  return { history, comparison: { verifier, changes }, markdown: lines.join('\n') };
}

function read(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
}

if (import.meta.main) {
  const targets = JSON.parse(process.env.TARGETS);
  const results = Object.fromEntries(
    targets.map(({ name }) => [name, read('measurements/measurement-' + name + '/measurement.json')]),
  );
  const { history, comparison, markdown } = survey(
    targets,
    read('previous/history.json') ?? {},
    results,
    process.env.GITHUB_SHA,
  );
  mkdirSync('survey', { recursive: true });
  for (const [name, data] of Object.entries({ history, comparison }))
    writeFileSync('survey/' + name + '.json', JSON.stringify(data, null, 2) + '\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
}
