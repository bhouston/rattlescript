import { bindingsFrom, scopeOf } from './scopes.js';
import { contains, stableModuleVar } from './var-scope.js';
import { clauseSyntax } from './clause-syntax.js';
import { callbackAlias, callbackTags } from './callback-contract.js';
import { notificationTag } from './notifications.js';
import type { MethodFields } from './field-access.js';
import {
  bodyClause,
  bare,
  bodyComments,
  bodyProblem,
  bodyTags,
  clauseNames,
  listEnd,
  literalAtSigns,
  confusedLimit,
  contractEdits,
  expressionExpected,
  inBody,
  loopMarkers,
  normalizeClause,
  operations,
  quantifierEdits,
  quantifiers,
  strayTag,
  tagExpression,
  trustedBody,
  type BodyComment,
  hasContractTag,
} from './contract-expression.js';
import ts from 'typescript';
import { flowSyntax, lemmaTag, commentReturnType } from './syntax.js';
import { typescriptFile, methodFile } from './extensions.js';
import { declaredNames, entryDeclaration, nativeCall, snapshotCall } from './entry-value.js';
// oxlint-disable-next-line import/no-cycle -- the verifier stages call each other; breaking the cycle needs a redesign
import { isolate } from './isolated.js';
import type { Diagnostic, ProofDiagnostic } from '@verifyscript/ir';
import { errorChecks } from '@verifyscript/ir';
import { boundNames } from './jsdoc-numeric.js';
import { isAsync, isGenerator, givesPromise, promised, yielded } from './lower-await.js';
import type { MethodSources } from './method-source.js';
import { classInvariants } from './methods.js';
import { sequenceRelations } from './lower-sequences.js';
import { viewRelations } from './lower-views.js';
import { boundArrow, implementation, namedNamespaces, overloaded } from './module-scope.js';
import { copyObjectMethods } from './object-methods.js';
import { ownCall, ownFunction, ownLimit } from './module-writes.js';
import type { Parsed } from './syntax.js';
import { fail, findJsx } from './unsupported.js';
import { literalValue } from './untrusted.js';

const markers = new Set(['requires', 'ensures', 'decreases']);
/** In the order of their calls in the body. */
const methodMarkers = new Set([...markers, 'snapshot']);
const prefix = '__verifyscript_js_';
/** The method that {@link methodContracts} adds to the end of a class for its invariants. */
export const invariantMethod = prefix + 'invariants';
const isSnapshot = (tag: ts.JSDocTag) => tag.tagName.text === 'snapshot';
/** The clauses of a top-level function. Without a postcondition nothing reads a snapshot, and other tools have the tag. */
function contractOf(node: ts.Node) {
  const tags = ts.getJSDocTags(node).filter((tag) => markers.has(tag.tagName.text) || isSnapshot(tag));
  return tags.some(({ tagName }) => tagName.text === 'ensures') ? tags : tags.filter((tag) => !isSnapshot(tag));
}
/** A function or method with a contract, and the node that has its comment. */
interface Contracted {
  node: ts.Node;
  name: string;
  /** Absent for a class, whose invariants go into a method of their own. */
  fn?:
    | ts.FunctionDeclaration
    | ts.ArrowFunction
    | ts.MethodDeclaration
    | ts.AccessorDeclaration
    | ts.ConstructorDeclaration;
  /** Set for a comment in the body of a function instead of its contract. */
  comment?: BodyComment;
}
/** The names that inserted contract calls use. A module's own `forall` or `exists` wins. */
export const contractImports = (bound: (name: string) => boolean) =>
  [
    ...[...markers, 'invariant', 'assert', 'lemma'].map((name) => name + ' as ' + prefix + name),
    ...[...operations, ...errorChecks].filter((name) => !bound(name)),
  ].join(', ');

/** Whether a position is in a clause from a comment. JavaScript never runs it, so `x!` is allowed there. */
export const inClause = (node: ts.Node, offset: number): boolean =>
  (ts.isCallExpression(node) && node.expression.getText().startsWith(prefix)) ||
  !!ts.forEachChild(node, (child) => child.pos <= offset && offset < child.end && inClause(child, offset));

/**
 * Whether a position is in a `@param` tag of a comment that a later comment of the same declaration replaces.
 * TypeScript and the lowering read only the last comment, so nothing has that type.
 */
export const inReplacedParam = (node: ts.Node, offset: number): boolean => {
  const inside = ({ pos, end }: ts.Node) => pos <= offset && offset < end;
  const { jsDoc = [] } = node as ts.Node & { jsDoc?: ts.JSDoc[] };
  return (
    jsDoc.slice(0, -1).some((doc) => doc.tags?.some((tag) => ts.isJSDocParameterTag(tag) && inside(tag))) ||
    !!ts.forEachChild(node, (child) => inside(child) && inReplacedParam(child, offset))
  );
};

const permissions = ['snapshot', 'reads', 'writes', 'preserves'];
const everyTag =
  /@(requires|ensures|decreases|invariant|assert|lemma|spec|snapshot|reads|writes|preserves|numeric|structural)\b/g;

