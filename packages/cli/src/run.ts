import { createRequire } from 'node:module';
import { handleOpenCliRequest } from '@clidoc/core';
import { fromYargs } from '@clidoc/yargs';
import yargs from 'yargs';
import type { CommandModule } from 'yargs';
import { configArguments } from './load-config.js';
import { recovery } from './recovery.js';
import { printError } from './crash-report.js';

const name = 'vsc';
const { version, description } = createRequire(import.meta.url)('../package.json');
export type Commands = CommandModule[];
export async function runCli(argv: string[], loadCommands: () => Promise<Commands>) {
  try {
    const commands = await loadCommands();
    const document = () => {
      // Yargs uses $0 to select the default command. It isn't a public alias.
      const documented = commands.map((command) =>
        Array.isArray(command.aliases)
          ? { ...command, aliases: command.aliases.filter((alias) => alias !== '$0') }
          : command,
      );
      return fromYargs(documented, { title: name, binary: name, version, summary: description });
    };
    if (!(await handleOpenCliRequest(argv, document))) {
      const settings = recovery.startup?.settings ?? (await configArguments(argv));
      if (recovery.startup) recovery.startup.settings = settings;
      await yargs(settings.argv)
        .option('config', {
          type: 'string',
          describe: 'Load a JS or TS config file. Use --no-config to skip discovery',
        })
        .config(settings.defaults ?? {})
        .middleware((args) => {
          if (Array.isArray(args.files) && !args.files.length && args.project === undefined) {
            if (settings.files) args.files = settings.files;
            if (settings.project) args.project = settings.project;
          }
        })
        .scriptName(name)
        .command(commands)
        .strict()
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
    recovery.send?.({ error: error instanceof Error ? error.message : String(error) });
    await printError(error);
    process.exitCode = 2;
  }
}
