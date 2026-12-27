// Open a file in the tsserver installed next to it, and wait for a counterexample from the plugin.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';

const file = process.argv[2];
const server = spawn(process.execPath, [
  join(dirname(file), 'node_modules/typescript/lib/tsserver.js'),
  '--disableAutomaticTypingAcquisition',
]);
const send = (seq, command, args) =>
  server.stdin.write(JSON.stringify({ seq, type: 'request', command, arguments: args }) + '\n');
let output = '';
server.stdout.on('data', (data) => {
  output += data;
  if (output.includes('Counterexample')) process.exit();
});
process.on('exit', () => server.kill());
setTimeout(() => {
  console.error('No counterexample in the editor:\n' + output);
  process.exit(1);
}, 60_000);
send(1, 'open', { file });
send(2, 'geterr', { files: [file], delay: 0 });
