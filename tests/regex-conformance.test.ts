import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Keep Node's computation independent of the code that the verifier reads. In particular, do not use
// the verifier's pattern parser to select cases or decide what results to expect.
type Operation =
  | 'test'
  | 'match'
  | 'match[1]'
  | 'groups.n'
  | 'count'
  | 'global[1]'
  | 'matchAll count'
  | 'matchAll[1]'
  | 'split[0]'
  | 'split[1]'
  | 'split.at(-1)'
  | 'replace'
  | 'replace capture'
  | 'normalize';
function operation(kind: Operation, pattern: RegExp, input: string) {
  const re = new RegExp(pattern);
  switch (kind) {
    case 'test':
      return { body: `return ${re}.test(input);`, value: re.test(input) };
    case 'match':
      return { body: `return input.match(${re}) !== null;`, value: input.match(re) !== null };
    case 'match[1]':
      return { body: `const m = input.match(${re}); return m ? m[1] : '';`, value: input.match(re)?.[1] ?? '' };
    case 'groups.n':
      return {
        body: `const m = input.match(${re}); return m?.groups?.n ?? '!';`,
        value: input.match(re)?.groups?.['n'] ?? '!',
      };
    case 'count':
      return { body: `return (input.match(${re}) ?? []).length;`, value: (input.match(re) ?? []).length };
    case 'global[1]':
      return {
        body: `const m = input.match(${re}); return m && m.length > 1 ? m[1] : '!';`,
        value: input.match(re)?.[1] ?? '!',
      };
    case 'matchAll count':
      return { body: `return [...input.matchAll(${re})].length;`, value: [...input.matchAll(re)].length };
    case 'matchAll[1]':
      return {
        body: `const all = [...input.matchAll(${re})]; return all.length > 1 ? all[1][0] : '!';`,
        value: [...input.matchAll(re)][1]?.[0] ?? '!',
      };
    case 'split[0]':
      return { body: `return input.split(${re})[0];`, value: input.split(re)[0]! };
    case 'split[1]':
      return { body: `return input.split(${re})[1] ?? '!';`, value: input.split(re)[1] ?? '!' };
    case 'split.at(-1)':
      return { body: `return input.split(${re}).at(-1)!;`, value: input.split(re).at(-1)! };
    default: {
      const replacement = kind === 'replace' ? '-' : kind === 'replace capture' ? '$2-$1' : '\n';
      return {
        body: `return input.replace(${re}, ${JSON.stringify(replacement)});`,
        value: input.replace(re, replacement),
      };
    }
  }
}

