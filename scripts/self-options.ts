import type { Options } from '@verifyscript/core';

const certificatePolicy: Options = { numericMode: 'safe-integer', approvedContracts: [], requireCertificates: true };
export const modules: Record<string, Options> = {
  'ir/src/verified-sampling.js': { numericMode: 'mixed', approvedContracts: ['es'] },
  'cli/src/verified-exploration.js': { numericMode: 'mixed', approvedContracts: ['es'] },
  'ir/src/verified-clock.js': {
    numericMode: 'mixed',
    compilerOptions: { types: ['node'] },
    approvedContracts: ['node', 'es'],
  },
  'core/src/verified-arithmetic.js': certificatePolicy,
  'ir/src/verified-certificates.js': certificatePolicy,
  'ir/src/verified-math.js': { numericMode: 'float64', approvedContracts: ['es'] },
  'core/src/verified-es.js': { numericMode: 'float64', approvedContracts: ['es'] },
  'core/src/verified-runtime.ts': { numericMode: 'mixed', approvedContracts: ['es'] },
  'core/src/verified-rounding.js': { numericMode: 'mixed', approvedContracts: ['es'] },
  'ir/src/verified-resources.js': { numericMode: 'safe-integer', approvedContracts: [] },
  'core/src/verified-ranges.js': certificatePolicy,
};
