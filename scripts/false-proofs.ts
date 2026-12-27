// Looks for false contracts that the checker accepts.
//
//   pnpm check:sound                          the deterministic run used by CI
//   pnpm check:sound --seed 5000 --count 2000 a longer run over other seeds
//   pnpm check:sound --seed 42 --count 1      one program again
//   pnpm check:sound --corpus build/corpus    also run the code that tests verified,
//                                             recorded by soundness/harvest.setup.ts
//
// It exits with 1 when a false contract verifies, and writes a small repro for
// each one to build/false-proofs/.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { verify, type Options } from '../packages/core/src/verify.js';
import { empty, run } from './soundness/check.js';
import { generate } from './soundness/generate.js';
import { replay, type Checked, type Replay } from './soundness/replay.js';

const { values } = parseArgs({
  options: {
    seed: { type: 'string' },
    count: { type: 'string' },
    corpus: { type: 'string' },
  },
});
const first = Number(values.seed ?? 1);
const count = Number(values.count ?? 250);
if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 || count < 0)
  throw Error('Expected a nonnegative integer seed and count');

const output = resolve('build/false-proofs');
let failed = 0;
function save(name: string, text: string) {
  failed++;
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, name), text);
  console.error(`\n--- ${join(output, name)}\n${text}`);
}
const top = (reasons: Map<string, number>, n: number) =>
  [...reasons]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([reason, k]) => `  ${k}  ${reason}`)
    .join('\n');

/** Runs the verified code of finished checks and prints how much of it ran. */
async function execute(title: string, checks: AsyncIterable<Checked> | Iterable<Checked>) {
  const total: Replay = { replayed: [], skipped: [], failures: [] };
  let trusted = 0;
  for await (const checked of checks) {
    const { replayed, skipped, failures } = await replay(checked, first);
    total.replayed.push(...replayed);
    total.skipped.push(...skipped);
    for (const f of failures) {
      // A wrong pack declaration is not a false proof by the checker.
      if (f.packs) trusted++;
      const source = checked.files[f.file] ?? '';
      const note = `// ${f.packs ? 'Possible contract pack mismatch' : 'False proof'} of ${f.name}, from ${checked.origin}\n// ${f.problem}\n// ${f.call}\n`;
      if (f.packs) console.error(note);
      else save(`${f.name}-${basename(f.file)}`, note + source);
    }
  }
  const reasons = new Map<string, number>();
  for (const { reason } of total.skipped) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const calls = total.replayed.reduce((sum, r) => sum + r.inputs, 0);
  console.log(
    `${title}: ran ${total.replayed.length} verified functions on ${calls} inputs, ${total.skipped.length} could not run`,
  );
  if (trusted) console.log(`  ${trusted} mismatches with contract packs loaded, listed separately`);
  if (reasons.size) console.log(top(reasons, 8));
}

async function* examples(): AsyncGenerator<Checked> {
  const suites: [string, RegExp, Options][] = [
    ['examples', /\.[jt]s$/, {}],
    ['examples/classes', /\.[jt]s$/, {}],
    ['examples/checkout', /\.[jt]s$/, {}],
    ['examples/isolated', /\.js$/, { isolated: true }],
    ['examples/native', /\.rts$/, {}],
    ['examples/float64', /\.(?:rts|js)$/, { numericMode: 'float64' }],
    ['examples/platform', /\.rts$/, { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: ['node'] } }],
  ];
  for (const [folder, pattern, options] of suites)
    for (const name of readdirSync(folder).filter((n) => pattern.test(n))) {
      const path = resolve(folder, name);
      const { verified, mayThrow } = await verify([path], options);
      yield { files: { [path]: readFileSync(path, 'utf8') }, options, verified, mayThrow, origin: join(folder, name) };
    }
}
function* recorded(folder: string): Generator<Checked> {
  for (const name of readdirSync(folder)) {
    const checked = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Checked;
    if (checked.verified.length) yield checked;
  }
}

await execute('Examples', examples());
if (values.corpus) await execute('Test fixtures', recorded(values.corpus));

const seeds = Array.from({ length: count }, (_, k) => first + k);
// Each of these programs caught a removed check that no program above caught.
// Choose them again after a change to the generator.
if (values.seed === undefined && values.count === undefined) seeds.push(256, 895);
const tally = empty();
for (let i = 0; i < seeds.length; i += 40) await run(seeds.slice(i, i + 40).map(generate), tally);
for (const { seed, extension, options, detail, source } of tally.findings)
  save(
    `seed-${seed}.${extension}`,
    `// Seed ${seed}, options ${JSON.stringify(options)}\n// ${detail.replaceAll('\n', ' ')}\n${source}`,
  );
const tested = tally.programs - tally.undecided - tally.unprovable;
console.log(
  `Generated: ${tally.programs} programs from seed ${first}, ${tested} with an answer in Node, ` +
    `${tally.unprovable} that break a promise, ` +
    `${tally.verified} true contracts verified, ${tally.findings.length} false contracts verified`,
);
if (tally.reasons.size) console.log(top(tally.reasons, 8));
// Rejecting everything would also find nothing.
if (tested >= 100 && tally.verified < tested * 0.3) {
  console.error(`Expected at least 30% of the true contracts to verify`);
  failed++;
}
if (failed) process.exitCode = 1;
