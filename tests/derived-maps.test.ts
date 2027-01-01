import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const partners = `const pairs = new Map([['a', 'old'], ['a', 'b']]);
const partners = new Map([...pairs, ...[...pairs].map(([a, b]) => [b, a] as const)]);`;
const languages = `const ENDS = { javascript: ['js', 'mjs'], typescript: ['ts'] };
const LANGUAGES = new Map(
  Object.entries(ENDS).flatMap(([language, ends]) => ends.map(end => [end, language] as const)),
);`;

test.each([
  [partners, 'partners', "x !== 'b' || result === 'a'", "x !== 'b' || result === 'old'", '"b"'],
  [partners, 'partners', "x !== 'old' || result === undefined", "x !== 'old' || result === 'a'", '"old"'],
  [languages, 'LANGUAGES', "x !== 'js' || result === 'javascript'", "x !== 'js' || result === 'typescript'", '"js"'],
])('resolve a map derived from %s', async (setup, name, property, replacement, x) => {
  await expectProofPair({
    source: `${setup}
/** @ensures target: ${property} */
export function subject(x: string): string | undefined { return ${name}.get(x); }`,
    property,
    replacement,
    witness: { x },
  });
});

test.each([
  [partners.replace('const partners', "pairs.set('a', 'z'); const partners"), 'partners'],
  [languages.replace('const LANGUAGES', "ENDS.javascript.push('js2'); const LANGUAGES"), 'LANGUAGES'],
  [languages.replace('[end, language]', '[language, end]'), 'LANGUAGES'],
])('refuse mutable sources or other mappings in %s', async (setup, name) => {
  const dir = mkdtempSync(join(tmpdir(), 'derived-table-'));
  try {
    const file = join(dir, 'map.ts');
    writeFileSync(
      file,
      `${setup}
/** @ensures result === undefined */
export function read(x: string): string | undefined { return ${name}.get(x); }`,
    );
    const report = await verify([file]);
    expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('whose contents are unknown');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('membership of a local Map built from record keys', async () => {
  await expectProofPair({
    source: `type State = {readonly id: string; readonly width: number};
    /** @ensures target: states.length > 0 || !result
     * @ensures states.length !== 1 || result === (states[0].id === id) */
    export function subject(states: readonly State[], id:string):boolean {
      const byId=new Map(states.map(state => [state.id,state]));
      return byId.has(id);
    }`,
    property: 'states.length > 0 || !result',
    replacement: 'states.length > 0 || result',
    witness: {},
  });
});
