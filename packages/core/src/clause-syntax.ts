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
