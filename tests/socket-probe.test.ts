import { EventEmitter } from 'node:events';
import ts from 'typescript';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';
const dir = mkdtempSync(resolve('socket-probe-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const onConnect = 'if(performance.now() < deadline){socket.end();resolve(true);}else{socket.destroy();resolve(false);}';
function source(claim: string, connect = onConnect, error = 'false', timeout = 'false') {
  return `import net from 'node:net';
 /** @requires 0 <= ms && ms <= 2147483647
  * @ensures target: ${claim} */
 export async function probe(port:number,host:string,ms:number,deadline:number):Promise<boolean>{
   if(ms===0)return false;
   try {
     return await new Promise<boolean>(resolve=>{
       const socket=net.createConnection(port,host);
       const timer=setTimeout(()=>{socket.destroy(); resolve(${timeout});},ms);
       socket.once('connect',()=>{clearTimeout(timer); ${connect}});
       socket.once('error',()=>{clearTimeout(timer); socket.destroy(); resolve(${error});});
     });
   } catch {return false;}
 }`;
}
function check(claim: string, answer?: string, error?: string, timeout?: string) {
  const file = join(dir, 'input.ts');
  writeFileSync(file, source(claim, answer, error, timeout));
  return verify([file], { compilerOptions: node });
}
test('zero timeout skips setup, positive timeout may succeed or fail', async () => {
  const report = await check('!result || (ms !== 0 && deadline > 0)');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['probe']);
  for (const claim of ['ms === 0 || result', '!result']) {
    const failure = await check(claim);
    expect(failure.diagnostics).toMatchObject([
      {
        message: expect.stringMatching(/^Postcondition failed/),
        line: 3,
        clause: 'target',
        counterexample: expect.any(Object),
      },
    ]);
  }
});

test('only the first resolve in each handler counts', async () => {
  const first = await check('!result', 'resolve(false); resolve(true);');
  expect(first.diagnostics).toEqual([]);
  expect(first.verified).toEqual(['probe']);
  const unsafe = await check('!result', 'resolve(false);', 'true');
  expect(unsafe.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 3,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
test('setup can reject even if every callback answers true', async () => {
  const failure = await check('ms===0 || result', 'resolve(true);', 'true', 'true');
  expect(failure.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 3,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
test('a listener cannot change an outer variable', async () => {
  const refused = await check('true', 'resolve(false); ms=0; resolve(true);');
  expect(refused.verified).toEqual([]);
  expect(refused.diagnostics[0]?.message).toContain('Cannot use createConnection');
});
test.each([
  ['skip', 0, 0, false, ''],
  ['connect', 10, 5, true, 'end'],
  ['connect', 10, 10, false, 'destroy'],
  ['error', 10, 5, false, 'destroy'],
  ['throw', 10, 0, false, ''],
  ['timeout', 10, 10, false, 'destroy'],
] as const)('a simulated %s at %i ms follows the checked callbacks', async (event, ms, now, expected, cleanup) => {
  const code = ts.transpile(
    source('true').replace("import net from 'node:net';", '').replace('export async', 'async'),
    { target: ts.ScriptTarget.ES2022 },
  );
  const actions: string[] = [];
  const socket = Object.assign(new EventEmitter(), {
    end: () => actions.push('end'),
    destroy: () => actions.push('destroy'),
  });
  let timeout: (() => void) | undefined;
  let opened = false;
  const net = {
    createConnection() {
      opened = true;
      if (event === 'throw') throw new Error('setup');
      return socket;
    },
  };
  const run = new Function(
    'net',
    'performance',
    'setTimeout',
    'clearTimeout',
    code + '\nreturn probe(1234,"localhost",' + ms + ',10);',
  ) as (...args: unknown[]) => Promise<boolean>;
  const pending = run(
    net,
    { now: () => now },
    (fn: () => void) => {
      timeout = fn;
      return 1;
    },
    () => {
      timeout = undefined;
    },
  );
  expect(opened).toBe(event !== 'skip');
  if (event === 'timeout') timeout!();
  if (event === 'connect' || event === 'error') socket.emit(event);
  expect(await pending).toBe(expected);
  expect(actions).toEqual(cleanup ? [cleanup] : []);
  if (event === 'timeout') socket.emit('connect');
  if (event === 'connect') socket.emit('error');
  expect(await pending).toBe(expected);
});
