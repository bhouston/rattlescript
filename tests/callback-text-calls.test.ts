import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('getUnion', async () => {
  await expectProofPair({
    name: 'getUnion',
    property: 'result.length >= first.length',
    replacement: 'result.length > first.length',
    source:
      '/** @ensures target: result.length >= first.length */\nexport const getUnion = (first: string[], second: string[]) => [\n  ...first,\n  ...second.filter((name, index) => !first.includes(name) && second.indexOf(name) === index),\n];\n',
    witness: {},
  });
});
test('getKindSet', async () => {
  await expectProofPair({
    name: 'getKindSet',
    property: 'result.startsWith("{")',
    replacement: 'result.startsWith("}")',
    source:
      '/** @ensures target: result.startsWith("{") */\nexport const getKindSet = (kinds: readonly string[]) => `{${kinds.map((kind) => JSON.stringify(kind)).join(", ")}}`;\n',
    witness: {},
  });
});
test('getFieldKeys', async () => {
  await expectProofPair({
    name: 'getFieldKeys',
    property: 'result.length === fields.length',
    replacement: 'result.length > fields.length',
    source:
      'const getHexCode = (text: string) => {\n  let code = "";\n  for (let i = 0; i < text.length; i++) code += text.charCodeAt(i).toString(16);\n  return code;\n};\n\n/** @ensures target: result.length === fields.length */\nexport const getFieldKeys = (fields: string[]) => fields.map((field) => getHexCode(field));\n',
    witness: {},
  });
});
