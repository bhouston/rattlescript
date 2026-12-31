import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const positions = ['function parameter', 'function result', 'method parameter', 'method result', 'field'] as const;
type Position = (typeof positions)[number];
const proof = 'proof';
// There is no fixed initializer or nullary return value of type T for every T extending number.
const noValue = 'no fixed value of T';
type Outcome = typeof proof | typeof noValue | RegExp;
type Cell = Outcome | { ts: Outcome; js: Outcome };
type Columns<T extends readonly string[]> = { [K in keyof T]: Cell };
interface Row {
  type: string;
  sample: string;
  predicate: (value: string) => string;
  generic?: 'T' | 'T extends number';
  expected: Columns<typeof positions>;
}

const one = (v: string) => v + ' === 1';
const single = (v: string) => one(v + '.length');
const xIsOne = (v: string) => one(v + '.x');
const param = /^Expected a parameter with a supported JSDoc type/;
const result = /^Expected a supported @return type/;
const field = /^Unsupported type of the field value/;
const data = /^Cannot tell whether x is a data field of value/;
const mixed = /^Arrays of number \| string are unsupported here/;
const digits = /^Arrays of 0 \| 1 are unsupported here/;
const genericArray = /^Arrays of T are unsupported here/;

const rows: Row[] = [
  // Each row lists function input and output, method input and output, then the field.
  { type: 'number', sample: '1', predicate: one, expected: [proof, proof, proof, proof, proof] },
  { type: '0 | 1', sample: '1', predicate: one, expected: [proof, proof, param, result, proof] },
  {
    type: 'Array<number | string>',
    sample: '[1]',
    predicate: single,
    expected: [
      /^Expected bigint, number, boolean or string, found an array\. Array parameters/,
      /^Expected bigint, number, boolean or string, found an array\. Declare array results/,
      mixed,
      mixed,
      field,
    ],
  },
  { type: 'Array<0 | 1>', sample: '[1]', predicate: single, expected: [proof, proof, digits, digits, field] },
  {
    type: '{ x: number } & { y: number }',
    sample: '{ x: 1, y: 2 }',
    predicate: xIsOne,
    expected: [
      /^Expected bigint, number, boolean or string$/,
      /^An intersection return type is unsupported here/,
      param,
      result,
      data,
    ],
  },
  {
    type: '{ x?: number }',
    sample: '{ x: 1 }',
    predicate: xIsOne,
    expected: [
      proof,
      { ts: proof, js: /^Declare the new object with required readonly scalar fields in the return type/ },
      param,
      result,
      data,
    ],
  },
  {
    type: 'Array<T>',
    generic: 'T',
    sample: '[]',
    predicate: (v) => v + '.length === 0',
    expected: [proof, proof, genericArray, genericArray, field],
  },
  {
    type: 'T',
    generic: 'T extends number',
    sample: '1',
    predicate: one,
    expected: [proof, noValue, /^Expected object, got float64/, noValue, noValue],
  },
  {
    type: 'Uint8Array',
    sample: 'new Uint8Array(1)',
    predicate: single,
    expected: [proof, proof, proof, /^Unsupported expression: NewExpression/, proof],
  },
];

function program(row: Row, position: Position, js: boolean) {
  const { type, sample, generic, predicate } = row;
  const method = !position.startsWith('function');
  const parameter = position.endsWith('parameter');
  const isField = position === 'field';
  const read = parameter || isField;
  const output = read ? 'boolean' : type;
  const body = read ? predicate(isField ? 'this.value' : 'value') : sample;
  const property = read ? 'result === true' : predicate('result');

  const template = generic === 'T extends number' ? '@template {number} T' : '@template T';
  const typeParams = generic && !js ? '<' + generic + '>' : '';
  const tags = [];
  if (js && generic && !method) tags.push(template);
  if (js && parameter) tags.push('@param {' + type + '} value');
  if (js) tags.push('@returns {' + output + '}');
  if (read) tags.push('@requires ' + body);
  tags.push('@ensures target: ' + property);
  const contract = '/**\n * ' + tags.join('\n * ') + '\n */';
  const input = parameter ? (js ? 'value' : 'value: ' + type) : '';
  const declaration = method ? 'subject' : 'export function subject' + typeParams;
  const fn = `${contract}\n${declaration}(${input})${js ? '' : ': ' + output} { return ${body}; }`;
  const init = js ? `/** @type {${type}} */\nvalue` : 'value: ' + type;
  const member = isField ? `${init} = ${sample};\n` : '';
  const tag = js && generic ? `/** ${template} */\n` : '';
  const source = method ? `${tag}export class Box${typeParams} {\n${member}${fn}\n}` : fn;

  // Run the sample outside the checked program. Some record results have no fields in the printed model.
  const witness = `function witness() {
    ${method ? 'const box = new Box();' : ''}
    const value = ${isField ? 'box.value' : sample};
    const result = ${method ? 'box.' : ''}subject(${parameter ? 'value' : ''});
    return ${read ? '(' + predicate('value') + ') && ' : ''}(${property});
  }`;
  return { source, witness, property, name: method ? 'Box.subject' : 'subject' };
}

async function checkCell(row: Row, position: Position, language: 'ts' | 'js', expected: Outcome) {
  const isolated = language === 'js';
  const { source, witness, property, name } = program(row, position, isolated);
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-types-'));
  try {
    const file = join(dir, 'subject.' + language);
    const check = (code: string) => {
      writeFileSync(file, code);
      return verify([file], { isolated });
    };
    const positive = await check(source);
    if (expected instanceof RegExp) {
      expect(positive.verified, source).toEqual([]);
      expect(positive.diagnostics, source).toMatchObject([{ file, message: expect.stringMatching(expected) }]);
      return;
    }
    expect(positive.diagnostics, source).toEqual([]);
    expect(positive.verified, source).toEqual([name]);
    const { outputText } = ts.transpileModule(source + '\n' + witness, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    expect(evaluate(outputText, 'witness').witness(), source).toBe(true);
    const negative = source.replace('@ensures target: ' + property, '@ensures target: !(' + property + ')');
    const failure = await check(negative);
    expect(failure.verified, negative).toEqual([]);
    expect(failure.diagnostics, negative).toMatchObject([
      {
        file,
        line: source.slice(0, source.indexOf('@ensures')).split('\n').length,
        clause: 'target',
        message: expect.stringMatching(/^Postcondition failed\b/),
        counterexample: position.endsWith('result') ? expect.any(Object) : { $result: 'true' },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const row of rows) {
  for (const language of ['ts', 'js'] as const) {
    for (const [index, position] of positions.entries()) {
      const cell = row.expected[index];
      const expected = typeof cell === 'object' && 'ts' in cell ? cell[language] : cell;
      const outcome = expected instanceof RegExp ? 'refusal' : expected;
      const title = [language === 'js' ? 'isolated JS' : 'TS', row.type, position, outcome].join(' / ');
      test.skipIf(expected === noValue)(title, () => checkCell(row, position, language, expected));
    }
  }
}
