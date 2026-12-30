import { normalizeClause } from './verified-es.js';
import { clauseSyntax, type ClauseSyntax } from './clause-syntax.js';
import ts from 'typescript';
import { bindingName } from './jsdoc-numeric.js';
import { snapshotCall } from './entry-value.js';
import { limitEdits } from './numeric-limits.js';
import {
  addsToPrototype,
  assignedFunctionUnsupported,
  assignsFunction,
  oldClassUnsupported,
} from './unsupported-styles.js';

export { normalizeClause };

// `Int32.MAX_VALUE` and similar limits are replaced by name in a clause, so a
// value with one of these names would be read as the limit.
export const limitName = /^(?:(?:Int|Uint)(?:8|16|32|64)|Float(?:16|32|64))$/;
export const confusedLimit = (name: string) =>
  `The name ${name} would be confused with the contract limits ${name}.MIN_VALUE and ${name}.MAX_VALUE`;

// The generated statement must have exactly one expression. Reject text that
// could terminate the wrapper, introduce comments or inject another statement.
// The ordinary frontend subsequently checks operators, calls and types.
export function singleExpression(text: string): boolean {
  if (!text || /[;{}"'\x60\\@\r\n\u2028\u2029]|\/[/*]|\*\//u.test(text)) return false;
  const stack: string[] = [];
  for (const character of text) {
    if (character === '(') stack.push(')');
    if (character === '[') stack.push(']');
    if ((character === ')' || character === ']') && character !== stack.pop()) return false;
  }
  return !stack.length;
}

export const quantifiers = ['forall', 'exists'];
/** The functions that a contract can call, besides a few that have another meaning in each place. */
export const operations = [
  ...quantifiers,
  'uintRange',
  'noNaN',
  'someAtLeast',
  'firstMinimum',
  'firstMaximum',
  'validCapacity',
  'writableRanges',
  'boundedSequence',
];

/** What to write for a clause that {@link tagExpression} rejects. */
export function expressionExpected(node: ts.JSDocTag, lines = 'on one line '): string {
  const tag = node.tagName.text;
  const expected =
    tag === 'snapshot'
      ? 'Expected a name and one expression on one line after @snapshot, as in @snapshot dx = x - y'
      : `Expected one expression ${lines}after @${tag}. Put notes above the tags` +
        (tag === 'decreases' ? '' : `, and split a long condition into several @${tag} tags`);
  // TypeScript starts a tag at an at sign after a space, and a link at `{@link`, also inside a literal.
  const { text } = node.getSourceFile();
  const cut = typeof node.comment === 'string' ? text[node.end] === '@' : node.comment;
  return cut && /["'/]/.test(text.slice(node.tagName.end, node.end))
    ? `${expected}. In a string, write an at sign after a space or in {@link as \\x40`
    : expected;
}

const isLiteralText = (node: ts.Node) =>
  ts.isStringLiteral(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node);

// An at sign that starts a tag in a comment, also inside a literal. The spaces are those of TypeScript.
const startsTag = /[\s\x85\u200b]@(?!\s)/u;

// A complete literal is inert text, unless it could end the comment or start
// another tag. Blank the others, so that their contents are not read as syntax.
// The braces of an object literal or a pattern are a pair like any other. Those of a block stay.
function blankLiterals({ text, source }: ClauseSyntax): string {
  let output = text;
  const replace = (node: ts.Node, blank: string) => {
    output = output.slice(0, node.getStart() - 1) + blank + output.slice(node.end - 1);
  };
  (function visit(node: ts.Node) {
    const literal = isLiteralText(node) ? node.getText() : '';
    if (literal && !/[\r\n\u2028\u2029]|\*\/|\{@link/u.test(literal) && !startsTag.test(literal))
      // Not a letter or a digit, which would join the name after the `${` of a template.
      replace(node, '+'.repeat(node.end - node.getStart()));
    if (ts.isObjectLiteralExpression(node) || ts.isObjectBindingPattern(node)) {
      const [open, close] = [node.getFirstToken(), node.getLastToken()];
      // Text that is not an expression, such as `{@link a}`, can lack them. Its braces stay.
      if (open && close) {
        replace(open, '(');
        replace(close, ')');
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  return output;
}

/** Whether a tag contains exactly one expression and cannot escape the generated call. */
export function tagExpression(clause: ClauseSyntax): boolean {
  const { source, diagnostics } = clause;
  if (diagnostics.length || !singleExpression(blankLiterals(clause))) return false;
  const [statement] = source.statements;
  if (
    source.statements.length !== 1 ||
    !ts.isExpressionStatement(statement) ||
    !ts.isParenthesizedExpression(statement.expression)
  )
    return false;
  const { expression } = statement.expression;
  // Reject trailing prose such as `x > 0, always`.
  return !ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.CommaToken;
}

/** The tags of a comment before a loop, in the order of their calls in its body. */
export const loopMarkers = ['invariant', 'decreases'];

/** The tags of a comment before a statement: a fact to prove there, and a lemma to use there. */
const statementTags = ['assert', 'lemma'];

/** A list of statements: a block, or the statements after a `case` or `default` of a `switch`. */
type StatementList = ts.Block | ts.CaseOrDefaultClause;
const isList = (node: ts.Node): node is StatementList => ts.isBlock(node) || ts.isCaseOrDefaultClause(node);

/**
 * Whether a statement is the whole branch of an `if` or the whole body of a loop, without braces. The rewrite puts it
 * in braces together with the calls of the comment before it. A declaration is left out: the braces would give
 * `if (c) let x = 1;`, which no program can have, a meaning. So is the statement of a label, which `continue` can name.
 */
export function bare(node: ts.Node): boolean {
  const { parent } = node;
  if (!parent) return false;
  const whole = ts.isIfStatement(parent)
    ? node === parent.thenStatement || node === parent.elseStatement
    : ts.isIterationStatement(parent, false) && node === parent.statement;
  let inner = node;
  while (ts.isLabeledStatement(inner)) inner = inner.statement;
  const declares =
    ts.isDeclarationStatement(inner) ||
    (ts.isVariableStatement(inner) && !!(inner.declarationList.flags & ts.NodeFlags.BlockScoped));
  return whole && !declares;
}

/** Whether a comment before a statement can state something there: the statement is in a list, or is a whole branch. */
const placed = (node: ts.Node) => (!!node.parent && isList(node.parent)) || bare(node);

/** Where a list of statements ends: at the closing brace of a block, or at the next `case` or the brace of a `switch`. */
export function listEnd(list: ts.Node): number {
  if (!ts.isCaseOrDefaultClause(list)) return list.end - 1;
  const { clauses } = list.parent;
  return clauses[clauses.indexOf(list) + 1]?.getStart() ?? list.parent.end - 1;
}

const ends = new WeakMap<StatementList, ts.JSDocTag[]>();
/**
 * The tags of the last JSDoc comment between the last statement of a list and its end. TypeScript attaches that comment
 * to no statement, so it is parsed here, in a text that has it at the same line and offset.
 */
function endTags(list: StatementList): ts.JSDocTag[] {
  let tags = ends.get(list);
  if (tags) return tags;
  const { text, fileName } = list.getSourceFile();
  // Like the comment before a statement: one on the line of the token before it belongs to that token.
  const range = ts
    .getLeadingCommentRanges(text, list.statements.end)
    ?.findLast(({ pos }) => text.startsWith('/**', pos));
  tags = [];
  if (range && range.end + /^\s*/.exec(text.slice(range.end))![0].length === listEnd(list)) {
    const padded = text.slice(0, range.pos).replaceAll(/[^\r\n]/g, ' ') + text.slice(range.pos, range.end) + ';';
    const [statement] = ts.createSourceFile(fileName, padded, ts.ScriptTarget.ES2022, true).statements;
    if (statement) tags = [...ts.getJSDocTags(statement)];
  }
  ends.set(list, tags);
  return tags;
}
const endAssertions = (node: ts.Node) =>
  isList(node) ? endTags(node).filter(({ tagName }) => statementTags.includes(tagName.text)) : [];

/**
 * Whether the last statement of a list leaves it, so that nothing gets to its end. A `case` often has braces of its
 * own with the `break` inside them, and a comment after those braces would look like one for the next `case`.
 */
function leaves(node: ts.Node): boolean {
  let last = isList(node) && node.statements.at(-1);
  while (last && ts.isBlock(last) && ts.isCaseOrDefaultClause(node)) last = last.statements.at(-1);
  return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isBreakOrContinueStatement(last));
}

/** Whether a `switch` has a `break` that ends it. One in a loop or a `switch` inside it ends that one. */
const breaks = (node: ts.Node): boolean =>
  (ts.isBreakStatement(node) && !node.label) ||
  (!ts.isFunctionLike(node) &&
    !ts.isClassLike(node) &&
    !ts.isIterationStatement(node, false) &&
    !ts.isSwitchStatement(node) &&
    !!ts.forEachChild(node, breaks));

/**
 * Whether a statement always leaves, so that nothing gets to the statement after it. Only the form of the code
 * decides: no condition is read, and a loop or a statement with a label counts as one that ends.
 */
export function alwaysLeaves(node: ts.Node): boolean {
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node) || ts.isBreakOrContinueStatement(node)) return true;
  if (ts.isBlock(node)) return node.statements.some(alwaysLeaves);
  if (ts.isIfStatement(node))
    return !!node.elseStatement && alwaysLeaves(node.thenStatement) && alwaysLeaves(node.elseStatement);
  if (ts.isTryStatement(node))
    return (
      (!!node.finallyBlock && alwaysLeaves(node.finallyBlock)) ||
      (alwaysLeaves(node.tryBlock) && (!node.catchClause || alwaysLeaves(node.catchClause.block)))
    );
  // Each `case` falls into the next one, so the last one decides, and without a `default` no `case` may be taken.
  if (ts.isSwitchStatement(node)) {
    const { clauses } = node.caseBlock;
    return (
      clauses.some(ts.isDefaultClause) &&
      clauses.at(-1)!.statements.some(alwaysLeaves) &&
      !clauses.some((clause) => clause.statements.some(breaks))
    );
  }
  return false;
}

/**
 * Whether no path gets to a node, or to the end of a list of statements with `end`: a statement before it in a list
 * around it always leaves. A function is judged alone, because a call of it can stand anywhere.
 */
export function unreached(node: ts.Node, end = false): boolean {
  if (end && isList(node) && node.statements.some(alwaysLeaves)) return true;
  for (let at = node; at.parent; at = at.parent) {
    if (at !== node && (ts.isFunctionLike(at) || ts.isClassLike(at))) return false;
    const list = at.parent;
    if (isList(list) && list.statements.slice(0, list.statements.indexOf(at as ts.Statement)).some(alwaysLeaves))
      return true;
  }
  return false;
}

/** For an assertion, a lemma or an invariant at a place that {@link unreached} names. */
export const nothingGetsTo = (name: string) =>
  `Nothing gets to this ${name}, because the code before it always leaves. Put it where the code can get to it`;

/** Whether a node is the arrow function that a call of `reduce` gets first. The lowering reads its invariants. */
const reduceCallback = (node: ts.Node): node is ts.ArrowFunction =>
  ts.isArrowFunction(node) &&
  ts.isCallExpression(node.parent) &&
  node.parent.arguments[0] === node &&
  ts.isPropertyAccessExpression(node.parent.expression) &&
  node.parent.expression.name.text === 'reduce';

/**
 * A comment in a function body: assertions before a statement, the invariants and the measure of a loop, or the
 * invariants of the callback of a `reduce`.
 */
export interface BodyComment {
  node: ts.Node;
  tags: ts.JSDocTag[];
  /** Absent for assertions and callbacks. */
  loop?: ts.IterationStatement;
  callback?: ts.ArrowFunction;
  /** Set for assertions at the end of the list of statements `node`, where no statement follows. */
  end?: true;
}

// A proof can invoke several lemmas before the same statement, including before a loop's invariants.
// TypeScript supplies only the final comment. Read the preceding lemma calls in source order too.
function statementClauses(node: ts.Node) {
  const tags = ts.getJSDocTags(node);
  if (!tags.some(({ tagName }) => statementTags.includes(tagName.text) || loopMarkers.includes(tagName.text)))
    return tags;
  const { jsDoc = [] } = node as ts.Node & { jsDoc?: ts.JSDoc[] };
  const calls: ts.JSDocTag[] = [];
  for (const doc of jsDoc.slice(0, -1)) {
    if (!doc.tags?.length || !doc.tags.every((t) => t.tagName.text === 'lemma')) calls.length = 0;
    else calls.push(...doc.tags);
  }
  return [...calls, ...tags];
}

/**
 * The comments that state something in the body of a function, method or variable with an arrow function, in the order
 * of the places where their calls go. Those in a function inside that body are read too: each becomes the call that
 * could stand in its place, so the lowering checks it or refuses it as it does that call. Those in a class inside the
 * body are left out, because nothing checks it.
 */
export function bodyComments(host: ts.Node): BodyComment[] {
  const fn = ts.isVariableStatement(host) ? host.declarationList.declarations[0]?.initializer : host;
  const body = fn && ts.isFunctionLike(fn) && (fn as ts.FunctionLikeDeclaration).body;
  const found: BodyComment[] = [];
  function visit(node: ts.Node) {
    if (reduceCallback(node)) {
      const tags = ts.getJSDocTags(node).filter(({ tagName }) => tagName.text === 'invariant');
      if (tags.length) found.push({ node, tags, callback: node });
    }
    if (ts.isClassLike(node)) return;
    const loop = ts.isIterationStatement(node, false) && node;
    if (loop || placed(node)) {
      const tags = statementClauses(node);
      const assertions = placed(node) ? tags.filter(({ tagName }) => statementTags.includes(tagName.text)) : [];
      if (assertions.length) found.push({ node, tags: assertions });
      const clauses = tags.filter(({ tagName }) => loopMarkers.includes(tagName.text));
      if (loop && clauses.length) found.push({ node, tags: clauses, loop });
    }
    ts.forEachChild(node, visit);
    const last = endAssertions(node);
    // The tags stay unbound after a statement that leaves the block. An assertion that nothing reaches proves nothing.
    if (last.length && !unreached(node, true)) found.push({ node, tags: last, end: true });
  }
  if (body) visit(body);
  // The calls of a loop go into its body, after those of a callback in its head.
  const place = ({ node, loop, callback, end }: BodyComment) =>
    end ? listEnd(node) : (loop?.statement ?? callback?.body ?? node).getStart();
  return found.sort((a, b) => place(a) - place(b));
}

/** The tags of {@link bodyComments}. */
export const bodyTags = (host: ts.Node) => bodyComments(host).flatMap(({ tags }) => tags);

/**
 * The text after the name of a tag in a function body. Each line break is blank, with the star after it,
 * so an expression can have several lines and every offset stays the same. A line break in a literal is part of
 * its value, so that text is returned as it is, and {@link tagExpression} rejects it.
 */
export function bodyClause(tag: ts.JSDocTag): string {
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  const text = raw.replaceAll(/\r?\n[ \t]*\*?/g, (line) => ' '.repeat(line.length));
  if (text === raw) return text;
  const start = text.length - text.trimStart().length - 1;
  const broken = (node: ts.Node): boolean =>
    (isLiteralText(node) && /[\r\n]/.test(raw.slice(start + node.getStart(), start + node.end))) ||
    !!ts.forEachChild(node, broken);
  return broken(clauseSyntax(normalizeClause(text), tag).source) ? raw : text;
}

/** Find calls by syntax, including those inside template substitutions. Labels are still
 * present when checking a dependency before the annotation pass blanks them. */
export function clauseCalls(tag: ts.JSDocTag): string[] {
  let text = normalizeClause(bodyClause(tag));
  if (tag.tagName.text === 'ensures') text = text.replace(/^[A-Za-z_]\w*[ \t]*:[ \t]*/, '');
  const names: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) names.push(node.expression.text);
    ts.forEachChild(node, visit);
  }
  visit(clauseSyntax(text, tag).source);
  return names;
}

/** The first problem in a comment before a loop or a statement. The tags of a misplaced comment stay unbound. */
export function bodyProblem(node: ts.Node): { tag: ts.JSDocTag; message: string } | undefined {
  const loop = ts.isIterationStatement(node, false);
  const callback = reduceCallback(node);
  let measured = false;
  const before = callback ? ts.getJSDocTags(node) : loop || placed(node) ? statementClauses(node) : [];
  for (const tag of [...before, ...endAssertions(node)]) {
    const name = tag.tagName.text;
    if (loop && (name === 'requires' || name === 'ensures'))
      return { tag, message: `@${name} belongs to a function. Use @invariant before a loop` };
    const read = statementTags.includes(name)
      ? placed(node) || !before.includes(tag)
      : callback
        ? name === 'invariant'
        : loop && loopMarkers.includes(name);
    if (!read) continue;
    if (!before.includes(tag) && leaves(node))
      return {
        tag,
        message: `Nothing gets to this @${name}, because the statement before it leaves the block. Put the comment before that statement`,
      };
    if (name !== 'decreases' && unreached(node, !before.includes(tag)))
      return { tag, message: nothingGetsTo('@' + name) };
    const clause = bodyClause(tag);
    // Only a space, a tab or a line break, which is blank here, ends the name of the tag for the rewrite.
    if (!/^[ \t]/.test(clause) || !tagExpression(clauseSyntax(normalizeClause(clause), tag)))
      return { tag, message: name === 'lemma' ? lemmaUse : expressionExpected(tag, '') };
    if (name === 'decreases' && measured) return { tag, message: 'Expected one @decreases before a loop' };
    measured ||= name === 'decreases';
  }
  return ts.forEachChild(node, bodyProblem);
}

/** For a call of `invariant` that is not read where it stands. */
export const invariantFirst =
  'Put invariant first in the body of a loop or of the callback of a reduce. Where a local of that body has a name that an @invariant comment uses, state every invariant in the comment';

const lemmaUse = 'Expected the call of one lemma after @lemma, as in @lemma name(a, b)';

const lemmaPlace =
  'Expected @lemma alone on its line in the comment of a top-level function declaration, or @lemma name(a, b) on its own line directly before a statement or the closing brace of a block of a checked function';

const invariantPlace =
  'Expected @invariant on its own line directly before a loop of a checked function, or before the callback of a reduce in one';

/** Whether a position is in the body of a top-level function or of a class member. */
export function inBody(source: ts.SourceFile, offset: number): boolean {
  return source.statements
    .flatMap((s): ts.Node[] =>
      ts.isClassDeclaration(s)
        ? [...s.members]
        : ts.isVariableStatement(s)
          ? s.declarationList.declarations.flatMap((d) => d.initializer ?? [])
          : [s],
    )
    .some((fn) => {
      const body = ts.isFunctionLike(fn) && (fn as ts.FunctionLikeDeclaration).body;
      return !!body && body.pos <= offset && offset < body.end;
    });
}

/** The message for a tag that belongs to nothing that is checked. Set `message` for one outside a function body. */
export function strayTag(source: ts.SourceFile, offset: number, message: string): string {
  const [name] = /^\w+/.exec(source.text.slice(offset + 1))!;
  if (name === 'assert')
    return 'Expected @assert on its own line directly before a statement or the closing brace of a block of a checked function';
  if (name === 'lemma') return lemmaPlace;
  const statement = source.statements.find((s) => s.pos <= offset && offset < s.end);
  if (statement && addsToPrototype(statement)) return oldClassUnsupported;
  if (statement && assignsFunction(statement)) return assignedFunctionUnsupported;
  if (!inBody(source, offset)) return message;
  if (name === 'invariant') return invariantPlace;
  return name === 'decreases'
    ? 'Expected @decreases on its own line directly before a loop of a checked function'
    : `@${name} has no meaning inside a function body`;
}

// Implication is syntax inside a proof clause. Lower it before type checking so
// a guard narrows the consequent just as it does in an ordinary disjunction.
// Process call nodes, not text matches, to handle nested calls and commas.
function implicationEdits({ text, source, diagnostics }: ClauseSyntax, base: number) {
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

/**
 * Name the quantifiers by an import that no code can use, where `forall` in code could be the program's own. A name
 * that the clause itself binds, as in `(forall) => forall(...)`, is no quantifier.
 */
export function quantifierEdits({ source }: ClauseSyntax, prefix: string) {
  const edits: { start: number; end: number; text: string }[] = [];
  const own = new Set<string>();
  (function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && bindingName(node)) own.add(prefix + node.text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && quantifiers.includes(node.expression.text))
      edits.push({
        start: node.expression.getStart() - 1,
        end: node.expression.end - 1,
        text: prefix + node.expression.text,
      });
    ts.forEachChild(node, visit);
  })(source);
  return edits.filter((edit) => !own.has(edit.text));
}

// Both rewrites refer to the original expression. Numeric limits replace
// property accesses while implications replace only delimiters and the callee.
export function contractEdits(input: string | ClauseSyntax, base = 0, declaresImplies = false) {
  // Native .vts clauses are already in the program. Parse a fragment only if it needs edits.
  if (typeof input === 'string' && !input.includes('_VALUE') && (declaresImplies || !input.includes('implies')))
    return [];
  const clause = typeof input === 'string' ? clauseSyntax(input) : input;
  const edits = limitEdits(clause, base);
  if (!declaresImplies) edits.push(...implicationEdits(clause, base));
  return edits.toSorted((a, b) => a.start - b.start);
}

/**
 * The body of a function or method with `@trusted`. Its contract is assumed, so no check reads the code. TypeScript still
 * checks its types.
 */
export function trustedBody(node: ts.Node): ts.ConciseBody | undefined {
  const fn = ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.initializer : node;
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isArrowFunction(fn))) return;
  return ts.getJSDocTags(node).some(({ tagName }) => tagName.text === 'trusted') ? fn.body : undefined;
}

