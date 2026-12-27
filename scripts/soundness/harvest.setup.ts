import type * as Verify from '../../packages/core/src/verify.js';
// Records every check made while the ordinary tests run, so that
// scripts/false-proofs.ts can execute the verified code. Used only through
// harvest.config.ts.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, vi } from 'vitest';
import type { Checked } from './replay.js';

const directory = process.env.RATTLE_HARVEST;
if (!directory) throw Error('Set RATTLE_HARVEST to an output directory');
mkdirSync(directory, { recursive: true });

function sources(roots: string[]) {
  const files: Record<string, string> = {};
  function add(path: string) {
    if (path in files || !existsSync(path) || !statSync(path).isFile()) return;
    files[path] = readFileSync(path, 'utf8');
    for (const [, name] of files[path]!.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const target = resolve(dirname(path), name!);
      for (const candidate of [target, target.replace(/\.js$/, '.ts'), target + '.ts', target + '.js']) add(candidate);
    }
  }
  for (const root of roots) add(resolve(root));
  return files;
}

type Run = (
  paths: string[],
  ...rest: never[]
) => Promise<{ verified: string[]; mayThrow?: string[]; diagnostics: { message: string }[] }>;
function record(run: Run, options: (rest: unknown[]) => Checked['options']): Run {
  return async (paths, ...rest) => {
    // Read before the check. Tests may change or delete the file afterwards.
    const files = Array.isArray(paths) ? sources(paths) : {};
    const report = await run(paths, ...rest);
    if (Object.keys(files).length) {
      const { onQuery: _q, onSummary: _s, ...config } = (options(rest) ?? {}) as Record<string, unknown>;
      const origin = expect.getState().testPath ?? '';
      const entry: Checked = { files, options: config, verified: report.verified, mayThrow: report.mayThrow, origin };
      if (report.diagnostics.length) entry.messages = report.diagnostics.map((d) => d.message);
      const text = JSON.stringify(entry);
      const key = JSON.stringify([Object.values(files), config, report.verified]);
      writeFileSync(join(directory!, createHash('sha256').update(key).digest('hex').slice(0, 16) + '.json'), text);
    }
    return report;
  };
}

vi.mock('../../packages/core/src/verify.js', async (original) => {
  const actual = await original<typeof Verify>();
  const path = expect.getState().testPath ?? '';
  // Tests that fake part of the verifier prove false contracts on purpose.
  if (/\bvi\.(?:spyOn|mock)\(/.test(path && readFileSync(path, 'utf8'))) return actual;
  const first = (rest: unknown[]) => rest[0] as Checked['options'];
  const second = (rest: unknown[]) => rest[1] as Checked['options'];
  return {
    ...actual,
    verify: record(actual.verify as Run, first),
    compile: record(actual.compile as Run, first),
    verifyWithAssumptions: record(actual.verifyWithAssumptions as Run, first),
    verifyWithEvidence: record(actual.verifyWithEvidence as Run, first),
    generateLinearProof: record(actual.generateLinearProof as Run, first),
    verifyWithTests: record(actual.verifyWithTests as Run, second),
  };
});