/** The names that the clauses of a function use, with the name of the function itself. */
function contractNames(node: ts.Node, own: string) {
  const names = new Set([own]);
  for (const tag of ts.getJSDocTags(node))
    if ((contractTags.includes(tag.tagName.text) || tag.tagName.text === 'snapshot') && typeof tag.comment === 'string')
      for (const [name] of tag.comment.matchAll(/(?<![\w$.])[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) names.add(name);
  // The result is a parameter of its clause.
  names.delete('result');
  return names;
}

/** Whether a local of the body hides one of the names. A local that repeats a parameter stays an error. */
function hides(body: ts.Block, params: Set<string>, names: Set<string>) {
  const locals = body.statements.flatMap((s) =>
    ts.isVariableStatement(s)
      ? s.declarationList.declarations.flatMap((d) => boundNames(d.name).map(({ text }) => text))
      : (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name
        ? [s.name.text]
        : [],
  );
  return locals.some((name) => names.has(name)) && !locals.some((name) => params.has(name));
}

/** The contract tag that `name` spells, ignoring case and one wrong, missing, extra or swapped letter. */
function intended(name: string, tags: Iterable<string>): string | undefined {
  const a = name.toLowerCase();
  // Real words that other tools use as tags.
  if (a === 'required' || a === 'asset' || a === 'trustee') return;
  for (const b of tags) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (
      a === b ||
      a.slice(i + 1) === b.slice(i) ||
      a.slice(i) === b.slice(i + 1) ||
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    )
      return b;
  }
}
const contractTags = [...markers, 'invariant', 'assert', 'lemma'];
const knownTags = [...contractTags, 'spec', 'trusted', 'fresh'];
/** Every tag that a check reads. */
const directives = [...knownTags, ...permissions, 'numeric', 'structural', 'scalar', 'pure'];
const directiveWord = new RegExp('@(?:' + directives.join('|') + ')\\b', 'i');

const commentKeyword = /(?<=^(?:\/\/\s*|\/?[\s*]*))@(\w+)(?![\w-])/gm;

type Recovery = 'trailing' | 'attached' | 'either';
interface IgnoredTag {
  offset: number;
  message: string;
  recovery: Recovery;
}
const unknownTag = (name: string, suggestion: string) =>
  'Unknown contract tag @' + name + '. Did you mean @' + suggestion + '?';

/**
 * Find the contract tags that no checker reads because they are misspelled or sit
 * in an ordinary comment. Its author would take a passing file for a proof.
 */
export function ignoredTags(source: ts.SourceFile): IgnoredTag[] {
  const { text } = source;
  const found: IgnoredTag[] = [];
  function comment(start: number, end: number) {
    const jsdoc = text.startsWith('/**', start);
    // Only a tag that starts its line. Commented-out JSDoc in `//` lines has a `*` first.
    for (const match of text.slice(start, end).matchAll(commentKeyword)) {
      const name = match[1]!;
      // Userscript metadata uses @require in ordinary comments. Other near misses of
      // preconditions and postconditions must not make an unchecked clause look proved.
      const tag = jsdoc
        ? intended(name, knownTags)
        : (knownTags.find((t) => t === name) ??
          (name === 'require' ? undefined : intended(name, ['requires', 'ensures'])));
      if (!tag || (jsdoc && name === tag)) continue;
      // A detached dependency note can start with @requires and a package name.
      // Keep reporting anything that parses as an expression or sits against a declaration.
      if (
        !jsdoc &&
        name === 'requires' &&
        text.startsWith('//', start) &&
        /^[ \t]*\r?\n[ \t]*\r?\n/.test(text.slice(end))
      ) {
        const note = text.slice(start + match.index + name.length + 1, end).trim();
        if (/^[\w.-]+,\s+/.test(note)) {
          const parsed = ts.createSourceFile('note.js', '(' + note + ')', ts.ScriptTarget.ESNext);
          if ((parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length)
            continue;
        }
      }
      const message =
        name === tag
          ? 'Contract tag @' + name + ' is ignored in an ordinary comment. Use a JSDoc comment that starts with /**'
          : unknownTag(name, tag);
      found.push({ offset: start + match.index, message, recovery: name === tag ? 'trailing' : 'either' });
    }
  }
  // Walk parsed tokens so that strings, templates and regex literals are not read as comments.
  (function visit(node: ts.Node) {
    if (ts.isJSDoc(node)) return;
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(text, node.getFullStart(), comment);
      ts.forEachTrailingCommentRange(text, node.end, comment);
    } else node.getChildren(source).forEach(visit);
  })(source);
  return found;
}

const lineBreak = /\r\n|[\n\r\u2028\u2029]/;
/** Tags whose text is prose, where TypeScript reads no type. The second group has none only without a brace. */
const proseTag =
  /^(?:example|remarks|see|deprecated|description|summary|privateRemarks|note|todo|typeParam)$|^(?:param|returns?|throws)$/;
const typed = /^(?:param|returns?|throws)$/;

/** The lines of a comment that are inside a fenced example, if every fence of the comment has its closing one. */
function fencedLines(lines: readonly string[]) {
  const fenced = new Map<number, number>();
  let open: { at: number; fence: string } | undefined;
  for (const [at, line] of lines.entries()) {
    const [, fence, info] = /^[\s*]*(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line) ?? [];
    if (!fence) continue;
    if (!open) open = { at, fence };
    else if (fence.startsWith(open.fence)) {
      // This looks like the start of another example, so the first one can have lost its end.
      if (info!.trim()) return new Map<number, number>();
      fenced.set(open.at, at);
      open = undefined;
    }
  }
  return open ? new Map<number, number>() : fenced;
}

/** The code spans of one line. Without a clear pair for every backtick, with the code right next to it, there are none. */
function codeSpans(line: string): { start: number; end: number }[] {
  if (line.includes('\\`')) return [];
  const spans: { start: number; end: number }[] = [];
  const rest = line.replaceAll(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (span, _, start: number) => {
    // A space belongs there only before a backtick that is code.
    if (/^`+\s(?!`)|(?<!`)\s`+$/.test(span)) return span;
    spans.push({ start, end: start + span.length });
    return '';
  });
  return rest.includes('`') ? [] : spans;
}

/**
 * The offsets of the `@` of each contract tag that a comment only shows, in a code span or a fenced example.
 * Where the Markdown leaves a doubt, the tag is a real one: a code span ends on its line, and the text of a contract
 * tag or of a tag with a type has no examples, because a template literal there looks like one.
 */
function shownTags(comment: string): number[] {
  const shown: number[] = [];
  const lines = comment.split(lineBreak);
  const fences = fencedLines(lines);
  let offset = 0;
  let prose = true;
  let until = -1;
  for (const [at, line] of lines.entries()) {
    const fenced = at < until;
    const end = fenced ? undefined : fences.get(at);
    if (end !== undefined && prose) until = end;
    const spans = codeSpans(line);
    for (const { 0: tag, 1: name, index } of line.matchAll(/@(\w+)/g)) {
      const directive = intended(name!, directives);
      if (prose && (fenced || spans.some((s) => s.start < index && index < s.end))) {
        if (directive) shown.push(offset + index);
        continue;
      }
      if (line[index - 1] === '{') continue;
      const first = /^(?:\/\*\*)?[\s*]*$/.test(line.slice(0, index));
      // TypeScript can read a type after the name of a parameter too, also on the next line.
      const text = comment.slice(offset + index + tag.length).split(/[\n\r\u2028\u2029][\s*]*@/, 1)[0]!;
      const plain = !directive && proseTag.test(name!) && !(typed.test(name!) && text.includes('{'));
      prose = plain && (prose || first);
    }
    offset += line.length;
    offset += lineBreak.exec(comment.slice(offset, offset + 2))?.[0].length ?? 0;
  }
  return shown;
}

/**
 * The text of a file without the `@` of the contract tags that its comments only show in a code span or a fenced
 * example, so that no check reads them as tags. Every offset stays the same.
 */
export function withoutExamples(source: ts.SourceFile): string | undefined {
  const { text } = source;
  const examples = /`|~~~/.test(text) && directiveWord.test(text);
  const paths = text.includes('@/');
  if (!examples && !paths) return;
  const slashes = new Set<number>();
  const shown = new Set<number>();
  const single = new Map<number, number>();
  const comment = (start: number, end: number, kind: ts.CommentKind) => {
    if (!examples) return;
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia) single.set(start, end);
    else for (const at of shownTags(text.slice(start, end - 2))) shown.add(start + at);
  };
  const markup: ts.Node[] = [];
  (function visit(node: ts.Node) {
    if (ts.isJSDoc(node)) {
      // Keep a path on its own line separate from a preceding clause. Give the
      // empty tag an inert name without changing a string or a type annotation.
      if (paths)
        for (const tag of node.tags ?? []) {
          if (tag.tagName.text || !/^@\/[\w.-]/.test(text.slice(tag.pos, tag.pos + 3))) continue;
          if (/(?:^\/\*\*|[\r\n\u2028\u2029])[ \t*]*$/.test(text.slice(node.pos, tag.pos))) slashes.add(tag.pos + 1);
        }
      return;
    }
    if (ts.isJsxText(node)) markup.push(node);
    else if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(text, node.getFullStart(), comment);
      ts.forEachTrailingCommentRange(text, node.end, comment);
    } else node.getChildren(source).forEach(visit);
  })(source);
  // A fenced example can span a continuous run of line comments. Keep the
  // offsets of their text and never join across code or a blank line.
  let from = 0;
  let until = 0;
  function finish() {
    const lines = text.slice(from, until);
    if (lines.includes('@') && /```|~~~/.test(lines)) {
      const run = lines.replace(/^([ \t]*)\/\//gm, '$1  ');
      for (const at of shownTags(run)) shown.add(from + at);
    }
  }
  for (const [start, end] of [...single].sort(([a], [b]) => a - b)) {
    if (!until || !/^(?:\r\n|[\n\r\u2028\u2029])[ \t]*$/.test(text.slice(until, start))) {
      finish();
      from = start;
    }
    until = end;
  }
  finish();
  // Text between two JSX tags has no comments.
  const offsets = [...shown].filter((at) => !markup.some(({ pos, end }) => pos <= at && at < end));
  if (!offsets.length && !slashes.size) return;
  const chars = text.split('');
  for (const at of slashes) {
    chars[at] = '_';
    // End the name here. Otherwise @/ensures would look like a misspelling.
    chars[at + 1] = ' ';
  }
  for (const at of offsets) chars[at] = ' ';
  return chars.join('');
}

/** Find what is wrong with each `@trusted` tag. */
function trustedProblems(source: ts.SourceFile, reject: (offset: number, message: string) => void) {
  const { text } = source;
  const attached = new Set<number>();
  const candidates = source.statements.flatMap((s): (ts.Statement | ts.MethodDeclaration)[] =>
    ts.isClassDeclaration(s) && s.name ? s.members.filter(ts.isMethodDeclaration) : [s],
  );
  for (const node of candidates) {
    const fn = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ? node : boundArrow(node)?.fn;
    if (!fn || !trustedBody(node)) continue;
    const tags = ts.getJSDocTags(node);
    const own = tags.filter(({ tagName }) => tagName.text === 'trusted').map((tag) => tag.getStart());
    const at = own[0]!;
    own.forEach((offset) => attached.add(offset));
    // TypeScript also reads a mention in the middle of a sentence as a tag.
    if (!/(?:^|\n)[ \t]*(?:\/\*\*)?[\s*]*$/.test(text.slice(node.pos, at)))
      reject(at, 'Write @trusted at the start of a line of the comment');
    if (!tags.some(({ tagName }) => tagName.text === 'requires' || tagName.text === 'ensures'))
      reject(at, 'A function with @trusted needs a contract to trust. Add @requires or @ensures');
    if (!fn.type && !commentReturnType(node))
      reject(
        at,
        `A function with @trusted needs a declared result type, because its body is not read. ${typescriptFile.test(source.fileName) ? 'Write it after the parameters' : 'Add @returns with a type'}`,
      );
    for (const tag of [...tags.filter(({ tagName }) => tagName.text === 'decreases'), ...bodyTags(node)])
      reject(
        tag.getStart(),
        `The body of a function with @trusted is not checked, so @${tag.tagName.text} has no effect here. Remove it`,
      );
  }
  const comment = (start: number, end: number) => {
    if (!text.startsWith('/**', start)) return;
    for (const { index } of text.slice(start, end).matchAll(/(?<=^\/?[\s*]*)@trusted(?![\w-])/gm))
      if (!attached.has(start + index)) reject(start + index, trustedElsewhere);
  };
  (function visit(node: ts.Node) {
    if (ts.isJSDoc(node)) {
      for (const { tagName } of node.tags ?? [])
        if (tagName.text === 'trusted' && !attached.has(tagName.pos - 1)) reject(tagName.pos - 1, trustedElsewhere);
      return;
    }
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(text, node.getFullStart(), comment);
      ts.forEachTrailingCommentRange(text, node.end, comment);
    } else node.getChildren(source).forEach(visit);
  })(source);
}
const trustedElsewhere =
  '@trusted is supported only in the last JSDoc comment before a top-level function or method with a body, or a const with an arrow function, in a TypeScript or JavaScript file';