export const trustedBodies = (file: ts.SourceFile) => file.statements.flatMap((node) => trustedBody(node) ?? []);

// Recognize the local binding (including import aliases), never the spelling
// of a call. A shadowing parameter called "requires" is not a contract.
export function marker(checker: ts.TypeChecker, call: ts.CallExpression) {
  if (!ts.isIdentifier(call.expression)) return;
  const binding = checker.getSymbolAtLocation(call.expression)?.declarations?.[0];
  // The declaration that `annotate` adds. A method has an import instead.
  if (call.expression.text === snapshotCall && binding && !ts.isImportSpecifier(binding)) return 'snapshot';
  if (!binding || !ts.isImportSpecifier(binding) || binding.isTypeOnly) return;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  if (
    clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
    !ts.isStringLiteral(source) ||
    source.text !== '@verifyscript/core'
  )
    return;
  return (binding.propertyName ?? binding.name).text;
}

/** Whether a statement stands for a clause in a comment, which runs no code. No other code can use the name. */
export const isClause = (node: ts.Node) =>
  (ts.isExpressionStatement(node) && node.getText().startsWith('__verifyscript_js_')) ||
  (ts.isVariableStatement(node) &&
    !!node.declarationList.declarations[0]?.initializer?.getText().startsWith(snapshotCall + '('));

