import { hideBin } from 'yargs/helpers';
import { runCli } from './index.js';
import { recovery } from './recovery.js';

recovery.send = (update) => process.send!(update);
await runCli(hideBin(process.argv));
if (!process.exitCode || process.exitCode === 1) recovery.send({ done: true });
