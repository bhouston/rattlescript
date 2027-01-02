import type { Project } from '@verifyscript/core';
import type { VerifyConfig } from './config.js';
import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

// Extract only the loader flags. Leave command options and positional arguments to yargs.
function selection(args: string[]) {
  const argv: string[] = [];
  let selected: string | false | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      argv.push(...args.slice(i));
      break;
    }
    if (arg !== '--no-config' && arg !== '--config' && !arg.startsWith('--config=')) {
      argv.push(arg);
      continue;
    }
    if (selected !== undefined) throw new Error('Specify --config or --no-config only once');
    if (arg === '--no-config') selected = false;
    else {
      selected = arg === '--config' ? args[++i] : arg.slice('--config='.length);
      if (!selected || selected.startsWith('-')) throw new Error('Expected a file path after --config');
    }
  }
  const file = selected ?? ['verify.config.ts', 'verify.config.js'].find((name) => existsSync(name));
  return { argv, file };
}

async function read(file: string) {
  try {
    const { createJiti } = await import('jiti');
    const { schema, sharedOptions } = await import('./config.js');
    const loader = createJiti(import.meta.url, { moduleCache: false, tryNative: false });
    const value = await loader.import(resolve(file), { default: true });
    return { config: schema.parse(value), sharedOptions };
  } catch (error) {
    throw new Error(`Cannot load ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const sources = ['check', 'build', 'replay', 'suggest', 'test'];
const exporters = ['export-lean', 'export-tla'];
const commands = [...sources, ...exporters, 'explore-aliases'];

export interface Settings {
  batch?: Project;
  batchSize?: number;
  batchOrder?: 'path' | 'input';
  checks?: { name: string; file: string; settings: Settings }[];
  argv: string[];
  defaults?: Record<string, unknown>;
  files?: string[];
  project?: string | false;
}

export async function configArguments(args: string[]): Promise<Settings> {
  if (args.some((arg) => ['--help', '-h', '--version'].includes(arg))) return { argv: args };
  const { argv, file } = selection(args);
  if (!file) return { argv };
  const { config, sharedOptions } = await read(file);
  const { checks, ...options } = config;
  if (checks || options.batchSize) {
    if (commands.includes(argv[0]) && argv[0] !== 'check')
      throw new Error('Named checks support vsc check only. Use --no-config for other commands');
    return {
      argv,
      checks: (checks ?? [{ name: 'default' }]).map(({ name, ...settings }) => ({
        name,
        file: resolve(file),
        settings: resolveSettings(argv, file, { ...options, ...settings }, sharedOptions),
      })),
    };
  }
  return resolveSettings(argv, file, options, sharedOptions);
}

function resolveSettings(
  argv: string[],
  file: string,
  config: Omit<VerifyConfig, 'checks'>,
  sharedOptions: string[],
): Settings {
  const path = (name: string) => relative(process.cwd(), resolve(dirname(file), name)) || '.';
  const { project, files, batchSize, batchOrder, export: target, ...flags } = config;
  if (flags.allowWeak) flags.allowWeak = flags.allowWeak.map(path);
  const configured = target?.type === 'lean' ? 'export-lean' : target ? 'export-tla' : undefined;
  if (configured && !commands.includes(argv[0])) argv.unshift(configured);
  const command = commands.includes(argv[0]) ? argv[0] : 'check';
  const defaults: Record<string, unknown> = {};
  if (exporters.includes(command)) {
    if (target && command === configured) {
      if (target.type === 'lean') {
        const { package: pkg, sourcePath, patch, witness } = target;
        Object.assign(defaults, { package: pkg, sourcePath, patch: patch && path(patch), witness });
      } else {
        Object.assign(defaults, {
          module: target.module,
          function: target.function,
          domain: JSON.stringify(target.domain),
        });
      }
    }
    const input = (command === configured && target?.file) || (files?.length === 1 && files[0]);
    if (input) defaults.file = path(input);
    return { argv, defaults };
  }
  if (!sources.includes(command)) return { argv };
  const build = ['checkedExports', 'outDir'];
  function applies(key: string) {
    if (build.includes(key)) return command === 'build';
    if (key === 'json') return command !== 'build';
    if (key === 'timeout') return command === 'test' || command === 'replay';
    if (key === 'isolated') return command === 'check' || command === 'replay';
    if (sharedOptions.includes(key)) return command !== 'test';
    return command === 'check';
  }
  for (const [key, value] of Object.entries(flags)) {
    if (!applies(key) || !value) continue;
    defaults[key] = key === 'outDir' ? path(String(value)) : value;
  }
  // Let CI request annotations even when local runs default to JSON.
  if (argv.some((arg) => arg === '--format' || arg.startsWith('--format='))) {
    delete defaults.json;
    delete defaults.evidence;
    delete defaults.assumptions;
  }
  if (argv.some((arg) => ['--json', '--evidence', '--assumptions'].includes(arg))) delete defaults.format;
  // A new numeric mode replaces the configured mode; yargs still checks conflicting CLI flags.
  if (argv.some((arg) => ['--safe-integer', '--safeInteger', '--float64', '--mixed'].includes(arg))) {
    delete defaults.safeInteger;
    delete defaults.float64;
    delete defaults.mixed;
  }
  return {
    argv,
    defaults,
    batchSize,
    batchOrder,
    files: files?.map(path),
    project: command === 'test' || project === undefined ? undefined : project === false ? false : path(project),
  };
}
