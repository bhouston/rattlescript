import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { clauseSyntax } from './clause-syntax.js';
import { singleExpression, tagExpression } from './contract-expression.js';
import { typescriptFile } from './extensions.js';
import type { Diagnostic, Location, Report } from '@verifyscript/ir';
import { analyze } from './pipeline.js';
import { location } from './unsupported.js';
import type { Options } from './verify.js';

/** Editable instructions for a single TypeScript source file. Every clause is checked as an inline annotation. */
export interface LoopProof {
  /** Format version. */
  version: 1;
  /** Path to the source, relative to the proof file. */
  source: string;
  /** Each fingerprint must identify a unique loop in the named function. */
  loops: {
    /** Name of the top-level function declaration containing the loop. */
    name: string;
    /** Digest of the loop syntax, independent of whitespace and comments. */
    fingerprint: string;
    /** Expressions that must hold on entry and after each iteration. */
    invariants: string[];
    /** A measure that strictly decreases, or an empty string to leave it unspecified. */
    decreases: string;
  }[];
}

interface Target extends Location {
  name: string;
  fingerprint: string;
  offset: number;
}

// Keep the tree structure (including e.g. the target of an else), operators and literals.
// Comments, whitespace and source positions never enter the fingerprint.
async function loopFingerprint(node: ts.Node) {
  const parts: (number | string)[] = [];
  function visit(current: ts.Node) {
    if (ts.isJSDoc(current)) return;
    parts.push(current.kind);
    if (ts.isToken(current)) parts.push(current.getText());
    else current.getChildren().forEach(visit);
    parts.push(-1);
  }
  visit(node);
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  return Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
}

async function targets(file: string) {
  if (!typescriptFile.test(file)) throw new Error('Loop proofs require one TypeScript implementation file');
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const loops: Promise<Target>[] = [];
  for (const fn of source.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body) continue;
    const name = fn.name.text;
    function visit(node: ts.Node) {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node))
        loops.push(
          loopFingerprint(node).then((hash) => ({
            ...location(node),
            name,
            fingerprint: hash,
            offset: node.getStart(),
          })),
        );
      ts.forEachChild(node, visit);
    }
    visit(fn.body);
  }
  return { text, loops: await Promise.all(loops) };
}

/** Prepare a template for editing. The caller chooses where to save the returned JSON. */
export async function createLoopProof(path: string, proof: string): Promise<LoopProof> {
  const file = resolve(path);
  const { loops } = await targets(file);
  if (!loops.length) throw new Error(file + ': no while, do or for loops in named top-level functions');
  return {
    version: 1,
    source: relative(dirname(resolve(proof)), file).replaceAll(sep, '/'),
    loops: loops.map(({ name, fingerprint }) => ({ name, fingerprint, invariants: [], decreases: '' })),
  };
}

function parseProof(proof: string, file: string): LoopProof {
  const input = readFileSync(proof, 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(input);
  } catch {
    throw new Error(proof + ': invalid proof JSON');
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('version' in data) ||
    data.version !== 1 ||
    !('source' in data) ||
    typeof data.source !== 'string' ||
    !('loops' in data) ||
    !Array.isArray(data.loops) ||
    Object.keys(data).some((key) => !['version', 'source', 'loops'].includes(key))
  )
    throw new Error(proof + ': expected a version 1 proof with source and loops');
  if (resolve(dirname(proof), data.source) !== file) throw new Error(proof + ': proof source does not match ' + file);
  for (const [i, item] of data.loops.entries()) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.name !== 'string' ||
      typeof item.fingerprint !== 'string' ||
      !Array.isArray(item.invariants) ||
      typeof item.decreases !== 'string' ||
      Object.keys(item).some((key) => !['name', 'fingerprint', 'invariants', 'decreases'].includes(key))
    )
      throw new Error(proof + ': invalid loops[' + i + '] for ' + file);
  }
  return data as LoopProof;
}

interface Edit extends Target {
  index: number;
  comment: string;
}

