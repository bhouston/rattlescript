import { isDeepStrictEqual } from 'node:util';
import type { Fn, ProofDiagnostic } from './ir.js';

/** Functions, each with its form with fewer integers. See `inferNumbers`. */
export type Wider = [Fn, Fn][];

// A reused entry keeps its identity. A new proof gets a new identity even
// if its public contract stayed the same, since callers may inline it.
export interface Proof {
  members: Fn[];
  dependencies: Proof[];
  /** Whether it needs that a string cannot be too long. */
  limited?: boolean;
  /** For each member that was proved with fewer integers, the functions in that form. */
  widened: Map<string, Fn[]>;
}

export class ProofPass {
  readonly next = new Map<string, Proof>();
  reused = 0;
  checked = 0;
  declarations: string[] = [];

  constructor(private previous?: Map<string, Proof>) {}

  async prove(
    members: Fn[],
    dependencies: Proof[],
    check: (widened: Proof['widened']) => Promise<ProofDiagnostic | undefined>,
    /** The functions in that form now. An edit can change it alone, such as one that adds the type `int`. */
    wider: (name: string) => Fn[] | undefined,
  ) {
    const key = JSON.stringify(members.map((fn) => [fn.loc.file, fn.name, ...(fn.linked ? ['linked'] : [])]));
    const old = this.previous?.get(key);
    // A library contract and a body that its callers run are compared like a proof, but have none.
    const count = members.filter((fn) => !fn.trusted && !fn.expanded && !fn.linked).length;
    // Compare the complete lowered input including signed zeros, BigInts,
    // sets and the actual specifications loaded from external declarations.
    if (
      old &&
      old.dependencies.length === dependencies.length &&
      dependencies.every((proof, i) => proof === old.dependencies[i]) &&
      isDeepStrictEqual(members, old.members) &&
      [...old.widened].every(([name, functions]) => isDeepStrictEqual(wider(name), functions))
    ) {
      this.reused += count;
      this.next.set(key, old);
      return { proof: old };
    }

    this.checked += count;
    // The check can change a member.
    const input = members.map((fn) => ({ ...fn }));
    const widened: Proof['widened'] = new Map();
    const diagnostic = await check(widened);
    if (diagnostic !== undefined) return { diagnostic };
    const proof: Proof = { members: input, dependencies, widened };
    this.next.set(key, proof);
    return { proof };
  }
}
