import ts from 'typescript';
import { bindingName } from './jsdoc-numeric.js';
import { limitEdits } from './numeric-limits.js';
import { addsToPrototype, oldClassUnsupported } from './unsupported-styles.js';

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

export const expressionExpected = (tag: string, lines = 'on one line ') =>
  `Expected one expression ${lines}after @${tag}. Put notes above the tags` +
  (tag === 'decreases' ? '' : `, and split a long condition into several @${tag} tags`);

const isLiteralText = (node: ts.Node) =>
  ts.isStringLiteral(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node);

// A complete literal is inert text, unless it could end the comment or start
// another tag. Blank the others, so that their contents are not read as syntax.
// The braces of an object literal or a pattern are a pair like any other. Those of a block stay.
function blankLiterals(text: string, all = false): string {
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  let output = text;
  const replace = (node: ts.Node, blank: string) => {
    output = output.slice(0, node.getStart() - 1) + blank + output.slice(node.end - 1);
  };
  (function visit(node: ts.Node) {
    if (isLiteralText(node) && (all || !/[@\r\n\u2028\u2029]|\*\//u.test(node.getText())))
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

/** The syntax tree of a text without syntax errors. */
function parses(text: string): ts.SourceFile | undefined {
  const source = ts.createSourceFile('predicate.ts', text, ts.ScriptTarget.ES2022);
  return (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ? undefined : source;
}

/** Whether `text` can follow a contract tag. */
export function tagExpression(text: string): boolean {
  return singleExpression(blankLiterals(text)) && parsesAsExpression(text);
}

// Prose after an expression, such as `x > 0 must be positive` or `x > 0, always`,
// would otherwise surface as several TypeScript errors in the generated call.
function parsesAsExpression(text: string): boolean {
  const source = parses('(' + text + ')');
  if (!source) return false;
  // singleExpression has balanced the delimiters, so the outer parentheses match.
  const { expression } = (source.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression;
  return !ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.CommaToken;
}

/** The tags of a comment before a loop, in the order of their calls in its body. */
export const loopMarkers = ['invariant', 'decreases'];

/** The tags of a comment before a statement: a fact to prove there, and a lemma to use there. */
const statementTags = ['assert', 'lemma'];

/** Whether a node is a statement in a list of statements: in a block, or after a `case` of a `switch`. */
const inBlock = (node: ts.Node) => !!node.parent && (ts.isBlock(node.parent) || ts.isCaseOrDefaultClause(node.parent));

const ends = new WeakMap<ts.Block, ts.JSDocTag[]>();
/**
 * The tags of the last JSDoc comment between the last statement of a block and its closing brace. TypeScript attaches
 * that comment to no node, so it is parsed here, in a text that has it at the same line and offset.
 */
function endTags(block: ts.Block): ts.JSDocTag[] {
  let tags = ends.get(block);
  if (tags) return tags;
  const { text, fileName } = block.getSourceFile();
  // Like the comment before a statement: one on the line of the token before it belongs to that token.
  const range = ts
    .getLeadingCommentRanges(text, block.statements.end)
    ?.findLast(({ pos }) => text.startsWith('/**', pos));
  tags = [];
  if (range && text.slice(range.end).trimStart().startsWith('}')) {
    const padded = text.slice(0, range.pos).replaceAll(/[^\r\n]/g, ' ') + text.slice(range.pos, range.end) + ';';
    const [statement] = ts.createSourceFile(fileName, padded, ts.ScriptTarget.ES2022, true).statements;
    if (statement) tags = [...ts.getJSDocTags(statement)];
  }
  ends.set(block, tags);
  return tags;
}
const endAssertions = (node: ts.Node) =>
  ts.isBlock(node) ? endTags(node).filter(({ tagName }) => statementTags.includes(tagName.text)) : [];

/** Whether the last statement of a block leaves it, so that nothing gets to its closing brace. */
function leaves(node: ts.Node): boolean {
  const last = ts.isBlock(node) && node.statements.at(-1);
  return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isBreakOrContinueStatement(last));
}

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
  /** Set for assertions at the end of the block `node`, where no statement follows. */
  end?: true;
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
    if (loop || inBlock(node)) {
      const tags = ts.getJSDocTags(node);
      const assertions = inBlock(node) ? tags.filter(({ tagName }) => statementTags.includes(tagName.text)) : [];
      if (assertions.length) found.push({ node, tags: assertions });
      const clauses = tags.filter(({ tagName }) => loopMarkers.includes(tagName.text));
      if (loop && clauses.length) found.push({ node, tags: clauses, loop });
    }
    ts.forEachChild(node, visit);
    const last = endAssertions(node);
    // The tags stay unbound after a statement that leaves the block. An assertion that nothing reaches proves nothing.
    if (last.length && !leaves(node)) found.push({ node, tags: last, end: true });
  }
  if (body) visit(body);
  // The calls of a loop go into its body, after those of a callback in its head.
  const place = ({ node, loop, callback, end }: BodyComment) =>
    end ? node.end - 1 : (loop?.statement ?? callback?.body ?? node).getStart();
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
  const broken = (node: ts.Node): boolean =>
    (isLiteralText(node) && /[\r\n]/.test(raw.slice(node.getStart() - 1, node.end - 1))) ||
    !!ts.forEachChild(node, broken);
  return text !== raw && broken(ts.createSourceFile('clause.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true))
    ? raw
    : text;
}

/** The code after the name of a tag, with every literal blank. Only the code in the `${…}` of a template stays. */
export function clauseCode(tag: ts.JSDocTag): string {
  const text = bodyClause(tag);
  return parses('(' + text + ')') ? blankLiterals(text, true) : text;
}

/** The first problem in a comment before a loop or a statement. The tags of a misplaced comment stay unbound. */
export function bodyProblem(node: ts.Node): { tag: ts.JSDocTag; message: string } | undefined {
  const loop = ts.isIterationStatement(node, false);
  const callback = reduceCallback(node);
  let measured = false;
  const before = loop || callback || inBlock(node) ? ts.getJSDocTags(node) : [];
  for (const tag of [...before, ...endAssertions(node)]) {
    const name = tag.tagName.text;
    if (loop && (name === 'requires' || name === 'ensures'))
      return { tag, message: `@${name} belongs to a function. Use @invariant before a loop` };
    const read = statementTags.includes(name)
      ? inBlock(node) || !before.includes(tag)
      : callback
        ? name === 'invariant'
        : loop && loopMarkers.includes(name);
    if (!read) continue;
    if (!before.includes(tag) && leaves(node))
      return {
        tag,
        message: `Nothing gets to this @${name}, because the statement before it leaves the block. Put the comment before that statement`,
      };
    const clause = bodyClause(tag);
    // Only a space, a tab or a line break, which is blank here, ends the name of the tag for the rewrite.
    if (!/^[ \t]/.test(clause) || !tagExpression(clause.trim().replace(/;$/, '')))
      return { tag, message: name === 'lemma' ? lemmaUse : expressionExpected(name, '') };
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
  if (!inBody(source, offset)) return message;
  if (name === 'invariant') return invariantPlace;
  return name === 'decreases'
    ? 'Expected @decreases on its own line directly before a loop of a checked function'
    : `@${name} has no meaning inside a function body`;
}

// Implication is syntax inside a proof clause. Lower it before type checking so
// a guard narrows the consequent just as it does in an ordinary disjunction.
// Process call nodes, not text matches, to handle nested calls and commas.
function implicationEdits(text: string, base: number) {
  const edits: { start: number; end: number; text: string }[] = [];
  if (!text.includes('implies')) return edits;
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length) return edits;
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
export function quantifierEdits(text: string, prefix: string) {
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
  })(ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true));
  return edits.filter((edit) => !own.has(edit.text));
}

// Both rewrites refer to the original expression. Numeric limits replace
// property accesses while implications replace only delimiters and the callee.
export function contractEdits(text: string, base = 0, declaresImplies = false) {
  const edits = limitEdits(text, base);
  if (!declaresImplies) edits.push(...implicationEdits(text, base));
  return edits.toSorted((a, b) => a.start - b.start);
}

/**
 * The body of a top-level function with `@trusted`. Its contract is assumed, so no check reads the code. TypeScript still
 * checks its types.
 */
export function trustedBody(node: ts.Node): ts.ConciseBody | undefined {
  const fn = ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.initializer : node;
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn))) return;
  return ts.getJSDocTags(node).some(({ tagName }) => tagName.text === 'trusted') ? fn.body : undefined;
}

export const trustedBodies = (file: ts.SourceFile) => file.statements.flatMap((node) => trustedBody(node) ?? []);

/** Whether a statement stands for a clause in a comment, which runs no code. No other code can use the name. */
export const isClause = (node: ts.Node) =>
  ts.isExpressionStatement(node) && node.getText().startsWith('__rattlescript_js_');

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