function editsFor(plan: LoopProof, loops: Target[], proof: string, file: string) {
  const seen = new Set<Target>();
  const edits: Edit[] = [];
  for (const [index, entry] of plan.loops.entries()) {
    const where = proof + ': loops[' + index + '] for ' + file + ' (' + entry.name + ')';
    const matches = loops.filter((loop) => loop.name === entry.name && loop.fingerprint === entry.fingerprint);
    const target = matches.at(0);
    if (!target) throw new Error(where + ': missing or stale loop target');
    if (matches.length > 1) throw new Error(where + ': ambiguous loop target');
    if (seen.has(target)) throw new Error(where + ': duplicate loop target');
    seen.add(target);
    const clauses = [];
    const sourceLine = target.line;
    function tag(kind: string, input: unknown) {
      // Do not let proof text close the JSDoc, add tags, introduce new lines or escape a generated call.
      if (typeof input !== 'string' || !singleExpression(input) || !tagExpression(clauseSyntax(input)))
        throw new Error(where + ':' + sourceLine + ': expected one ' + kind + ' expression');
      return '@' + kind + ' ' + input;
    }
    for (const invariant of entry.invariants) clauses.push(tag('invariant', invariant));
    if (entry.decreases) clauses.push(tag('decreases', entry.decreases));
    if (clauses.length) edits.push({ ...target, index, comment: '\n/** ' + clauses.join(' ') + ' */\n' });
  }
  if (!edits.length) throw new Error(proof + ': add at least one invariant or decreasing measure for ' + file);
  return edits.toSorted((a, b) => a.offset - b.offset);
}

/**
 * Check a TypeScript file with loop annotations from a separate JSON file.
 * Each edit is temporary and goes through normal type checking, induction and termination checks.
 */
export async function verifyWithLoopProof(path: string, proofPath: string, config: Options = {}): Promise<Report> {
  if (config.isolated || config.contractsOnly) throw new Error('Loop proofs require checking the complete source file');
  const file = resolve(path);
  const proof = resolve(proofPath);
  const plan = parseProof(proof, file);
  const { text, loops } = await targets(file);
  const edits = editsFor(plan, loops, proof, file);
  let source = '';
  let previous = 0;
  for (const edit of edits) {
    source += text.slice(previous, edit.offset) + edit.comment;
    previous = edit.offset;
  }
  source += text.slice(previous);

  // A JSDoc following another statement on the same line would be read as a trailing
  // comment. Put each proof on a line of its own and map diagnostics back by offset.
  const original = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022);
  const annotated = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022);
  function restore(at: Location) {
    if (resolve(at.file) !== file) return;
    let offset = annotated.getPositionOfLineAndCharacter(at.line - 1, at.column - 1);
    for (const edit of edits) {
      if (offset < edit.offset) break;
      if (offset < edit.offset + edit.comment.length) {
        at.line = edit.line;
        at.column = edit.column;
        return edit;
      }
      offset -= edit.comment.length;
    }
    const point = original.getLineAndCharacterOfPosition(offset);
    at.line = point.line + 1;
    at.column = point.character + 1;
  }
  function restoreDiagnostic(d: Diagnostic) {
    const edit = restore(d);
    if (edit) d.hint = [d.hint, proof + ': loops[' + edit.index + '] (' + edit.name + ')'].filter(Boolean).join(' ');
  }
  const { outputs: _, ...report } = await analyze(
    [file],
    false,
    {
      ...config,
      onSummary: (summary) => {
        restore(summary);
        config.onSummary?.(summary);
      },
    },
    { source },
  );
  report.diagnostics.forEach(restoreDiagnostic);
  report.warnings?.forEach(restoreDiagnostic);
  report.typeErrors?.forEach(restoreDiagnostic);
  if (!report.diagnostics.length)
    for (const edit of edits)
      if (!report.verified.includes(edit.name))
        report.diagnostics.push({
          file,
          line: edit.line,
          column: edit.column,
          message: proof + ': loops[' + edit.index + '] target was not verified',
        });
  return report;
}
