import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import type { Location, ProofReport } from '@verifyscript/ir';
import { typescriptFile } from './extensions.js';
import { location } from './unsupported.js';
import { commentType } from './syntax.js';

/** Result of checking one proposed JavaScript contract. */
export interface PropertySuggestion {
  /** Source file containing the declaration. */
  file: string;
  /** Function or method under review. */
  name: string;
  /** Proposed contract expression. */
  property: string;
  /** Input conditions used to check the property. */
  domain: string;
  /** Outcome of checking the candidate: `inconclusive` if the solver could not decide, `unsupported` if the code never reached it. */
  status: 'proved' | 'refuted' | 'inconclusive' | 'unsupported';
  /** Explanation when verification cannot establish the property. */
  reason?: string;
  /** Model values that violate the candidate. */
  counterexample?: Record<string, string>;
}

/** A candidate contract returned by a {@link PropertySuggester}. */
export interface PropertyProposal {
  /** JSDoc `@ensures` expression, or a prose description when `relational` is set. */
  property: string;
  /** Input conditions under which the property is claimed. */
  domain: string;
  /** Needs a separate harness. The proposal is reported as unsupported without a solver check. */
  relational?: boolean;
  /** Optional `@requires` expression for a bounded probe. A probe can only refute the property. */
  probe?: string;
}

/** Syntax facts about one function or method, passed to each {@link PropertySuggester}. */
export interface PropertySuggesterInput {
  /** The declaration under review. It always has a body and only plain identifier parameters. */
  node: ts.MethodDeclaration | ts.FunctionDeclaration;
  /** Enclosing class name, or an empty string for a top-level function. */
  owner: string;
  /** Declared function or method name. */
  name: string;
  /** Parameter names in declaration order. */
  params: readonly string[];
  /** Whether every parameter has a JSDoc `number` or VerifyScript numeric type. */
  numeric: boolean;
  /** Every identifier that appears in the body. */
  identifiers: ReadonlySet<string>;
  /** Expressions assigned through an element access, such as `array` in `array[i] = x`. */
  writes: ReadonlySet<string>;
}

/**
 * Proposes candidate contracts for one declaration. VerifyScript checks each
 * proposal independently and never edits the source file.
 */
export type PropertySuggester = (input: PropertySuggesterInput) => PropertyProposal[];

/**
 * Default suggester. For each parameter written by index, proposes that every
 * cell outside the intended write span keeps its old value. This is relational
 * and reported as unsupported until a harness specifies the span.
 */
export const writeSpanSuggester: PropertySuggester = ({ params, writes }) =>
  params
    .filter((p) => writes.has(p))
    .map((p) => ({
      property: `Every cell of ${p} outside the intended write span retains its old value`,
      domain: 'Specify the intended span and a bounded buffer, SameValue',
      relational: true,
    }));

type Declaration = ts.MethodDeclaration | ts.FunctionDeclaration;

function proposals(node: Declaration, owner: string, suggesters: readonly PropertySuggester[]): PropertyProposal[] {
  if (
    !node.body ||
    !node.name ||
    !ts.isIdentifier(node.name) ||
    node.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken)
  )
    return [];
  const identifiers = new Set<string>();
  const writes = new Set<string>();
  function visit(n: ts.Node) {
    if (ts.isIdentifier(n)) identifiers.add(n.text);
    if (
      ts.isBinaryExpression(n) &&
      ts.isElementAccessExpression(n.left) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      writes.add(n.left.expression.getText());
    ts.forEachChild(n, visit);
  }
  visit(node.body);
  const input: PropertySuggesterInput = {
    node,
    owner,
    name: node.name.text,
    params: node.parameters.map((p) => p.name.getText()),
    numeric: node.parameters.every((p) => {
      const type = commentType(p);
      if (type?.kind === ts.SyntaxKind.NumberKeyword) return true;
      try {
        return !!jsdocNumericName(type);
      } catch {
        // A shadowed numeric name is a user-defined type.
        return false;
      }
    }),
    identifiers,
    writes,
  };
  return suggesters.flatMap((suggest) => suggest(input));
}

function refutation(report: ProofReport, label: string) {
  const error = report.diagnostics[0];
  if (error?.clause === label && !error.abstract && error.kind === 'postcondition') return error.counterexample;
}

export async function inspectProperties(
  file: string,
  input: string,
  check: (source: string) => Promise<ProofReport>,
  suggesters: readonly PropertySuggester[] = [writeSpanSuggester],
) {
  const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  const results: (PropertySuggestion & Location)[] = [];
  for (const stmt of source.statements) {
    const owner = ts.isClassDeclaration(stmt) ? stmt.name?.text : '';
    for (const node of ts.isClassDeclaration(stmt) ? stmt.members : [stmt]) {
      if (owner === undefined || (!ts.isMethodDeclaration(node) && !ts.isFunctionDeclaration(node))) continue;
      const name = (owner ? owner + '.' : '') + node.name?.getText();
      const tag = ts.getJSDocTags(node).at(-1);
      for (const { property, domain, relational, probe } of proposals(node, owner, suggesters)) {
        const base = { ...location(node), file, name, property, domain };
        if (relational || (!tag && !typescriptFile.test(file))) {
          results.push({
            ...base,
            status: 'unsupported',
            reason: relational ? 'Requires a separate harness' : 'Missing JSDoc types',
          });
          continue;
        }
        const offset = tag ? tag.parent.end - 2 : node.getStart();
        let label = 'suggestedProperty';
        while (input.includes(label)) label += '_';
        const clause = '@ensures ' + label + ': ' + property;
        const insert = (tags: string) =>
          input.slice(0, offset) + (tag ? '\n * ' + tags + '\n ' : '/** ' + tags + ' */\n') + input.slice(offset);
        const candidate = insert(clause);
        // A bounded probe can only refute. A proof always uses the original domain.
        if (probe) {
          const witness = await check(insert('@requires ' + probe + '\n * ' + clause));
          const counterexample = refutation(witness, label);
          if (counterexample) {
            results.push({ ...base, status: 'refuted', counterexample });
            continue;
          }
        }
        const report = await check(candidate);
        const error = report.diagnostics[0];
        const counterexample = refutation(report, label);
        if (!error && report.verified.includes(name)) results.push({ ...base, status: 'proved' });
        else if (counterexample) results.push({ ...base, status: 'refuted', counterexample });
        else
          results.push({
            ...base,
            // An error without a kind stopped the check before the solver.
            status: error && !error.kind ? 'unsupported' : 'inconclusive',
            reason: error?.message ?? 'No verification result',
          });
      }
    }
  }
  return results;
}
