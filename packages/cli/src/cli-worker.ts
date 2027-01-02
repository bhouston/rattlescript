import { hideBin } from 'yargs/helpers';
import { runCli } from './index.js';
import { recovery, type Startup } from './recovery.js';

recovery.startup = await new Promise<Startup>((resolve) => process.once('message', resolve));
if (process.platform === 'win32') {
  process.once('message', (message) => {
    if (message === 'SIGINT' && !process.emit('SIGINT')) process.exit(130);
  });
  process.channel?.unref();
}
recovery.send = (update) => process.send!(update);
await runCli(hideBin(process.argv));
if (!process.exitCode || process.exitCode === 1) recovery.send({ done: true });
