import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type ts from 'typescript';
import type { Answer, Finding, Request } from './verifier.mjs';

const debounceMs = 200;
// How long a cancelled check may take to start or to finish its current solver query before its process is replaced.
const graceMs = 5_000;
// ponytail: one fixed limit for a whole file. Measure the time since the last solver query if real files reach it.
const hangMs = 5 * 60_000;
// Consecutive failures of the process, after which it is not started again.
const maxFailures = 3;

// A cheap test for text that can hold a contract, with room for most typing errors. The process decides.
const maybeContract = /@(?:req|ens|inv|decr|rattlescript|snap|reads|writ|pres|trust)/i;
const statesContract =
  /@(?:requires|ensures|invariant|decreases|trusted)\b|\b(?:requires|ensures|invariant|decreases)\s*\(/;

/** Results of the current program by file. A new program starts without any, so an old position is never shown. */
interface Results {
  program: ts.Program;
  answers: Map<string, Answer>;
  /** Files that the editor asked about and that have no result yet. */
  wanted: Set<string>;
}

/** Checks the files of one project in a process of its own, one after the other. */
// ponytail: one process for each open project. Share one between projects if memory matters.
class Checker {
  private child?: ChildProcess;
  private running?: { results: Results; file: string };
  private results?: Results;
  private debounce?: NodeJS.Timeout;
  private limit?: NodeJS.Timeout;
  private failures = 0;

  constructor(
    private readonly project: ts.server.Project,
    private config: object,
  ) {}

  /** Use the current plugin entry of tsconfig.json. */
  configure(config: object) {
    this.config = config;
    this.renew();
  }

  /** The result for this version of the program, or nothing while a check is under way. */
  answer(program: ts.Program, file: string): Answer | undefined {
    if (this.results?.program !== program) {
      this.renew({ program, answers: new Map(), wanted: new Set() });
    }
    const { answers, wanted } = this.results!;
    const answer = answers.get(file);
    if (answer || (this.current() && this.running!.file === file)) return answer;
    wanted.add(file);
    this.debounce ??= setTimeout(() => {
      this.debounce = undefined;
      this.next();
    }, debounceMs);
    return undefined;
  }

  stop() {
    clearTimeout(this.debounce);
    clearTimeout(this.limit);
    this.results = undefined;
    this.running = undefined;
    const { child } = this;
    this.child = undefined;
    child?.kill('SIGKILL');
  }

  /** Whether the check under way is for the current results. */
  private current() {
    return !!this.running && this.running.results === this.results;
  }

  /** Forget the results, and cancel the check under way unless that was done before. */
  private renew(results?: Results) {
    const outdated = this.current();
    this.results = results;
    // Wait again after each edit.
    clearTimeout(this.debounce);
    this.debounce = undefined;
    if (!outdated) return;
    const { child } = this;
    child?.send('cancel');
    clearTimeout(this.limit);
    this.limit = setTimeout(() => child?.kill('SIGKILL'), graceMs);
  }

  private next() {
    const { results } = this;
    if (this.running || this.debounce || !results?.wanted.size) return;
    const [file] = results.wanted;
    results.wanted.delete(file);
    this.running = { results, file };
    if (this.failures >= maxFailures) {
      this.finish({ error: `The verifier failed ${maxFailures} times. Restart the TypeScript server to try again` });
      return;
    }
    const child = (this.child ??= this.start());
    const open: Record<string, string> = {};
    for (const { fileName, text } of results.program.getSourceFiles())
      if (this.project.getScriptInfo(fileName)?.isScriptOpen()) open[fileName] = text;
    const request: Request = { file, open, config: { ...this.config } };
    child.send(request);
    this.limit = setTimeout(() => child.kill('SIGKILL'), hangMs);
  }

  private start(): ChildProcess {
    const log = (text: string) => this.project.projectService.logger.info('[rattlescript] ' + text);
    const child = fork(join(import.meta.dirname, 'verifier.mjs'), {
      // Settings such as approved contracts are relative to the project.
      cwd: this.project.getCurrentDirectory(),
      // Flags of the editor's process, such as a debugging port, are not meant for this one.
      execArgv: [],
      // An editor based on Electron runs its own binary as Node.js.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      // The standard output of tsserver carries its protocol.
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    child.stderr!.on('data', (data: Buffer) => log(data.toString()));
    child.on('message', (answer: Answer) => {
      if (this.child !== child) return;
      this.failures = 0;
      this.finish(answer);
    });
    const lost = (reason: string) => {
      if (this.child !== child) return;
      log('Verifier stopped: ' + reason);
      this.child = undefined;
      child.kill('SIGKILL');
      if (!this.running) return;
      if (this.current()) this.failures++;
      this.finish({ error: 'The verifier stopped while it checked this file. The next edit starts it again' });
    };
    child.on('error', (error) => lost(error.message));
    child.on('exit', (code, signal) => lost(String(signal ?? code)));
    return child;
  }

  private finish(answer: Answer) {
    const current = this.current();
    const { running } = this;
    this.running = undefined;
    clearTimeout(this.limit);
    if (current) {
      running!.results.answers.set(running!.file, answer);
      this.project.refreshDiagnostics();
    }
    this.next();
  }
}

/** Whether a position is in a function or method without a contract. */
function lacksContract(typescript: typeof ts, source: ts.SourceFile, position: number): boolean {
  const at = <T extends ts.Node>(nodes: readonly T[]) =>
    nodes.find((node) => node.pos <= position && position < node.end);
  const statement = at(source.statements);
  if (!statement) return false;
  if (typescript.isClassDeclaration(statement)) {
    const member = at(statement.members);
    // The invariants of a class are in the comment before it.
    const header = source.text.slice(statement.pos, statement.members.pos);
    return !!member && !statesContract.test(header + member.getFullText(source));
  }
  return (
    (typescript.isFunctionDeclaration(statement) || typescript.isVariableStatement(statement)) &&
    !statesContract.test(statement.getFullText(source))
  );
}

/** Underline the expression at a position, or the rest of the line in a comment. */
function lengthAt(typescript: typeof ts, source: ts.SourceFile, position: number): number {
  let end: number | undefined;
  let innermost: ts.Node = source;
  const visit = (node: ts.Node) => {
    if (end !== undefined || position < node.pos || position >= node.end) return;
    const start = node.getStart(source);
    if (start === position && typescript.isExpression(node)) end = node.end;
    innermost = node;
    typescript.forEachChild(node, visit);
  };
  source.statements.forEach(visit);
  if (end !== undefined) return end - position;
  // Comments come before the start of a node.
  const comment = innermost.getStart(source) > position;
  const [line] = /^.*/.exec(source.text.slice(position))!;
  return (comment ? line.replace(/\s*(?:\*\/.*)?$/, '') : /^[\w$]*/.exec(line)![0]).length || 1;
}

function toDiagnostic(file: ts.SourceFile, start: number, length: number, category: number, messageText: string) {
  return { file, start, length, category, messageText, code: 100_000, source: 'rattlescript' };
}

const checkers = new WeakMap<ts.server.Project, Checker>();

export default function init({ typescript }: { typescript: typeof ts }): ts.server.PluginModule {
  const { Error, Warning } = typescript.DiagnosticCategory;
  function place(source: ts.SourceFile, { line, column, message, model, warning }: Finding) {
    // TypeScript throws for a position outside of the text, which would hide its own errors too.
    const start = Math.min((source.getLineStarts().at(line - 1) ?? 0) + column - 1, source.text.length);
    // A function without a contract may use forms that are not supported. That is worth a warning, but a
    // type error, a counterexample and anything in a function with a contract is an error, as is a problem
    // outside of functions, which can affect all of them.
    const optional = warning || (!model && !/^TS\d/.test(message) && lacksContract(typescript, source, start));
    return toDiagnostic(source, start, lengthAt(typescript, source, start), optional ? Warning : Error, message);
  }

  function diagnosticsOf(source: ts.SourceFile, { findings = [], elsewhere = [], error }: Answer) {
    const start = source.statements.at(0)?.getStart(source) ?? 0;
    const note = (text: string) => toDiagnostic(source, start, lengthAt(typescript, source, start), Warning, text);
    return [
      ...(error ? [note('RattleScript could not check this file. ' + error)] : []),
      ...(elsewhere.length
        ? [note('Problems in other files can keep functions here from being checked:\n' + elsewhere.join('\n'))]
        : []),
      ...findings.map((finding) => place(source, finding)),
    ];
  }

  return {
    create({ project, languageService: service, config }) {
      // The server creates the plugin again when it reloads tsconfig.json, on top of the existing one.
      const existing = checkers.get(project);
      if (existing) {
        existing.configure(config);
        return service;
      }
      const checker = new Checker(project, config);
      checkers.set(project, checker);
      return {
        ...service,
        getSemanticDiagnostics(fileName) {
          const found = service.getSemanticDiagnostics(fileName);
          const program = service.getProgram();
          const source = program?.getSourceFile(fileName);
          if (!program || !source || source.isDeclarationFile || !maybeContract.test(source.text)) return found;
          const answer = checker.answer(program, fileName);
          if (!answer) return found;
          // RattleScript reports type errors too, under its strict settings. Show each one once.
          const known = [...found, ...service.getSyntacticDiagnostics(fileName)];
          const added = diagnosticsOf(source, answer).filter(
            (d) => !known.some((k) => k.start === d.start && d.messageText.startsWith(`TS${k.code} `)),
          );
          return [...found, ...added];
        },
        dispose() {
          checker.stop();
          checkers.delete(project);
          service.dispose();
        },
      };
    },
  };
}

/** @internal tsserver calls require() directly. Omit this Node 22.12+ export from declarations for TS < 5.6. */
export { init as 'module.exports' };
