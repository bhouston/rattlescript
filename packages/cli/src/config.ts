import { z } from 'zod';

const text = z.string().trim().min(1);
const flag = z.boolean().optional();
const target = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('lean'),
    file: text.optional(),
    package: text.optional(),
    sourcePath: text.optional(),
    patch: text.optional(),
    witness: text.optional(),
  }),
  z.strictObject({
    type: z.literal('tla-ts'),
    file: text.optional(),
    module: text,
    function: text,
    domain: z.record(z.string(), z.array(z.union([z.string(), z.number(), z.boolean()])).min(1)),
  }),
]);

const shared = {
  lib: text.optional(),
  types: text.optional(),
  schemaPlugins: text.optional(),
  approvedContracts: text.optional(),
  float64: flag,
  safeInteger: flag,
  mixed: flag,
  inlineCalls: flag,
  failFast: flag,
  requireCertificates: flag,
  requirePostconditions: flag,
  queryResourceLimit: z.int().positive().optional(),
  queryTimeout: z.union([text, z.number().positive()]).optional(),
};

export const sharedOptions = Object.keys(shared);

export const schema = z
  .strictObject({
    project: text.optional(),
    files: z.array(text).min(1).optional(),
    export: target.optional(),
    ...shared,
    timeout: z.union([text, z.number().positive()]).optional(),
    isolated: flag,
    json: flag,
    all: flag,
    contractsOnly: flag,
    assumeStableGlobals: flag,
    assumeNoExternalAliasing: flag,
    strictStores: flag,
    closedRegexImports: flag,
    closedCollectionImports: flag,
    closedHelperImports: flag,
    inverseTrigImplementation: text.optional(),
    warnNumberTypes: flag,
    traceSolver: flag,
    evidence: flag,
    assumptions: flag,
    requireCore: flag,
    review: flag,
    reviewChanges: flag,
    requireStrength: flag,
    allowWeak: z.array(text).optional(),
    clauseCoverage: flag,
    requireClauseCoverage: flag,
    heapSize: z.union([text, z.number().positive()]).optional(),
    discover: flag,
    coverage: flag,
    modular: flag,
    workers: z.int().positive().optional(),
    watch: flag,
    progress: flag,
    reporter: z.enum(['default', 'plain']).optional(),
    format: z.literal('github').optional(),
    checkedExports: flag,
    outDir: text.optional(),
  })
  .refine((c) => !(c.files && c.project), 'Choose either files or project');

export type VerifyConfig = z.input<typeof schema>;

/** Give verify.config.ts and verify.config.js completion without changing the supplied defaults. */
export function defineConfig(config: VerifyConfig): VerifyConfig {
  return config;
}
