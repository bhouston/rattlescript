import ts from 'typescript';

/** All offsets in the tree include one opening parenthesis before the original text. */
export interface ClauseSyntax {
  text: string;
  source: ts.SourceFile;
  diagnostics: readonly ts.Diagnostic[];
}

// A tag can be visited first by the check for name conflicts, then by validation and rewriting.
// Keep the tree only as long as the host file lives. A different normalization needs a fresh parse.
const clauses = new WeakMap<ts.JSDocTag, ClauseSyntax>();

export function clauseSyntax(text: string, tag?: ts.JSDocTag): ClauseSyntax {
  const known = tag && clauses.get(tag);
  if (known?.text === text) return known;
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  const { parseDiagnostics: diagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  const clause = { text, source, diagnostics };
  if (tag) clauses.set(tag, clause);
  return clause;
}

// Implication is syntax inside a proof clause. Lower it before type checking so
// a guard narrows the consequent just as it does in an ordinary disjunction.
// Process call nodes, not text matches, to handle nested calls and commas.
export function implicationEdits({ text, source, diagnostics }: ClauseSyntax, base: number) {
  const edits: { start: number; end: number; text: string }[] = [];
  if (!text.includes('implies') || diagnostics.length) return edits;
  function replace(node: ts.Node, replacement: string) {
    edits.push({ start: base + node.getStart() - 1, end: base + node.end - 1, text: replacement });
  }
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'implies' &&
      !node.questionDotToken &&
      !node.typeArguments &&
      node.arguments.length === 2 &&
      !node.arguments.hasTrailingComma &&
      !node.arguments.some(ts.isSpreadElement)
    ) {
      // implies(a,b) becomes (!(a)||(b)). Keep the actual negation for NaN.
      const comma = node
        .getChildren()
        .find((child) => child.kind === ts.SyntaxKind.SyntaxList)!
        .getChildren()[1]!;
      replace(node.expression, '(!');
      visit(node.arguments[0]);
      replace(comma, ')||(');
      visit(node.arguments[1]);
      replace(node.getLastToken()!, '))');
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return edits;
}

/** Lower only implication so the generated-input worker can evaluate the clause in JavaScript. */
export function lowerImplications(text: string): string {
  if (!text.includes('implies')) return text;
  let result = text;
  for (const edit of implicationEdits(clauseSyntax(text), 0).toReversed())
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return result;
}