const membership: Operation[] = ['test', 'match'];
const counts: Operation[] = ['count', 'matchAll count'];
const rows: [RegExp, string[], Operation[], string?][] = [
  [/a/, ['', 'a', 'baa'], [...membership, 'replace', 'split[0]', 'split[1]']],
  [/a/g, ['aa', 'baab'], ['match', 'replace']],
  [/^a$/m, ['b\na\nc', 'aa'], membership],
  [/^.$/, ['😀', '\ud83d', '\n'], membership],
  [/a*/, ['', 'b'], membership],
  [/^(\d)(\d)$/, ['12', 'x'], [...membership, 'match[1]', 'replace capture']],
  [/^(?<n>\d)-(?<m>\d)$/, ['1-2', '1-'], [...membership, 'match[1]', 'groups.n']],
  [/a+/g, ['aabaaa'], [...counts, 'global[1]', 'matchAll[1]']],
  [/[^,]+/g, [',,', 'ab,c'], counts],
  [/\r?\n/, ['a\r\nb', '\n', 'a\nb\nc'], ['split[0]', 'split[1]']],
  [/a+b+$/, ['', 'aabb', 'baabbab', 'ba'], [...membership, 'replace']],
  [/a+[ab]b$/, ['', 'aab', 'baabb'], ['replace']],
  [/(a)(ab)/g, ['', 'aab', 'baabaab'], ['replace', 'replace capture']],
  [/([ab])([bc])/, ['', 'ac', 'cabc'], ['replace', 'replace capture']],
  [/(a+)(ab)/g, ['', 'aab', 'b'], ['replace', 'replace capture']],
  [/(a)\.(b)/, ['a.b', 'ab'], ['replace', 'replace capture']],
  [/x=[^;]*;/g, ['', 'x=;', 'y'], ['replace']],
  [/"[^"\\]*(?:\\.[^"\\]*)*"/g, ['', '""', 'a"'], ['replace']],
  [/a*/, ['a'], ['split[0]'], 'a pattern that can match an empty string'],
  [/,|;/, ['a;b'], ['split[0]', 'split[1]', 'split.at(-1)']],
  [/\r\n|\n|\r/, ['a\r\nb', '\n'], ['split[0]', 'split[1]', 'split.at(-1)']],
  [/(?:,)|(;)/, ['a;b'], ['split[0]'], 'a capturing group in split, which adds its text to the parts. Use (?:...)'],
  [/]/, ['a]b', '['], [...membership, 'replace', 'split[0]', 'split[1]']],
  [/\ba/, ['a', 'ba', ' a'], membership],
  [/a\B/, ['a', 'ab', 'a-'], membership],
  [/\ba/, ['a'], ['split[0]'], 'backreferences, lookahead, lookbehind, word boundaries and anchors inside the pattern'],
  [/(?<=-)a/, ['a', '-a'], membership],
  [/(?<!^|-)a/, ['a', '-a', 'ba'], membership],
  [/^.$/u, ['😀', '\ud83d', 'ab', '\ude00\ud83d'], membership],
  [/^\p{White_Space}$/u, ['\u3000', 'a'], membership],
  [/a/u, ['', 'a', 'baa'], [...membership, 'replace', 'split[0]', 'split[1]']],
  [/\r\n?/g, ['\r'], ['normalize']],
];

const cases = rows.flatMap(([pattern, inputs, kinds, limitation]) =>
  kinds.flatMap((kind) =>
    inputs.map((input) => ({
      label: kind + ' ' + pattern + ' on ' + JSON.stringify(input),
      input,
      pattern,
      limitation,
      ...operation(kind, pattern, input),
    })),
  ),
);
let report: Awaited<ReturnType<typeof verify>>;
beforeAll(async () => {
  const folder = mkdtempSync(join(tmpdir(), 'verifyscript-regex-'));
  try {
    const file = join(folder, 'corpus.ts');
    // One line per obligation to associate each diagnostic with exactly one case.
    const lines = ["import { ensures, requires } from '@verifyscript/core';"];
    for (const { input, body, value } of cases) {
      for (const comparison of ['===', '!==']) {
        const signature = `export function check${lines.length}(input: string): ${typeof value}`;
        const claim = `ensures((r: ${typeof value}) => r ${comparison} ${JSON.stringify(value)});`;
        lines.push(`${signature} { requires(input === ${JSON.stringify(input)}); ${claim} ${body} }`);
      }
    }
    writeFileSync(file, lines.join('\n'));
    report = await verify([file]);
    expect(report.diagnostics.filter((d) => d.file !== file || d.line < 2 || d.line > lines.length)).toEqual([]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 240_000);

test.each(cases.map((item, index) => ({ ...item, index })))(
  '$label',
  ({ index, input, pattern, value, limitation }) => {
    for (const wrong of [false, true]) {
      const line = 2 + 2 * index + Number(wrong);
      const issues = report.diagnostics.filter((d) => d.line === line);
      const verified = report.verified.includes('check' + (line - 1));
      if (limitation) {
        expect(issues.map((d) => d.message)).toEqual([`Unsupported regular expression ${pattern}: ${limitation}`]);
        expect(verified).toBe(false);
      } else if (wrong) {
        expect(issues.map((d) => d.message)).toEqual(['Postcondition failed']);
        expect(verified).toBe(false);
        const { counterexample } = issues[0]!;
        expect(counterexample).toMatchObject({ input: expect.any(String), $result: expect.any(String) });
        expect(JSON.parse(counterexample!.input!)).toBe(input);
        expect(JSON.parse(counterexample!.$result!)).toBe(value);
      } else {
        expect(issues).toEqual([]);
        expect(verified).toBe(true);
      }
    }
  },
);
