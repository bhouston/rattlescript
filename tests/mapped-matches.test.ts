import { expect, test } from 'vitest';
import { runCases } from './record-cases.js';

const head = "import { ensures, requires, type int } from '@verifyscript/core';\n";
const lengths = 'Array.from(s.matchAll(/`+/g), m => m[0].length)';
const runs = { params: 's: string', result: 'number[]', body: 'return ' + lengths + ';', requires: "s === '`a```'" };
const longest = { ...runs, result: 'number', body: 'return Math.max(0, ...' + lengths + ');' };

test('Array.from preserves the order and lengths of runs before spreading', async () => {
  const report = await runCases(head, [
    { ...runs, name: 'rightOrder', ensures: 'r.length === 2 && r[0] === 1 && r[1] === 3' },
    { ...runs, name: 'wrongOrder', result: 'int[]', ensures: 'r.length === 2 && r[1] === 1', breaks: "['`a```']" },
    { ...longest, name: 'rightLongest', ensures: 'r === 3' },
    { ...longest, name: 'rightAbsent', requires: "s === 'plain'", ensures: 'Object.is(r, 0)' },
    { ...longest, name: 'rightBound', requires: 's.length <= 8', ensures: 'r >= 0 && r <= s.length' },
    { ...longest, name: 'wrongLongest', ensures: 'r <= 2', breaks: "['`a```']" },
  ]);
  expect(report.diagnostics).toHaveLength(2);
});

test('bounded inline and fenced Markdown keep the original text between delimiters', async () => {
  const setup = 'const longest = Math.max(0, ...' + lengths + ');';
  const helper = { params: 's: string', result: 'string', requires: 's.length <= 8' };
  await runCases(head, [
    {
      ...helper,
      name: 'rightInline',
      body:
        setup +
        "const delim = '`'.repeat(longest + 1); const padded = s.startsWith('`') || s.endsWith('`') ? ` ${s} ` : s; return `${delim}${padded}${delim}`;",
      ensures: "r.startsWith('`') && r.endsWith('`') && r.includes(s)",
    },
    {
      ...helper,
      name: 'rightFenced',
      params: "s: string, language = 'sh'",
      body:
        setup +
        "const fence = '`'.repeat(Math.max(3, longest + 1)); return `${fence}${language}\\n${s}\\n${fence}\\n\\n`;",
      ensures: "r.startsWith('```') && r.includes(s)",
    },
    {
      name: 'wrongShort',
      params: 'n: int',
      requires: 'n === 1',
      result: 'string',
      body: "return 'a'.repeat(n) + 'bc';",
      ensures: "r.startsWith('aa')",
      breaks: '[1]',
    },
  ]);
});

test('the match iterator must be fresh, global and nonempty and the mapper must read the whole match', async () => {
  const report = await runCases(
    head,
    ['s.matchAll(/a+/)', 's.matchAll(/a*/g)', 's.matchAll(/^a/g)', "s.matchAll(new RegExp('a','g'))"]
      .map((input, i) => ({
        ...runs,
        name: 'unsupported' + i,
        ensures: 'r.length >= 0',
        body: 'return Array.from(' + input + ', m => m[0].length);',
      }))
      .concat([
        {
          ...runs,
          name: 'unsupportedMapper',
          ensures: 'r.length >= 0',
          body: 'return Array.from(s.matchAll(/a+/g), m => m.length);',
        },
      ]),
  );
  expect(report.diagnostics).toHaveLength(5);
});
