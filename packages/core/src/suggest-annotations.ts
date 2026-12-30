import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { declarationFile, implementationFile } from './extensions.js';
import { byPlace, type Diagnostic, type Location } from '@verifyscript/ir';
import { analyze } from './pipeline.js';
import { inspectProperties, type PropertySuggester, type PropertySuggestion } from './properties.js';
import type { Options } from './verify.js';
import { commentType } from './syntax.js';

/** Checked clauses to insert together at the given source position. */
export interface AnnotationSuggestion extends Location {
  /** Function containing the proposed clauses. */
  name: string;
  /** The original input domain, including any existing contract. */
  domain: string;
  /** The tags inside a JSDoc comment. Each group was checked independently of other suggestions. */
  clauses: string[];
  /** Only proved clauses have passed verification. */
  status: PropertySuggestion['status'];
  /** End of the loop and the names referenced in the suggested tags. */
  loop?: {
    /** One-based line of the exclusive end. */
    endLine: number;
    /** One-based column of the exclusive end. */
    endColumn: number;
    /** Names used in the proposed loop annotations. */
    variables: string[];
  };
  /** Why a candidate could not be proved. */
  reason?: string;
  /** A concrete refutation of the proposed postcondition. */
  counterexample?: Record<string, string>;
}

function returned(s: ts.Statement | undefined) {
  const statement = s && ts.isBlock(s) && s.statements.length === 1 ? s.statements[0] : s;
  return statement && ts.isReturnStatement(statement) ? statement.expression : undefined;
}

function domainOf(fn: ts.FunctionLikeDeclaration, type: string) {
  const conditions = ts
    .getJSDocTags(fn)
    .filter((t) => t.tagName.text === 'requires')
    .map((t) => ts.getTextOfJSDocComment(t.comment));
  return type + (conditions.length ? ' under ' + conditions.join(', ') : ' under the existing contract');
}

// The guard and both returns can only name the parameters. Neither branch can declare another binding.
const comparison: PropertySuggester = ({ node, owner, params }) => {
  if (owner || !node.body || params.includes('result')) return [];
  const first = node.body.statements.at(0);
  if (!first || !ts.isIfStatement(first) || node.body.statements.length !== (first.elseStatement ? 1 : 2)) return [];
  const test = first.expression;
  if (!ts.isBinaryExpression(test)) return [];
  const op = test.operatorToken.getText();
  if (!['<', '<=', '>', '>='].includes(op)) return [];
  const binding = (e?: ts.Expression) =>
    e && ts.isIdentifier(e) ? node.parameters[params.indexOf(e.text)] : undefined;
  const left = binding(test.left);
  const right = binding(test.right);
  const yes = binding(returned(first.thenStatement));
  const no = binding(returned(first.elseStatement ?? node.body.statements[1]));
  if (
    !left ||
    !right ||
    left === right ||
    !yes ||
    !no ||
    yes === no ||
    ![left, right].includes(yes) ||
    ![left, right].includes(no)
  )
    return [];
  const types = [left, right].map((p) => (p.type ?? commentType(p))?.kind);
  if (types[0] !== types[1] || (types[0] !== ts.SyntaxKind.BigIntKeyword && types[0] !== ts.SyntaxKind.NumberKeyword))
    return [];
  const lower = op.startsWith('<') === (yes === right);
  const domain = domainOf(node, types[0] === ts.SyntaxKind.BigIntKeyword ? 'bigint' : 'number');
  return [
    { property: 'result ' + (lower ? '>= ' : '<= ') + yes.name.getText(), domain },
    {
      property: left.name.getText() + ' ' + op + ' ' + right.name.getText() + ' || result === ' + no.name.getText(),
      domain,
    },
  ];
};

interface Loop extends Location {
  name: string;
  invariant?: string;
  decreases?: string;
}

function loopClauses({ invariant, decreases }: Loop) {
  const clauses: string[] = [];
  // The internal entry value 'start' is unavailable in source. Do not expose it.
  if (invariant && !/\bstart\b/.test(invariant)) clauses.push('@invariant ' + invariant);
  if (decreases && !/\bstart\b/.test(decreases)) clauses.push('@decreases ' + decreases);
  return clauses;
}

