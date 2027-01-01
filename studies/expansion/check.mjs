import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';

export function check(cwd, output, command, params) {
  const partial = output + '.partial.json';
  for (const file of [partial, output + '.json']) rmSync(file, { force: true });
  const child = spawnSync(process.execPath, [...command, 'check', '--json', ...params], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  if (child.stderr) console.error(child.stderr);
  let report;
  try {
    if (child.error) throw child.error;
    report = JSON.parse(child.stdout);
    if ((child.status !== 0 && child.status !== 1) || report?.complete === false)
      throw new Error('Check stopped with ' + (child.signal ?? child.status));
    if (!Array.isArray(report?.verified) || !Array.isArray(report.diagnostics)) throw new Error('Invalid check report');
  } catch (error) {
    // A pinned older CLI or an interrupted supervisor may leave no usable JSON.
    const result =
      report?.complete === false
        ? report
        : { complete: false, error: error.message, status: child.status, signal: child.signal, outcomes: [] };
    writeFileSync(partial, JSON.stringify(result, null, 2) + '\n');
    throw error;
  }
  writeFileSync(output + '.json', child.stdout);
  return report;
}