const predicate = ts.SyntaxKind.TypePredicate;
/** Insert the clauses of each contract as calls at the start of the body, and map positions back. */
function insertClauses(
  file: string,
  input: string,
  functions: readonly Contracted[],
  projected: boolean | 'flow' = false,
) {
  const spans: {
    start: number;
    end: number;
    tag: number;
    expression: number;
    origin: number;
    length: number;
    edits: ReturnType<typeof contractEdits>;
  }[] = [];
  let cursor = 0;
  let text = '';
  // Generated text around a concise arrow body maps to one source position.
  function wrap(inserted: string, origin: number) {
    const start = text.length;
    text += inserted;
    spans.push({ start, end: text.length, tag: origin, expression: start, origin, length: 0, edits: [] });
  }
  // Bodies that need text at their end.
  const open: { end: number; text: string }[] = [];
  function close(until: number) {
    while (open.length && open.at(-1)!.end <= until) {
      const last = open.pop()!;
      text += input.slice(cursor, last.end);
      cursor = last.end;
      wrap(last.text, cursor);
    }
  }
  const items = functions.flatMap((item) => [
    item,
    ...(item.fn ? bodyComments(item.node) : []).map((comment): Contracted => ({
      node: comment.node,
      name: '',
      comment,
    })),
  ]);
  for (const { node, name, fn, comment } of items) {
    const loop = comment?.loop;
    const body = loop?.statement ?? comment?.callback?.body ?? fn?.body;
    const cls = ts.isClassDeclaration(node) ? node : undefined;
    const method = !comment && (!fn || ts.isClassElement(fn));
    const concise = body && !ts.isBlock(body) ? body : undefined;
    const params = new Set(fn?.parameters.flatMap((p) => boundNames(p.name).map(({ text }) => text)));
    // Clauses are inserted into the body, where a local could hide the name that a clause means.
    const block = body && ts.isBlock(body) && hides(body, params, contractNames(node, name)) ? body : undefined;
    // A statement that is a whole branch goes into braces with the calls of the comment before it, and so stays in it.
    const branch = comment && !loop && !comment.callback && !comment.end && bare(node);
    let wrapped = false;
    const tags = cls
      ? classInvariants(cls)
      : (comment?.tags ??
        (method
          ? ts.getJSDocTags(node).filter((tag) => methodMarkers.has(tag.tagName.text) && !notificationTag(tag))
          : contractOf(node)));
    // Postconditions can use any snapshot. Keep the order of the entry clauses.
    if (method || loop || tags.some(isSnapshot)) {
      const order = loop ? loopMarkers : [...methodMarkers];
      const rank = (tag: ts.JSDocTag) =>
        loop ? order.indexOf(tag.tagName.text) : Number(tag.tagName.text === 'ensures');
      tags.sort((a, b) => rank(a) - rank(b));
    }
    for (const tag of tags) {
      const kind = cls ? 'requires' : tag.tagName.text;
      const after = input.slice(tag.tagName.end, tag.end);
      // A declaration clause can continue on another line. Keep the start on the tag's line,
      // and the width of each line break and decoration for the map back to the source.
      const continued =
        !method &&
        !comment &&
        (kind === 'requires' || kind === 'ensures') &&
        typeof tag.comment === 'string' &&
        /^[ \t]+\S/.test(after) &&
        lineBreak.test(after.trim());
      const raw = comment || continued ? bodyClause(tag) : after;
      const value = comment || continued ? raw.trim() : typeof tag.comment === 'string' ? tag.comment.trim() : '';
      const assigned = kind === 'snapshot' ? (/^[A-Za-z_]\w*\s*=(?!=)\s*/.exec(value)?.[0] ?? '') : '';
      let clause = clauseSyntax(normalizeClause(value.slice(assigned.length)), tag);
      const leading = /^[ \t]+/.exec(raw)?.[0] ?? '';
      if (
        !leading ||
        !raw.startsWith(value, leading.length) ||
        !tagExpression(clause) ||
        (kind === 'snapshot' && !assigned)
      ) {
        if (!method && !comment) return { malformed: tag };
        // Lowering rejects a call without an argument, and with it only this method.
        clause = clauseSyntax('');
      }

      const expr = clause.text;
      const at = body
        ? body.getStart() + (concise ? 0 : 1)
        : !comment
          ? node.end - 1
          : comment.end
            ? listEnd(node)
            : node.getStart();
      // An assertion at the end of a block stays inside the braces that are added for a body with a hiding local.
      close(comment?.end ? at - 1 : at);
      text += input.slice(cursor, at);
      cursor = at;
      if (cls && !wrapped) wrap(';' + invariantMethod + '() {', at);
      if ((concise || branch) && !wrapped) wrap('{', at);
      wrapped = true;
      const start = text.length;
      text += (assigned && 'const ' + assigned) + prefix + kind + '(';
      if (kind === 'ensures' && expr) {
        // A parameter or a hoisted var can hide the function, even after the
        // block around the original body moves lexical bindings out of the way.
        const hidden =
          !!fn &&
          !!body &&
          !method &&
          bindingsFrom(name, fn, body).some((id) => ts.isVariableDeclaration(id.parent) && scopeOf(id) === fn);
        // Outside of a generic function its type parameters are unknown.
        const written = fn?.type ?? commentReturnType(node);
        const generic =
          !method && fn && ts.getEffectiveTypeParameterDeclarations(fn).length > 0 && written?.kind !== predicate;
        // The type of an overloaded function has the results of its overloads, and they are not checked. The type of a
        // constant can have a wider result than its function.
        const hasOverloads = !method && overloaded(node);
        const own = hasOverloads || (!method && !!fn && ts.isVariableDeclaration(fn.parent) && !!fn.parent.type);
        const declared = (method || generic || own || hidden || params.has(name)) && written;
        // An overload or a hidden name with no declared result needs unknown in the marker. Lowering reads
        // the inferred result of the implementation itself.
        let resultType = declared
          ? own && declared.kind === predicate
            ? 'boolean'
            : declared.getText()
          : hasOverloads || hidden
            ? 'unknown'
            : 'ReturnType<typeof ' + name + '>';
        // The contract of an async function describes the value that its promise is fulfilled with, and that of an async
        // generator each value that it yields. The lowering rejects a generator without a type. A synchronous function can instead describe the promise object itself.
        if (fn && isGenerator(fn)) resultType = (written && yielded(written)?.getText()) ?? 'any';
        // Package declarations temporarily have an empty body while their clauses are inserted.
        else if (
          method
            ? isAsync(node)
            : fn &&
              (givesPromise(fn) ||
                (written && promised(written) && fn.body && ts.isBlock(fn.body) && !fn.body.statements.length))
        )
          resultType = 'Awaited<' + resultType + '>';
        text +=
          projected === 'flow' || typescriptFile.test(file)
            ? '(result: ' + resultType + ') => '
            : '/** @param {' + resultType + '} result */ (result) => ';
      }
      // `assert` narrows the types after it. Without that, the comment cannot hide a type error.
      if (kind === 'assert') text += '(';
      const end = kind === 'assert' ? ') ? true : false);' : ');';
      const expression = text.length;
      const edits = [...contractEdits(clause), ...(projected ? quantifierEdits(clause, prefix) : [])].toSorted(
        (a, b) => a.start - b.start,
      );
      let from = 0;
      for (const edit of edits) {
        text += expr.slice(from, edit.start) + edit.text;
        from = edit.end;
      }
      text += expr.slice(from) + end;
      spans.push({
        start,
        end: text.length,
        tag: tag.getStart(),
        expression,
        origin: tag.tagName.end + leading.length + assigned.length,
        length: text.length - expression - end.length,
        edits,
      });
    }
    // Nothing says which of the two the engine takes, so the contract has to hold for both.
    const native =
      !comment && wrapped && body && !concise && fn && ts.isArrowFunction(fn) ? replacedNative(fn) : undefined;
    if (native !== undefined) {
      const args = fn!.parameters.map((p) => p.name.getText()).join(', ');
      wrap(`if (${nativeCall}('${native}')) return ${native}(${args});`, cursor);
    }
    if (cls && wrapped) wrap('}', cursor);
    if (block && wrapped) {
      wrap('{', cursor);
      open.push({ end: block.end - 1, text: '}' });
    }
    if (branch && wrapped) open.push({ end: node.end, text: '}' });
    if (concise && wrapped) {
      if (!loop) wrap('return ', cursor);
      open.push({ end: concise.end, text: loop ? '}' : ';}' });
    }
  }
  close(input.length);
  text += input.slice(cursor);
  const origin = (offset: number) => {
    let origin = offset;
    for (const span of spans) {
      if (offset < span.start) break;
      if (offset < span.end) {
        let delta = offset - span.expression;
        if (delta >= span.length) {
          origin = span.tag;
          break;
        }
        for (const edit of span.edits) {
          if (delta < edit.start) break;
          if (delta < edit.start + edit.text.length) {
            delta = edit.start;
            break;
          }
          delta += edit.end - edit.start - edit.text.length;
        }
        origin = delta >= 0 ? span.origin + delta : span.tag;
        break;
      }
      origin -= span.end - span.start;
    }
    return origin;
  };
  return { text, count: spans.length, origin };
}

