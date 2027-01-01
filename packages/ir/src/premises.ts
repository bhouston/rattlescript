import { sampleClock, supportDeadline } from './verified-clock.js';
import { limitSolver, resourceCount, resourceLimits } from './solver-limits.js';
import { resourceDelta } from './verified-resources.js';
import type { Bool } from 'z3-solver';

/** A group of related facts considered together during evidence collection. */
export interface Premise {
  /** Source of these facts in the proof. */
  kind: 'external' | 'field' | 'read' | 'callee' | 'callback';
  /** Identifier of the declaration, field, read or callback supplying the facts. */
  name: string;
}

export interface Assumption {
  assume: Bool;
  /** It says nothing about the state and has no variable of a quantifier around it, so a callback can add it. */
  total?: true;
  source?: Premise;
}

/** A sufficient set of premise groups for one proof obligation, with fixed path conditions. */
export interface Support {
  /** True if removing any remaining group admits a violation. Other sufficient sets may exist. */
  minimal: boolean;
  /** Groups retained after trying to remove each one. A solver limit can leave redundant groups. */
  used: Premise[];
}

// Audit the *same* violation in a separate solver. Group repetitions of
// one declaration so an equivalent second call cannot hide its use. If
// removal makes the violation satisfiable, later removals cannot undo that
// witness. This gives inclusion-minimal support, not minimum cardinality.
export async function support(formula: Bool, assumptions: Assumption[], timeoutMs?: number): Promise<Support> {
  const grouped = new Map<string, { source: Premise; facts: Bool[] }>();
  const fixed: Bool[] = [formula];
  for (const { assume, source } of assumptions) {
    if (!source) {
      fixed.push(assume);
      continue;
    }
    const key = source.kind + ':' + source.name;
    const group = grouped.get(key) ?? { source, facts: [] };
    group.facts.push(assume);
    grouped.set(key, group);
  }
  if (!grouped.size) return { minimal: true, used: [] };
  const solver = new formula.ctx.Solver();
  let minimal = true;
  try {
    solver.add(...fixed);
    const start = resourceCount(solver);
    const deadline = supportDeadline(performance);
    for (const key of grouped.keys()) {
      const left = resourceLimits.support - resourceDelta(start, resourceCount(solver));
      if (left <= 0 || sampleClock(performance) > deadline) {
        minimal = false;
        break;
      }
      limitSolver(solver, Math.min(resourceLimits.premise, left), timeoutMs);
      const remaining = [...grouped].flatMap(([name, group]) => (name === key ? [] : group.facts));
      const result = await solver.check(...remaining);
      if (result === 'unsat') grouped.delete(key);
      if (result === 'unknown') minimal = false;
    }
    return { minimal, used: [...grouped.values()].map((group) => group.source) };
  } finally {
    solver.release();
  }
}
