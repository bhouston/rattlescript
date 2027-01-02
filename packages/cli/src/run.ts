import { createRequire } from 'node:module';
import { handleOpenCliRequest } from '@clidoc/core';
import { fromYargs } from '@clidoc/yargs';
import yargs from 'yargs';
import type { CommandModule } from 'yargs';
import { configArguments, type Settings } from './load-config.js';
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
      const parse = (inputs: Settings, handlers: Commands, grouped = false) =>
        yargs(inputs.argv)
          .option('config', {
            type: 'string',
            describe: 'Load a JS or TS config file. Use --no-config to skip discovery',
          })
          .config(inputs.defaults ?? {})
          .middleware((args) => {
            if (args.group !== undefined && !grouped) throw new Error('--group requires a configuration with checks');
            if (grouped && (args.project !== undefined || (Array.isArray(args.files) && args.files.length)))
              throw new Error(
                'Named checks select their own files and projects. Use --no-config to select different inputs',
              );
            if (Array.isArray(args.files) && !args.files.length && args.project === undefined) {
              if (inputs.files) args.files = inputs.files;
              if (inputs.project || (inputs.project === false && args.isolated)) args.project = inputs.project;
            }
          })
          .scriptName(name)
          .command(handlers)
          .strict()
          .help()
          .alias('help', 'h')
          .version(version)
          .exitProcess(false)
          .fail((message, error?: Error) => {
            throw error ?? new Error(`Usage: ${name} <command> --help\n${message}`);
          })
          .parseAsync();
      if (settings.checks) {
        const { runGroups } = await import('./groups.js');
        await runGroups(settings.checks, async (group) => {
          // Parse every group's options with the same command builder, without starting a proof.
          const validate = commands.map((command) => ({ ...command, handler: () => {} }));
          return parse(group, validate, true);
        });
      } else await parse(settings, commands, !!recovery.startup?.group);
    }
  } catch (error) {
    recovery.send?.({ error: error instanceof Error ? error.message : String(error) });
    await printError(error);
    process.exitCode = 2;
  }
}
