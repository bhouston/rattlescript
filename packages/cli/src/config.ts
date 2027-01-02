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

const options = z.strictObject({
  project: z.union([text, z.literal(false)]).optional(),
  files: z.array(text).min(1).optional(),
  export: target.optional(),
  ...shared,
  timeout: z.union([text, z.number().positive()]).optional(),
  isolated: flag,
  batchSize: z.int().positive().optional(),
  batchOrder: z.enum(['path', 'input']).optional(),
  discover: flag,
  coverage: flag,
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
  modular: flag,
  workers: z.int().positive().optional(),
  watch: flag,
  progress: flag,
  reporter: z.enum(['default', 'plain']).optional(),
  format: z.literal('github').optional(),
  checkedExports: flag,
  outDir: text.optional(),
});

// Output and suite policy belong to the invocation. Each project keeps its own proof settings.
const check = options
  .pick({
    project: true,
    files: true,
    lib: true,
    types: true,
    isolated: true,
    batchSize: true,
    batchOrder: true,
    discover: true,
    contractsOnly: true,
    all: true,
    schemaPlugins: true,
    approvedContracts: true,
    float64: true,
    safeInteger: true,
    mixed: true,
    inlineCalls: true,
    requireCertificates: true,
    requirePostconditions: true,
    queryResourceLimit: true,
    queryTimeout: true,
    heapSize: true,
    modular: true,
    workers: true,
    strictStores: true,
    assumeStableGlobals: true,
    assumeNoExternalAliasing: true,
    closedRegexImports: true,
    closedCollectionImports: true,
    closedHelperImports: true,
    inverseTrigImplementation: true,
  })
  .extend({ name: text.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/) })
  .refine((c) => !!c.project !== !!c.files, 'Each check needs either files or project')
  .refine((c) => !c.batchOrder || c.batchSize, 'batchOrder requires batchSize')
  .refine(
    (c) => !c.batchSize || (c.isolated && (c.files ?? c.project)),
    'batchSize requires isolated: true and files or project',
  )
  .refine((c) => c.project !== false || (c.files && c.isolated), 'project: false requires isolated: true and files')
  .refine((c) => [c.float64, c.safeInteger, c.mixed].filter(Boolean).length <= 1, 'Choose one numeric mode');

const suiteOptions = new Set([
  'checks',
  'json',
  'review',
  'reviewChanges',
  'failFast',
  'requireCore',
  'requireStrength',
  'progress',
  'warnNumberTypes',
  'allowWeak',
  'coverage',
]);
export const schema = options
  .extend({ checks: z.array(check).min(1).optional() })
  .refine((c) => !c.batchSize || !c.export, 'batchSize requires a check')
  .refine((c) => !(c.files && c.project), 'Choose either files or project')
  .refine((c) => !c.batchOrder || c.batchSize, 'batchOrder requires batchSize')
  .refine(
    (c) => !c.batchSize || (c.isolated && (c.files ?? c.project)),
    'batchSize requires isolated: true and files or project',
  )
  .refine((c) => c.project !== false || (c.files && c.isolated), 'project: false requires isolated: true and files')
  .refine(
    (c) => !c.checks || new Set(c.checks.map((x) => x.name)).size === c.checks.length,
    'Check names must be unique',
  )
  .superRefine((c, ctx) => {
    if (c.checks)
      for (const key of Object.keys(c))
        if (!suiteOptions.has(key))
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'With checks, specify project options inside each named check',
          });
  });

export type VerifyConfig = z.input<typeof schema>;

/** Give verify.config.ts and verify.config.js completion without changing the supplied defaults. */
export function defineConfig(config: VerifyConfig): VerifyConfig {
  return config;
}
