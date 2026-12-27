import { vi } from 'vitest';
import { contexts, getContext } from '../packages/core/src/engine.js';

/** Let later checks in this file share one context, so that a test can replace the methods of its solvers. */
export function sharedContext() {
  vi.spyOn(contexts, 'create').mockImplementation(getContext);
  return getContext();
}
