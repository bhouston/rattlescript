import ts from 'typescript';
import { frozenValue } from './constant-tables.js';
import { memberKey, moduleWrites, unwrap } from './module-writes.js';
import { Unsupported } from './unsupported.js';

// Contracts on the methods of a constant object literal, as in `export const Projection = { clamp(lat) { ... } }`. A
// method that does not use `this` is a function of the module, because an object literal has no scope of its own. So a
// copy of it goes to the end of the text as a top-level function, and every later step checks only that copy.

/** Stands for the dot in the name of a copy. It is a letter, so the result is a name that no other code writes. */
const dot = '\u1427';

type Key = ts.Identifier | ts.StringLiteral;
const literalKey = (name: ts.PropertyName | undefined): name is Key =>
  !!name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text !== '__proto__';

// A digit cannot start an identifier. Use one to mark a quoted key, encoded so no
// punctuation, line break or escape from a key can become code in the copy.
const part = (key: Key) =>
  dot + (ts.isIdentifier(key) ? key.text : '0' + Buffer.from(key.text, 'utf16le').toString('hex'));

/** The name of a function in a report, as in `Projection.clamp` or `texts["row.closed"]`. */
export const shownName = (name: string) =>
  name
    .split(dot)
    .map((key, i) =>
      !i
        ? key
        : key.startsWith('0')
          ? `[${JSON.stringify(Buffer.from(key.slice(1), 'hex').toString('utf16le'))}]`
          : '.' + key,
    )
    .join('');

export interface CopiedMethods {
  text: string;
  /** The position in the source of one in `text`. */
  origin(offset: number): number;
  problems: { offset: number; message: string }[];
}

/** Whether code uses the object of a call. A function in it has a `this` of its own, except for an arrow function. */
const usesReceiver = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword ||
  node.kind === ts.SyntaxKind.SuperKeyword ||
  !!ts.forEachChild(
    node,
    (child) =>
      !ts.isFunctionDeclaration(child) &&
      !ts.isFunctionExpression(child) &&
      !ts.isClassLike(child) &&
      usesReceiver(child),
  );

/** From a tag of a contract to the end of its comment, so also the part after an @ in a string. */
const contractText =
  /@(?:requires|ensures|decreases|invariant|assert|lemma|spec|snapshot|reads|writes|preserves)\b(?:(?!\*\/)[^])*/g;

/** Whether a function expression uses its own name. The copy has another one, so a use would reach another function. */
const usesName = (node: ts.Node, own: ts.Identifier): boolean =>
  (ts.isIdentifier(node) &&
    node !== own &&
    node.text === own.text &&
    !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) ||
  !!ts.forEachChild(node, (child) => usesName(child, own));

/** The function of a member whose name is written out. */
function methodOf(member: ts.ObjectLiteralElementLike) {
  if (!literalKey(member.name)) return;
  const fn = ts.isPropertyAssignment(member) ? unwrap(member.initializer) : member;
  if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn))
    return fn.body && !fn.asteriskToken ? { name: member.name, fn } : undefined;
  return;
}

function readWrites(file: ts.SourceFile) {
  try {
    return moduleWrites(file);
  } catch (e) {
    if (e instanceof Unsupported) return e;
    throw e;
  }
}

