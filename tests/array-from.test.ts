import { expect, test } from 'vitest';
import { runCases } from './record-cases.js';

const head = "import { ensures, requires } from '@verifyscript/core';\n";
const copy = { params: 'xs: readonly number[]', result: 'number[]', body: 'return Array.from(xs);' };

test('Array.from copies each dense element once and maps in index order', async () => {
  await runCases(head, [
    { ...copy, name: 'rightCopy', ensures: 'r.length === xs.length && r.every((x, i) => Object.is(x, xs[i]))' },
    {
      ...copy,
      name: 'rightLengths',
      params: 'xs: readonly string[]',
      body: 'return Array.from(xs, s => s.length);',
      ensures: 'r.length === xs.length',
    },
    { ...copy, name: 'rightEmpty', params: '', body: 'return Array.from([]);', ensures: 'r.length === 0' },
    {
      ...copy,
      name: 'rightRuns',
      params: '',
      body: "return Array.from(['a', 'bbb'], s => s.length);",
      ensures: 'r.length === 2 && r[0] === 1 && r[1] === 3',
    },
    {
      ...copy,
      name: 'rightIndex',
      params: '',
      body: "return Array.from(['a', 'bbb'], (s, i) => s.length + i);",
      ensures: 'r.length === 2 && r[0] === 1 && r[1] === 4',
    },
    {
      ...copy,
      name: 'rightIndependent',
      params: '',
      body: 'const xs = [1]; const ys = Array.from(xs); xs[0] = 2; return [ys[0]!, xs[0]!];',
      ensures: 'r[0] === 1 && r[1] === 2',
    },
    { ...copy, name: 'wrongLength', ensures: 'r.length > 0', breaks: '[[]]' },
    {
      ...copy,
      name: 'wrongOrder',
      params: '',
      body: "return Array.from(['a', 'bbb'], s => s.length);",
      ensures: 'r[0] === 3',
      breaks: '[]',
    },
  ]);
});

test('Array.from rejects unmodeled iteration and thisArg', async () => {
  const report = await runCases(
    head,
    [
      ['text', "return Array.from('😺', x => x.length);"],
      ['custom', 'return Array.from({ *[Symbol.iterator]() { yield 2; } });'],
      ['other', 'return Array.from([1], x => x, {});'],
    ].map(([name, body]) => ({ ...copy, params: '', name: name!, body: body!, ensures: 'true' })),
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('standard iterator'),
    expect.stringContaining('standard iterator'),
    expect.stringContaining('thisArg'),
  ]);
});
