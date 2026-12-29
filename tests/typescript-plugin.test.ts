import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import type ts from 'typescript';

const tsserver = createRequire(import.meta.url).resolve('typescript/lib/tsserver.js');
const name = '@verifyscript/typescript-plugin';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).toReversed()) run();
});

/** Start a real tsserver on a project in a temporary folder, with the built plugin installed. */
function editor(files: Record<string, string>, options: object = {}, compilerOptions: object = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-editor-')));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, 'node_modules/@verifyscript'), { recursive: true });
  symlinkSync(resolve('packages/typescript-plugin'), join(folder, 'node_modules', name), 'junction');
  const configure = (entry: object) =>
    writeFileSync(
      join(folder, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'es2022',
          types: [],
          ...compilerOptions,
          plugins: [{ name, ...entry }],
        },
      }),
    );
  configure(options);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);

  const args = [tsserver, '--disableAutomaticTypingAcquisition', '--noGetErrOnBackgroundUpdate'];
  const server = spawn(process.execPath, [...args, '--pluginProbeLocations', folder], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  cleanup.push(() => server.kill('SIGKILL'));
  const messages = new EventEmitter();
  let buffer = Buffer.alloc(0);
  server.stdout.on('data', (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      const header = /^Content-Length: (\d+)\r\n\r\n/.exec(buffer.toString('latin1', 0, 50));
      if (!header || buffer.length < header[0].length + Number(header[1])) return;
      const end = header[0].length + Number(header[1]);
      const message = JSON.parse(buffer.toString('utf8', header[0].length, end));
      buffer = buffer.subarray(end);
      messages.emit(message.type === 'event' ? message.event : 'response' + message.request_seq, message);
    }
  });
  let seq = 0;
  const send = (command: string, body: object) =>
    server.stdin.write(JSON.stringify({ seq: ++seq, type: 'request', command, arguments: body }) + '\n');
  const texts = { ...files };
  const path = (file: string) => join(folder, file);
  /** What the editor shows right now. */
  async function shown(file: string) {
    send('semanticDiagnosticsSync', { file: path(file) });
    const [{ body }] = (await once(messages, 'response' + seq)) as [{ body: ts.server.protocol.Diagnostic[] }];
    return body.map(({ start, end, text, category, source }) => ({
      source,
      category,
      text,
      code: texts[file]!.split('\n')[start.line - 1]!.slice(
        start.offset - 1,
        end.line > start.line ? undefined : end.offset - 1,
      ),
      line: start.line,
    }));
  }
  /** The process that runs the verifier. */
  const verifier = () => {
    try {
      return Number(execFileSync('pgrep', ['-P', String(server.pid)], { encoding: 'utf8' })) || undefined;
    } catch {
      return undefined;
    }
  };
  return {
    shown,
    verifier,
    configure,
    exited: () => once(server, 'exit'),
    close: () => server.stdin.end(),
    open: (file: string) => send('open', { file: path(file) }),
    /** Change a file in the editor without saving it. */
    type: (file: string, text: string) => {
      const lines = texts[file]!.split('\n');
      send('change', {
        file: path(file),
        line: 1,
        offset: 1,
        endLine: lines.length,
        endOffset: lines.at(-1)!.length + 1,
        insertString: text,
      });
      texts[file] = text;
    },
    /** What the editor shows once the check is done. */
    checked: async (file: string) => {
      const updated = once(messages, 'projectsUpdatedInBackground');
      expect((await shown(file)).filter(({ source }) => source === 'verifyscript')).toEqual([]);
      await updated;
      return shown(file);
    },
  };
}

const wrong = `/**
 * @ensures positive: result >= 0n
 */
export function abs(x: bigint): bigint {
  if (x < -1n) return -x;
  return x;
}
`;
const right = wrong.replace('-1n', '0n');

test('shows a counterexample, and removes it after an unsaved fix', async () => {
  const { open, type, checked, shown } = editor({ 'abs.ts': wrong });
  open('abs.ts');
  expect(await checked('abs.ts')).toEqual([
    {
      source: 'verifyscript',
      category: 'error',
      text: 'Postcondition failed [positive]\nCounterexample: x = -1, $result = -1',
      code: expect.stringContaining('result >= 0n'),
      line: 2,
    },
  ]);
  type('abs.ts', right);
  expect(await checked('abs.ts')).toEqual([]);
  // The file on disk is still wrong. Undoing the fix finds the failure again.
  type('abs.ts', wrong);
  expect(await checked('abs.ts')).toHaveLength(1);
  // An edit takes the old position away at once.
  type('abs.ts', '\n\n' + wrong);
  expect(await shown('abs.ts')).toEqual([]);
});

