import { hideBin } from 'yargs/helpers';
import { runCli } from './index.js';
import { recovery, type Startup, type UnitResult } from './recovery.js';

recovery.startup = await new Promise<Startup>((resolve) => process.once('message', resolve));
if (process.platform === 'win32') {
  process.once('message', (message) => {
    if (message === 'SIGINT' && !process.emit('SIGINT')) process.exit(130);
  });
  process.channel?.unref();
}
recovery.send = (update) => process.send!(update);
const argv = hideBin(process.argv);
const { batchPlan, settings } = recovery.startup;
if (batchPlan && settings) {
  const { project, declarations, units, failFast } = batchPlan;
  for (const files of units) {
    const selected = new Set(files);
    settings.batch = {
      ...project,
      files: [...files, ...declarations],
      skipped: [...project.skipped, ...project.files.filter((file) => !selected.has(file))],
    };
    // No process state from an earlier failed policy should mark a later unit as failed.
    process.exitCode = 0;
    let report: UnitResult['report'] | undefined;
    recovery.report = (data) => {
      report = data;
    };
    await runCli(argv);
    const code = Number(process.exitCode);
    if (code !== 0 && code !== 1) break;
    if (!report) throw new Error('Missing unit report');
    // Deliver each complete result before checking the next unit. A later crash
    // must not discard reports already produced by this process.
    const unit: UnitResult = { code, report };
    await new Promise<void>((resolve, reject) => {
      process.send!({ unit }, (error: Error | null) => (error ? reject(error) : resolve()));
    });
    if (failFast && (code || !report.verified.length)) break;
  }
} else await runCli(argv);
if (!process.exitCode || process.exitCode === 1) recovery.send({ done: true });
