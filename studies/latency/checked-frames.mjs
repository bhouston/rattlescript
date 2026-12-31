// Run after compiling core. Each combination gets its own process and solver.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../../packages/core/dist/index.js';

const source = `export class Point {
  x = 1;
  y = 2;
  /** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0) */
  clear() { this.x = 0; }
  ${Array.from(
    { length: 8 },
    (_, k) => `/** @ensures Object.is(this.x, 0)
   * @ensures Object.is(this.y, old(this.y)) */
  caller${k}() { this.clear(); this.clear(); }`,
  ).join('\n  ')}
}`;

async function measure(checkedFrames, strictStores) {
  const dir = mkdtempSync(join(tmpdir(), 'checked-frames-'));
  try {
    const file = join(dir, 'point.js');
    writeFileSync(file, source);
    const samples = [];
    for (let trial = 0; trial <= 5; trial++) {
      const sites = new Set();
      let resources = 0;
      let attempts = 0;
      const start = performance.now();
      const report = await verify([file], {
        checkedFrames,
        strictStores,
        isolated: true,
        onCheckedFrame: (site) => sites.add(site.line + ':' + site.column),
        onQuery: (q) => {
          resources += q.resources;
          attempts++;
        },
      });
      const elapsed = performance.now() - start;
      assert.equal(sites.size, checkedFrames ? 16 : 0);
      assert.equal(report.verified.length, strictStores ? 0 : 9);
      if (strictStores) assert(report.diagnostics.some((d) => d.message.startsWith('Strict stores:')));
      else assert.deepEqual(report.diagnostics, []);
      if (trial) samples.push({ elapsed, resources, attempts });
    }
    const median = (key) => samples.map((s) => s[key]).toSorted((a, b) => a - b)[2];
    console.log(
      JSON.stringify({
        checkedFrames,
        strictStores,
        medianMs: median('elapsed'),
        resources: median('resources'),
        attempts: median('attempts'),
        peakRSSKiB: process.resourceUsage().maxRSS,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === 'trial') {
  await measure(process.argv[3] === 'true', process.argv[4] === 'true');
} else {
  for (const strict of [false, true]) {
    for (const summaries of [false, true]) {
      execFileSync(process.execPath, [process.argv[1], 'trial', String(summaries), String(strict)], {
        stdio: 'inherit',
      });
    }
  }
}