/** Why the object may have another function under the name of a method. */
function replacement(d: ts.VariableDeclaration, object: ts.ObjectLiteralExpression, name: Key, path: Key[]) {
  const parent = shownName(d.name.getText() + path.map(part).join(''));
  const own = shownName(d.name.getText() + [...path, name].map(part).join(''));
  if (!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return `Declare ${d.name.getText()} with const`;
  const others = object.properties.filter((other) => other.name !== name);
  const later = (other: ts.Node) => other.pos > name.pos;
  if (
    others.some((other) =>
      other.name ? (memberKey(other.name) ?? (later(other) && name.text)) === name.text : later(other),
    )
  )
    return `Another member of ${parent} may replace ${own}. Remove that member, or put it before ${name.text}`;
  const writes = readWrites(d.getSourceFile());
  if (writes instanceof Unsupported) return writes.message;
  const same = (node: ts.Node) => node.getText() === d.name.getText();
  if (
    writes.properties.has(name.text) ||
    writes.added.has(name.text) ||
    writes.computed.some((written) => path.length > 0 || same(unwrap(written))) ||
    writes.classes.some((change) => same(change.name) && (change.key ?? name.text) === name.text)
  )
    return `${own} may be replaced, because the file writes a property ${name.text} or a calculated property of ${parent}. Remove that write`;
  return undefined;
}

/** Each object on the way to a method must still hold the member in its literal. */
function* fields(
  d: ts.VariableDeclaration,
  object: ts.ObjectLiteralExpression,
  path: Key[] = [],
  problem?: string,
): Generator<{
  member: ts.ObjectLiteralElementLike;
  object: ts.ObjectLiteralExpression;
  path: Key[];
  problem: string | undefined;
}> {
  for (const member of object.properties) {
    yield { member, object, path, problem };
    if (!ts.isPropertyAssignment(member) || !literalKey(member.name)) continue;
    const nested = frozenValue(member.initializer)?.node;
    if (nested && ts.isObjectLiteralExpression(nested))
      yield* fields(d, nested, [...path, member.name], problem ?? replacement(d, object, member.name, path));
  }
}

type Embedded = ts.ArrowFunction | ts.FunctionExpression;
type Site = {
  member: ts.ObjectLiteralElementLike | Embedded;
  copied: string;
  context?: string;
  exported?: ts.ExportAssignment;
  replaced?: () => string | undefined;
};

/** Only expressions evaluated at module scope. Do not lift a function out of a closure. */
function* sites(source: ts.SourceFile): Generator<Site> {
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const value = unwrap(statement.expression);
      if (ts.isObjectLiteralExpression(value)) {
        for (const member of value.properties) {
          const key = member.name;
          yield {
            member,
            exported: statement,
            copied: 'default' + (literalKey(key) ? part(key) : ''),
            replaced: () =>
              literalKey(key) &&
              value.properties.some(
                (other) => other !== member && (!other.name || (memberKey(other.name) ?? key.text) === key.text),
              )
                ? `Another member may replace default.${key.text}`
                : undefined,
          };
        }
      } else if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const member = value.right;
        if (ts.isArrowFunction(member) || ts.isFunctionExpression(member))
          yield { member, exported: statement, copied: 'default' + dot + (member.name?.text ?? 'function') };
      }
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      const value = d.initializer && unwrap(d.initializer);
      if (!value || !ts.isIdentifier(d.name)) continue;
      const owner = d.name.text;
      const object = frozenValue(value)?.node;
      if (object && ts.isObjectLiteralExpression(object)) {
        for (const { member, object: parent, path, problem } of fields(d, object)) {
          const method = methodOf(member);
          const keys = method ? [...path, method.name] : path;
          yield {
            member,
            copied: owner + keys.map(part).join(''),
            ...(d.type && {
              context: `(typeof ${owner})${keys.map((key) => `[${JSON.stringify(key.text)}]`).join('')}`,
            }),
            ...(method && { replaced: () => problem ?? replacement(d, parent, method.name, path) }),
          };
        }
      } else if (statement.declarationList.flags & ts.NodeFlags.Const) {
        const list = ts.isArrayLiteralExpression(value)
          ? value.elements
          : ts.isCallExpression(value)
            ? value.arguments
            : [];
        for (const [index, member] of list.entries())
          if (ts.isArrowFunction(member) || ts.isFunctionExpression(member))
            yield {
              member,
              copied: owner + dot + (ts.isArrayLiteralExpression(value) ? 'element' : 'argument') + index,
            };
      }
    }
  }
}

