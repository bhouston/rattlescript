// Run from the checkout root after pnpm build. No overlapping checks.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { cpus, release, tmpdir, totalmem, loadavg } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const trials = Number(process.env.TRIALS ?? 7);
assert(Number.isSafeInteger(trials) && trials > 0);
const here = fileURLToPath(import.meta.url);
const peak = fileURLToPath(new URL('peak.mjs', import.meta.url));
const baseline = readFileSync('examples/discount.js', 'utf8');
const edits = {
  unchanged: baseline,
  body: baseline.replace('return coupon >=', 'return coupon >'),
  contract: baseline.replace('result <= price', 'price >= result'),
  failure: baseline.replace('? 0n', '? price'),
};
assert.equal(new Set(Object.values(edits)).size, 4);
const helpers = ['arithmetic', 'ranges', 'certificates'].map((name) => 'verified-' + name + '.js');

function run(args, cli = false) {
  const start = performance.now();
  const child = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const ms = performance.now() - start;
  if (child.error) throw child.error;
  assert(child.status === 0 || (cli && child.status === 1), child.stderr + child.stdout);
  const result = JSON.parse(child.stdout);
  if (cli) assert.equal(child.status, Number(result.diagnostics.length > 0));
  return { ms, result, stderr: child.stderr };
}

function sample(report, edit, expected, ms, peakKiB) {
  const { verified, diagnostics, checked, reused } = report;
  const inconclusive = diagnostics.some((d) => /inconclusive/i.test(d.message));
  if (!inconclusive) {
    if (edit === 'failure') {
      const d = diagnostics.find((issue) => issue.message === 'Postcondition failed');
      assert(d?.counterexample, JSON.stringify(diagnostics));
      const { price, coupon, $result } = d.counterexample;
      assert(BigInt(coupon) >= BigInt(price) && BigInt(price) > 0n && $result === price);
      assert(diagnostics.every((x) => x === d || x.message === 'Unverified callee discount'));
    } else {
      assert.deepEqual(diagnostics, []);
      assert.equal(verified.length, expected);
    }
  }
  return { ms: Number(ms.toFixed(2)), peakKiB, checked, reused, inconclusive };
}

async function measure(warm, roots, file, expected, external) {
  const session = warm && (await import('@rattlescript/core')).createVerificationSession();
  const options = { numericMode: external ? 'float64' : 'safe-integer' };
  const rows = {};
  const variants = external ? { unchanged: null } : edits;
  for (let trial = 0; trial < trials; trial++) {
    for (const [edit, source] of Object.entries(variants)) {
      if (warm) {
        if (!external) writeFileSync(file, baseline);
        const prime = await session.verify(roots, options);
        assert.deepEqual(prime.diagnostics, []);
        assert.equal(prime.verified.length, expected);
      }
      if (!external) writeFileSync(file, source);
      const row = (rows[edit] ??= []);
      if (warm) {
        const start = performance.now();
        const report = await session.verify(roots, options);
        row.push(sample(report, edit, expected, performance.now() - start, process.resourceUsage().maxRSS));
      } else {
        const { ms, result, stderr } = run(
          [
            '--import',
            peak,
            'packages/cli/dist/cli.js',
            'check',
            '--json',
            external ? '--float64' : '--safe-integer',
            ...roots,
          ],
          true,
        );
        const rss = Number(/peakKiB=(\d+)/.exec(stderr)?.[1]);
        assert(rss > 0, stderr);
        row.push(sample(result, edit, expected, ms, rss));
      }
    }
  }
  return rows;
}

if (process.argv[2] === '--worker') {
  const { roots, file, expected, external } = JSON.parse(process.argv[3]);
  console.log(JSON.stringify(await measure(true, roots, file, expected, external)));
} else {
  const dir = mkdtempSync(join(tmpdir(), 'verification-latency-'));
  try {
    const file = join(dir, 'discount.js');
    const invoice = join(dir, 'invoice.js');
    copyFileSync(new URL('invoice.js.txt', import.meta.url), invoice);
    // One check covers one project, so the helpers must sit beside the invoice.
    for (const name of helpers) copyFileSync('packages/core/src/' + name, join(dir, name));
    const extra = process.argv[2];
    const cases = {
      standalone: { roots: [file], expected: 1 },
      connected: { roots: [invoice], expected: 3 },
      project: { roots: [invoice, ...helpers.map((name) => join(dir, name))], expected: 17 },
      ...(extra && { external: { roots: [extra], expected: 1, external: true } }),
    };
    const results = {
      revision:
        process.env.VERIFIER_REVISION ?? execFileSync('git-dedup', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      node: process.version,
      system: [process.platform, release(), process.arch],
      cpu: cpus()[0].model,
      logicalCPUs: cpus().length,
      ramBytes: totalmem(),
      trials,
      concurrency: 1,
      mainQueryBudgetMs: 3000,
      loadBefore: loadavg(),
      workloads: {},
    };
    for (const [name, params] of Object.entries(cases)) {
      writeFileSync(file, baseline);
      const inputs = [...params.roots, ...(params.roots.includes(invoice) ? [file] : [])].map((path) =>
        readFileSync(path, 'utf8'),
      );
      const summary = {
        numericMode: params.external ? 'float64' : 'safe-integer',
        declarations: params.expected,
        digest: createHash('sha256').update(JSON.stringify(inputs)).digest('hex'),
        tags: inputs.join('\n').match(/@(requires|ensures)\b/g)?.length ?? 0,
      };
      const cold = await measure(false, params.roots, file, params.expected, params.external);
      const warm = run([here, '--worker', JSON.stringify({ ...params, file })]).result;
      results.workloads[name] = { ...summary, cold, warm };
      for (const [mode, rows] of Object.entries({ cold, warm })) {
        for (const [edit, samples] of Object.entries(rows)) {
          const sorted = samples.map((s) => s.ms).toSorted((a, b) => a - b);
          const mid = sorted[Math.ceil(sorted.length / 2) - 1];
          const rss = Math.max(...samples.map((s) => s.peakKiB)) / 1024;
          const counts = new Set(samples.map((s) => (mode === 'cold' ? '—' : s.checked + '/' + s.reused)));
          console.error(
            '|',
            name,
            '|',
            mode,
            '|',
            edit,
            '|',
            [sorted[0], mid, sorted.at(-1)].map((x) => x.toFixed(1)).join(' / '),
            '|',
            rss.toFixed(1),
            '|',
            [...counts].join(', '),
            '|',
            samples.filter((s) => s.inconclusive).length,
            '|',
          );
        }
      }
    }
    console.log(JSON.stringify({ ...results, loadAfter: loadavg() }, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
