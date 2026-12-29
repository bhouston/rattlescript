import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { emit } from '../packages/core/src/emit.js';
import { lower } from '../packages/core/src/frontend.js';
import { loadLibraries, contractFiles } from '../packages/core/src/library.js';
import { parse } from '../packages/core/src/syntax.js';

// Use a real checker but invoke each phase independently. TypeScript rejects
// some of these inputs before the verifier gets to apply its own restrictions.
function checked(text: string, lib = false) {
  const source = ts.createSourceFile('input.ts', text, ts.ScriptTarget.ES2022, true);
  const options: ts.CompilerOptions = {
    types: [],
    strict: false,
    lib: lib ? ['lib.es2015.d.ts'] : [],
    noResolve: !lib,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => (file === source.fileName ? source : read(file, ...args));
  const program = ts.createProgram([source.fileName], options, host);
  return [source, program.getTypeChecker()] as const;
}

test('rejects malformed reducer invariants even without TypeScript diagnostics', () => {
  const text = `import { invariant } from '@verifyscript/core';
    function f(xs: readonly bigint[]): bigint {
      return xs.reduce((a, x) => { invariant(); return a + x; }, 0n);
    }`;
  expect(lower(...checked(text, true)).diagnostics).toEqual([
    expect.objectContaining({ message: 'Expected invariant with one argument' }),
  ]);
});

test('callback shadowing does not read the outer value in its own initializer', () => {
  const text = `function f(xs: readonly bigint[], n: bigint): boolean {
    return xs.every(x => { const n = n; return n === x; });
  }`;
  expect(lower(...checked(text, true)).diagnostics).toEqual([
    expect.objectContaining({ message: 'Callback local used before its declaration' }),
  ]);
});

test.each([
  ["import main from './m';", 'Only named contract imports can be erased'],
  ["import { run } from './m';", 'Unrecognized contract import'],
  ["import { run } from '@verifyscript/core';", 'Unrecognized contract import'],
  ['export function f(x:number){return x+1;}', 'explicit return type'],
])('emission rejects unsupported module %s', (input, message) => {
  expect(() => emit(...checked(input))).toThrow(message);
});

test('erasure respects shadowing of an imported alias', () => {
  const out = emit(
    ...checked(
      "import { assert as check } from '@verifyscript/core'; check(true); export function run(check: () => void):void{ check(); }",
    ),
  );
  expect(out.javascript).toContain('check();');
  expect(out.javascript).not.toContain('check(true)');
  expect(out.declarations).toContain('check: () => void');
});

test.each([
  ["import {x} from 'other';", 'Only @verifyscript/core, packages and relative imports'],
  ["import * as core from '@verifyscript/core';", 'Only named value imports'],
  ["import type {assert} from '@verifyscript/core';", 'Type imports are unsupported'],
  ['function f(a:number,a:number):void{}', 'Duplicate parameter'],
  ['function f():void{} function f():void{}', 'Duplicate function'],
  ['function f(this:number):void{}', 'this is unsupported outside a class'],
  ['function f():number{return;}', 'Return value does not match'],
  ['function f():void{return 0;}', 'Return value does not match'],
  ['function f():void{let x:number[];}', 'Expected bigint, number, boolean or string'],
  ['function f():void{var x=1;var x=2;}', 'The var x is declared again'],
  ['function f():void{const a=0;a=1;}', 'Assignment only supported'],
  ['function f(a:readonly number[]):void{a[0]=0;}', 'Index assignment is supported only on a local array'],
  ['function f(a:readonly number[]):void{a=a;}', 'Assignment only supported'],
  ['function f(a:readonly number[]):number{return a.size;}', 'Unsupported array property'],
  ['function f(a:readonly number[]):number{return a;}', 'Arrays support only'],
  ['function f(a:number):number{return a.length;}', 'Expected a readonly array parameter'],
  ['function f():number{return missing;}', 'Unknown or unsupported variable'],
  [
    'function f():void{let x=0;let y=0;y=x++;}',
    'Unsupported ++ as a value, except at the start of a while condition or in an index. Update x in its own statement',
  ],
  ['function f():void{while(true) return;}', 'Unsupported loop'],
  ['function f():void{while(true){invariant();}}', 'Expected one loop annotation argument'],
  ['function f():void{while(true){decreases(1); invariant(true);}}', 'Put invariants before decreases'],
  ['function f():void{requires();}', 'Expected one contract argument'],
  ['function f():void{decreases(true);}', 'Expected numeric decreases measure'],
  ['function f():void{decreases(1); decreases(2);}', 'Only one decreases measure'],
  ['function f():void{ensures((r:number)=>r>0);}', 'Void functions have no result'],
  ['function f():number{ensures((r:boolean)=>r);return 0;}', 'Result type does not match'],
  ['function g():void{} function f():number{return g();}', 'Void functions cannot be used'],
  ['function g(x:number):number{return x;} function f():number{return g();}', 'Wrong argument count'],
])('lowering rejects %s', (text, message) => {
  const prelude = "import { invariant, decreases, ensures, requires } from '@verifyscript/core';\n";
  const report = lower(...checked(prelude + text));
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file: 'input.ts', line: 2, message: expect.stringContaining(message) }),
  ]);
});

