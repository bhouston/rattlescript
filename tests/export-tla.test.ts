import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterAll, expect, test, vi } from 'vitest';
import { exportTla } from '../packages/cli/src/export-tla.js';

const dir = mkdtempSync(join(tmpdir(), 'vsc-tla-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function major(ensures: string, domain: unknown = { version: ['1.2.3', '2.3.4'] }) {
  const file = join(dir, 'major.d.ts');
  writeFileSync(
    file,
    `/** @ensures ${ensures} */
export default function major(version: string): number;`,
  );
  return exportTla(file, 'default', 'semver/functions/major.js', domain);
}

function model(source: string, expected: string, implementation: object) {
  const exports = {} as {
    choose: (...args: unknown[]) => void;
    inputsMeetPreconditions: () => boolean;
    contractHolds: () => boolean;
  };
  const { outputText, diagnostics } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  expect(diagnostics).toEqual([]);
  runInNewContext(outputText, {
    exports,
    require(name: string) {
      expect(name).toBe(expected);
      return { __esModule: true, ...implementation };
    },
  });
  return exports;
}

test('the model checks all guarantees on the imported implementation and flags invalid domains before calling it', () => {
  const source = exportTla('examples/discount.js', 'discount', '@store/prices', {
    coupon: ['4n', '10n'],
    price: ['-1n', '9n'],
  });
  expect(source).toContain('choose = (arg0: -1n | 9n, arg1: 4n | 10n)');
  const discount = vi.fn(() => 5n);
  const check = model(source, '@store/prices', { discount });
  check.choose(-1n, 4n);
  expect(check.inputsMeetPreconditions()).toBe(false);
  expect(discount).not.toHaveBeenCalled();
  check.choose(9n, 4n);
  expect(check.inputsMeetPreconditions()).toBe(true);
  expect(check.contractHolds()).toBe(true);
  expect(discount).toHaveBeenCalledWith(9n, 4n);
  check.choose(9n, 10n);
  expect(check.contractHolds()).toBe(false);
});

test('a declaration can specify a default export and catch a wrong result', () => {
  const source = major('result === (version === "1.2.3" ? 1 : 2)');
  expect(source).toContain('arg0: "1.2.3" | "2.3.4"');
  const check = model(source, 'semver/functions/major.js', { default: () => 1 });
  check.choose('1.2.3');
  expect(check.contractHolds()).toBe(true);
  check.choose('2.3.4');
  expect(check.contractHolds()).toBe(false);
});

test('quotes strings and rejects malformed or unsupported expressions, domains and imports', () => {
  const value = '"); throw Error();//';
  const source = major('result === 1', { version: [value] });
  expect(source).toContain(JSON.stringify(value));
  model(source, 'semver/functions/major.js', { default: () => 1 });
  for (const clause of [
    'result ===',
    'result); run(); (true',
    'globalThis.ok',
    'old(version)',
    'result === other',
    'true',
    'version === version',
  ])
    expect(() => major(clause)).toThrow();
  for (const domain of [{}, { version: [] }, { version: [1] }, { version: [''], extra: [] }])
    expect(() => major('result === 1', domain)).toThrow();
  expect(() => exportTla('examples/discount.js', 'discount', '../local', {})).toThrow('npm package');
});