/** Copy the methods with contracts, and hide the contracts of the originals. Undefined if there are none. */
export function copyObjectMethods(source: ts.SourceFile): CopiedMethods | undefined {
  const { text } = source;
  const problems: CopiedMethods['problems'] = [];
  const pieces: { from: number; text: string; copy?: boolean }[] = [];
  const chars = text.split('');
  const defaults = new Set<ts.ExportAssignment>();
  for (const { member, copied, context, replaced, exported } of sites(source)) {
    const tags = ts.getJSDocTags(member).map(({ tagName }) => tagName.text);
    if (!tags.some((tag) => ['requires', 'ensures', 'decreases'].includes(tag))) continue;
    const method =
      ts.isArrowFunction(member) || ts.isFunctionExpression(member)
        ? !member.asteriskToken && { name: member, fn: member }
        : methodOf(member);
    const at = (member.name ?? member).getStart();
    const refuse = (message: string) => problems.push({ offset: at, message });
    const start = (member as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc?.[0]?.getStart();
    if (!method || start === undefined) {
      refuse(
        'In an object, a contract works only in the comment before a method or a function field with an identifier or a quoted name. Write a top-level function',
      );
      continue;
    }
    const { name, fn } = method;
    const comment = text.slice(start, member.getStart());
    const contracts = member.getFullText().match(contractText)?.join(' ') ?? '';
    const receiver = usesReceiver(fn) || /\bthis\b/.test(contracts);
    const ownName = ts.isFunctionExpression(fn) ? fn.name : undefined;
    const reason = receiver
      ? `${shownName(copied)} uses this, which depends on how it is called. Move the values that it needs to constants of the module, or declare a class`
      : ownName && (usesName(fn, ownName) || contracts.match(/[\w$\u0080-\uffff]+/g)?.includes(ownName.text))
        ? `${shownName(copied)} uses its own name ${ownName.text}, which only that function expression declares. Write a top-level function, and use it in the object`
        : tags.includes('trusted')
          ? '@trusted works only on a top-level function or a method of a class'
          : text.includes(dot)
            ? `The file contains the letter ${dot}, which the check of object methods reserves`
            : replaced?.();
    if (reason) {
      refuse(reason);
      continue;
    }
    if (exported && !defaults.has(exported)) {
      // Give the exported expression the same checks as a module constant. The
      // inserted name must be fresh and the header must contain no comments.
      const start = exported.getStart();
      const header = text.slice(start, exported.expression.getStart());
      const binding = 'vsData';
      if (text.includes(binding) || /\\u/.test(text) || !/^export[ \t]+default[ \t]+$/.test(header)) {
        refuse('Give the default export a name and export it separately');
        continue;
      }
      chars.splice(start, header.length, ...`const ${binding} =`.padEnd(header.length).split(''));
      pieces.push({ from: start, text: `\n;export default ${binding};\n` });
      defaults.add(exported);
    }
    // Only the copy keeps its contracts. The types in the comment of the original still count.
    const { pos, end } = member;
    for (const block of text.slice(pos, end).matchAll(/\/\*\*[\s\S]*?\*\//g))
      for (const tag of block[0].matchAll(
        /@(?!param\b|returns?\b|type\b|template\b|typedef\b|property\b|this\b)(?=\w)/g,
      ))
        chars[pos + block.index + tag.index] = ' ';
    const put = (from: number, inserted: string) => pieces.push({ from, text: inserted });
    const copy = (from: number, to: number) => pieces.push({ from, text: text.slice(from, to), copy: true });
    put(start, '\n');
    pieces.push({ from: start, text: comment, copy: true });
    if (ts.isArrowFunction(fn)) {
      // Keep contextual typing when the copy leaves the annotated object literal.
      const signature = context && fn.parameters.some((p) => !p.type) ? `: ${context}` : '';
      put(name.getStart(), `const ${copied}${signature} = `);
      copy(fn.getStart(), fn.end);
      put(fn.end, ';\n');
    } else {
      put(name.getStart(), `${fn.modifiers?.length ? 'async ' : ''}function ${copied}`);
      const open = fn
        .getChildren()
        .find((n) => [ts.SyntaxKind.OpenParenToken, ts.SyntaxKind.LessThanToken].includes(n.kind))!;
      copy(open.getStart(), fn.end);
      put(fn.end, '\n');
    }
  }
  if (!pieces.length && !problems.length) return;
  const starts: number[] = [];
  let result = chars.join('');
  for (const piece of pieces) {
    starts.push(result.length);
    result += piece.text;
  }
  return {
    text: result,
    problems,
    origin(offset) {
      const i = starts.findLastIndex((start) => start <= offset);
      const piece = pieces[i];
      return !piece ? offset : piece.copy ? piece.from + offset - starts[i]! : piece.from;
    },
  };
}