/**
 * The text of a file with the contract of each method and function in its body and the invariants of each class in a
 * method of their own, and the position in the file of each position in the text.
 */
export function methodContracts(source: ts.SourceFile) {
  const functions = source.statements.flatMap((statement): Contracted[] => {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body)
      return [{ node: statement, name: statement.name.text, fn: statement }];
    if (!ts.isClassDeclaration(statement)) return [];
    const members = statement.members.flatMap((node): Contracted[] =>
      (ts.isMethodDeclaration(node) || ts.isAccessor(node) || ts.isConstructorDeclaration(node)) && node.body
        ? [{ node, name: node.name?.getText() ?? 'constructor', fn: node }]
        : [],
    );
    return [...members, { node: statement, name: '' }];
  });
  const inserted = insertClauses(source.fileName, source.text, functions);
  // Only a function has a malformed clause.
  if (inserted.malformed) fail(inserted.malformed, expressionExpected(inserted.malformed));
  const bound = (name: string) => source.statements.some((s) => declaredNames(s).has(name));
  // Only the verifier knows the state at entry, so these are no exports.
  const relations = [...sequenceRelations, ...viewRelations].filter((name) => !bound(name)).map((name) => name + ', ');
  const imports = relations.join('') + contractImports(bound);
  const text =
    inserted.text + '\nimport { snapshot as ' + prefix + 'snapshot, ' + imports + " } from '@verifyscript/core';\n";
  return { text, origin: inserted.origin };
}

// A colon after a clause name, as in @ensures positive: result > 0, belongs to the label.
const tagColon = (source: ts.SourceFile, tag: ts.JSDocTag) =>
  /^[ \t]*:/.exec(source.text.slice(tag.tagName.end, tag.end));

const namedExport = (node: ts.HasModifiers) =>
  node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
  !node.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
const scalarSignatureType = (type: ts.TypeNode | undefined) =>
  type &&
  [
    ts.SyntaxKind.StringKeyword,
    ts.SyntaxKind.BooleanKeyword,
    ts.SyntaxKind.NumberKeyword,
    ts.SyntaxKind.BigIntKeyword,
    ts.SyntaxKind.VoidKeyword,
  ].includes(type.kind);

// Use types only. No contract or executable declaration from the companion file replaces JavaScript.
function companionTypes(source: ts.SourceFile, declaration: ts.SourceFile) {
  if ((declaration as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return;
  const identifiers = /^[A-Za-z_$][\w$]*$/;
  const signatures = new Map<string, ts.FunctionDeclaration | undefined>();
  for (const item of declaration.statements) {
    if (ts.isFunctionDeclaration(item) && item.name && namedExport(item)) {
      const name = item.name.text;
      signatures.set(name, signatures.has(name) ? undefined : item);
    }
  }
  const insert = new Map<number, string>();
  for (const fn of source.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body || !namedExport(fn) || !hasContractTag(fn)) continue;
    const signature = signatures.get(fn.name.text);
    if (
      !signature ||
      signature.typeParameters ||
      !signature.type ||
      signature.parameters.length !== fn.parameters.length
    )
      continue;
    const plain = (p: ts.ParameterDeclaration) =>
      ts.isIdentifier(p.name) &&
      identifiers.test(p.name.text) &&
      !p.dotDotDotToken &&
      !p.initializer &&
      !p.questionToken;
    if (!fn.parameters.every(plain) || !signature.parameters.every(plain)) continue;
    const tags = ts.getJSDocTags(fn);
    if (tags.some((t) => ts.isJSDocParameterTag(t) || ts.isJSDocReturnTag(t) || ts.isJSDocTypeTag(t))) continue;
    const doc = tags.at(-1)?.parent;
    if (!doc || !ts.isJSDoc(doc) || doc.end > fn.getStart() || !source.text.slice(doc.pos, doc.end).endsWith('*/'))
      continue;
    if (
      !scalarSignatureType(signature.type) ||
      !signature.parameters.every((p) => scalarSignatureType(p.type) && p.type?.kind !== ts.SyntaxKind.VoidKeyword)
    )
      continue;
    const params = fn.parameters.map(
      (p, i) => '@param {' + signature.parameters[i]!.type!.getText() + '} ' + p.name.getText(),
    );
    insert.set(doc.end - 2, ' ' + [...params, '@returns {' + signature.type.getText() + '}'].join(' ') + ' ');
  }
  return insert.size ? insert : undefined;
}

/** Prepare attached clauses that need column mapping before the type and proof passes. */
export function exportClauses(source: ts.SourceFile, path = source.fileName, declaration?: ts.SourceFile) {
  const { text } = source;
  const compact = /\/[/*]@(?:requires|ensures)\b/i.test(text);
  const extra = declaration && companionTypes(source, declaration);
  if (!extra && !compact && !/export\s*\/[*/]/.test(text)) return;
  let chars: string[] | undefined;
  const inserted = new Map<number, { column: number; length: number; origin: number }[]>();
  function insert(at: number, value: string, origin = at) {
    chars ??= text.split('');
    chars[at - 1] += value;
    const { line, character } = source.getLineAndCharacterOfPosition(at);
    const edits = inserted.get(line + 1) ?? [];
    edits.push({ column: character + 1, length: value.length, origin });
    inserted.set(line + 1, edits);
  }
  // The ordinary comment reader needs a space for the extra star in the JSDoc opener.
  // Insert it only inside a leading comment, never inside code or a string literal.
  if (compact)
    for (const statement of source.statements) {
      if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
      for (const range of ts.getLeadingCommentRanges(text, statement.pos) ?? []) {
        const at = range.pos + 2;
        if (!/^@(?:requires|ensures)\b/i.test(text.slice(at, range.end))) continue;
        insert(at, ' ');
      }
    }
  for (const fn of source.statements) {
    if (
      !ts.isFunctionDeclaration(fn) ||
      !fn.body ||
      fn.modifiers?.length !== 1 ||
      fn.modifiers[0]!.kind !== ts.SyntaxKind.ExportKeyword
    )
      continue;
    const start = fn.getStart();
    const [range] = ts.getTrailingCommentRanges(text, fn.modifiers[0]!.end) ?? [];
    if (!range || !/^\s*function\b/.test(text.slice(range.end, fn.end))) continue;
    const line = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
    const at = range.pos + (text.startsWith('/**', range.pos) ? 3 : 2);
    const content = text.slice(at, range.end - (line ? 0 : 2));
    if (!conditionComment(content)) continue;

    // Use the space occupied by export for the opener. This keeps every clause
    // at its written offset, even in a compact comment or a multiline block.
    chars ??= text.split('');
    chars.fill(' ', start, at);
    // Keep the parameter and result types that TypeScript read from the preceding JSDoc.
    const previous = ts.getLeadingCommentRanges(text, fn.pos)?.at(-1);
    if (
      previous &&
      text.startsWith('/**', previous.pos) &&
      /^\s*$/.test(text.slice(previous.end, start)) &&
      ts.getJSDocTags(fn).some((t) => t.pos >= previous.pos)
    ) {
      chars.fill(' ', previous.end - 2, previous.end);
    } else {
      chars[start] = '/';
      chars.fill('*', start + 1, start + 3);
    }
    if (line) insert(range.end, '*/');
    insert(range.end, 'export ', start);
  }
  if (extra) for (const [pos, tags] of extra) insert(pos, tags);
  if (!chars) return;
  for (const edits of inserted.values()) edits.sort((a, b) => a.column - b.column);
  // TypeScript can normalize the separators in source.fileName on Windows.
  // Annotations retain the path supplied to the host, and warnings use the parsed file name.
  const files = new Set([path, methodFile(path), source.fileName, methodFile(source.fileName)]);
  const back = <T extends Diagnostic>(d: T): T => {
    if (!files.has(d.file)) return d;
    let column = d.column;
    for (const edit of inserted.get(d.line) ?? []) {
      if (column < edit.column) break;
      if (column < edit.column + edit.length) {
        const origin = source.getLineAndCharacterOfPosition(edit.origin);
        return { ...d, line: origin.line + 1, column: origin.character + 1 + column - edit.column };
      }
      column -= edit.length;
    }
    return column === d.column ? d : { ...d, column };
  };
  return { text: chars.join(''), back };
}

