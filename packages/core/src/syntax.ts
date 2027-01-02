import { applyEdits, type TextEdit } from './text-edits.js';
import { declaredNames, entryDeclaration } from './entry-value.js';
import { confusedLimit, contractEdits } from './contract-expression.js';
import { ownLimit } from './module-writes.js';
import ts from 'typescript';
import type { Diagnostic, ProofDiagnostic } from '@verifyscript/ir';
import type { LoweredMethod } from './method-lowering.js';

interface Token {
  start: number;
  end: number;
  text: string;
}
interface Edit extends TextEdit {
  clause?: string;
}
// Keep proof-only modifiers out of the executable AST. Track the exact
// declaration rather than trusting synthetic names or comments in user code.
const refinements = new WeakMap<ts.SourceFile, Map<string, string>>();
export function refinement(file: ts.SourceFile, name: string) {
  return refinements.get(file)?.get(name);
}
const modifiers = new WeakMap<ts.SourceFile, Map<number, string>>();
export function isNative(source: ts.SourceFile) {
  return modifiers.has(source);
}
/**
 * The `@lemma` tag that makes a function of a TypeScript or JavaScript file a lemma. A use in a body has a call.
 * A declaration file has no proof to check, so its functions are no lemmas.
 */
export const lemmaTag = (node: ts.Node, name: 'lemma' | 'spec' = 'lemma'): ts.JSDocTag | undefined =>
  ts.isFunctionDeclaration(node) &&
  ts.isSourceFile(node.parent) &&
  !node.parent.isDeclarationFile &&
  !isNative(node.parent)
    ? ts.getJSDocTags(node).find(({ tagName }) => tagName.text === name)
    : undefined;
