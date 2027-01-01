import { resourceLimits, type EngineSettings, type Fn } from '@verifyscript/ir';
import type { Options } from './verify.js';

/** What one run of the checker does. {@link checkSettings} derives it from the public options. */
export interface Settings extends Omit<Options, 'isolated' | 'numericMode'>, EngineSettings {
  /** Read a projection of each file, which holds only its declarations with contracts, in place of the whole file. */
  projected: boolean;
  /** Only ordinary checks can retry with expansion. */
  useFrames?: boolean;
  /** The same audit of the original program applies to generated methods. */
  storePolicy?: (fn: Fn, reasons?: Set<string>) => string | undefined;
  /** Leave top-level functions out of the projection, because the ordinary run checks them. */
  classesOnly: boolean;
  /** Plain `number` is binary64 and not a safe integer. */
  float64: boolean;
  /** Use binary64 with integer indices and lengths in every function, or only in those with an array or a library object in their signature. With `results`, a result that is an object with an array counts too. */
  mixed: boolean | 'arrays' | 'results';
  queryResourceLimit: number;
}

/** Translate the public options. Set `classesOnly` for the second pass of an ordinary run, which checks its classes. */
export function checkSettings({ isolated, numericMode, ...options }: Options, classesOnly = false): Settings {
  const projected = classesOnly || !!isolated;
  // Classes have no mixed mode.
  const mode = classesOnly && numericMode === 'mixed' ? 'float64' : (numericMode ?? (projected ? 'float64' : 'mixed'));
  const { onProgress, onAttemptProgress } = options;
  return {
    ...options,
    onProgress: onAttemptProgress
      ? (event) => {
          onAttemptProgress(event);
          onProgress?.(event);
        }
      : onProgress,
    projected,
    classesOnly,
    float64: mode === 'float64',
    mixed: mode === 'mixed' || (projected && mode === 'float64' && (numericMode ? 'arrays' : 'results')),
    methodNames: projected,
    simplifyGoals: projected,
    queryResourceLimit: options.queryResourceLimit ?? resourceLimits[projected ? 'isolated' : 'query'],
  };
}
