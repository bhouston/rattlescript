import { resolve } from 'node:path';
import ts from 'typescript';
import { declarationFile } from './extensions.js';
import { byPlace, type Location, type ProofDiagnostic } from './ir.js';
import { withoutExamples } from './jsdoc.js';
import { parse } from './syntax.js';

const kinds = ['requires', 'ensures', 'invariant', 'decreases', 'assert'] as const;
/** Annotation kinds inventoried from implementation sources. */
type Kind = (typeof kinds)[number];
/** Outcome of a generated proof obligation or an absent check. */
export type ClauseVerdict = 'proved' | 'refuted' | 'inconclusive' | 'unsupported' | 'unchecked' | 'unreachable';

/** One check of a source clause, including repeated checks at distinct exits or loop back edges. */
export interface ClauseGoal extends Location {
  /** Source annotation keyword. */
  kind: Kind;
  /** Count reserved before a postcondition splits into checks for separate returns. */
  expected: number;
  /** The outcome of this check. */
  status: ClauseVerdict;
}

/** One source annotation. The exclusive end and the start use one-based coordinates. */
export interface ClauseCoverage extends Location {
  /** One-based line of the first position past the annotation. */
  endLine: number;
  /** One-based column of that exclusive end position. */
  endColumn: number;
  /** Declaration name, qualified by the containing class for a method. */
  name: string;
  /** Source annotation keyword. */
  kind: Kind;
  /** Label from a named postcondition. */
  clause?: string;
  /** Combined outcome of all checks, or the role of a precondition or trusted contract. */
  status: ClauseVerdict | 'trusted' | 'assumed';
  /** Reason the clause could not be proved, when available. */
  reason?: string;
  /** Individual check outcomes in execution order. A single check can cover merged paths. */
  branches: ClauseVerdict[];
}

interface Entry {
  clause: ClauseCoverage;
  owner: Location;
  end: Location;
  trusted: boolean;
}

function contains(start: Location, end: Location, point: Location) {
  return start.file === point.file && byPlace(start, point) <= 0 && byPlace(point, end) < 0;
}

// Capture the original syntax independently of the declarations and goals the verifier successfully lowers.
function inventory(file: string, input: string): Entry[] {
  const parsed = file.endsWith('.vts') ? parse(file, input) : undefined;
  if (parsed && 'message' in parsed) return [];
  const native = parsed;
  const read = (text: string) => ts.createSourceFile(native ? file + '.ts' : file, text, ts.ScriptTarget.Latest, true);
  let source = read(native?.text ?? input);
  const plain = native ? undefined : withoutExamples(source);
  if (plain !== undefined) source = read(plain);
  const position = (offset: number): Location => {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    const loc = { file, line: line + 1, column: character + 1 };
    const at = native?.original({ ...loc, message: '' });
    return at ? { file, line: at.line, column: at.column } : loc;
  };
  const aliases = new Map<string, string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== '@verifyscript/core'
    )
      continue;
    const imports = statement.importClause?.namedBindings;
    if (imports && ts.isNamedImports(imports))
      for (const item of imports.elements) aliases.set(item.name.text, (item.propertyName ?? item.name).text);
  }
  const entries: Entry[] = [];
  function visit(node: ts.Node, owner: ts.Node, prefix: string, assumed: boolean) {
    let parent = owner;
    let name = prefix;
    let trusted = assumed;
    const tags = ts.getJSDocTags(node);
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isAccessor(node) ||
      ts.isClassDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      (ts.isVariableStatement(node) && ts.isSourceFile(node.parent))
    ) {
      parent = node;
      const local = ts.isVariableStatement(node)
        ? node.declarationList.declarations[0]!.name.getText()
        : ts.isConstructorDeclaration(node)
          ? 'constructor'
          : node.name?.getText();
      name = [name, local ?? 'default'].filter(Boolean).join('.');
      trusted = tags.some((tag) => tag.tagName.text === 'trusted');
    }
    const add = (kind: string, annotation: ts.Node, clause?: string) => {
      if (!kinds.some((key) => key === kind)) return;
      const start = position(annotation.getStart());
      const end = position(annotation.end);
      entries.push({
        owner: position(parent.getFullStart()),
        end: position(parent.end),
        trusted,
        clause: {
          ...start,
          endLine: end.line,
          endColumn: end.column,
          name,
          kind: kind as Kind,
          ...(clause && { clause }),
          status: 'unchecked',
          branches: [],
        },
      });
    };
    for (const tag of tags) {
      if (tag.parent.parent !== node) continue;
      const label =
        tag.tagName.text === 'ensures'
          ? /^\s*([\w$]+)\s*:/.exec(ts.getTextOfJSDocComment(tag.comment) ?? '')?.[1]
          : undefined;
      add(tag.tagName.text, tag, label);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ts.isExpressionStatement(node.parent)) {
      const kind = aliases.get(node.expression.text);
      if (kind) add(kind, node, native?.written?.(node.getStart(), node.end).clause);
    }
    ts.forEachChild(node, (child) => visit(child, parent, name, trusted));
  }
  visit(source, source, '', false);
  return entries;
}

/** The inventory exists before lowering. No goal can create its own source entry. */
export class ClauseInventory {
  private readonly files = new Map<string, Entry[]>();
  readonly goals: ClauseGoal[] = [];

  read(file: string) {
    const path = resolve(file);
    if (declarationFile.test(path) || this.files.has(path)) return;
    const text = ts.sys.readFile(path);
    if (text !== undefined) this.files.set(path, inventory(path, text));
  }

  report(diagnostics: ProofDiagnostic[], trusted: string[]): ClauseCoverage[] {
    const result: ClauseCoverage[] = [];
    for (const [file, entries] of this.files) {
      const goals = this.goals.filter((g) => g.file === file);
      const issues = diagnostics.filter((d) => d.file === file);
      for (const entry of entries) {
        const { clause, owner, end } = entry;
        const inside = (at: Location) => contains(clause, { file, line: clause.endLine, column: clause.endColumn }, at);
        const matched = goals.filter((g) => g.kind === clause.kind && inside(g));
        const branches = matched.map((g) => g.status);
        for (const goal of matched) while (branches.length < goal.expected) branches.push('unchecked');
        const issue = issues.find(inside) ?? issues.find((d) => contains(owner, end, d));
        const item = { ...clause, branches };
        if (entry.trusted && trusted.includes(clause.name)) item.status = 'trusted';
        else if (clause.kind === 'requires') item.status = 'assumed';
        else if (branches.includes('refuted')) item.status = 'refuted';
        else if (branches.includes('inconclusive')) item.status = 'inconclusive';
        else if (branches.length && branches.every((v) => v === 'proved' || v === 'unreachable'))
          item.status = branches.includes('proved') ? 'proved' : 'unreachable';
        else if (issue && !issue.kind && !branches.length) item.status = 'unsupported';
        if (
          item.status === 'unchecked' ||
          item.status === 'unsupported' ||
          item.status === 'inconclusive' ||
          item.status === 'refuted'
        )
          item.reason = issue
            ? inside(issue)
              ? issue.message
              : 'Checking stopped at ' + issue.line + ':' + issue.column + ' (' + issue.message + ')'
            : branches.length
              ? 'Checking stopped before every goal was discharged'
              : 'No matching goal was checked';
        result.push(item);
      }
    }
    return result.toSorted((a, b) => a.file.localeCompare(b.file) || byPlace(a, b));
  }
}
