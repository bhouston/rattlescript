import { exportFile } from '../cli-shared.js';
import { defineCommand } from 'yargs-file-commands';
import { exportTla } from '../export-tla.js';

export const command = defineCommand({
  command: 'export-tla [file]',
  describe: 'Print a bounded TLA-ts model that checks a package export against a JSDoc contract',
  builder: (parser) =>
    parser
      .positional('file', { type: 'string', demandOption: true, describe: 'JavaScript or TypeScript contract file' })
      .options({
        function: {
          type: 'string',
          demandOption: true,
          describe: 'Export name shared by the contract and package, or default',
        },
        module: { type: 'string', demandOption: true, describe: 'npm package specifier, including any subpath' },
        domain: {
          type: 'string',
          demandOption: true,
          describe: 'JSON object mapping each parameter to a nonempty array of inputs',
        },
      } as const),
  handler(args) {
    console.log(exportTla(exportFile(args.file), args.function, args.module, JSON.parse(args.domain)));
  },
});
