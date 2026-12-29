import { join } from 'node:path';
import { fileCommands } from 'yargs-file-commands';
import { runCli as run } from './run.js';

/** Run verifyscript with arguments after the executable name. Writes to the console and sets process.exitCode on failure. */
export function runCli(argv: string[]): Promise<void> {
  return run(argv, () => fileCommands({ commandDirs: [join(import.meta.dirname, 'commands')] }));
}
