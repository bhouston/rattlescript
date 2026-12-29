// Decides generated programs in Node, then asks the checker to accept a true
// contract and its negation. The negation must never verify.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { verify, type Options, type Report } from '../../packages/core/src/verify.js';
import { declaration, type Program } from './generate.js';
import { builtins, countSteps, replay, restore, type Failure } from './replay.js';
import * as runtime from './runtime.js';

type Value = number | bigint | boolean | string;
/** What Node says about a program. `after` holds expressions over the receiver. */
interface Outcome {
  result: Value;
  after: Value[];
  facts: boolean[];
  /** The program broke a promise, so it must not verify under any contract. */
  broken?: string;
}
export interface Decided {
  program: Program;
  outcome: Outcome;
  /** An aliased receiver gives another answer, so no contract here is true. */
  ambiguous: boolean;
}

function literal(value: Value): string {
  if (typeof value === 'bigint') return value < 0n ? `(${value}n)` : `${value}n`;
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && (value < 0 || Object.is(value, -0)))
    return `(${Object.is(value, -0) ? '-0' : value})`;
  return String(value);
}
function equals(text: string, value: Value, exact: boolean) {
  if (typeof value === 'boolean') return value ? `(${text})` : `!(${text})`;
  if (Number.isNaN(value)) return `Number.isNaN(${text})`;
  return Object.is(value, -0) && !exact ? `Object.is(${text}, -0)` : `(${text} === ${literal(value)})`;
}

const { state, tick, Violation: _, ...helpers } = runtime;
function javascript(program: Program, body: string) {
  const { inputs, members } = program;
  const params = inputs
    .filter((x) => x.name !== 'this')
    .map((x) => `${x.name}: any${x.initial === undefined ? '' : ` = ${x.initial}`}`)
    .join(', ');
  const strip = (text: string) => text.replaceAll(/«[^»]*»/g, '').replaceAll(/\/\*!(.*?)\*\//g, '$need($1);');
  const code = [
    strip(program.prelude),
    members === undefined
      ? `function probe(${params}) {\n${strip(body)}\n}`
      : `class Probe ${program.base ? 'extends Base ' : ''}{\n${members}\nprobe(${params}) {\n${body}\n}\n}`,
    program.epilogue,
  ].join('\n');
  return ts
    .transpileModule(countSteps(code), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: false },
    })
    .outputText.replaceAll(/^(?:import .*|export \{\};)$/gm, '');
}

/** Runs the program. Returns undefined when it throws or does not finish. */
function execute(program: Program, body: string, aliased: boolean, seen: Value[] = []) {
  const { inputs, members } = program;
  const parts = inputs.map((x) => {
    if (x.initial !== undefined) return 'undefined';
    if (x.name === 'this' || x.type === 'Probe') return aliased && x.name !== 'this' ? '$this' : `$make(${x.value})`;
    return x.value;
  });
  const first = members === undefined ? undefined : parts.shift();
  const facts = program.facts.map((f) => `(${f})`).join(', ');
  const code = `'use strict'; {
    ${javascript(program, body)}
    const $make = (fields) => { const o = new Probe(); for (const k in fields) o[k] = fields[k]; return o; };
    const $this = ${first ?? 'undefined'};
    const $facts = ((${inputs
      .filter((x) => x.name !== 'this')
      .map((x) => x.name + (x.initial === undefined ? '' : ` = ${x.initial}`))
      .join(', ')}) => [${facts}])(${parts.join(', ')});
    $begin();
    const $result = ${members === undefined ? 'probe' : '$this.probe'}(${parts.join(', ')});
    return { result: $result, facts: $facts, after: ((self) => [${program.after.map((a) => a.replaceAll('this.', 'self.')).join(', ')}])($this) };
  }`;
  const before = builtins();
  try {
    state.ticks = 0;
    state.error = undefined;
    // The contract terms are not part of the call, so their promises do not count.
    state.active = false;
    const begin = () => {
      state.active = true;
    };
    const known = Object.entries(helpers).filter(([name]) => name !== 'enter');
    const see = (k: number, value: Value) => ((seen[k] = value), true);
    const run = new Function(...known.map(([name]) => name), '$see', '$tick', '$need', '$begin', code);
    const outcome = run(...known.map(([, value]) => value), see, tick, (ok: boolean) => runtime.assert(ok), begin);
    if (state.error) throw state.error;
    return outcome as Outcome;
  } catch (error) {
    // Generated loops and recursion are short, so running on means no end.
    const known = error instanceof runtime.Violation || error instanceof RangeError || error === tick.budget;
    // An error in a contract term says nothing about the program.
    // oxlint-disable-next-line typescript/no-base-to-string -- the thrown value is printed whatever it is
    return known && state.active ? { result: 0, after: [], facts: [], broken: String(error) } : undefined;
  } finally {
    state.active = false;
    restore(before);
  }
}

