import type { Options } from './verify.js';

interface Policy {
  // Only settings in the proof key invalidate cached proofs. Run options include callbacks.
  session: 'proof' | 'run' | 'batch';
  // Copy matching flags by name. Other options require conversion or are supplied by the API alone.
  cli: 'shared' | 'check' | 'custom' | false;
  worker: boolean;
  plugin: boolean;
}

const proof = { session: 'proof', cli: 'check', worker: false, plugin: false } as const;
const shared = { ...proof, cli: 'shared', plugin: true } as const;
const custom = { ...proof, cli: 'custom' } as const;
const run = { ...custom, session: 'run' } as const;
const batch = { ...proof, session: 'batch' } as const;

/** Decide where each public option goes before a new setting can reach the verifier. */
const policy = {
  workers: batch,
  modular: batch,
  onModuleBatch: { ...batch, cli: 'custom' },
  proofLevels: run,
  queryResourceLimit: { ...shared, worker: true, plugin: false },
  queryTimeoutMs: { ...custom, worker: true },
  onStudy: run,
  onQuery: run,
  onChecked: run,
  onProgress: run,
  onAttemptProgress: { ...run, cli: false },
  onSummary: run,
  requirePostconditions: shared,
  requireCertificates: { ...shared, worker: true },
  compilerOptions: custom,
  approvedContracts: { ...custom, plugin: true },
  schemaPlugins: { ...custom, plugin: true },
  numericMode: { ...custom, plugin: true },
  smallAngleTrigImplementation: { ...proof, cli: false, worker: true },
  inverseTrigImplementation: { ...proof, worker: true },
  inlineCalls: { ...shared, worker: true },
  assumeStableGlobals: proof,
  assumeNoExternalAliasing: proof,
  closedRegexImports: proof,
  closedCollectionImports: proof,
  closedHelperImports: proof,
  strictStores: proof,
  onCheckedFrame: run,
  onFrameRetry: run,
  isolated: { ...proof, plugin: true },
  contractsOnly: custom,
  otherFiles: run,
  warnNumberTypes: { ...proof, plugin: true },
  failFast: shared,
} as const satisfies Record<keyof Options, Policy>;

type Names<K extends keyof Policy, V> = {
  [P in keyof Options]-?: (typeof policy)[P][K] extends V ? P : never;
}[keyof Options];

function names<K extends keyof Policy, V extends Policy[K]>(key: K, value: V) {
  return (Object.keys(policy) as (keyof Options)[]).filter((name): name is Names<K, V> => policy[name][key] === value);
}

/** Copy only the selected option names, excluding unrelated fields on the input. */
export function selectOptions<K extends keyof Options>(source: Pick<Options, K>, keys: readonly K[]): Pick<Options, K> {
  const result: Options = {};
  for (const key of keys) result[key] = source[key];
  return result;
}

export const proofOptions = names('session', 'proof');
export const runOptions = names('session', 'run');
export const pluginOptions = names('plugin', true);
export const workerOptions = names('worker', true);
export const sharedFlags = names('cli', 'shared');
export const checkFlags = names('cli', 'check');
