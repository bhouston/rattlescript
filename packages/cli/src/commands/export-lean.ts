import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, relative, resolve, sep } from 'node:path';
import { generateLeanProof } from '@verifyscript/core';
import { exportFile } from '../cli-shared.js';
import { defineCommand } from 'yargs-file-commands';

function portable(file: string) {
  const path = relative(process.cwd(), resolve(file)).split(sep).join('/');
  return path.startsWith('../') ? basename(file) : path;
}

export const command = defineCommand({
  command: 'export-lean [file]',
  describe: 'Verify one bigint function and print a standalone Lean 4 proof script',
  builder: (parser) =>
    parser
      .positional('file', {
        type: 'string',
        demandOption: true,
        describe: 'JavaScript or TypeScript implementation with contracts',
      })
      .options({
        package: {
          type: 'string',
          requiresArg: true,
          describe: 'Published package and exact version, e.g. example@1.0.0',
        },
        'source-path': { type: 'string', requiresArg: true, describe: 'Original source path within the package' },
        patch: {
          type: 'string',
          requiresArg: true,
          describe: 'Patch already applied to the source, to hash for provenance',
        },
        witness: {
          type: 'string',
          requiresArg: true,
          describe: 'Comma-separated decimal integers satisfying the preconditions (default all zeros)',
        },
      } as const),
  async handler({ file: pattern, package: pkg, sourcePath, patch, witness }) {
    if (pkg !== undefined && !/^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(pkg))
      throw new Error('Expected --package name@version with an exact version');
    const file = exportFile(pattern);
    const input = portable(file);
    const path = sourcePath ?? input;
    const patchPath = patch && portable(patch);
    for (const part of [input, path, patchPath]) {
      if (part !== undefined && (!/^[\w@.+ /-]+$/.test(part) || part.startsWith('/') || part.split('/').includes('..')))
        throw new Error('Expected a relative file path with simple names');
    }
    if (witness !== undefined && !/^-?\d+(,-?\d+)*$/.test(witness))
      throw new Error('Expected comma-separated integer witnesses');
    const proof = await generateLeanProof(
      file,
      witness?.split(',').map((v) => BigInt(v)),
    );
    const { version } = createRequire(import.meta.url)('../../package.json');
    const header = [
      `-- ${pkg ?? 'Local module'} / ${path} / export ${proof.name}`,
      `-- VerifyScript ${version}. Assumes mathematical bigint arithmetic and the translated preconditions.`,
      `-- SHA-256 input ${proof.sourceHash}`,
      `-- SHA-256 theorem ${proof.contractHash}`,
    ];
    if (patch)
      header.push(`-- SHA-256 patch ${patchPath} ${createHash('sha256').update(readFileSync(patch)).digest('hex')}`);
    const flags = [
      pkg && `--package ${pkg}`,
      sourcePath && `--source-path '${sourcePath}'`,
      patchPath && `--patch '${patchPath}'`,
      witness && `--witness=${witness}`,
    ];
    header.push([`-- Regenerate: vsc export-lean '${input}'`, ...flags].filter(Boolean).join(' '));
    process.stdout.write(header.join('\n') + '\n' + proof.lean);
  },
});