test('drops a result that was computed for an older version', async () => {
  const { open, type, checked, shown, verifier } = editor({ 'abs.ts': wrong });
  open('abs.ts');
  await shown('abs.ts');
  // Edit while the first check runs.
  while (!verifier()) await sleep(20);
  type('abs.ts', '\n\n\n' + wrong);
  expect(await checked('abs.ts')).toMatchObject([{ line: 5 }]);
  // A verifier that hangs is replaced after an edit.
  process.kill(verifier()!, 'SIGSTOP');
  type('abs.ts', '\n' + wrong);
  await shown('abs.ts');
  await sleep(500);
  type('abs.ts', '\n\n' + wrong);
  expect(await checked('abs.ts')).toMatchObject([{ line: 4 }]);
});

test('survives a crash of the verifier and stops after three', async () => {
  const { open, type, checked, shown, verifier } = editor({ 'abs.ts': wrong });
  open('abs.ts');
  const crash = async (text: string) => {
    type('abs.ts', text);
    const result = checked('abs.ts');
    let pid;
    while (!(pid = verifier())) await sleep(10);
    process.kill(pid, 'SIGKILL');
    return result;
  };
  const stopped = [{ category: 'warning', text: expect.stringContaining('The verifier stopped'), code: 'export' }];
  expect(await crash(wrong + '\n')).toMatchObject(stopped);
  type('abs.ts', wrong);
  expect(await checked('abs.ts')).toMatchObject([{ line: 2, category: 'error' }]);
  // The process is idle now, so ending it is not a failure of a check.
  process.kill(verifier()!, 'SIGKILL');
  while (verifier()) await sleep(10);
  for (const end of ['\n', '\n\n', '\n\n\n']) expect(await crash(wrong + end)).toMatchObject(stopped);
  type('abs.ts', wrong);
  expect(await checked('abs.ts')).toMatchObject([{ text: expect.stringContaining('failed 3 times') }]);
  expect(verifier()).toBeUndefined();
  expect(await shown('abs.ts')).toHaveLength(1);
});

test('starts nothing for a file without contracts', async () => {
  const { open, type, checked, shown, verifier } = editor({
    'plain.ts': '/** @param x A number. */\nexport const twice = (x: number) => x * 2;\n',
  });
  open('plain.ts');
  expect(await shown('plain.ts')).toEqual([]);
  await sleep(500);
  expect(verifier()).toBeUndefined();
  type('plain.ts', wrong);
  expect(await checked('plain.ts')).toHaveLength(1);
});

test('uses unsaved imports, and reports a type error once', async () => {
  const caller = `import { abs } from './abs.js';
/** @ensures result >= 0n */
export function twice(x: bigint): bigint {
  return 2n * abs(x);
}
`;
  const { open, type, checked } = editor({ 'abs.ts': right, 'twice.ts': caller });
  open('abs.ts');
  open('twice.ts');
  expect(await checked('twice.ts')).toEqual([]);
  type('abs.ts', wrong);
  const [other, own] = await checked('twice.ts');
  expect(other).toMatchObject({
    category: 'warning',
    text: expect.stringMatching(/abs\.ts:2:\d+ {2}Postcondition failed/),
  });
  expect(own).toMatchObject({ category: 'error', text: 'Unverified callee abs', code: 'abs(x)' });
  type('abs.ts', right);
  type('twice.ts', caller.replace('2n * abs(x)', "''"));
  expect(await checked('twice.ts')).toMatchObject([
    { source: undefined, text: expect.stringContaining('not assignable') },
  ]);
});

test('rates an unsupported form by whether the function has a contract', async () => {
  const body = '(x: number): number {\n  do { return x; } while (true);\n}\n';
  const { open, checked } = editor({
    'forms.ts': `${wrong}export function plain${body}/** @ensures result === x */\nexport function promised${body}`,
  });
  open('forms.ts');
  const found = await checked('forms.ts');
  expect(found.map(({ line, category }) => [line, category])).toEqual([
    [9, 'warning'],
    [13, 'error'],
    [2, 'error'],
  ]);
});

test('shows the numbers without a numeric type as warnings', async () => {
  const code = `/** @ensures result === x || x !== x */\nexport function same(x: number): number { return x; }\n`;
  const { open, shown, configure, checked } = editor({ 'same.ts': code }, { warnNumberTypes: true });
  open('same.ts');
  const found = await checked('same.ts');
  expect(found.map(({ category, code }) => [category, code])).toEqual([
    ['warning', 'x'],
    ['warning', 'number'],
  ]);
  configure({});
  await expect.poll(() => shown('same.ts'), { timeout: 20_000 }).toEqual([]);
});

test('reads the settings of the plugin entry', async () => {
  const { open, shown, configure, checked } = editor(
    { 'abs.js': wrong.replaceAll(/: bigint/g, '').replace(' */', ' * @param {bigint} x\n * @returns {bigint}\n */') },
    { isolatd: true },
    { allowJs: true },
  );
  open('abs.js');
  expect(await checked('abs.js')).toMatchObject([{ text: expect.stringContaining("Unknown plugin option 'isolatd'") }]);
  configure({ isolated: true });
  await expect
    .poll(() => shown('abs.js'), { timeout: 20_000 })
    .toMatchObject([{ text: expect.stringContaining('Postcondition failed') }]);
});
