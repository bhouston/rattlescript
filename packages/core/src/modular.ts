import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import ts from 'typescript';
import { declarationFile, implementationFile, erasableFile } from './extensions.js';
import { loadProgram } from './load-program.js';
import { functionNames } from './module-scope.js';
import type { Settings } from './settings.js';
import type { CompileReport } from './verify.js';

// Ordinary modules share a runtime. Imports are kept with their users. Only separate
// function modules without stores, dynamic code, ambient declarations or initializers.
// JavaScript projections already check their isolated environment independently.
function independent(path: string) {
  const text = ts.sys.readFile(path);
  if (text === undefined) return false;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (!ts.isExternalModule(source) || source.referencedFiles.length || source.typeReferenceDirectives.length)
    return false;
  const unsafe = (n: ts.Node): boolean => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      return true;
    if (
      ts.isCallExpression(n) &&
      (!ts.isIdentifier(n.expression) || ['eval', 'require', 'Function'].includes(n.expression.text))
    )
      return true;
    if (
      ts.isNewExpression(n) ||
      ts.isTaggedTemplateExpression(n) ||
      ts.isClassLike(n) ||
      ts.isDeleteExpression(n) ||
      ts.isPostfixUnaryExpression(n) ||
      (ts.isPrefixUnaryExpression(n) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator)) ||
      ts.isModuleDeclaration(n) ||
      ts.isForInStatement(n) ||
      ts.isForOfStatement(n)
    )
      return true;
    return !!ts.forEachChild(n, unsafe);
  };
  return source.statements.every(
    (s) => ts.isImportDeclaration(s) || (ts.isFunctionDeclaration(s) && !!s.body && !unsafe(s)),
  );
}

const size = 16;
const releasePrograms = () => new Promise<void>((done) => setTimeout(done, 0));
export interface Plan {
  batches: string[][];
  names: Map<string, Set<string>>;
}

/** Index only paths and names. Do not retain checker objects, symbols or source trees across batches. */
export async function planModules(paths: string[], settings: Settings): Promise<Plan | undefined> {
  if (settings.otherFiles?.length || settings.strictStores) return;
  const roots = [...new Set(paths.map((p) => resolve(p)))];
  const ambient = roots.filter((p) => declarationFile.test(p));
  const files = roots.filter((p) => !declarationFile.test(p));
  if (files.length <= size || files.some((p) => !implementationFile(p))) return;
  // A relative import may use an explicitly selected erased source. Keep that set intact.
  if (settings.projected && files.some((file) => erasableFile.test(file))) return;
  if (!settings.projected && !files.every(independent)) return;
  const names = new Map<string, Set<string>>();
  const batches: string[][] = [];
  // Preserve source order. When a dependency crosses a proposed boundary, keep
  // the whole interval together. Disjoint intervals can still be checked separately.
  const position = new Map(files.map((path, index) => [path, Math.floor(index / size)]));
  const end = Array.from({ length: Math.ceil(files.length / size) }, (_, i) => i);
  let declarations: string | undefined;
  for (let i = 0; i < files.length; i += size) {
    const batch = files.slice(i, i + size);
    const inputs = indexBatch([...batch, ...ambient], settings, names, (path) => {
      const to = position.get(resolve(path));
      if (to === undefined) return false;
      const from = i / size;
      const start = Math.min(from, to);
      end[start] = Math.max(end[start]!, from, to);
      return true;
    });
    // MethodSources holds weak references to linked TypeScript programs. V8 keeps
    // their targets alive until this job ends. A microtask alone does not end it.
    await releasePrograms();
    if (inputs === undefined || (declarations !== undefined && declarations !== inputs)) return;
    declarations = inputs;
  }
  for (let i = 0; i < end.length;) {
    let last = i;
    for (let j = i; j <= last; j++) last = Math.max(last, end[j]!);
    batches.push([...files.slice(i * size, (last + 1) * size), ...ambient]);
    i = last + 1;
  }
  return { batches, names };
}

function indexBatch(batch: string[], settings: Settings, names: Plan['names'], connect: (path: string) => boolean) {
  const loaded = loadProgram(batch, settings, {});
  if (loaded.rejected) return;
  const own = new Set(batch);
  // From source the bundled annotation library includes implementations. Installed
  // packages resolve their declarations instead. Neither belongs to the project.
  const runtime = new Set(
    ['annotations.ts', 'verified-runtime.ts', 'verified-es.js', 'error-budget.ts'].map((file) =>
      fileURLToPath(new URL(file, import.meta.url)),
    ),
  );
  const sources = loaded.program
    .getSourceFiles()
    .filter((s) => !s.isDeclarationFile && !runtime.has(resolve(s.fileName)));
  // The actual projection, including helper and lemma imports, decides which files
  // must be loaded together. Never substitute a trusted declaration for a missing body.
  if (sources.some((s) => !connect(s.fileName))) return;
  for (const file of batch) {
    if (declarationFile.test(file)) continue;
    if (!loaded.program.getSourceFile(file)) return;
    for (const method of loaded.parsedSource(file)?.methods ?? []) if (method.proofs.some((p) => !connect(p))) return;
  }
  functionNames(
    sources.filter((s) => own.has(resolve(s.fileName))),
    undefined,
    (s) => loaded.parsedSource(s.fileName)?.methods ?? [],
    names,
  );
  // Contract packs and ambient declarations affect every proof in the program.
  return JSON.stringify(
    loaded.program
      .getSourceFiles()
      .filter((s) => s.isDeclarationFile)
      .map((s) => s.fileName)
      .toSorted(),
  );
}

export async function checkBatches(plan: Plan, check: (files: string[]) => Promise<CompileReport>) {
  const result: CompileReport = { verified: [], diagnostics: [], outputs: [] };
  for (const files of plan.batches) {
    const part = await check(files);
    await releasePrograms();
    result.verified.push(...part.verified);
    result.diagnostics.push(...part.diagnostics);
    if (part.proofLevels) (result.proofLevels ??= []).push(...part.proofLevels);
    if (part.trusted) (result.trusted ??= []).push(...part.trusted);
    if (part.mayThrow) (result.mayThrow ??= []).push(...part.mayThrow);
    if (part.unchecked) result.unchecked = (result.unchecked ?? 0) + part.unchecked;
    if (part.withoutContract) result.withoutContract = (result.withoutContract ?? 0) + part.withoutContract;
    if (part.typeErrors) (result.typeErrors ??= []).push(...part.typeErrors);
    if (part.uncheckedCalls) (result.uncheckedCalls ??= []).push(...part.uncheckedCalls);
    if (part.typesOnly) (result.typesOnly ??= []).push(...part.typesOnly);
    if (part.warnings) (result.warnings ??= []).push(...part.warnings);
  }
  result.typeErrors?.sort((a, b) => b.contracts - a.contracts);
  return result;
}
