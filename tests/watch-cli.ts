import { spawn } from 'node:child_process';
import { once } from 'node:events';

export function watchCLI(file: string) {
  // On Windows child.kill('SIGINT') terminates Node before its listener runs.
  // Trigger the same listener from inside the child after the last watch result.
  const windows = process.platform === 'win32';
  const trigger = windows
    ? ['--import', "data:text/javascript,if(!process.send)process.stdin.once('data',()=>process.emit('SIGINT'))"]
    : [];
  const child = spawn(process.execPath, [
    ...trigger,
    '--import',
    'tsx',
    'packages/cli/src/cli.ts',
    'check',
    '--watch',
    file,
  ]);
  function interrupt() {
    const exit = once(child, 'exit');
    if (windows) child.stdin.end('\n');
    else child.kill('SIGINT');
    return exit;
  }
  return { child, interrupt };
}
