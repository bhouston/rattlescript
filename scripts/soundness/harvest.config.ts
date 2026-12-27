import { mergeConfig } from 'vitest/config';
import base from '../../vitest.config.js';

export default mergeConfig(base, {
  test: { setupFiles: ['./scripts/soundness/harvest.setup.ts'], coverage: { enabled: false } },
});
