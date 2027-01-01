import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('String.raw keeps backslashes between substitutions', async () => {
  const property = "result === name + '\\\\n' + name + '\\\\t'";
  await expectProofPair({
    source:
      '/** @ensures target: ' +
      property +
      ' */\nexport function subject(name:string):string { return String.raw`${name}\\n${name}\\t`; }',
    property,
    replacement: 'result === name',
    witness: { name: expect.any(String) },
  });
});
test('raw template literals normalize physical line endings', async () => {
  const property = "result === 'a\\nb\\\\n'";
  await expectProofPair({
    source:
      '/** @ensures target: ' + property + ' */\nexport function subject(): string { return String.raw`a\r\nb\\n`; }',
    property,
    replacement: "result === 'a\\nb\\n'",
    witness: {},
  });
});
