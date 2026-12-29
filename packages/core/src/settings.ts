import type { ClauseGoal } from './clause-coverage.js';
import type { Fn } from './ir.js';
import { resourceLimits } from './solver-limits.js';
import type { Options } from './verify.js';

/** What one run of the checker does. {@link checkSettings} derives it from the public options. */
export interface Settings extends Omit<Options, 'isolated' | 'numericMode'> {
  /** Read a projection of each file, which holds only its declarations with contracts, in place of the whole file. */
  projected: boolean;
  /** Keep short structured witnesses for explicit trusted replay only. */
  captureReplay?: boolean;
  /** Latest attempt per function. Never merge goals from retries or discarded inference rounds. */
  clauseGoals?: Map<Fn, ClauseGoal[]>;
  /** Leave top-level functions out of the projection, because the ordinary run checks them. */
  classesOnly: boolean;
  /** Plain `number` is binary64 and not a safe integer. */
  float64: boolean;
  /** Use binary64 with integer indices and lengths in every function, or only in those with an array in their signature. With `results`, a result that is an object with an array counts too. */
  mixed: boolean | 'arrays' | 'results';
  /** A `$` in a function name joins a class and its method. Reports show a dot. */
  methodNames: boolean;
  /** Simplify each goal before the solver reads it. */
  simplifyGoals: boolean;
  queryResourceLimit: number;
}

/** Translate the public options. Set `classesOnly` for the second pass of an ordinary run, which checks its classes. */
export function checkSettings({ isolated, numericMode, ...options }: Options, classesOnly = false): Settings {
  const projected = classesOnly || !!isolated;
  // Classes have no mixed mode.
  const mode = classesOnly && numericMode === 'mixed' ? 'float64' : (numericMode ?? (projected ? 'float64' : 'mixed'));
  return {
    ...options,
    projected,
    classesOnly,
    float64: mode === 'float64',
    mixed: mode === 'mixed' || (projected && mode === 'float64' && (numericMode ? 'arrays' : 'results')),
    methodNames: projected,
    simplifyGoals: projected,
    queryResourceLimit: options.queryResourceLimit ?? resourceLimits[projected ? 'isolated' : 'query'],
  };
}
