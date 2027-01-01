import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { dom } from './platforms.js';
import { expectProofPair } from './proof-pair.js';
import { verifyWithAssumptions } from '../packages/core/src/verify.js';

const check: typeof verifyWithAssumptions = (files) => verifyWithAssumptions(files, { compilerOptions: dom });
const fixture = checker('browser-guards-');

test.each([
  [
    'constructor',
    'value:unknown',
    "return typeof Response === 'function' && value !== null;",
    'value !== null || !result',
  ],
  [
    'navigator',
    '',
    "return navigator !== undefined && navigator.userAgent.startsWith('Cloudflare');",
    "typeof navigator !== 'undefined' || !result",
  ],
  [
    'document',
    '',
    "return !(typeof window !== 'undefined' && window.document && Boolean(window.document.createElement));",
    "typeof window !== 'undefined' || result",
  ],
  [
    'binding',
    '',
    "const {Buffer} = globalThis as {Buffer?: {isBuffer(x:unknown):boolean}}; return typeof Buffer !== 'undefined';",
    'result || !result',
  ],
  [
    'access',
    '',
    "return typeof globalThis !== 'undefined' && (globalThis as any).Buffer !== undefined;",
    'result || !result',
  ],
])('test for %s', async (kind, params, body, property) => {
  await expectProofPair(
    {
      source: `/** @ensures target: ${property} */
      export function subject(${params}):boolean {${body}}`,
      property,
      replacement: 'result',
      witness: {},
    },
    async (files) => {
      const report = await check(files);
      if (report.verified.length) {
        const names = report.assumptions[0]!.trusted.map((entry) => entry.name);
        if (kind === 'navigator')
          expect(names).toEqual(expect.arrayContaining(['Window.navigator', 'Navigator.userAgent']));
        if (kind === 'document')
          expect(names).toEqual(expect.arrayContaining(['Window.document', 'Window.document.createElement']));
      }
      return report;
    },
  );
});

test('a computed property of an interface needs no runtime value', async () => {
  await expectProofPair(
    {
      source: `declare const KEY = '$_KEY';
      type State = { restore: () => void };
      declare global { interface Window { [KEY]?: State; tag?: (name: string) => void } }
      /** @ensures target: typeof window !== 'undefined' || result === undefined */
      export function subject():Window['tag'] | undefined {
        if(typeof window === 'undefined') return undefined;
        return window.tag;
      }`,
      property: "typeof window !== 'undefined' || result === undefined",
      replacement: 'result !== undefined',
      witness: {},
    },
    check,
  );
});

test('a document test still requires a guard on window', async () => {
  const report = await fixture(
    `/** @ensures true */
    export const found=():boolean=>Boolean(window.document);`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContain(
    "window does not exist everywhere. Test typeof window !== 'undefined' first",
  );
});

test('an empty binding still evaluates a possibly missing globalThis', async () => {
  const report = await fixture(
    `/** @requires typeof globalThis === 'undefined'
       * @ensures result */
      export function subject(): boolean {
        try { const {} = globalThis as {}; return true; }
        catch { return false; }
      }`,
    { compilerOptions: dom },
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain('An empty binding pattern on globalThis is unsupported');
});
