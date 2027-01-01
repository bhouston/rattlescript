import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// Keep the journal outside the checked project. Only the parent can report a fatal heap error.
export function check(cwd, output, command, params, supportsProgress = true) {
  const log = output + '.jsonl';
  const partial = output + '.partial.json';
  for (const file of [log, partial, output + '.json']) rmSync(file, { force: true });
  const flags = supportsProgress ? ['--progress-log', log] : [];
  const child = spawnSync(process.execPath, [...command, 'check', '--json', ...flags, ...params], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  if (child.stderr) console.error(child.stderr);
  try {
    if (child.error) throw child.error;
    if (child.status !== 0 && child.status !== 1)
      throw new Error('Check stopped with ' + (child.signal ?? child.status));
    const report = JSON.parse(child.stdout);
    if (!Array.isArray(report?.verified) || !Array.isArray(report.diagnostics)) throw new Error('Invalid check report');
    writeFileSync(output + '.json', child.stdout);
    rmSync(log, { force: true });
    return report;
  } catch (error) {
    // An interrupted write may leave an incomplete last line.
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1) : [];
    const outcomes = lines.map((line) => JSON.parse(line));
    const verified = outcomes.filter((event) => event.status === 'verified').length;
    const result = { complete: false, error: error.message, status: child.status, signal: child.signal, outcomes };
    writeFileSync(partial, JSON.stringify(result, null, 2) + '\n');
    console.error(partial, 'partial results:', verified, 'verified,', outcomes.length - verified, 'failed');
    throw error;
  }
}