export function isLemma(node: ts.Node): boolean {
  return modifiers.get(node.getSourceFile())?.get(node.getStart()) === 'lemma' || !!lemmaTag(node);
}
export function proofOnly(node: ts.Node): boolean {
  return (
    (modifiers.get(node.getSourceFile())?.has(node.getStart()) ?? false) || !!lemmaTag(node) || !!lemmaTag(node, 'spec')
  );
}
/** A Flow pragma on an isolated JavaScript module with explicit type syntax. */
export function flowSyntax(source: ts.SourceFile) {
  const pragma = ts.getLeadingCommentRanges(source.text, 0)?.some(({ pos, end, kind }) => {
    const block = kind === ts.SyntaxKind.MultiLineCommentTrivia;
    const comment = source.text.slice(pos + 2, block ? end - 2 : end);
    // Documentation can show a pragma as an example. Only a standalone
    // header line before an example or code fence selects the typed projection.
    const header = block ? comment.split(/@example\b|```|~~~/, 1)[0]! : comment;
    return /^[ \t]*\*?[ \t]*@flow(?:[ \t]+(?:strict(?:-local)?|weak))?[ \t]*$/m.test(header);
  });
  return (
    !!pragma &&
    source.statements.some(
      (s) =>
        ts.isTypeAliasDeclaration(s) || (ts.isFunctionDeclaration(s) && (!!s.type || s.parameters.some((p) => p.type))),
    )
  );
}

export interface Parsed {
  flow?: boolean;
  imports?: string[];
  isolatedTags?: Map<string, ts.JSDocTag[]>;
  /** Malformed contracts whose implementations remain available for type checking alone. */
  invalidContracts?: { name: string; other?: string; problem: Diagnostic }[];
  /** Names that the file imports, if the rewritten text leaves its imports out. */
  imported?: ReadonlySet<string>;
  /** Functions that the contracts of files read outside the program call by name. */
  dependencyCalls?: string[];
  /** Whether the source writes to a method that the text of an array calls, in code that the rewritten text leaves out. */
  replacesText?: boolean;
  /** Methods lowered from the source itself, which the rewritten text leaves out. */
  methods?: LoweredMethod[];
  /** Declarations that could not be checked, and those that call them. They reject nothing else. */
  problems?: Diagnostic[];
  /** Restore the label of a failure at a position of the source itself. */
  labeled?: (d: ProofDiagnostic) => ProofDiagnostic;
  bind: (file: ts.SourceFile) => void;
  text: string;
  original(d: ProofDiagnostic): ProofDiagnostic;
  /** The label and native text of the clause between two positions of the rewritten text. */
  written?(start: number, end: number): { clause?: string; text: string };
}
const clauses = new Set(['requires', 'ensures', 'invariant', 'decreases', 'assert']);
const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u;
const prefix = '__verifyscript_';

/**
 * Clauses are moved into the body, where a local could hide the name that a clause means. The body then needs a
 * block of its own, and this returns its closing brace. A local that repeats a parameter stays an error.
 */
function hidingBlock(tokens: Token[], clause: Token, open: number, loop: boolean): Token | undefined {
  const start = tokens.indexOf(clause);
  let header = start;
  while (header > 0 && tokens[header]!.text !== 'function') header--;
  const params = new Set(loop ? [] : tokens.slice(header + 2, start).map((t) => t.text));
  const names = new Set(tokens.slice(start, open).flatMap((t, i, all) => (all[i - 1]?.text === '.' ? [] : t.text)));
  // The result is a parameter of its clause.
  if (!loop) names.delete('result');
  let hidden = false;
  let braces = 0;
  let nested = 0;
  let declaring = false;
  for (let i = open; i < tokens.length; i++) {
    const { text } = tokens[i]!;
    if (text === '}' && --braces === 0) return hidden ? tokens[i] : undefined;
    if (text === '{') braces++;
    if (text === '(' || text === '[') nested++;
    if (text === ')' || text === ']') nested--;
    if (braces !== 1 || nested) continue;
    if (text === ';') declaring = false;
    if (text === 'const' || text === 'let') declaring = true;
    if (!declaring || !['const', 'let', ','].includes(text)) continue;
    const name = tokens[i + 1]?.text ?? '';
    if (params.has(name)) return;
    hidden ||= names.has(name);
  }
  return;
}

// Read native contract clauses at token boundaries. Keep expressions in
// TypeScript's grammar and track each edit for diagnostics in the original file.
export function parse(file: string, input: string): Parsed | Diagnostic {
  const original = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, false, ts.ScriptKind.TS);
  const scanner = ts.createScanner(ts.ScriptTarget.ES2022, true, ts.LanguageVariant.Standard, input);
  const tokens: Token[] = [];
  const edits: Edit[] = [];
  const closing: Edit[] = [];
  const erased = new Map<number, string>();
  const aliases = new Map<string, string>();
  const error = (offset: number, message: string): Diagnostic => {
    const pos = original.getLineAndCharacterOfPosition(offset);
    return { file, line: pos.line + 1, column: pos.character + 1, message };
  };
  // Track template substitutions so a `}` resumes the template text instead
  // of being read as a brace. Template text is one token, like a string.
  const braces: boolean[] = [];
  let previous: ts.SyntaxKind | undefined;
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.OpenBraceToken) braces.push(false);
    if (kind === ts.SyntaxKind.TemplateHead) braces.push(true);
    if (kind === ts.SyntaxKind.CloseBraceToken && braces.pop()) {
      kind = scanner.reScanTemplateToken(false);
      if (kind === ts.SyntaxKind.TemplateMiddle) braces.push(true);
    }
    // A slash where an expression starts begins a regular-expression literal.
    if (
      (kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) &&
      (previous === undefined ||
        previous === ts.SyntaxKind.ReturnKeyword ||
        (previous === ts.SyntaxKind.Identifier && clauses.has(tokens.at(-1)!.text)) ||
        (previous >= ts.SyntaxKind.FirstPunctuation &&
          previous <= ts.SyntaxKind.LastPunctuation &&
          ![ts.SyntaxKind.CloseParenToken, ts.SyntaxKind.CloseBracketToken, ts.SyntaxKind.CloseBraceToken].includes(
            previous,
          )))
    )
      kind = scanner.reScanSlashToken();
    previous = kind;
    const text = scanner.getTokenText();
    const start = scanner.getTokenStart();
    const literal =
      kind === ts.SyntaxKind.RegularExpressionLiteral ||
      kind === ts.SyntaxKind.StringLiteral ||
      (kind >= ts.SyntaxKind.FirstTemplateToken && kind <= ts.SyntaxKind.LastTemplateToken);
    if ((!literal && text.includes('\\')) || text.startsWith(prefix))
      return error(start, 'Reserved or escaped identifier');
    tokens.push({ start, end: scanner.getTokenEnd(), text });
  }
  // A binding named implies, such as a function, import, const or parameter, keeps
  // its own semantics. Every mention other than a plain call counts as a binding.
  const declaresImplies = tokens.some(
    (token, i) => token.text === 'implies' && (tokens[i + 1]?.text !== '(' || tokens[i - 1]?.text === 'function'),
  );
  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i]!;
    if (first.text === 'type' && tokens[i + 2]?.text === '=' && tokens[i + 4]?.text === 'where') {
      const name = tokens[i + 1].text;
      const predicate = tokens[i + 5];
      if (
        !['bigint', 'number', 'boolean', 'string'].includes(tokens[i + 3].text) ||
        !predicate ||
        !identifier.test(predicate.text) ||
        tokens[i + 6]?.text !== ';' ||
        aliases.has(name)
      )
        return error(first.start, 'Expected type Name = scalar where predicate;');
      aliases.set(name, predicate.text);
      edits.push({ start: tokens[i + 4].start, end: predicate.end, text: '' });
      i += 6;
      continue;
    }
    if (
      first.text === 'spec' ||
      first.text === 'ghost' ||
      (first.text === 'lemma' && tokens[i + 1]?.text === 'function')
    ) {
      const next = tokens[i + 1];
      const kind = first.text === 'ghost' ? 'const' : 'function';
      const exported = tokens[i - 1]?.text === 'export';
      if (
        next?.text !== kind ||
        (exported && first.text === 'ghost') ||
        ['default', 'async', 'declare'].includes(tokens[i - 1]?.text)
      )
        return error(first.start, 'Expected private ' + first.text + ' ' + kind);
      erased.set(exported ? tokens[i - 1].start : next.start, first.text);
      edits.push({ start: first.start, end: first.end, text: '' });
      continue;
    }
    if (!clauses.has(first.text)) continue;
    // Fold invariants open an arrow block: `(acc, x, i) => { invariant e; return ...; }`.
    const fold = first.text === 'invariant' && tokens[i - 1]?.text === '{' && tokens[i - 2]?.text === '=>';
    const assertion = first.text === 'assert' || fold;
    const loop =
      !fold &&
      (first.text === 'invariant' || (first.text === 'decreases' && [')', 'do'].includes(tokens[i - 1]?.text)));
    let resultType = tokens[i - 1]?.text;
    // Copy inline readonly result types into the generated ensures parameter.
    let record = false;
    if (!assertion && !loop && resultType === '}') {
      let j = i - 1;
      while (tokens[j]?.text === '}') {
        while (j >= 0 && tokens[j].text !== '{') j--;
        if (tokens[j - 1]?.text !== '|') break;
        j -= 2;
      }
      if (tokens[j - 1]?.text === ':' && tokens[j - 2]?.text === ')') {
        resultType = input.slice(tokens[j].start, tokens[i - 1].end);
        record = true;
      }
    }
    // An array result such as `: bigint[]`, `: readonly (bigint | null)[]` or `: Array<bigint>`.
    const generic = resultType === '>';
    if (!assertion && !loop && !record && (generic || (resultType === ']' && tokens[i - 2]?.text === '['))) {
      let start = generic ? i - 1 : i - 3;
      const opener = generic ? '<' : tokens[start]?.text === ')' ? '(' : undefined;
      if (opener) while (start > 0 && tokens[start]!.text !== opener) start--;
      if (generic) start--;
      if (!generic && tokens[start - 1]?.text === 'readonly') start--;
      if (tokens[start - 1]?.text === ':') {
        resultType = input.slice(tokens[start]!.start, tokens[i - 1].end);
        record = true;
      }
    }
    // A type that can also be null or undefined, such as `: int | null`.
    if (!assertion && !loop && !record && tokens[i - 2]?.text === '|') {
      let start = i - 1;
      while (tokens[start - 1]?.text === '|') start -= 2;
      const members = tokens.slice(start, i).filter((_, k) => k % 2 === 0);
      if (tokens[start - 1]?.text === ':' && members.every(({ text }) => identifier.test(text))) {
        resultType = input.slice(tokens[start]!.start, tokens[i - 1].end);
        record = true;
      }
    }
    if (
      !assertion &&
      !loop &&
      !record &&
      // The checker rejects a type that does not exist or that is unsupported.
      (!identifier.test(resultType) || tokens[i - 2]?.text !== ':')
    ) {
      return error(first.start, 'Expected a function contract after an explicit return type');
    }
    if (loop && ![')', 'do'].includes(tokens[i - 1]?.text))
      return error(first.start, 'Expected a loop invariant after while (...), for (...) or do');
    const labels = new Set<string>();
    let opening = assertion ? '' : '{ ';
    do {
      const keyword = tokens[i]!;
      const allowed = fold
        ? ['invariant']
        : assertion
          ? ['assert']
          : loop
            ? ['invariant', 'decreases']
            : ['requires', 'ensures', 'decreases'];
      if (!allowed.includes(keyword.text)) return error(keyword.start, 'Misplaced contract clause');
      const arrow = keyword.text === 'ensures' ? '(result: ' + resultType + ') => ' : '';
      let clause: string | undefined;
      if (keyword.text === 'ensures' && tokens[i + 2]?.text === ':') {
        const label = tokens[i + 1]!;
        clause = label.text;
        if (!/^[A-Za-z_]\w*$/.test(clause)) return error(label.start, 'Expected a postcondition name');
        if (labels.has(clause)) return error(label.start, 'Duplicate postcondition name: ' + clause);
        labels.add(clause);
        i += 2;
      }
      edits.push({
        start: keyword.start,
        end: tokens[i]!.end,
        clause,
        text: opening + prefix + keyword.text + '(' + arrow,
      });
      opening = '';
      let depth = 0;
      let j = i + 1;
      for (; j < tokens.length && tokens[j]!.text !== ';'; j++) {
        const token = tokens[j]!;
        if (token.text === '(') depth++;
        if (token.text === ')') depth--;
        if (
          depth < 0 ||
          (token.text === ',' && depth === 0) ||
          ['{', '}'].includes(token.text) ||
          clauses.has(token.text)
        ) {
          return error(token.start, 'Expected a contract expression ending in a semicolon');
        }
      }
      if (depth || j === i + 1 || !tokens[j])
        return error(keyword.start, 'Expected a complete contract ending in a semicolon');
      const start = tokens[i]!.end;
      for (const edit of contractEdits(input.slice(start, tokens[j]!.start), start, declaresImplies))
        edits.push({ ...edit, clause });
      edits.push({ start: tokens[j]!.start, end: tokens[j]!.start, text: ')' });
      i = j + 1;
      if (assertion && !fold) break;
    } while (clauses.has(tokens[i]?.text));
    if (assertion) {
      i--;
      continue;
    }
    const brace = tokens[i];
    if (brace?.text !== '{') return error(first.start, 'Expected a block following the contract');
    const end = hidingBlock(tokens, first, i, loop);
    edits.push({ start: brace.start, end: brace.end, text: end ? ' { ' : ' ' });
    if (end) closing.push({ start: end.start, end: end.start, text: '} ' });
  }

  edits.push(...closing);
  edits.sort((a, b) => a.start - b.start);
  const rewrite = applyEdits(input, edits);
  let text = rewrite.text;
  const end = text.length;
  text +=
    '\nimport { type int, type float64, type float32, type IncreasingBigInt, type GrowingStep, forall, exists, ' +
    [...clauses].map((name) => name + ' as ' + prefix + name).join(', ') +
    " } from '@verifyscript/core';\n";
  const reparse = () => ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let generated = reparse();
  // A module's own `old` wins, as in `annotate`.
  if (/\bold\(/.test(input) && !generated.statements.some((s) => declaredNames(s).has('old'))) {
    text += entryDeclaration(file);
    generated = reparse();
  }
  const imports: string[] = [];
  for (const node of generated.statements) {
    if (!ts.isImportDeclaration(node) || node.getStart(generated) >= end) continue;
    const specifier = node.moduleSpecifier;
    const path = ts.isStringLiteral(specifier) ? specifier.text : '';
    // A package has contracts in its declarations. See library-imports.ts.
    if (/^[^./]/.test(path) && path !== '@verifyscript/core') continue;
    if (!/^\.\.?\/.+\.vts$/.test(path)) {
      const at = specifier.getStart(generated);
      return error(origin(at)?.start ?? at, 'Expected an import from a package or a relative .vts file');
    }
    imports.push(path);
  }
  // The edit before a rewritten position, and the position in the input.
  function origin(offset: number) {
    const edit = rewrite.data(offset);
    if (edit) return { edit, start: Math.min(input.length, rewrite.origin(offset)) };
  }
  const importType = (node: ts.Node): ts.Node | undefined =>
    ts.isImportTypeNode(node) && /^'\.|^"\./.test(node.argument.getText(generated))
      ? node
      : ts.forEachChild(node, importType);
  const inline = importType(generated);
  if (inline) {
    const at = inline.getStart(generated);
    return error(
      origin(at)?.start ?? at,
      "Import the type at the top of the file, as in import type { T } from './file.vts'",
    );
  }
  const parsed: Parsed = {
    imports,
    text,
    written: (start, end) => {
      const from = origin(start)!;
      return { clause: from.edit.clause, text: input.slice(from.start, origin(end)!.start) };
    },
    bind(source) {
      let delta = 0,
        index = 0;
      const positions = new Map<number, string>();
      for (const [pos, kind] of erased) {
        while (index < edits.length && edits[index].end <= pos) {
          const edit = edits[index++];
          delta += edit.text.length - (edit.end - edit.start);
        }
        positions.set(pos + delta, kind);
      }
      modifiers.set(source, positions);
      refinements.set(source, aliases);
    },
    original(d) {
      const from = origin(generated.getPositionOfLineAndCharacter(d.line - 1, d.column - 1));
      if (!from) return { ...d, file };
      return { ...d, ...error(from.start, d.message), ...(from.edit.clause && { clause: from.edit.clause }) };
    },
  };
  // Clauses no longer mention the limits here, so look for them in the input.
  const limit = ownLimit(generated, input);
  if (!limit) return parsed;
  const { line, character } = generated.getLineAndCharacterOfPosition(limit.getStart());
  return parsed.original({ file, line: line + 1, column: character + 1, message: confusedLimit(limit.text) });
}

// Limit native type lookup to class trees selected by the ordinary checker. In particular,
// never treat a TypeScript JSDoc type as a checked annotation.
interface ClassTree {
  annotations: ReadonlyMap<number, ts.TypeNode>;
  origin: (offset: number) => number;
}
const classTrees = new WeakMap<ts.SourceFile, ClassTree>();
export function typedClassTree(
  source: ts.SourceFile,
  annotations: ClassTree['annotations'],
  origin: ClassTree['origin'] = (offset) => offset,
) {
  classTrees.set(source, { annotations, origin });
  return source;
}

function typedMember(node: ts.Node, type: ts.TypeNode | undefined) {
  if (!type) return;
  const tree = classTrees.get(node.getSourceFile());
  if (!tree) return;
  const checked = tree.annotations.get(tree.origin(type.getStart()));
  // Keep local nodes for type queries in the program with the inserted contracts.
  // An expanded alias instead points to its declared primitive.
  return checked && checked.kind !== type.kind ? checked : type;
}

/** The type in the comment of a declaration. TypeScript reads one only in JavaScript, so it can be wrong elsewhere. */
export const commentType = (node: ts.Node) =>
  node.flags & ts.NodeFlags.JavaScriptFile
    ? ts.getJSDocType(node)
    : ts.isParameter(node) || ts.isPropertyDeclaration(node)
      ? typedMember(node, node.type)
      : undefined;

/** The same for the result of a function. */
export const commentReturnType = (node: ts.Node) =>
  node.flags & ts.NodeFlags.JavaScriptFile
    ? ts.getJSDocReturnType(node)
    : ts.isFunctionLike(node)
      ? typedMember(node, node.type)
      : undefined;