/** The code in the body of a trusted function. The clauses of its contract are read. */
export function unreadCode(node: ts.Node): ts.Node[] {
  const body = trustedBody(node);
  return body ? (ts.isBlock(body) ? body.statements.filter((s) => !isClause(s)) : [body]) : [];
}

/** The parts of a function that a check reads: all of it, or the signature and the contract of a trusted one. */
export function readParts(fn: ts.FunctionLikeDeclaration): ts.Node[] {
  const body = trustedBody(fn);
  if (!body) return [fn];
  const clauses = ts.isBlock(body) ? body.statements.filter(isClause) : [];
  return [...(fn.typeParameters ?? []), ...fn.parameters, ...(fn.type ? [fn.type] : []), ...clauses];
}

/** A tag that makes the declaration with it one that is checked. */
export const contractTag = /@(?:requires|ensures|invariant|snapshot|reads|writes|preserves)\b/;

/** Whether a declaration has a contract, also in a comment inside it. */
export const hasContractTag = (node: ts.Node) => contractTag.test(node.getFullText());

/**
 * The names of postconditions, as in `@ensures positive: result > 0`, and the text with a blank in place of each. The
 * offsets stay the same, so all isolated projections (including mutation assertions) share one mapping.
 */
export function clauseNames(source: ts.SourceFile) {
  const { text } = source;
  if (!/@ensures[ \t]+[A-Za-z_]\w*[ \t]*:/.test(text)) return;
  const labels: { start: number; end: number; clause: string }[] = [];
  const chars = text.split('');
  const found = (problem?: { offset: number; message: string }) => ({ text: chars.join(''), labels, problem });
  for (const statement of source.statements) {
    for (const node of ts.isClassDeclaration(statement) ? statement.members : [statement]) {
      const names = new Set<string>();
      for (const tag of ts.getJSDocTags(node)) {
        if (tag.tagName.text !== 'ensures') continue;
        const match = /^[ \t]+([A-Za-z_]\w*)[ \t]*:/.exec(text.slice(tag.tagName.end, tag.end));
        if (!match) continue;
        const offset = tag.getStart();
        // Isolated projections run the JSDoc pass again. Never let a
        // second label on the same tag become a new clause in that pass.
        if (/^[ \t]*[A-Za-z_]\w*[ \t]*:/.test(text.slice(tag.tagName.end + match[0].length, tag.end)))
          return found({ offset, message: 'Expected one postcondition name' });
        const clause = match[1]!;
        if (names.has(clause)) return found({ offset, message: 'Duplicate postcondition name: ' + clause });
        names.add(clause);
        labels.push({ start: offset, end: tag.end, clause });
        chars.fill(' ', tag.tagName.end, tag.tagName.end + match[0].length);
      }
    }
  }
  return found();
}
