import { createRequire } from 'node:module';
import { handleOpenCliRequest } from '@clidoc/core';
import { fromYargs } from '@clidoc/yargs';
import yargs from 'yargs';
import type { CommandModule } from 'yargs';

const name = 'verifyscript';
const { version, description } = createRequire(import.meta.url)('../package.json');
export type Commands = CommandModule[];
export async function runCli(argv: string[], loadCommands: () => Promise<Commands>) {
  try {
    const commands = await loadCommands();
    const document = () => fromYargs(commands, { title: name, binary: name, version, summary: description });
    if (!(await handleOpenCliRequest(argv, document))) {
      await yargs(argv)
        .scriptName(name)
        .command(commands)
        .strict()
        .demandCommand(1)
        .help()
        .alias('help', 'h')
        .version(version)
        .exitProcess(false)
        .fail((message, error) => {
          throw error ?? new Error(`Usage: ${name} <command> --help\n${message}`);
        })
        .parseAsync();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