test('checks intrinsic arity and rejects bindings that shadow builtins in mixed mode', () => {
  const report = lower(
    ...checked(
      `
 import {requires} from '@verifyscript/core';
 function a():boolean{return Object.is(1);}
 function b():boolean{return Number.isFinite();}
 function c():number{return Math.abs(1,2);}
 function d():number{return Math.min();}
 function e():void{requires(Math.sqrt() > 0);}
 function f(Math:number):void{requires(Math.sqrt(1)>0);}
 function g(Object:number):boolean{return Object.is(1,2);}
 function h(Number:number):boolean{return Number.isInteger(1);}
 function i(Math:number):number{return Math.abs(1);}
 function j(Number:number):number{return Number.MAX_VALUE;}
 function k(Number:number):number{return Number.MIN_SAFE_INTEGER;}
 `,
      true,
    ),
    undefined,
    false,
    true,
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Expected two operands for Object.is',
    'Expected one argument to Number.isFinite',
    'Invalid argument count for Math.abs',
    'Invalid argument count for Math.min',
    'Incorrect arity for Math.sqrt',
    'Expected the global Math object',
    'Expected the global Object object',
    'Expected the global Number object',
    'Expected the global Math object',
    'Expected the global Number object',
    'Expected the global Number object',
  ]);
});

test('infers bigint stride and distance from a literal loop bound', () => {
  const result = lower(...checked('function run():void{let i=0n;while(i<5n){i+=2n;}}'));
  expect(result.diagnostics).toEqual([]);
  expect(result.functions[0].body[1]).toMatchObject({
    kind: 'while',
    inferred: {
      invariant: '0n <= i && i - 1n <= 5n && i % 2n === 0n',
      decreases: '5n - i',
    },
  });
});

test.each([
  ['function run():void{let x=0;while(x<3){unknown();}}', 'Unsupported statement'],
  ['function run():void{while(1<2){}}', 'Unsupported loop'],
  ['function run():void{requires(forall(0,1));}', 'Expected a bounded quantifier'],
  ['function run():void{requires(forall(0,1,(i:boolean)=>i));}', 'Expected a numeric quantifier index'],
  ['function run():boolean{return forall(0,1,(i:number)=>i>0);}', 'Quantifiers are proof-only'],
  ['function run():number{ensures(()=>true);return 0;}', 'Expected a synchronous one-parameter arrow'],
  ['function run(f:IncreasingBigInt,x:bigint):bigint{return f();}', 'Expected one bigint callback argument'],
  [
    'function run(f:IncreasingBigInt,x:bigint):bigint{return f(x);} function step(x:number):number{return x;} function call():bigint{return run(step,0n);}',
    'Expected a unary bigint callback',
  ],
  [
    'function g(a:readonly number[]):number{return a.length;} function run():number{return g([]);}',
    'Expected the name of a number[] array',
  ],
  [
    'function g():{readonly x:number}{return {x:1};} function run():number{const p=g();return p.y;}',
    'Unknown record field. The function that returns the record does not declare it',
  ],
])('checks bounds and call shapes in %s', (text, message) => {
  const prelude = "import { requires, ensures, forall, type IncreasingBigInt } from '@verifyscript/core';";
  expect(lower(...checked(prelude + text)).diagnostics).toEqual([
    expect.objectContaining({ message: expect.stringContaining(message) }),
  ]);
});

