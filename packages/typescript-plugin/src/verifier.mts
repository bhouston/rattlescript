// The process that checks files for the plugin. It answers one request at a time.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type ts from 'typescript';
import { createVerificationSession, hasContract, loadProject, type Diagnostic, type Options } from '@verifyscript/core';

/** Ask for one file, or cancel the file that is being checked. */
export type Request =
  | 'cancel'
  | {
      file: string;
      /** The plugin entry in tsconfig.json. */
      config: Record<string, unknown>;
      /** Text of the files that are open in the editor, by path. */
      open: Record<string, string>;
    };

export interface Finding {
  line: number;
  column: number;
  message: string;
  /** Whether the solver found values that break the code. */
  model: boolean;
  /** Whether it is only advice, which `warnNumberTypes` asks for. */
  warning?: boolean;
}

/** The answer to a request. A cancelled request has neither findings nor an error. */
export interface Answer {
  findings?: Finding[];
  /** Problems in other files, such as imports, which can keep the file from being checked. */
  elsewhere?: string[];
  /** Why nothing could be checked. */
  error?: string;
}

// Every read in core goes through `sys` of its own copy of TypeScript. This process runs nothing
// else, so replacing two methods there is enough to check text that is not saved.
const { sys } = createRequire(import.meta.resolve('@verifyscript/core'))('typescript') as typeof ts;
let open = new Map<string, string>();
const readFile = sys.readFile.bind(sys);
const fileExists = sys.fileExists.bind(sys);
sys.readFile = (path, encoding) => open.get(resolve(path)) ?? readFile(path, encoding);
sys.fileExists = (path) => open.has(resolve(path)) || fileExists(path);

// The options of `verifyscript check` that change its result.
const settings = new Set([
  'numericMode',
  'isolated',
  'approvedContracts',
  'schemaPlugins',
  'requirePostconditions',
  'requireCertificates',
  'inlineCalls',
  'failFast',
  'warnNumberTypes',
]);

function optionsOf(config: Record<string, unknown>): Options {
  const { name: _, global: __, ...options } = config;
  const unknown = Object.keys(options).find((key) => !settings.has(key));
  if (unknown) throw new Error(`Unknown plugin option '${unknown}'. Expected ${[...settings].join(', ')}`);
  return options;
}

// The wording of `verifyscript check`.
function describe({ message, clause, counterexample, abstract, irrelevant, hint }: Diagnostic) {
  const lines = [message + (clause ? ` [${clause}]` : '')];
  if (counterexample) {
    const values = Object.entries(counterexample).filter(([key]) => !irrelevant?.includes(key));
    lines.push(
      (abstract ? 'Solver model (may be abstract): ' : 'Counterexample: ') +
        (values.map(([key, value]) => `${key} = ${value}`).join(', ') || 'any input'),
    );
  }
  if (hint) lines.push(hint);
  return lines.join('\n');
}

let cancelled = false;
// A session keeps the proofs of its last call only, so each file has its own.
const sessions = new Map<string, ReturnType<typeof createVerificationSession>>();

async function check({ file, config, open: texts }: Exclude<Request, 'cancel'>): Promise<Answer> {
  open = new Map(Object.entries(texts).map(([path, text]) => [resolve(path), text]));
  const options = optionsOf(config);
  // `verifyscript check --isolated` takes only the JavaScript files of a project.
  if (!hasContract(file) || (options.isolated && !/\.[cm]?jsx?$/.test(file))) return { findings: [] };
  const { files, compilerOptions } = loadProject([file]);
  let session = sessions.get(file);
  if (!session) sessions.set(file, (session = createVerificationSession()));
  const { diagnostics, warnings = [] } = await session.verify(files, {
    ...options,
    compilerOptions,
    onQuery: () => {
      // The session keeps the proofs of the call before this one.
      if (cancelled) throw new Error('Cancelled');
    },
  });
  const own = (d: Diagnostic) => resolve(d.file) === resolve(file);
  return {
    findings: [...diagnostics, ...warnings].filter(own).map((d) => ({
      line: d.line,
      column: d.column,
      message: describe(d),
      model: !!d.counterexample,
      warning: warnings.includes(d),
    })),
    elsewhere: diagnostics.filter((d) => !own(d)).map((d) => `${d.file}:${d.line}:${d.column}  ${describe(d)}`),
  };
}

process.on('disconnect', () => process.exit());
process.on('message', (request: Request) => {
  cancelled = request === 'cancel';
  if (request === 'cancel') return;
  void check(request)
    .catch((e: unknown): Answer => (cancelled ? {} : { error: e instanceof Error ? e.message : String(e) }))
    .then((answer) => process.send!(answer));
});
