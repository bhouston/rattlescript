import { isDeepStrictEqual } from 'node:util';
import type { Fn, ProofDiagnostic } from './ir.js';

// A reused entry keeps its identity. A new proof gets a new identity even
// if its public contract stayed the same, since callers may inline it.
export interface Proof {
  members: Fn[];
  dependencies: Proof[];
  /** Whether it needs that a string cannot be too long. */
  limited?: boolean;
}

export class ProofPass {
  readonly next = new Map<string, Proof>();
  reused = 0;
  checked = 0;
  declarations: string[] = [];

  constructor(private previous?: Map<string, Proof>) {}

  async prove(members: Fn[], dependencies: Proof[], check: () => Promise<ProofDiagnostic | undefined>) {
    const key = JSON.stringify(members.map((fn) => [fn.loc.file, fn.name]));
    const old = this.previous?.get(key);
    // A library contract and a body that its callers run are compared like a proof, but have none.
    const count = members.filter((fn) => !fn.trusted && !fn.expanded).length;
    // Compare the complete lowered input including signed zeros, BigInts,
    // sets and the actual specifications loaded from external declarations.
    if (
      old &&
      old.dependencies.length === dependencies.length &&
      dependencies.every((proof, i) => proof === old.dependencies[i]) &&
      isDeepStrictEqual(members, old.members)
    ) {
      this.reused += count;
      this.next.set(key, old);
      return { proof: old };
    }

    this.checked += count;
    const diagnostic = await check();
    if (diagnostic !== undefined) return { diagnostic };
    const proof: Proof = { members, dependencies };
    this.next.set(key, proof);
    return { proof };
  }
}
