import { writeSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { workerData } from 'node:worker_threads';

// An in-process inspector session needs no listening port. Sample the verifier's
// isolate, since process.memoryUsage().heapUsed here would measure this thread.
const { budgetMiB, message }: { budgetMiB: number; message: string } = workerData;
const session = new Session();
session.connectToMainThread();
let pending = false;
async function sampleHeap() {
  if (pending) return;
  pending = true;
  // Node's inspector declarations omit this protocol response.
  const sample: unknown = await session.post('Runtime.getHeapUsage');
  if (!sample || typeof sample !== 'object' || !('usedSize' in sample) || typeof sample.usedSize !== 'number')
    throw new Error('Could not measure verifier heap');
  const { usedSize } = sample;
  if (usedSize > budgetMiB * 2 ** 20) {
    // The main thread can be blocked. Flush the reason before stopping the
    // disposable process. Its supervisor owns the partial report.
    writeSync(2, message + '\n');
    process.kill(process.pid, 'SIGKILL');
  }
  pending = false;
}
setInterval(() => void sampleHeap(), 50);
