import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { check } from './check.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'study-check-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const output = join(cwd, 'fork');
const partial = output + '.partial.json';
const run = (source) => {
  writeFileSync(join(cwd, 'cli.mjs'), source);
  return check(cwd, output, ['cli.mjs'], []);
};

test('retain only completed outcomes when the verifier is killed', () => {
  const events = [
    { name: 'a', status: 'verified' },
    { name: 'b', status: 'failed' },
  ];
  const log = events.map((event) => JSON.stringify(event)).join('\n') + '\n{"name":';
  expect(() =>
    run(`
    import { writeFileSync } from 'node:fs';
    writeFileSync(process.argv[process.argv.indexOf('--progress-log') + 1], ${JSON.stringify(log)});
    process.kill(process.pid, 'SIGKILL');
  `),
  ).toThrow(/SIGKILL/);
  expect(JSON.parse(readFileSync(partial, 'utf8'))).toMatchObject({
    complete: false,
    signal: 'SIGKILL',
    outcomes: events,
  });
  expect(existsSync(output + '.json')).toBe(false);
});

test('a crash before proofs cannot reuse an earlier run', () => {
  writeFileSync(output + '.jsonl', '{"name":"old","status":"verified"}\n');
  writeFileSync(output + '.json', '{}');
  expect(() => run('process.exitCode = 2')).toThrow(/stopped/);
  expect(JSON.parse(readFileSync(partial, 'utf8'))).toMatchObject({ complete: false, status: 2, outcomes: [] });
  expect(existsSync(output + '.json')).toBe(false);
});

test('distinguish truncated stdout from a complete report with diagnostics', () => {
  expect(() => run("console.log('{'); process.exitCode = 1")).toThrow();
  expect(existsSync(partial)).toBe(true);
  const report = { verified: [], diagnostics: [{ message: 'failed' }] };
  expect(run(`console.log(JSON.stringify(${JSON.stringify(report)})); process.exitCode = 1`)).toEqual(report);
  expect(existsSync(partial)).toBe(false);
  expect(JSON.parse(readFileSync(output + '.json', 'utf8'))).toEqual(report);
});