/**
 * Suggest output properties or loop annotations. Recheck each proposed edit on a fresh
 * in-memory copy. A loop invariant and its measure form one proposal, so the proof
 * of progress may use the invariant only after checking it on entry and every back edge.
 */
export async function suggestAnnotations(
  paths: string[],
  { ensures, loops, ...config }: Options & { ensures?: boolean; loops?: boolean },
): Promise<{
  /** Proposed annotations and their check results in source order. */
  suggestions: AnnotationSuggestion[];
  /** Diagnostics for inputs or loop annotations that could not be checked. */
  unsupported: Diagnostic[];
}> {
  const suggestions: AnnotationSuggestion[] = [];
  const unsupported: Diagnostic[] = [];
  const ambient = paths.filter((path) => declarationFile.test(path));
  for (const path of paths) {
    if (declarationFile.test(path)) continue;
    const file = resolve(path);
    if (!implementationFile(file)) {
      unsupported.push({ file, line: 1, column: 1, message: 'Annotation suggestions need JavaScript or TypeScript' });
      continue;
    }
    const input = readFileSync(file, 'utf8');
    const check = (source: string) => analyze([file, ...ambient], false, config, { source, kinds: true });
    if (ensures) {
      const properties = await inspectProperties(file, input, check, [comparison]);
      for (const { property, ...info } of properties) suggestions.push({ ...info, clauses: ['@ensures ' + property] });
    }
    if (!loops) continue;
    const found: Loop[] = [];
    const original = await analyze([file, ...ambient], false, config, {
      source: input,
      loops(at, name, invariant, decreases) {
        if (resolve(at.file) === file)
          found.push({ file, line: at.line, column: at.column, name, invariant, decreases });
      },
    });
    if (!found.length) unsupported.push(...original.diagnostics);
    const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
    const nodes = new Map<number, ts.IterationStatement>();
    function visit(node: ts.Node) {
      if (ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node))
        nodes.set(node.getStart(), node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    for (const loop of found) {
      const { line, column, name } = loop;
      const offset = source.getPositionOfLineAndCharacter(line - 1, column - 1);
      const clauses = loopClauses(loop);
      const node = nodes.get(offset);
      const fn = node && ts.findAncestor(node, ts.isFunctionDeclaration);
      if (!node || !fn || !clauses.length) continue;
      const insert = (tags: string[]) =>
        input.slice(0, offset) + '\n/** ' + tags.join('\n * ') + ' */\n' + input.slice(offset);
      // Prefer the simpler upper bound if the input domain already excludes a negative limit.
      const compact = clauses.map((tag) => tag.replace(/\(([^()]+ <= [^()]+) \|\| [\w$]+ === 0n?\)/, '$1'));
      const valid = async (tags: string[]) => {
        const report = await check(insert(tags));
        return !report.diagnostics.length && report.verified.includes(name);
      };
      const proved =
        compact[0] !== clauses[0] && (await valid(compact)) ? compact : (await valid(clauses)) ? clauses : undefined;
      if (proved) {
        const end = source.getLineAndCharacterOfPosition(node.end);
        const variables = new Set<string>();
        function collect(n: ts.Node) {
          if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n))
            variables.add(n.text);
          ts.forEachChild(n, collect);
        }
        collect(
          ts.createSourceFile(
            'clauses.ts',
            proved.map((tag) => tag.slice(tag.indexOf(' ') + 1)).join(';'),
            ts.ScriptTarget.ES2022,
            true,
          ),
        );
        suggestions.push({
          file,
          line,
          column,
          name,
          clauses: proved,
          domain: domainOf(fn, 'Loop'),
          status: 'proved',
          loop: { endLine: end.line + 1, endColumn: end.character + 1, variables: [...variables] },
        });
      } else
        unsupported.push({ file, line, column, message: 'Could not verify the proposed loop annotations together' });
    }
  }
  suggestions.sort((a, b) => a.file.localeCompare(b.file) || byPlace(a, b));
  return { suggestions, unsupported };
}