test('permits parenthesized pure callback arithmetic including negation', () => {
  const result = lower(
    ...checked(`
 import type {IncreasingBigInt} from '@verifyscript/core';
 function run(f:IncreasingBigInt,x:bigint):bigint{return f(x);}
 function step(x:bigint):bigint{return -(-x)+1n;}
 function call():bigint{return run(step,0n);}
 `),
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.functions.map((fn) => fn.name)).toEqual(['run', 'step', 'call']);
});

test('ES contract dispatch checks external calls and intrinsic operand sorts', () => {
  const libs = loadLibraries(
    contractFiles('es').map((path) =>
      ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2022, true),
    ),
  );
  const result = lower(
    ...checked(
      `
 import { requires } from '@verifyscript/core';
 function a(Math:number):number{return Math.PI;}
 function b(Math:number):number{return Math.log(1);}
 function c():number{return Math.log();}
 function d():number{return Math.imul(1.5,2);}
 function e():void{requires(Math.log(1)>0);}
 function f(m:Math):void{}
 `,
      true,
    ),
    libs,
    false,
    true,
  );
  expect(result.diagnostics.map((d) => d.message)).toEqual([
    'Static intrinsic objects cannot be parameters',
    'Expected the global Math object',
    'Expected the global Math object',
    'Invalid argument count for Math.log',
    'Unsupported float64 Math.imul',
    'External methods are only supported in executable code',
  ]);
});

test.each([
  ['spec function f():void {}', 'Specifications require a scalar result'],
  ['spec function f():{readonly x:number}{return {x:1};}', 'Record results require an executable function'],
  ['spec function f():number{const x=1;return x;}', 'A specification must contain one return expression'],
  [
    'spec function f():number{return g();} spec function g():number{return 1;}',
    'Specifications can only reference earlier specifications',
  ],
  ['function f():void{ghost const a=1,b=2;}', 'Expected a single ghost const inside a block'],
  ["import {f} from './missing.vts';", 'Expected a named native proof import'],
])('checks proof-only declarations after native parsing: %s', (input, message) => {
  const parsed = parse('input.vts', input);
  if ('message' in parsed) throw new Error(parsed.message);
  const [source, checker] = checked(parsed.text);
  parsed.bind(source);
  expect(lower(source, checker, pack).diagnostics).toEqual([
    expect.objectContaining({ message: expect.stringContaining(message) }),
  ]);
});

const pack = loadLibraries([
  ts.createSourceFile(
    'sensor.d.ts',
    `
interface Sensor {
 readonly length: NonNegativeInteger;
 /** @reads 1
  * @range 0 255 */
 read(offset:number):number;
 /** @requires x > 0 */
 set(x:number):void;
}
interface Gauge {
 readonly reading:float64;
}
`,
    ts.ScriptTarget.ES2022,
    true,
  ),
]);

