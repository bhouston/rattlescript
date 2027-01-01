import { hideBin } from 'yargs/helpers';
import { runCli } from './index.js';
import { recovery } from './recovery.js';

if (process.platform === 'win32') {
  process.once('message', (message) => {
    if (message === 'SIGINT' && !process.emit('SIGINT')) process.exit(130);
  });
  process.channel?.unref();
}
recovery.send = (update) => process.send!(update);
await runCli(hideBin(process.argv));
if (!process.exitCode || process.exitCode === 1) recovery.send({ done: true });