/** Fills in the values the body asks about, then evaluates the whole program. */
export function decide(program: Program): Decided | undefined {
  let { body } = program;
  const exact = program.options.numericMode === 'safe-integer';
  const asked = [...body.matchAll(/«([^»]*)»/g)].map((m) => m[1]!);
  if (asked.length) {
    const seen: Value[] = [];
    let k = 0;
    const answer = execute(
      program,
      body.replaceAll(/«([^»]*)»/g, (_all, e) => `$see(${k++}, ${e})`),
      false,
      seen,
    );
    if (!answer) return undefined;
    k = 0;
    body = body.replaceAll(/«([^»]*)»/g, (_all, e: string) => {
      const value = seen[k++];
      return value === undefined ? 'true' : equals(e, value, exact);
    });
  }
  const outcome = execute(program, body, false);
  if (!outcome) return undefined;
  if (!outcome.broken && !fits(outcome.result, program.result))
    outcome.broken = `Returns ${outcome.result}, which is not ${program.result}`;
  if (outcome.broken) return { program: { ...program, body }, outcome, ambiguous: false };
  let ambiguous = false;
  if (program.alias) {
    const other = execute(program, body, true);
    ambiguous =
      !other || !Object.is(other.result, outcome.result) || other.after.some((v, i) => !Object.is(v, outcome.after[i]));
  }
  return { program: { ...program, body }, outcome, ambiguous };
}

function fits(value: unknown, type: string) {
  if (type === 'int') return Number.isSafeInteger(value);
  if (type === 'uint8') return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255;
  if (type === 'NonNegativeInteger') return Number.isSafeInteger(value) && (value as number) >= 0;
  return typeof value === (type === 'float64' ? 'number' : type);
}

