import ts from 'typescript';
import { expect, test } from 'vitest';
import { recordFields, recordValues } from '../packages/core/src/records.js';

function fail(node: ts.Node, reason: string): never {
  throw new Error(reason + ': ' + node.getText());
}

function fields(shape: string) {
  const file = ts.createSourceFile('shape.ts', 'type Shape = ' + shape, ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost({});
  const program = ts.createProgram(['shape.ts'], { noLib: true, strict: true }, { ...host, getSourceFile: () => file });
  const alias = file.statements[0];
  if (!ts.isTypeAliasDeclaration(alias)) throw new Error('Expected a type alias');
  return recordFields(alias.type, program.getTypeChecker(), 'float64', fail);
}

const success = '{ readonly ok: true; readonly count: bigint; readonly valid: boolean; readonly amount: number }';
const failure = '{ readonly ok: false }';

test.each([
  [success + '|{}|{}', 'two record variants'],
  [success + '|number', 'inline record type'],
  [success + '|{readonly ok: boolean}', 'literal boolean ok tag'],
  [success + '|{readonly ok: false; readonly extra: number}', 'bare false ok tag'],
  [success + '|{readonly ok:true}', 'Invalid record result'],
  ['{readonly x:string}', 'scalar field type'],
  ['{readonly x:bigint;readonly x:bigint}', 'Duplicate record field'],
  ['{readonly __proto__:number}', 'readonly data field'],
  ['{}', 'Invalid record result'],
])('record projection diagnoses invalid shape %s', (shape, reason) => {
  expect(() => fields(shape)).toThrow(reason);
});

function values(text: string) {
  const file = ts.createSourceFile('record.ts', 'return ' + text, ts.ScriptTarget.Latest, true);
  const statement = file.statements[0];
  if (!ts.isReturnStatement(statement) || !statement.expression) throw new Error('Expected return value');
  return recordValues(
    statement.expression,
    fields(success + '|' + failure)!,
    (node) => ({
      kind: 'literal',
      value: node.kind === ts.SyntaxKind.TrueKeyword,
      loc: { file: file.fileName, line: 1, column: node.getStart() + 1 },
    }),
    fail,
  );
}

test('failure arm pads each inaccessible payload with a value of its own sort', () => {
  expect(values('{ok:false}')).toMatchObject([
    { value: false },
    { value: 0n },
    { value: false },
    { value: 0, floating: true },
  ]);
});

test.each([
  ['other', 'fresh object literal'],
  ['{ok:flag}', 'explicit ok tag'],
  ['{ok:false,count:1n}', 'No payload on failure'],
  ['{ok:true}', 'Missing field count'],
  ['{ok:true,ok:false}', 'unique declared record fields'],
  ['{...other}', 'unique declared record fields'],
])('record projection rejects %s', (value, reason) => {
  expect(() => values(value)).toThrow(reason);
});
