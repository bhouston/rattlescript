import type { Fn, Location } from './ir.js';

// Tarjan's algorithm emits callees before their callers. Each component
// becomes a single induction and cache unit, including singleton functions.
export function callGroups(functions: Fn[], calls: Map<Fn, Map<string, Location>>) {
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const index = new Map<Fn, number>();
  const low = new Map<Fn, number>();
  const stack: Fn[] = [];
  const active = new Set<Fn>();
  const groups: Fn[][] = [];
  function visit(fn: Fn) {
    const start = index.size;
    index.set(fn, start);
    low.set(fn, start);
    stack.push(fn);
    active.add(fn);
    for (const name of calls.get(fn)!.keys()) {
      const next = byName.get(name);
      if (!next) continue;
      if (!index.has(next)) {
        visit(next);
        low.set(fn, Math.min(low.get(fn)!, low.get(next)!));
      } else if (active.has(next)) low.set(fn, Math.min(low.get(fn)!, index.get(next)!));
    }
    if (low.get(fn) === start) {
      const group: Fn[] = [];
      while (active.has(fn)) {
        const member = stack.pop()!;
        active.delete(member);
        group.push(member);
      }
      groups.push(group.toReversed());
    }
  }
  for (const fn of functions) if (!index.has(fn)) visit(fn);
  return groups;
}