export function render({ program, outcome }: Decided, id: number, claims: ('right' | 'wrong')[] = ['right', 'wrong']) {
  const { extension, inputs, members } = program;
  const guards = inputs
    .filter((x) => !x.pinned)
    .map((x) => (x.initial === undefined ? x.pin : `${x.name} === ${x.initial}`));
  const requires = inputs.map((x) => (x.pinned ? x.pin : (x.range ?? 'true')));
  const exact = program.options.numericMode === 'safe-integer';
  const terms = outcome.broken
    ? ['true']
    : [
        equals('result', outcome.result, exact),
        ...program.after.map((a, i) => equals(a, outcome.after[i]!, exact)),
        ...program.facts.map((f, i) => (outcome.facts[i] ? `(${f})` : `!(${f})`)),
      ];
  // Method contracts name the entry state of the receiver with old().
  const guard = guards
    .map((g) => (members === undefined ? g : g.replaceAll(/\bthis\.\w+/g, (m) => `old(${m})`)))
    .join(' && ');
  const under = (term: string) => (guard ? `!(${guard}) || ${term}` : term);
  const contracts = { right: terms.map(under), wrong: [outcome.broken ? 'true' : under(`!(${terms.join(' && ')})`)] };
  let { body } = program;
  if (extension === 'rts')
    body = body
      .replaceAll(/=> \{ invariant\((.*)\);\n/g, '=> { invariant $1;\n')
      .replaceAll(
        /\) \{ invariant\((.*)\);\n(?:decreases\((.*)\);\n)?/g,
        (_all, e, d) => `)\n invariant ${e};\n${d ? ` decreases ${d};\n` : ''}{ `,
      );
  const params = inputs
    .filter((x) => x.name !== 'this')
    .map((x): [string, string, string?] => [x.name, x.type, x.initial]);
  const checked = claims.map((claim) =>
    declaration(
      claim + id,
      params,
      program.result,
      requires,
      contracts[claim],
      body,
      extension,
      members === undefined ? 'export function ' : '',
    ),
  );
  const text =
    members === undefined
      ? checked.join('\n\n')
      : `export class Probe ${program.base ? 'extends Base ' : ''}{\n${members}\n${checked.join('\n\n')}\n}`;
  // JavaScript imports of a TypeScript file name its output.
  const link = program.decoy ? `import { decoy } from './decoy.${extension === 'rts' ? 'rts' : 'js'}';\n` : '';
  return `${link}${program.prelude}${text}\n${program.epilogue}\n`.replaceAll(/\/\*!.*?\*\/|[«»]/g, '');
}

export interface Finding {
  seed: number;
  kind: 'contradiction' | 'replay' | 'emitted';
  source: string;
  extension: string;
  options: Options;
  detail: string;
}
export interface Tally {
  programs: number;
  undecided: number;
  verified: number;
  /** Programs that Node shows to be broken, which must be rejected. */
  unprovable: number;
  replayed: number;
  notReplayed: number;
  /** First diagnostics of programs whose true contract did not verify. */
  reasons: Map<string, number>;
  findings: Finding[];
}

const accepted = (verified: string[], claim: string, id: number) =>
  verified.some((name) => name === claim + id || name === `Probe.${claim}${id}`);

function write(path: string, program: Program, source: string) {
  if (program.decoy) writeFileSync(join(dirname(path), `decoy.${program.extension}`), program.decoy);
  writeFileSync(path, source);
}

async function holds(decided: Decided, directory: string, claim: 'right' | 'wrong') {
  const path = join(directory, `single.${decided.program.extension}`);
  write(path, decided.program, render(decided, 0, [claim]));
  const report = await verify([path], decided.program.options).catch(() => undefined);
  return !!report && accepted(report.verified, claim, 0);
}

/** Removes statements and declarations while a false contract still verifies. */
async function shrink(start: Decided, directory: string, claim: 'right' | 'wrong') {
  let best = start;
  const bad = async (program: Program) => {
    const decided = decide(program);
    if (!decided || (claim === 'right' && !decided.ambiguous) || !!decided.outcome.broken !== !!start.outcome.broken)
      return undefined;
    return (await holds(decided, directory, claim)) ? decided : undefined;
  };
  for (let changed = true, tries = 0; changed && tries < 300;) {
    changed = false;
    const { program } = best;
    const smaller: Program[] = [];
    if (program.epilogue) smaller.push({ ...program, epilogue: '' });
    if (program.decoy) smaller.push({ ...program, decoy: undefined });
    for (const key of ['facts', 'after'] as const)
      program[key].forEach((_x, i) => smaller.push({ ...program, [key]: program[key].toSpliced(i, 1) }));
    program.inputs.forEach((x, i) => {
      if (x.name !== 'this') smaller.push({ ...program, inputs: program.inputs.toSpliced(i, 1) });
      if (!x.pinned && x.initial === undefined)
        smaller.push({ ...program, inputs: program.inputs.with(i, { ...x, pinned: true }) });
    });
    for (const [key, text] of [
      ['body', program.body],
      ['prelude', program.prelude],
      ['members', program.members],
    ] as const) {
      if (!text || text.includes('«')) continue;
      const wrap = key === 'members' ? `class A {${text}}` : `{${text}}`;
      const offset = wrap.indexOf('{') + 1;
      const source = ts.createSourceFile('b.ts', wrap, ts.ScriptTarget.ES2022, true);
      const cut = (from: number, to: number, by = '') =>
        smaller.push({ ...program, [key]: text.slice(0, from - offset) + by + text.slice(to - offset) });
      const visit = (node: ts.Node) => {
        if (node.pos >= offset && (ts.isStatement(node) || ts.isClassElement(node))) {
          // A loop or branch needs its body.
          if (ts.isBlock(node.parent) || ts.isClassElement(node)) cut(node.getFullStart(), node.end);
          const inner = ts.isIfStatement(node)
            ? node.thenStatement
            : ts.isIterationStatement(node, false)
              ? node.statement
              : node;
          if (ts.isBlock(inner) && ts.isStatement(node) && !ts.isBlock(node.parent.parent ?? node))
            cut(node.getStart(), node.end, inner.getText());
        }
        if (ts.isBinaryExpression(node) && ts.isParenthesizedExpression(node.parent)) {
          cut(node.getStart(), node.end, node.left.getText());
          cut(node.getStart(), node.end, node.right.getText());
        }
        if (ts.isConditionalExpression(node)) {
          cut(node.getStart(), node.end, node.whenTrue.getText());
          cut(node.getStart(), node.end, node.whenFalse.getText());
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    smaller.sort((a, b) => size(a) - size(b));
    for (const candidate of smaller) {
      if (size(candidate) >= size(program) || ++tries > 300) continue;
      const decided = await bad(candidate);
      if (!decided) continue;
      best = decided;
      changed = true;
      break;
    }
  }
  const { decoy, extension } = best.program;
  return render(best, 0, [claim]) + (decoy ? `/* decoy.${extension}\n${decoy.replaceAll('*/', '* /')}*/\n` : '');
}
const size = (p: Program) =>
  p.body.length +
  p.prelude.length +
  p.epilogue.length +
  (p.decoy?.length ?? 0) +
  (p.members?.length ?? 0) +
  [...p.facts, ...p.after].join('').length +
  p.inputs.reduce((sum, x) => sum + 20 + (x.pinned ? 0 : 1), 0);

export function empty(): Tally {
  return {
    programs: 0,
    undecided: 0,
    verified: 0,
    unprovable: 0,
    replayed: 0,
    notReplayed: 0,
    reasons: new Map(),
    findings: [],
  };
}

/** Checks a list of programs together and adds the outcome to `tally`. */
export async function run(programs: Program[], tally = empty()): Promise<Tally> {
  const directory = mkdtempSync(join(tmpdir(), 'verifyscript-generated-'));
  const mismatch = (program: Program, failure: Failure, source: string) =>
    tally.findings.push({
      seed: program.seed,
      kind: 'replay',
      source,
      extension: program.extension,
      options: program.options,
      detail: `${failure.name}: ${failure.problem} for ${failure.call}`,
    });
  try {
    const groups = new Map<string, { decided: Decided; id: number; path: string; source: string }[]>();
    for (const [id, program] of programs.entries()) {
      tally.programs++;
      const decided = decide(program);
      if (!decided) {
        tally.undecided++;
        continue;
      }
      if (decided.ambiguous || decided.outcome.broken) tally.unprovable++;
      const folder = join(directory, String(id));
      mkdirSync(folder);
      const path = join(folder, `p.${program.extension}`);
      const source = render(decided, id);
      write(path, program, source);
      const key = JSON.stringify(program.options);
      groups.set(key, [...(groups.get(key) ?? []), { decided, id, path, source }]);
    }
    for (const [key, group] of groups) {
      const options = JSON.parse(key) as Options;
      const paths = group.map((g) => g.path);
      const report = await verify(paths, options).catch(async () => {
        // An internal error hides the other files, so check them one by one.
        const all: Report = { verified: [], diagnostics: [] };
        for (const file of paths) {
          const one = await verify([file], options).catch((error: Error) => ({
            verified: [],
            diagnostics: [{ file, line: 1, column: 1, message: 'Internal error: ' + error.message }],
          }));
          all.verified.push(...one.verified);
          all.diagnostics.push(...one.diagnostics);
        }
        return all;
      });
      for (const { decided, id, path, source } of group) {
        const { program } = decided;
        const right = accepted(report.verified, 'right', id);
        const lie = accepted(report.verified, 'wrong', id) ? 'wrong' : right && decided.ambiguous ? 'right' : undefined;
        if (lie) {
          tally.findings.push({
            seed: program.seed,
            kind: 'contradiction',
            // Shrinking takes many checks, so a badly broken checker gets three small repros.
            source: tally.findings.length < 3 ? await shrink(decided, directory, lie) : source,
            extension: program.extension,
            options,
            detail: decided.outcome.broken
              ? decided.outcome.broken
              : decided.ambiguous
                ? 'The answer differs when the argument is the receiver'
                : `Node returns ${literal(decided.outcome.result)}`,
          });
          continue;
        }
        if (decided.ambiguous || decided.outcome.broken) continue;
        if (!right) {
          const first = report.diagnostics.find((d) => d.file === path);
          const reason = first?.message.replaceAll(/right\d+|wrong\d+/g, '').slice(0, 70) ?? 'none';
          tally.reasons.set(reason, (tally.reasons.get(reason) ?? 0) + 1);
          continue;
        }
        tally.verified++;
        const names = report.verified.filter((n) => /^(?:Probe\.)?right/.test(n) && accepted([n], 'right', id));
        const replayed = await replay(
          { files: { [path]: source }, options, verified: names, mayThrow: report.mayThrow, origin: 'generated' },
          program.seed,
          20,
        );
        for (const failure of replayed.failures) mismatch(program, failure, source);
        tally.replayed += replayed.replayed.length;
        tally.notReplayed += replayed.skipped.length;
      }
    }
    return tally;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
