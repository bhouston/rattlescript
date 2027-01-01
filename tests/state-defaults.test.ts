import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-state-default-');
test('a mutable default binds a string independent of its initial value', async () => {
  await expectProofPair({
    source: `let seed='default';
    /** @ensures target: result === value */
    export function subject(value:string=seed):string {return value;}`,
    property: 'result === value',
    replacement: "result === 'default'",
    witness: { value: expect.any(String) },
  });
});
test('a caller cannot assume the original value of a mutable default', async () => {
  const source = `let seed='default';

  /** @ensures result === value */
  function read(value:string=seed):string{return value;}
  /** @ensures result === 'default' */
  export function subject():string{return read();}`;
  expect((await check(source, {}, 'ts')).diagnostics[0]?.message).toMatch(/Postcondition failed/);
  expect((await check(source.replace("'default';", '1 as any;'), {}, 'ts')).diagnostics[0]?.message).toMatch(
    /default|module/,
  );
});