// Include the storage, library and type tags read outside the contract parser.
const spellingTags = new Set([
  ...directives,
  'scratch',
  'fixed',
  'fixedxyz',
  'elements',
  'range',
  'encoding',
  'intrinsic',
  'float64',
  'param',
  'return',
  'returns',
  'type',
  'typedef',
  'property',
  'import',
]);

/** Report actual JSDoc tags once, even when TypeScript also attaches them to a child node. */
export function tagWarnings(source: ts.SourceFile) {
  const warnings: (Diagnostic & { tag: string })[] = [];
  if (!/@[A-Za-z0-9_-]*(?:[A-Z]|[ \t]*:)/.test(source.text)) return warnings;
  const seen = new Set<number>();
  function visit(node: ts.Node) {
    for (const tag of ts.getJSDocTags(node)) {
      const name = tag.tagName.text;
      const lower = name.toLowerCase();
      if (!spellingTags.has(lower)) continue;
      const colon = tagColon(source, tag);
      if (lower === name && !colon) continue;
      const start = tag.getStart(source);
      if (seen.has(start)) continue;
      seen.add(start);
      const { line, character } = source.getLineAndCharacterOfPosition(start);
      warnings.push({
        file: source.fileName,
        line: line + 1,
        column: character + 1,
        tag: name,
        message:
          lower === 'fixedxyz'
            ? 'Use @fixed x y z instead of @' + name + (colon ? ':' : '')
            : colon
              ? lower === name
                ? `Remove the colon after @${name}`
                : `Use lowercase @${lower} without a colon instead of @${name}:`
              : `Use lowercase @${lower} instead of @${name}`,
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return warnings;
}

/** Check the comment as TypeScript would read it. Every directive must
 * start its own line. An at sign within a string need not be a directive. */
function conditionComment(text: string) {
  if (text.includes('*/') || !/^[\s*]*@(?:requires|ensures)\b/i.test(text)) return false;
  if (text.indexOf('@') === text.lastIndexOf('@')) return true;
  const starts = new Set([...text.matchAll(/(?<=^[ \t*]*)@(?:requires|ensures)\b/gim)].map((match) => match.index + 3));
  const source = ts.createSourceFile('condition.js', '/**' + text + '*/\nfunction f(){}', ts.ScriptTarget.ES2022, true);
  const tags = ts.getJSDocTags(source.statements[0]!);
  return tags.length > 0 && tags.length === starts.size && tags.every((tag) => starts.has(tag.getStart()));
}

/**
 * Join a run of preconditions and postconditions to the JSDoc that TypeScript already
 * sees. Only the last comment may supply types. Leave ambiguity to ignoredTags and
 * the unbound-tag check. A line comment gains its terminator just before the newline.
 */
function attachedClauses(source: ts.SourceFile): string | undefined {
  const { text } = source;
  let chars: string[] | undefined;
  for (const statement of source.statements) {
    if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
    const ranges = ts.getLeadingCommentRanges(text, statement.pos);
    if (!ranges) continue;
    const run: ts.CommentRange[] = [];
    for (const range of ranges.toReversed()) {
      const line = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
      const doc = text.startsWith('/**', range.pos);
      const content = text.slice(range.pos + (doc ? 3 : 2), range.end - (line ? 0 : 2));
      const gap = text.slice(range.end, run.at(-1)?.pos ?? statement.getStart());
      // A blank line detaches a note such as a script bundler's @requires directive.
      if (!/^\s*$/.test(gap) || gap.split(lineBreak).length > 2) break;
      if (!run.length && doc) {
        if (!/^[\s*]*@/.test(content)) break;
      } else {
        if (!conditionComment(content)) break;
        if (!doc && !/^\s/.test(content)) break;
      }
      run.push(range);
    }
    if (!run.length || (run.length === 1 && text.startsWith('/**', run[0]!.pos))) continue;
    chars ??= text.split('');
    for (const range of run) {
      const { pos, end } = range;
      const line = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
      if (range !== run.at(-1)) chars.fill(' ', pos, pos + (text.startsWith('/**', pos) ? 3 : 2));
      else if (lineBreak.test(text[pos + 2]!)) chars[pos + 1] = '**';
      else {
        chars[pos + 1] = '*';
        chars[pos + 2] = '*';
      }
      if (range !== run[0]) {
        if (!line) chars.fill(' ', end - 2, end);
      } else if (line) chars[end - 1] += '*/';
    }
  }
  return chars?.join('');
}

const signature = (tag: ts.JSDocTag) => ts.isJSDocParameterTag(tag) || ts.isJSDocReturnTag(tag);

/**
 * A trailing contract comment can hide the types in the preceding JSDoc. Attach its
 * clauses to that comment before normalizing the spelling. Never join two signatures.
 */
function typedClauses(source: ts.SourceFile): string | undefined {
  const { text } = source;
  let chars: string[] | undefined;
  for (const statement of source.statements) {
    if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
    const ranges = ts.getLeadingCommentRanges(text, statement.pos);
    if (!ranges || ranges.length < 2) continue;
    const docs = (statement as ts.Statement & { jsDoc?: readonly ts.JSDoc[] }).jsDoc;
    const last = ranges.at(-1)!;
    let end = statement.getStart();
    for (const range of ranges.toReversed()) {
      if (!/^\s*$/.test(text.slice(range.end, end))) break;
      const doc = docs?.find((d) => d.pos === range.pos);
      // Prose alongside a signature does not supply types or change the contract.
      // Leave a second signature, a trust marker or another directive separate.
      if (
        doc?.tags?.some(signature) &&
        doc.tags.every(
          (tag) => signature(tag) || /^(?:author|example|remarks|description|summary)$/.test(tag.tagName.text),
        )
      ) {
        if (range === last) break;
        chars ??= text.split('');
        chars.fill(' ', range.end - 2, range.end);
        for (const clause of ranges.filter((r) => r.pos > range.pos)) {
          chars.fill(' ', clause.pos, clause.pos + (text.startsWith('/**', clause.pos) ? 3 : 2));
          if (clause.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
            if (clause === last) chars[clause.end - 1] += '*/';
          } else if (clause !== last) chars.fill(' ', clause.end - 2, clause.end);
        }
        break;
      }
      const line = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
      const body = text.slice(range.pos + (text.startsWith('/**', range.pos) ? 3 : 2), range.end - (line ? 0 : 2));
      if (!conditionComment(body)) break;
      end = range.pos;
    }
  }
  return chars?.join('');
}

/** Turn adjacent line comments into a block when a logical operator explicitly
 * continues a condition. The existing block reader checks attachment and syntax. */
function continuedLines(source: ts.SourceFile) {
  const { text } = source;
  if (!/\/\/[ \t]*@(?:requires|ensures)\b/i.test(text)) return;
  let chars: string[] | undefined;
  for (const statement of source.statements) {
    if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
    const ranges = ts.getLeadingCommentRanges(text, statement.pos) ?? [];
    for (const [index, first] of ranges.entries()) {
      if (first.kind !== ts.SyntaxKind.SingleLineCommentTrivia) continue;
      const head = text.slice(first.pos + 2, first.end);
      if (!/^[ \t]+@(?:requires|ensures)\b[^@]+$/i.test(head) || head.includes('*/')) continue;
      let end = first.end;
      for (let i = index + 1; i < ranges.length; i++) {
        const next = ranges[i]!;
        if (
          next.kind !== ts.SyntaxKind.SingleLineCommentTrivia ||
          !/^(?:\r\n|\n)[ \t]*$/.test(text.slice(end, next.pos))
        )
          break;
        const body = text.slice(next.pos + 2, next.end);
        if (!body.trim() || /^\s*\*/.test(body) || /@|\*\//.test(body)) break;
        if (!/(?:&&|\|\|)\s*$/.test(text.slice(first.pos, end)) && !/^\s*(?:&&|\|\|)/.test(body)) break;
        chars ??= text.split('');
        chars.fill(' ', next.pos, next.pos + 2);
        end = next.end;
      }
      if (chars && end !== first.end) {
        chars[first.pos + 1] = '*';
        chars[end - 1] += '*/';
      }
    }
  }
  return chars?.join('');
}

/**
 * Normalize only attached preconditions and postconditions. Keep the width of
 * each tag so type errors and counterexamples still point into the input.
 */
export function contractSpelling(input: ts.SourceFile): string | undefined {
  if (!/@(?:requires|ensures)\b/i.test(input.text)) return;
  const continued = continuedLines(input);
  const parse = (text: string) => ts.createSourceFile(input.fileName, text, ts.ScriptTarget.ES2022, true);
  const blocks = continued ? parse(continued) : input;
  const typed = typedClauses(blocks);
  const signed = typed ? parse(typed) : blocks;
  const attached = attachedClauses(signed);
  const source = attached ? parse(attached) : signed;
  let chars: string[] | undefined;
  for (const statement of source.statements) {
    if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
    for (const tag of ts.getJSDocTags(statement)) {
      const word = tag.tagName;
      if (!/^(?:requires|ensures)$/i.test(word.text)) continue;
      const name = word.text.toLowerCase();
      const colon = tagColon(source, tag);
      if (name === word.text && !colon) continue;
      chars ??= source.text.split('');
      for (let i = 0; i < name.length; i++) chars[word.end - name.length + i] = name[i]!;
      if (colon) chars[word.end + colon[0].length - 1] = ' ';
    }
  }
  return chars?.join('') ?? attached ?? typed ?? continued;
}

// The members of these objects do not use `this`.
const nativeName = /^(Math|Number|Object|Array|String)\.\w+$/;

/** The parts of `Math.sign || function (x) { ... }`: the built-in, and the function for an engine without it. */
function fallback(node: ts.Expression) {
  if (!ts.isBinaryExpression(node) || !/^(?:\|\||\?\?)$/.test(node.operatorToken.getText())) return;
  const name = node.left.getText();
  const object = nativeName.exec(name)?.[1];
  return object === undefined ? undefined : { name, object, fn: node.right };
}

/** The built-in that a function replaces, from the comment that `boundExpressions` writes before the function. */
function replacedNative(fn: ts.Node) {
  const name = /\/[/*]\|([\w.]+)(?:\*\/)?\s*$/.exec(fn.getFullText().slice(0, fn.getStart() - fn.getFullStart()))?.[1];
  return name !== undefined && nativeName.test(name) ? name : undefined;
}

/** The name that `export default (x) => x` gets in the copy to prove. */
export const defaultArrowName = 'vsArrow';
/** The name given to a declaration such as `export default function () {}`. */
export const defaultDeclarationName = 'vsDefault';

/**
 * A function expression that neither uses its private name nor observes the
 * call's receiver or arguments has the same call semantics as an arrow.
 * Leave every body and contract at its original offset.
 */
function boundExpressions(source: ts.SourceFile): string | undefined {
  const js = !!(source.flags & ts.NodeFlags.JavaScriptFile);
  let chars: string[] | undefined;
  let defaultArrow = false;
  for (const statement of source.statements) {
    if (
      js &&
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      ts.isArrowFunction(statement.expression) &&
      hasContractTag(statement) &&
      !defaultArrow &&
      !source.text.includes(defaultArrowName) &&
      !/\\u/.test(source.text)
    ) {
      const start = statement.getStart();
      const header = source.text.slice(start, statement.expression.getStart());
      if (/^export[ \t]+default[ \t]+$/.test(header)) {
        // Keep the original offsets and expose only the default export to importers.
        chars ??= source.text.split('');
        chars.splice(start, header.length, ...`const ${defaultArrowName} =`.padEnd(header.length).split(''));
        defaultArrow = true;
      }
    }
    if (
      ts.isFunctionDeclaration(statement) &&
      !statement.name &&
      statement.body &&
      !statement.asteriskToken &&
      hasContractTag(statement) &&
      !source.text.includes(defaultDeclarationName) &&
      !/\\u/.test(source.text)
    ) {
      // The anonymous declaration is hoisted. Keep it a declaration and replace only
      // the header up to the opening parenthesis, leaving the parameters in place.
      const start = statement.getStart();
      const header = source.text.slice(start, statement.parameters.pos - 1);
      if (/^export[ \t]+default[ \t]+function[ \t]*$/.test(header)) {
        chars ??= source.text.split('');
        chars.splice(start, header.length, ...`function ${defaultDeclarationName}`.padEnd(header.length).split(''));
        chars.push(`\n;export { ${defaultDeclarationName} as default };\n`);
      }
    }
    if (!ts.isVariableStatement(statement) || !hasContractTag(statement)) continue;
    const list = statement.declarationList;
    const [d] = list.declarations;
    if (!js && !(list.flags & ts.NodeFlags.Const)) continue;
    // Only erase a repeated assertion. The binding still carries the same signature and
    // TypeScript must now check the implementation against it without the cast.
    if (!js && list.declarations.length === 1 && d?.type && d.initializer && ts.isAsExpression(d.initializer)) {
      const cast = d.initializer;
      let arrow = cast.expression;
      while (ts.isParenthesizedExpression(arrow)) arrow = arrow.expression;
      if (ts.isArrowFunction(arrow) && d.type.getText() === cast.type.getText()) {
        const outside = source.text.slice(cast.getStart(), arrow.getStart()) + source.text.slice(arrow.end, cast.end);
        if (outside.includes('/')) continue;
        chars ??= source.text.split('');
        for (let i = cast.getStart(); i < cast.end; i++) {
          if ((i < arrow.getStart() || i >= arrow.end) && !/\s/.test(chars[i]!)) chars[i] = ' ';
        }
      }
      continue;
    }
    const native = js && d?.initializer && fallback(d.initializer);
    const fn = native ? native.fn : d?.initializer;
    if (list.declarations.length !== 1 || !d || !ts.isIdentifier(d.name) || !fn || !ts.isFunctionExpression(fn))
      continue;
    if (
      fn.asteriskToken ||
      fn.modifiers?.length ||
      fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
    )
      continue;
    if (
      contains(
        fn.body,
        (n) =>
          n.kind === ts.SyntaxKind.ThisKeyword ||
          ts.isMetaProperty(n) ||
          (ts.isIdentifier(n) && (n.text === 'arguments' || n.text === 'eval' || n.text === fn.name?.text)),
      )
    )
      continue;
    // A contract inserted in the body can refer to the private name too.
    if (
      fn.name &&
      [...ts.getJSDocTags(statement), ...bodyTags(statement)].some(
        (tag) =>
          tag
            .getText()
            .match(/[\w$]+/g)
            ?.includes(fn.name!.text) || tag.getText().includes('\\'),
      )
    )
      continue;
    const start = d.initializer!.getStart();
    const between = source.text.slice(start, fn.getStart());
    const header = source.text.slice(fn.getStart(), fn.body.getStart());
    let mark = '';
    if (native) {
      // A call without the last argument can mean something else to the built-in.
      const optional = ts
        .getJSDocTags(statement)
        .filter(ts.isJSDocParameterTag)
        .some((tag) => tag.isBracketed || (tag.typeExpression && ts.isJSDocOptionalType(tag.typeExpression.type)));
      if (optional || fn.parameters.some((p) => p.name.getText() === native.object)) continue;
      if (!/^[\w.]+\s*(?:\|\||\?\?)\s*$/.test(between)) continue;
      // `insertClauses` reads this comment. The lines stay where they are.
      const line = between.search(/[\r\n]/);
      mark = line < 0 ? `/*|${native.name}*/` : `//|${native.name}`.padEnd(line);
      if (line >= 0 && mark.length > line) continue;
      if (line >= 0) mark += between.slice(line).replace(/[^\r\n]/g, ' ');
    }
    if (js && header.includes(':')) continue;
    if (
      !/^function\s*(?:[a-zA-Z_$][\w$]*)?\s*\([\w$,:\s]*\)\s*(?::\s*[\w$]+\s*)?$/.test(header) ||
      /[\r\n]/.test(header)
    )
      continue;
    if (!(list.flags & ts.NodeFlags.BlockScoped) && !stableModuleVar(d)) continue;
    chars ??= source.text.split('');
    if (!(list.flags & ts.NodeFlags.BlockScoped)) chars.splice(list.getStart(), 3, 'l', 'e', 't');
    const params = header.slice(header.indexOf('(')).trimEnd() + ' =>';
    const arrow = mark + params.padStart(between.length + header.length - mark.length);
    for (let i = 0; i < arrow.length; i++) chars[start + i] = arrow[i]!;
  }
  if (defaultArrow) chars!.push(`\n;export { ${defaultArrowName} as default };\n`);
  return chars?.join('');
}

/** Why a file cannot be read. `others` has its further problems. */
type TagDiagnostic = Diagnostic & { recovery?: Recovery };
export type Rejection = TagDiagnostic & { others?: TagDiagnostic[] };

export function annotate(
  file: string,
  givenInput: string,
  ...options: OptionsOfAnnotate
): Parsed | Rejection | undefined {
  const result = annotateWithRecovery(file, givenInput, ...options);
  if (result && 'message' in result) {
    delete result.recovery;
    for (const problem of result.others ?? []) delete problem.recovery;
  }
  return result;
}

function annotateWithRecovery(
  file: string,
  givenInput: string,
  ...options: OptionsOfAnnotate
): Parsed | Rejection | undefined {
  // The contract tag is only in a comment, so most files need no copy.
  const source = directiveWord.test(givenInput)
    ? ts.createSourceFile(file, givenInput, ts.ScriptTarget.ES2022, true)
    : undefined;
  const copies = source && copyObjectMethods(source);
  if (!copies) {
    const result = annotateText(file, givenInput, ...options);
    const [, , , , projected, , methodSources] = options;
    // Keep rejected implementations and types visible but withhold their signatures from proofs.
    if (!source || !result || !('message' in result) || !methodSources || projected || source.statements.length < 2)
      return result;
    const owners = new Map<number, { name: string; end: number; trailing?: boolean; other?: string }>();
    for (const [index, fn] of source.statements.entries()) {
      if (
        ts.isTypeAliasDeclaration(fn) ||
        ts.isInterfaceDeclaration(fn) ||
        (ts.isVariableStatement(fn) &&
          fn.declarationList.flags & ts.NodeFlags.Const &&
          fn.declarationList.declarations.every(
            (d) => ts.isIdentifier(d.name) && d.initializer && literalValue(d.initializer),
          )) ||
        (ts.isImportDeclaration(fn) && fn.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
      )
        continue;
      const name = ts.isFunctionDeclaration(fn) ? fn.body && fn.name : boundArrow(fn)?.name;
      if (!name || trustedBody(fn)) return result;
      // An ordinary comment with a misspelled clause never became JSDoc.
      // Only consider leading trivia. A trailing comment may belong to the preceding declaration.
      for (const range of ts.getLeadingCommentRanges(givenInput, fn.pos) ?? []) {
        if (givenInput.startsWith('/**', range.pos)) continue;
        const text = givenInput.slice(range.pos, range.end);
        for (const match of text.matchAll(commentKeyword)) {
          if (!intended(match[1]!, ['requires', 'ensures'])) continue;
          const start = range.pos + match.index;
          owners.set(start, { name: name.text, end: start + match[0].length });
        }
      }
      for (const tag of ts.getJSDocTags(fn)) {
        if (intended(tag.tagName.text, ['requires', 'ensures']))
          owners.set(tag.getStart(), { name: name.text, end: tag.tagName.end });
      }
      // A trailing condition belongs to the function that ends before it.
      // With another function on the same line, withhold both proofs.
      const next = source.statements[index + 1];
      const ranges = next
        ? (ts.getTrailingCommentRanges(givenInput, fn.end) ?? [])
        : [{ pos: fn.end, end: givenInput.length }];
      for (const range of ranges) {
        const other =
          next && !lineBreak.test(givenInput.slice(range.end, next.getStart()))
            ? (ts.isFunctionDeclaration(next) ? next.name : boundArrow(next)?.name)?.text
            : undefined;
        for (const match of givenInput.slice(range.pos, range.end).matchAll(/@(\w+)/g)) {
          if (!intended(match[1]!, ['requires', 'ensures'])) continue;
          const start = range.pos + match.index;
          owners.set(start, {
            name: name.text,
            end: start + match[0].length,
            trailing: true,
            ...(other && { other }),
          });
        }
      }
    }
    const invalidContracts: NonNullable<Parsed['invalidContracts']> = [];
    const masked = givenInput.split('');
    let rejection = result;
    // Parsing an expression can stop at the first bad tag. Each retry consumes at least one
    // previously unseen tag. Leave unrelated errors and ambiguous attachments to the file check.
    for (;;) {
      const { others, ...first } = rejection;
      for (const problem of [first, ...(others ?? [])]) {
        if (problem.file !== file) return result;
        const offset = source.getPositionOfLineAndCharacter(problem.line - 1, problem.column - 1);
        const owner = owners.get(offset);
        const placement = owner?.trailing ? 'trailing' : 'attached';
        if (!owner || (problem.recovery !== 'either' && problem.recovery !== placement)) return result;
        const { recovery: _, ...diagnostic } = problem;
        owners.delete(offset);
        // Preserve the tag boundary so the text cannot extend a preceding type or clause.
        masked.fill('z', offset + 1, owner.end);
        invalidContracts.push({
          name: owner.name,
          ...(owner.other && { other: owner.other }),
          problem: { ...diagnostic, file: methodFile(file) },
        });
      }
      const kept = annotateText(file, masked.join(''), ...options);
      if (!kept) return result;
      if (!('message' in kept)) return { ...kept, invalidContracts };
      rejection = kept;
    }
  }
  const at = (offset: number) => {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character + 1 };
  };
  const [problem, ...others] = copies.problems.map(({ offset, message }) => ({ file, ...at(offset), message }));
  if (problem) return { ...problem, ...(others.length && { others }) };
  const result = annotateText(file, copies.text, ...options);
  if (!result) return;
  const copied = ts.createSourceFile(file, copies.text, ts.ScriptTarget.ES2022, false);
  const back = <T extends Diagnostic>(d: T): T => ({
    ...d,
    ...at(copies.origin(copied.getPositionOfLineAndCharacter(d.line - 1, d.column - 1))),
  });
  return remapAnnotation(result, back);
}

export function remapAnnotation(
  result: Parsed | Rejection,
  back: <T extends Diagnostic>(d: T) => T,
): Parsed | Rejection {
  if ('message' in result) return { ...back(result), ...(result.others && { others: result.others.map(back) }) };
  return {
    ...result,
    ...(result.invalidContracts && {
      invalidContracts: result.invalidContracts.map((item) => ({ ...item, problem: back(item.problem) })),
    }),
    ...(result.problems && { problems: result.problems.map(back) }),
    ...(result.labeled && { labeled: (d: ProofDiagnostic) => back(result.labeled!(d)) }),
    original: (d) => back(result.original(d)),
  };
}

type OptionsOfAnnotate = Parameters<typeof annotateText> extends [string, string, ...infer Rest] ? Rest : never;

function annotateText(
  file: string,
  givenInput: string,
  // Rewrite the declarations with contracts as a projection, which leaves out the rest of the file.
  project = false,
  float64 = false,
  usage?: MethodFields,
  packTypes: ReadonlySet<string> = new Set(),
  // A projection drops a module's own forall, which must not become the quantifier. `ownFunction` has rejected
  // a contract that calls the module's own version of the others, and code cannot call the contract function.
  projected: boolean | 'flow' = false,
  // Declarations that an isolated projection leaves out, because a comment hides a type error.
  untrusted: ReadonlySet<string> = new Set(),
  // A projection needs this to check classes.
  methodSources?: MethodSources,
  // Leave top-level functions out of the projection.
  classesOnly = false,
): Parsed | Rejection | undefined {
  let input = givenInput;
  // The names of the inserted calls are reserved in every file.
  const tagged = [...input.matchAll(/@(\w+)/g)].some((m) => intended(m[1]!, knownTags));
  if (!project && !tagged && !input.includes(prefix)) return;
  let source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  const expressions = boundExpressions(source);
  if (expressions !== undefined)
    source = ts.createSourceFile(file, (input = expressions), ts.ScriptTarget.ES2022, true);
  const plain = withoutExamples(source);
  if (plain !== undefined) source = ts.createSourceFile(file, (input = plain), ts.ScriptTarget.ES2022, true);
  function diagnostic(offset: number, message: string, recovery?: Recovery): TagDiagnostic {
    const pos = source.getLineAndCharacterOfPosition(offset);
    return { file, line: pos.line + 1, column: pos.character + 1, message, ...(recovery && { recovery }) };
  }

  const named = clauseNames(source);
  if (named?.problem) return diagnostic(named.problem.offset, named.problem.message);
  if (named) source = ts.createSourceFile(file, (input = named.text), ts.ScriptTarget.ES2022, true);
  const labels = named?.labels ?? [];
  const namespaces = project && !classesOnly ? namedNamespaces(source) : undefined;
  if (namespaces) source = ts.createSourceFile(file, (input = namespaces.text), ts.ScriptTarget.ES2022, true);
  /** Name the members of a namespace import as the file does. */
  const asWritten = <T extends Diagnostic>(d: T): T =>
    namespaces ? { ...d, message: d.message.replace(/\w+/g, (word) => namespaces.names.get(word) ?? word) } : d;
  function labeled(d: Diagnostic) {
    if (!labels.length) return d;
    const offset = source.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
    const label = labels.find(({ start, end }) => start <= offset && offset < end);
    return label ? { ...d, clause: label.clause } : d;
  }

  if (project) {
    // Reject malformed input before the projection can drop parser recovery nodes.
    const { parseDiagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    const issue = parseDiagnostics[0];
    if (issue) {
      const at = issue.start ?? 0;
      if (flowSyntax(source)) {
        if (at > 0 && input.startsWith('{|', at - 1))
          return diagnostic(at - 1, 'Flow exact object types ({| ... |}) are unsupported');
        if (/^opaque\s+type\b/.test(input.slice(at)))
          return diagnostic(at, 'Flow opaque type declarations are unsupported');
        if (input.startsWith('%checks', at)) return diagnostic(at, 'Flow %checks predicates are unsupported');
      }
      return diagnostic(at, ts.flattenDiagnosticMessageText(issue.messageText, '\n'));
    }
  }
  // Account for every marker, including detached JSDoc or tags on unsupported
  // declarations. TypeScript may otherwise leave such comments unattached.
  const unbound = new Set<number>();
  // A tag that means nothing in a body must not look checked there. The checker skips a component.
  const inChecked = (offset: number) =>
    inBody(source, offset) && !source.statements.some((s) => s.pos <= offset && offset < s.end && findJsx(s));
  const inClass = (offset: number) =>
    source.statements.some((s) => ts.isClassDeclaration(s) && s.pos <= offset && offset < s.end);
  // Walk parsed tokens so that regex literals and template substitutions
  // cannot put a standalone scanner out of sync with later comments.
  function comment(start: number, end: number, kind: ts.CommentKind) {
    if (kind !== ts.SyntaxKind.MultiLineCommentTrivia || !input.startsWith('/**', start)) return;
    const pattern = project
      ? /^(?:requires|ensures|decreases|invariant|assert|spec|snapshot|reads|writes|preserves)$/
      : /^(?:requires|ensures|decreases|invariant|assert|lemma|spec)$/;
    for (const match of input.slice(start, end).matchAll(everyTag)) {
      const at = start + match.index;
      // Report a lemma call in a method when lowering that method, so unrelated functions can still be checked.
      if (match[1] === 'spec' && inClass(at)) reject(at, '@spec requires a top-level function');
      else if (project && match[1] === 'lemma' && inClass(at)) {
        if (inBody(source, at)) unbound.add(at);
        else reject(at, '@lemma is unsupported in a class');
      } else if (pattern.test(match[1]!) || inChecked(at)) unbound.add(at);
    }
  }
  // Every problem by its position, so that one run lists them all.
  const problems = new Map<number, TagDiagnostic>();
  const reject = (offset: number, message: string, recovery?: Recovery) =>
    problems.has(offset) || problems.set(offset, diagnostic(offset, message, recovery));
  function inspect(node: ts.Node): void {
    if (ts.isJSDoc(node)) {
      // Field permissions apply only to class members.
      const member = project && ts.isClassElement(node.parent);
      for (const tag of node.tags ?? []) {
        const name = tag.tagName.text;
        if (name === 'fresh' && ts.isClassElement(node.parent))
          reject(tag.getStart(), '@fresh is supported only for a top-level function that returns a Date');
        const suggestion = intended(name, member ? [...knownTags, ...permissions] : knownTags);
        if (!suggestion || name === suggestion) continue;
        // TypeScript also parses inline mentions in prose as JSDoc tags.
        const start = tag.getStart();
        const line = input.slice(Math.max(node.pos + 3, input.lastIndexOf('\n', start) + 1), start);
        if (/^\s*\*?\s*$/.test(line)) reject(start, unknownTag(name, suggestion), 'either');
      }
      return;
    }
    if (ts.isIdentifier(node) && node.text.startsWith(prefix))
      reject(node.getFullStart(), 'Reserved JSDoc helper identifier');
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(input, node.getFullStart(), comment);
      ts.forEachTrailingCommentRange(input, node.end, comment);
      return;
    }
    node.getChildren(source).forEach(inspect);
  }
  inspect(source);
  // An at sign in a quoted value can spell a directive without starting a tag.
  // Remove only literal positions in an attached and syntactically valid clause.
  for (const statement of source.statements) {
    if (!(ts.isFunctionDeclaration(statement) && statement.body) && !boundArrow(statement)) continue;
    for (const tag of contractOf(statement)) {
      if (!markers.has(tag.tagName.text)) continue;
      for (const at of literalAtSigns(tag)) unbound.delete(at);
    }
  }
  // The ordinary check of a file reports these.
  if (!classesOnly) trustedProblems(source, reject);
  const problem = bodyProblem(source);
  if (problem) reject(problem.tag.getStart(), problem.message);
  const limit = ownLimit(source);
  if (limit) reject(limit.getStart(), confusedLimit(limit.text));
  const call = ownFunction(source, project && !classesOnly);
  if (call) reject(call.tag.getStart(), ownCall(call.name));
  for (const { offset, message, recovery } of ignoredTags(source)) reject(offset, message, recovery);
  const rejected = (): Rejection | undefined => {
    const [first, ...others] = problems.values();
    return first && { ...first, ...(others.length && { others }) };
  };
  if (project) {
    const problem = rejected();
    if (problem) return problem;
    const parsed = isolate(
      source,
      unbound,
      diagnostic,
      (text, typed) => annotateWithRecovery(file, text, false, false, undefined, undefined, typed ? 'flow' : true),
      float64,
      usage,
      classesOnly,
      packTypes,
      untrusted,
      methodSources!,
    );
    if ('message' in parsed) return labeled(asWritten(parsed));
    const { problems } = parsed;
    return {
      ...parsed,
      ...(problems && { problems: problems.map(asWritten) }),
      labeled,
      original: (d) => labeled(asWritten(parsed.original(d))),
    };
  }
  if (!unbound.size) return rejected();
  const functions = source.statements.flatMap((node): Contracted[] => {
    const { name, fn } = ts.isFunctionDeclaration(node) ? { name: node.name, fn: node } : (boundArrow(node) ?? {});
    return name && fn?.body ? [{ node, name: name.text, fn }] : [];
  });
  const inserted = insertClauses(file, input, functions, projected);
  if (inserted.malformed) reject(inserted.malformed.getStart(), expressionExpected(inserted.malformed), 'attached');
  for (const { node } of functions) {
    const stated = lemmaTag(node);
    const spec = lemmaTag(node, 'spec');
    if (spec) {
      if (stated || ts.getTextOfJSDocComment(spec.comment)?.trim())
        reject(spec.getStart(), 'Use @spec alone on a specification function without @lemma');
      unbound.delete(spec.getStart());
    }
    // With text after it, the tag would be a use of a lemma, which belongs before a statement.
    if (stated && !ts.getTextOfJSDocComment(stated.comment)?.trim()) unbound.delete(stated.getStart());
  }
  for (const { node } of functions)
    for (const tag of [...contractOf(node), ...(findJsx(node) ? [] : bodyTags(node))]) unbound.delete(tag.getStart());
  for (const node of source.statements) {
    if (!ts.isTypeAliasDeclaration(node)) continue;
    const tags = callbackTags(node);
    if (tags.length && callbackAlias(node)) for (const tag of tags) unbound.delete(tag.getStart());
  }
  // Class contracts are checked by a separate pass with the isolated method checker.
  for (const offset of unbound)
    if (
      !source.statements.some((s) => ts.isClassDeclaration(s) && s.pos <= offset && offset < s.end && hasContractTag(s))
    ) {
      const problem = strayTag(source, offset);
      if (problem) reject(offset, problem);
      else if (source.statements.some((s) => implementation(s) && s.pos <= offset && offset < s.end))
        reject(offset, 'An overload signature cannot have a contract. Write the contract on the implementation');
      else reject(offset, 'Expected a contract tag on a top-level function or const arrow function', 'trailing');
    }
  if (problems.size || inserted.malformed || !inserted.count) return rejected();
  const end = inserted.text.length;
  const text =
    inserted.text +
    '\nimport { ' +
    (projected ? quantifiers.map((name) => name + ' as ' + prefix + name + ', ').join('') : '') +
    contractImports(
      (name) => (projected && quantifiers.includes(name)) || source.statements.some((s) => declaredNames(s).has(name)),
    ) +
    " } from '@verifyscript/core';\n" +
    [snapshotCall, nativeCall]
      .map((name) => (inserted.text.includes(name) ? entryDeclaration(file, name) : ''))
      .join('') +
    // Only the verifier knows the state at entry, so `old` is no export. A module's own `old` wins.
    (!/\bold\(/.test(source.text) || source.statements.some((s) => declaredNames(s).has('old'))
      ? ''
      : entryDeclaration(file));
  let generated: ts.SourceFile | undefined;
  return {
    text,
    bind(ast) {
      generated = ast;
    },
    original(d) {
      generated ??= ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false);
      const offset = Math.min(end, generated.getPositionOfLineAndCharacter(d.line - 1, d.column - 1));
      return labeled({ ...d, ...diagnostic(inserted.origin(offset), d.message) });
    },
  };
}