test.each([
  ['function f(s:Sensor):number{return s;}', 'Whole library objects cannot be used as values'],
  ['function f(s:Sensor):number{return s.missing;}', 'Expected a declared library field'],
  ['function f(s:Sensor):number{return s.set(1);}', 'Void method requires a standalone statement'],
  ['function f(s:Sensor):number{return s.read();}', 'Invalid argument count for read'],
  ['function f(s:Sensor):void{requires(s.read(0)>0);}', 'Unmodeled library reads inside contracts are unsupported'],
  [
    'function f(s:Sensor):number{return s.length;} function g(s:Sensor):number{return f(s);}',
    'Calls to functions with library object parameters are unsupported',
  ],
  ['function f(g:Gauge):number{return g.reading;}', 'Floating library fields require mixed mode'],
])('checks contract pack usage: %s', (text, message) => {
  const [source, checker] = checked("import {requires} from '@verifyscript/core';" + text);
  expect(lower(source, checker, pack).diagnostics).toEqual([expect.objectContaining({ message })]);
});

test.each([
  [
    'function f<T>(step:Other<T>,x:bigint,c:T):bigint{return x;}',
    'Expected bigint, number, boolean or string, found Other',
  ],
  [
    'function f<T extends bigint>(step:GrowingStep<T>, n:bigint, context:T):bigint{return n;}',
    'Expected a generic step with one opaque context',
  ],
  [
    'function f<T>(step:GrowingStep<T>, n:bigint, context:bigint):bigint{return n;}',
    'Expected a generic step with one opaque context',
  ],
  [
    'function f<T>(x:T):boolean{return !x;}',
    expect.stringContaining('A condition is unsupported on a value of the type parameter T'),
  ],
  [
    'function f<T>(step:GrowingStep<T>,x:bigint,c:T):bigint{return step(x,x);}',
    'Forward the unchanged callback context',
  ],
  [
    'function f<T>(step:GrowingStep<T>,x:bigint,c:T):bigint{return step(x,c);} function g(x:bigint):bigint{return x;} function h():bigint{return f(g,1n,2n);}',
    'Expected a bigint step with a bigint or readonly record context',
  ],
  [
    'function f<T>(step:GrowingStep<T>,x:bigint,c:T):bigint{return step(x,c);} function g(x:bigint,c:{readonly k:boolean}):bigint{return x+1n;} function h():bigint{return f(g,1n,{k:true});}',
    'Expected a bigint step with a bigint or readonly record context',
  ],
  ["function f(x:bigint,c:{readonly d:bigint}):bigint{return x+c['d'+''];}", 'Read record fields by name, as in p.x'],
  ['function f():boolean{return withinUlps(1,1,1);}', 'Expected a binary64 proof context'],
  ['function f():number{return [1,2];}', 'Unsupported expression: ArrayLiteralExpression'],
])('checks restricted expressions and generic context forwarding: %s', (text, message) => {
  const prelude = "import {type GrowingStep,withinUlps} from '@verifyscript/core';";
  expect(lower(...checked(prelude + text)).diagnostics).toEqual([expect.objectContaining({ message })]);
});

test('reports both declaration and use of an unresolved refinement', () => {
  const parsed = parse('input.vts', 'type Age = number where unknown; function f(x:Age):number{return x;}');
  if ('message' in parsed) throw new Error(parsed.message);
  const [source, checker] = checked(parsed.text);
  parsed.bind(source);
  expect(lower(source, checker).diagnostics.map((d) => d.message)).toEqual([
    'Expected a unary boolean specification on number',
    'Invalid refinement parameter',
  ]);
});

test('declines automatic integer loop inference for floating point counters', () => {
  const result = lower(...checked('function scan(x:number):void{while(x<5){x=x+1;}}'), undefined, true);
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ message: expect.stringContaining('Unsupported loop') }),
  ]);
});

test('does not trust functions omitted from the set being verified', () => {
  const [source, checker] = checked(
    "import { requires } from './packages/core/src/annotations.js'; function f():void{ requires(true); }",
    true,
  );
  expect(lower(source, checker).diagnostics).toEqual([
    expect.objectContaining({ message: 'Import must resolve to a supplied function declaration or constant' }),
  ]);
});
