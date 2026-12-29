import type { ReplayInput, ReplayRecord, ReplayScalar } from './replay-arrays.js';
import type { ReplayObservation } from './replay.js';

type Items = (ReplayRecord | ReplayScalar)[];

// Every candidate runs in a fresh process. Keep both the number of starts
// and the elapsed time bounded even when no smaller input reproduces.
export function shrinkReplay(inputs: ReplayInput[], observe: (args: ReplayInput[]) => ReplayObservation) {
  const index = inputs.findIndex(Array.isArray);
  if (index < 0) return;
  const items = (args: ReplayInput[]) => args[index] as Items;
  let current = inputs;
  let actual: string | undefined;
  let attempts = 0;
  let timedOut = false;
  const available = () => attempts < 48 && !timedOut;
  function attempt(edit: (array: Items) => void) {
    const candidate = structuredClone(current);
    edit(items(candidate));
    attempts++;
    const result = observe(candidate);
    timedOut = result.status === 'timeout';
    if (result.status !== 'confirmed') return false;
    current = candidate;
    actual = result.actual;
    return true;
  }

  // A successful deletion moves the next chunk to the same offset.
  for (let size = items(current).length; size > 0 && available(); size = Math.floor(size / 2)) {
    let start = 0;
    while (available() && start < items(current).length) {
      if (!attempt((array) => array.splice(start, size))) start += size;
    }
  }

  function simplify(value: ReplayScalar, accept: (candidate: ReplayScalar) => boolean) {
    if (!available()) return;
    if (value === true) accept(false);
    if (typeof value === 'string' && value.length) {
      if (accept('')) return;
      const chars = Array.from(value);
      for (let size = Math.floor(chars.length / 2); size && available(); size = Math.floor(size / 2)) {
        if (!accept(chars.slice(0, size).join(''))) break;
      }
    }
    if (typeof value !== 'number' && typeof value !== 'bigint') return;
    if (value === 0 || value === 0n || accept(typeof value === 'number' ? 0 : 0n)) return;
    if (typeof value === 'number' && !Number.isFinite(value)) return;
    // Probe small integers first, then bisect the last interval. A predicate
    // need not be monotone, so this is a search for a reduction, not a minimum.
    const sign = value < 0 ? -1n : 1n;
    const tryMagnitude = (n: bigint) => accept(typeof value === 'number' ? Number(sign * n) : sign * n);
    let hi = typeof value === 'number' ? BigInt(Math.ceil(Math.abs(value))) : sign * value;
    let lo = 0n;
    for (let n = 1n; n < hi && available(); n *= 2n) {
      if (tryMagnitude(n)) {
        hi = n;
        break;
      }
      lo = n;
    }
    while (hi - lo > 1n && available()) {
      const n = (hi + lo) / 2n;
      if (tryMagnitude(n)) hi = n;
      else lo = n;
    }
  }

  // Iterate the graph after deletion. Cloning the whole tuple and mutating
  // one field in place changes all its aliases, without joining distinct rows.
  const seen = new Set<ReplayRecord>();
  for (const [i, item] of items(current).entries()) {
    if (!available()) break;
    if (typeof item !== 'object' || !item) {
      simplify(item, (value) =>
        attempt((array) => {
          array[i] = value;
        }),
      );
    } else if (!seen.has(item)) {
      seen.add(item);
      for (const [key, field] of Object.entries(item)) {
        simplify(field, (value) =>
          attempt((array) => {
            (array[i] as ReplayRecord)[key] = value;
          }),
        );
      }
    }
  }
  if (actual !== undefined) return { inputs: current, actual, attempts };
}
