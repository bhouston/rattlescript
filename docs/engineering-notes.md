# Engineering notes

Notes for people who work on RattleScript itself. The [documentation site](https://bhouston.github.io/rattlescript/docs/verification) explains what a passing check means for a user.

## The pipeline

The [parser](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/syntax.ts) lowers native clauses to typed annotations. The [frontend](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/frontend.ts) uses the TypeScript compiler API in strict mode and lowers supported code to a small [intermediate representation](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/ir.ts). The [engine](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/engine.ts) follows branches symbolically and asks Z3, running in WebAssembly, whether any permitted input violates a proof obligation.

## How RattleScript checks its own arithmetic

Run `pnpm check:core` to verify production helpers in `verified-*.js`. Arithmetic, typed window bounds, contract range checks and linear certificate helpers require checked linear certificates and use no trusted packs. The [report](https://github.com/bhouston/rattlescript/blob/main/scripts/check-core.ts) writes JSON and Markdown to `coverage/self/`. It counts top-level named functions with bodies, class methods and accessors in core and CLI. It excludes nested functions, arrow functions, constructors and declaration files. Proofs cover helper bodies under their input contracts. Callers remain outside those proofs.

The certificate checker participates in checking its own arithmetic. These proofs cover witness terms, coefficient limits, strict inequalities, conjunction sizes and pivot multipliers. Independent runtime and mutation tests exercise the checker separately. This leaves translation and the overall checker in the trusted base.

Binary64 budgets, hazard checks, array limits and float32 store rounding use the ES pack. The report lists the declarations referenced by each proof, including intrinsics such as `Math.fround` whose semantics are implemented by the verifier. These floating-point checks rely on the solver. Tests also compare stored values with a real `Float32Array`.

The Node pack models [performance.now()](https://nodejs.org/api/perf_hooks.html#performancenow) as a fresh, finite, nonnegative sample in milliseconds. Core passes the actual clock to the deadline and query helpers. The verifier assumes no ordering between reads, so the duration proof guarantees finiteness but allows negative differences. Filesystem operations, paths and process effects remain outside the model.

CLI exploration uses the ES pack to check budgets, seed validation, the unsigned generator step and shrinking decisions. Tests compare seeded sequences with the previous bitwise implementation. Neither the random distribution nor the behavior of user-provided fixtures is verified.

### Reading the self-check evidence

In `coverage/self/report.json`, each function lists its goals, locations, solver results and checks. The three counts in `checks` partition the goals. A goal can also depend on external assumptions.

- **Linear.** The engine generates a violation formula. The certificate code translates it to integer inequalities, finds nonnegative weights or a derivation and checks that the result is a contradiction. [Proof replay](../packages/docs/docs/api.md#save-and-replay-a-linear-proof) reuses the translation and row checker, so a shared translation error can survive both checks.
- **Replayed SAT.** A satisfiable precondition needs only one valid input. For the integer helpers under the certificate policy, [the feasibility checker](https://github.com/bhouston/rattlescript/blob/main/scripts/replay-feasibility.ts) checks a hand-written assignment directly against every source `@requires` tag. It binds each declared parameter, checks its safe-integer or bigint type, then evaluates comparisons joined by `&&` and `||`. Unsupported expressions fail the self-check. The goal retains the solver's `method` and adds the separately validated `witness`. The checker shares TypeScript's JSDoc parsing and trusts Node arithmetic. It bypasses IR lowering, Z3 and certificate code. A witness establishes source feasibility only. It cannot establish that the solver received equivalent constraints or that the implementation meets its guarantees.
- **Solver only.** Remaining answers include floating-point obligations and feasibility goals outside the integer policy. For unsatisfiable goals, `support.used` lists sufficient premise groups from a separate solver audit. The external count includes goals with an external premise in that set, which can be conservative when `minimal` is false. The function's `trusted` list includes every referenced pack declaration, including intrinsics.

CI checks the per-function method counts and the names of verified functions, guarantees, explicit preconditions, numeric mode, certificate policy and trusted dependencies against `scripts/self-coverage.json`. After reviewing a deliberate change, run `pnpm exec tsx scripts/check-core.ts --update` and format the updated snapshot with `pnpm exec oxfmt scripts/self-coverage.json`.

For example, when multiplying two intervals, the analyzer computes four endpoint products. The lower bound must be at most each product and equal to one of them. The second condition rules out an implementation that always returns a smaller value. The upper bound has the corresponding maximum guarantee.

The check also covers safe integer limits, the lower bound used for signed remainders and the accepted ranges for encoded byte reads. It assumes callers meet each helper’s preconditions. The parser, solver integration, overall certificate checker and compiler remain outside these proofs.
