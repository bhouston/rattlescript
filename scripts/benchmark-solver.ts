// Start each cold run in a fresh process, with exactly one active verifier.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createVerificationSession, type QueryTiming } from '@verifyscript/core';

const cases = {
  isolated: ['examples/isolated/queue.js', 'examples/isolated/strided-write.js'],
  mixed: ['examples/native/samples.vts'],
};
const name = process.argv[2];
if (!name) {
  for (const key of Object.keys(cases))
    for (let trial = 0; trial < 3; trial++) {
      execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), key], { stdio: 'inherit' });
    }
} else {
  if (name !== 'mixed' && name !== 'isolated') throw new Error('Expected mixed or isolated');
  const session = createVerificationSession();
  for (const phase of ['cold', 'warm']) {
    const timings: QueryTiming[] = [];
    const start = performance.now();
    const { checked, reused, diagnostics } = await session.verify(cases[name], {
      ...(name === 'isolated' ? { isolated: true, numericMode: 'float64' as const } : {}),
      onQuery: (t) => timings.push(t),
    });
    const elapsedMs = performance.now() - start;
    const sorted = timings.toSorted((a, b) => a.elapsedMs - b.elapsedMs);
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]?.elapsedMs ?? null;
    console.log(
      JSON.stringify({
        name,
        phase,
        elapsedMs,
        checked,
        reused,
        peakKiB: process.resourceUsage().maxRSS,
        p50: percentile(0.5),
        p95: percentile(0.95),
        slowest: sorted.at(-1),
        attempts: sorted.length,
        unknown: sorted.filter((t) => t.outcome === 'unknown').length,
        diagnostics,
      }),
    );
    if (diagnostics.length || checked + reused === 0) process.exitCode = 1;
  }
}
