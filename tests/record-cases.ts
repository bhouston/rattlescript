import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-record-cases-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

/**
 * A function whose contract holds for all inputs, or one that `breaks` gives an input against: JavaScript for the list
 * of arguments. Two elements there can be one object.
 */
export interface Case {
  name: string;
  params: string;
  result: string;
  requires?: string;
  ensures: string;
  body: string;
  breaks?: string;
}

/**
 * The cases named `right` verify. Each one named `wrong` fails with a counterexample, and its input meets the
 * precondition in Node and then breaks the postcondition there or throws.
 */
export async function runCases(head: string, cases: Case[]) {
  const checked = cases.map(
    ({ name, params, result, requires, ensures, body }) =>
      `export function ${name}(${params}): ${result} { ${requires ? `requires(${requires}); ` : ''}ensures((r: ${result}) => ${ensures}); ${body.replaceAll('\n', ' ')} }`,
  );
  const path = join(dir, `case${count++}.ts`);
  writeFileSync(path, head + checked.join('\n'));
  const report = await verify([path]);
  // Each function is on a line of its own.
  const first = head.split('\n').length;
  const names = cases.map(({ name }) => name);
  expect(report.verified.filter((name) => names.includes(name))).toEqual(
    names.filter((name) => name.startsWith('right')),
  );
  const wrong = cases.filter(({ name }) => name.startsWith('wrong'));
  for (const { name } of wrong) {
    const found = report.diagnostics.find((d) => d.line === first + names.indexOf(name));
    expect(found, name).toHaveProperty('counterexample');
  }
  // The contract is ordinary code there: the clauses are functions beside the one that they describe.
  const stubs = `const requires = (..._: unknown[]) => {}, ensures = requires, invariant = requires;
const forall = (from: number, to: number, f: (i: number) => boolean) => { for (let i = from; i < to; i++) if (!f(i)) return false; return true; };
type int = number; type uint8 = number;\n`;
  const beside = wrong.map(
    ({ name, params, result, requires, ensures, breaks }) => `export const ${name}$args = (): unknown[] => ${breaks};
export function ${name}$pre(${params}): boolean { return ${requires ?? 'true'}; }
export function ${name}$post(r: ${result}, ${params}): boolean { return ${ensures}; }`,
  );
  const { outputText } = ts.transpileModule(
    stubs + head.replace(/^import .*\n/gm, '') + checked.join('\n') + '\n' + beside.join('\n'),
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    },
  );
  const module = await load(outputText);
  for (const { name } of wrong) {
    const args = module[name + '$args']();
    expect(module[name + '$pre'](...args), name + ' precondition').toBe(true);
    let holds: boolean;
    try {
      holds = module[name + '$post'](module[name](...args), ...args);
    } catch {
      holds = false;
    }
    expect(holds, name + ' postcondition').toBe(false);
  }
  return report;
}
