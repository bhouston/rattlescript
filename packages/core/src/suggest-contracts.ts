import type { FrontendDiagnostic } from './unsupported.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { contractTag } from './contract-expression.js';
import { declarationFile } from './extensions.js';
import type { Diagnostic, ProofDiagnostic } from '@verifyscript/ir';
import { analyze } from './pipeline.js';
import type { Options } from './verify.js';
import { isVoidZero } from './scopes.js';
import { commentType } from './syntax.js';

/** One finding of {@link suggestContracts} about a function that has no contract. */
export interface ContractSuggestion extends Diagnostic {
  /** The function that the suggestion is for. */
  name: string;
  /**
   * `failure`: a built-in check fails at this location, and `message` is the diagnostic of that check.
   * `guard`: an `if` at the start of the body throws here.
   */
  kind: 'failure' | 'guard';
  /**
   * An expression for a `@requires` tag. For a failure, the checker no longer reports the failure once the function
   * has this tag and those of the earlier suggestions for the same function. Absent when no simple precondition was
   * found.
   */
  requires?: string;
  /** How `requires` differs from the guard that it restates. */
  note?: string;
}

/** Result of {@link suggestContracts}. */
export interface ContractSuggestionReport {
  /** Suggestions in source order of their functions. Each one is a proposal to review, and no proof uses it. */
  suggestions: ContractSuggestion[];
  /** Code that could not be checked, so it has no suggestions. */
  unsupported: Diagnostic[];
}

interface Candidate {
  name: string;
  /** The function, arrow function or function expression. */
  node: ts.FunctionLikeDeclaration;
  /** The statement that carries the JSDoc comment. */
  anchor: ts.Statement | ts.MethodDeclaration;
  params: Set<string>;
}

/** Top-level functions and class methods with a body and without any contract. */
function candidates(source: ts.SourceFile): Candidate[] {
  const anchors = source.statements.flatMap((s): Candidate['anchor'][] =>
    ts.isClassDeclaration(s) && s.name ? s.members.filter(ts.isMethodDeclaration) : [s],
  );
  return anchors.flatMap((anchor): Candidate[] => {
    let node: ts.Node | undefined = anchor;
    let name =
      ts.isFunctionDeclaration(anchor) || (ts.isMethodDeclaration(anchor) && ts.isIdentifier(anchor.name))
        ? anchor.name
        : undefined;
    if (ts.isVariableStatement(anchor) && anchor.declarationList.declarations.length === 1) {
      const [declaration] = anchor.declarationList.declarations;
      node = declaration.initializer;
      if (ts.isIdentifier(declaration.name)) name = declaration.name;
    }
    if (
      !name ||
      !ts.isIdentifier(name) ||
      !node ||
      !(
        ts.isMethodDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node)
      )
    )
      return [];
    // A call of requires or ensures in the body is a contract too. A @trusted function is not checked at all.
    // A comment in the body, such as an invariant of a loop, is no contract of the function.
    if (
      !node.body ||
      contractTag.test(anchor.getFullText().slice(0, node.body.pos - anchor.pos)) ||
      /@trusted\b|\b(?:requires|ensures)\s*\(/.test(anchor.getFullText())
    )
      return [];
    const params = new Set(node.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])));
    const owner =
      ts.isMethodDeclaration(node) && ts.isClassDeclaration(node.parent) ? node.parent.name?.text : undefined;
    return [{ name: owner ? owner + '.' + name.text : name.text, node, anchor, params }];
  });
}

const pureCalls = /^(?:Number\.is(?:Finite|Integer|SafeInteger|NaN)|Array\.isArray|Math\.\w+)$/;
const comparisons: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.LessThanToken]: '>=',
  [ts.SyntaxKind.LessThanEqualsToken]: '>',
  [ts.SyntaxKind.GreaterThanToken]: '<=',
  [ts.SyntaxKind.GreaterThanEqualsToken]: '<',
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: '!==',
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '===',
};
const operators = new Set([
  ...Object.keys(comparisons).map(Number),
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
]);

/**
 * Whether a precondition can repeat the expression: it reads only parameters and has no effect.
 * ponytail: a fixed list of forms. Anything else gets no precondition. Add forms as real code needs them.
 */
function simple(e: ts.Expression, params: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(e)) return params.has(e.text) || ['undefined', 'NaN', 'Infinity'].includes(e.text);
  if (ts.isNumericLiteral(e) || ts.isBigIntLiteral(e) || ts.isStringLiteral(e)) return !/[@*]/.test(e.text);
  if (
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(e.kind) ||
    isVoidZero(e)
  )
    return true;
  if (ts.isParenthesizedExpression(e) || ts.isTypeOfExpression(e)) return simple(e.expression, params);
  if (ts.isPrefixUnaryExpression(e))
    return (
      [ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(e.operator) &&
      simple(e.operand, params)
    );
  if (ts.isBinaryExpression(e))
    return operators.has(e.operatorToken.kind) && simple(e.left, params) && simple(e.right, params);
  if (ts.isPropertyAccessExpression(e)) return !e.questionDotToken && simple(e.expression, params);
  if (ts.isElementAccessExpression(e))
    return !e.questionDotToken && simple(e.expression, params) && simple(e.argumentExpression, params);
  if (ts.isCallExpression(e))
    return pureCalls.test(e.expression.getText()) && e.arguments.every((argument) => simple(argument, params));
  return false;
}

const bare = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) ? bare(e.expression) : e);
/** The text on one line, without comments, so that it fits in a JSDoc tag. */
const text = (e: ts.Expression) =>
  ts
    .createPrinter({ removeComments: true })
    .printNode(ts.EmitHint.Expression, bare(e), e.getSourceFile())
    .replace(/\s+/g, ' ');
/** The text as an operand of a comparison: `(a || b) < c` must not become `a || b >= c`. */
const operand = (e: ts.Expression) => {
  const inner = bare(e);
  const loose = ts.isBinaryExpression(inner) && !/^[-+*/%]$/.test(inner.operatorToken.getText());
  return loose ? `(${text(inner)})` : text(inner);
};

/** Whether the expression is a bigint as far as the syntax shows: a literal, or a parameter declared as one. */
function big(e: ts.Expression, fn: ts.FunctionLikeDeclaration): boolean {
  if (ts.isBigIntLiteral(e)) return true;
  if (ts.isIdentifier(e))
    return fn.parameters.some(
      (p) => p.name.getText() === e.text && (p.type ?? commentType(p))?.kind === ts.SyntaxKind.BigIntKeyword,
    );
  return ts.forEachChild(e, (child) => ts.isExpression(child) && big(child, fn)) ?? false;
}

/** What must hold for a guard on `e` not to throw. `inexact` when it is stronger than that. */
function negated(input: ts.Expression, fn: ts.FunctionLikeDeclaration): { requires: string; inexact?: boolean }[] {
  const e = bare(input);
  if (ts.isBinaryExpression(e)) {
    const kind = e.operatorToken.kind;
    if (kind === ts.SyntaxKind.BarBarToken) return [...negated(e.left, fn), ...negated(e.right, fn)];
    const flipped = comparisons[kind];
    if (flipped) {
      // `!(a < b)` holds when either side is NaN, and `a >= b` does not.
      const inexact = !flipped.endsWith('==') && !big(e.left, fn) && !big(e.right, fn);
      return [{ requires: `${operand(e.left)} ${flipped} ${operand(e.right)}`, inexact }];
    }
    return [{ requires: `!(${text(e)})` }];
  }
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken)
    return [{ requires: text(e.operand) }];
  return [{ requires: ts.isPrefixUnaryExpression(e) || ts.isTypeOfExpression(e) ? `!(${text(e)})` : '!' + text(e) }];
}

const returns = (n: ts.Node): boolean => ts.isReturnStatement(n) || !!ts.forEachChild(n, returns);

/** The `if` statements at the start of the body that only throw, with the preconditions that they state. */
function guards({ node, params }: Candidate) {
  const found: { at: ts.IfStatement; requires: string; inexact?: boolean }[] = [];
  for (const statement of ts.isBlock(node.body!) ? node.body.statements : []) {
    if (!ts.isIfStatement(statement) || statement.elseStatement) break;
    const then = statement.thenStatement;
    if (!ts.isThrowStatement(ts.isBlock(then) ? (then.statements.at(-1) ?? then) : then)) break;
    // A block that can return before its throw handles some of the input, so it states no precondition.
    if (returns(then)) break;
    if (simple(statement.expression, params))
      for (const part of negated(statement.expression, node)) found.push({ at: statement, ...part });
  }
  return found;
}

/** Preconditions that could rule out a built-in failure, from the syntax at its position. */
function remedies({ node, params }: Candidate, { kind, callee }: ProofDiagnostic, offset: number): string[] {
  const found: string[] = [];
  const ok = (...parts: ts.Expression[]) => parts.every((part) => simple(part, params));
  const visit = (n: ts.Node) => {
    // Inner expressions run first, so visit them first.
    ts.forEachChild(n, visit);
    if (n.getStart() !== offset) return;
    if (kind === 'division-by-zero' && ts.isBinaryExpression(n) && /^[/%]=?$/.test(n.operatorToken.getText())) {
      if (ok(n.right)) found.push(`${operand(n.right)} !== ${big(n.right, node) ? '0n' : '0'}`);
    } else if (
      kind === 'precondition' &&
      callee === 'Math.sqrt' &&
      ts.isCallExpression(n) &&
      n.expression.getText() === 'Math.sqrt' &&
      n.arguments.length === 1 &&
      ok(n.arguments[0])
    ) {
      found.push(operand(n.arguments[0]) + ' >= 0');
    } else if (kind === 'index-out-of-bounds' && ts.isElementAccessExpression(n)) {
      const index = bare(n.argumentExpression);
      if (!ok(n.expression, index)) return;
      const array = operand(n.expression);
      found.push(
        ts.isNumericLiteral(index)
          ? `${array}.length > ${index.text}`
          : `0 <= ${operand(index)} && ${operand(index)} < ${array}.length`,
      );
    } else if ((kind === 'integer-conversion' || kind === 'code-unit-conversion') && ts.isExpression(n) && ok(n)) {
      found.push(`Number.isSafeInteger(${text(n)})`);
    }
  };
  visit(node.body!);
  const distinct = [...new Set(found)];
  // Two operations can start at the same place, as the divisions of `a / b / c` do.
  return distinct.length > 1 ? [...distinct, distinct.join(' && ')] : distinct;
}

/**
 * Suggest preconditions for functions that have no contract.
 *
 * Each top-level function or class method without a contract is checked as it is. A built-in check that fails, such as a division by
 * zero or an array index out of bounds, becomes a suggestion with the counterexample. It carries a precondition when
 * a simple one makes the checker stop reporting the failure. An `if` at the start of a body that only throws becomes a
 * suggestion with the precondition that it states.
 *
 * Nothing is written to disk, and no suggestion is a premise of any proof. A guard can handle input that the author
 * means to accept, so review each suggestion before adding it.
 *
 * @param paths - JavaScript or TypeScript files. Declaration files among them only supply types.
 * @param config - Verification settings, as for {@link verify}.
 * @returns The suggestions, and the code that could not be checked.
 * @throws Error for invalid configuration, including an empty file list.
 * @example
 * ```ts
 * import { suggestContracts } from '@verifyscript/core';
 *
 * const { suggestions } = await suggestContracts(['average.ts']);
 * for (const { name, line, message, requires } of suggestions) {
 *   console.log(name, line, message, requires ? '@requires ' + requires : '');
 * }
 * ```
 */
export async function suggestContracts(paths: string[], config: Options = {}): Promise<ContractSuggestionReport> {
  if (!paths.some((path) => !declarationFile.test(path))) throw new Error('Provide at least one source file');
  const ambient = paths.filter((path) => declarationFile.test(path));
  const report: ContractSuggestionReport = { suggestions: [], unsupported: [] };
  const seen = new Set<string>();
  const unsupported = ({ file, line, column, message: originalMessage }: Diagnostic) => {
    let message = originalMessage;
    if (/TS\d{4}/.test(message)) message += ' Fix this TypeScript error and rerun suggest to check for more failures.';
    const key = [file, line, column, message].join(':');
    if (!seen.has(key)) report.unsupported.push({ file, line, column, message });
    seen.add(key);
  };
  for (const file of paths.filter((path) => !declarationFile.test(path)).map((path) => resolve(path))) {
    if (file.endsWith('.vts')) {
      unsupported({ file, line: 1, column: 1, message: 'Contract suggestions need a JavaScript or TypeScript file' });
      continue;
    }
    const original = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, original, ts.ScriptTarget.ES2022, true);
    /** Check the file with these `@requires` tags added to one function, and give positions in the original text. */
    const check = async (fn?: Candidate, requires: string[] = []) => {
      const tags = requires.map((expression) => '\n * @requires ' + expression).join('');
      const comment = fn && ts.getJSDocCommentsAndTags(fn.anchor).findLast(ts.isJSDoc);
      // A second comment would hide the types of the first, so the tags go inside an existing one.
      const start = comment ? comment.end - 2 : (fn?.anchor.getStart() ?? 0);
      const added = !tags ? '' : comment ? tags + '\n ' : '/**' + tags + '\n */ ';
      const changed = original.slice(0, start) + added + original.slice(start);
      const lines = ts.createSourceFile(file, changed, ts.ScriptTarget.ES2022);
      const { diagnostics } = await analyze([file, ...ambient], false, config, { source: changed, kinds: true });
      let contractRejected = false;
      const located = (diagnostics as FrontendDiagnostic[]).flatMap((d) => {
        if (resolve(d.file) !== file) return fn ? [] : [{ ...d, offset: -1 }];

        const position = ts.getPositionOfLineAndCharacter(lines, d.line - 1, d.column - 1);
        const within = position >= start && position < start + added.length;
        if (within) contractRejected = true;
        const offset = position < start ? position : within ? start : position - added.length;
        const { line, character } = source.getLineAndCharacterOfPosition(offset);
        return [{ ...d, file, line: line + 1, column: character + 1, offset }];
      });
      const inside = ({ offset }: { offset: number }) =>
        !!fn && offset >= fn.anchor.getFullStart() && offset < fn.anchor.end;
      return { contractRejected, all: located, own: located.filter(inside) };
    };

    const base = await check();
    const functions = candidates(source);
    for (const d of base.all)
      if (
        !d.kind &&
        !(
          d.unannotatedClass &&
          functions.some((fn) => ts.isMethodDeclaration(fn.node) && fn.node.parent.getStart() === d.offset)
        ) &&
        !functions.some((fn) => d.offset >= fn.anchor.getFullStart() && d.offset < fn.anchor.end)
      )
        unsupported(d);
    for (const fn of functions) {
      const trials = new Map<string, Awaited<ReturnType<typeof check>>>();
      const trial = async (requires: string[]) => {
        const key = JSON.stringify(requires);
        if (!trials.has(key)) trials.set(key, await check(fn, requires));
        return trials.get(key)!;
      };
      // Methods are only checked when annotated. A true precondition enables the same checks.
      const own = ts.isMethodDeclaration(fn.node)
        ? (await trial(['true'])).own
        : base.all.filter((d) => d.offset >= fn.anchor.getFullStart() && d.offset < fn.anchor.end);
      own.filter((d) => !d.kind).forEach(unsupported);
      /** Whether the checker accepts the function with these tags, apart from failures of its built-in checks. */
      const accepted = async (requires: string[]) => {
        const result = await trial(requires);
        const callers = result.all.filter(
          (d) =>
            !result.own.includes(d) &&
            d.kind === 'precondition' &&
            !base.all.some((b) => b.offset === d.offset && b.kind === d.kind && b.callee === d.callee),
        );
        const note = callers.length
          ? 'Check callers on line(s) ' +
            [...new Set(callers.map((d) => d.line))].join(', ') +
            '. The proposed preconditions cause a new call failure.'
          : undefined;
        const next = result.own.find((d) => d.kind);
        const rejected =
          result.contractRejected || result.own.some((d) => !d.kind) || next?.kind === 'infeasible-inputs';
        // A recursive call that cannot prove the suggested precondition says nothing about the original code.
        const recursive = next?.kind === 'precondition' && next.callee === fn.name;
        return rejected ? undefined : { next: recursive ? undefined : next, recursive, note };
      };

      let stated = guards(fn);
      if (stated.length && !(await accepted(stated.map((guard) => guard.requires)))) {
        const kept = [];
        for (const guard of stated) if (await accepted([guard.requires])) kept.push(guard);
        stated = kept;
      }
      const together = stated.length ? await accepted(stated.map((g) => g.requires)) : undefined;
      for (const { at, requires, inexact } of stated) {
        const callers = (together ?? (await accepted([requires])))?.note;
        const note = [
          inexact && 'Stricter than the guard if an operand can be NaN, because the guard does not throw for NaN',
          callers,
        ]
          .filter(Boolean)
          .join('. ');
        const { line, character } = source.getLineAndCharacterOfPosition(at.getStart());
        report.suggestions.push({
          file,
          line: line + 1,
          column: character + 1,
          name: fn.name,
          kind: 'guard',
          message: 'A guard throws unless ' + requires,
          requires,
          ...(note && { note }),
        });
      }

      const added: string[] = [];
      let failure = own.find((d) => d.kind);
      // ponytail: the checker stops at the first failure of a function, so each round finds one more. Eight is plenty.
      for (let round = 0; failure && round < 8; round++) {
        const { kind: _, callee: _callee, obligation: _obligation, offset, ...diagnostic } = failure;
        let fix: { requires: string; next?: typeof failure; note?: string } | undefined;
        const pool = [...remedies(fn, failure, offset), ...stated.map((guard) => guard.requires)];
        for (const requires of pool.filter((expression) => !added.includes(expression))) {
          const result = await accepted([...added, requires]);
          const { next } = result ?? {};
          // The same check at the same place still fails, or can no longer be decided.
          const remains =
            next?.offset === offset &&
            ((next.kind === failure.kind && next.callee === failure.callee) || next.kind === 'inconclusive');
          // A recursive call that breaks the precondition can reach the failure again, so the precondition is no fix.
          if (!result || result.recursive || remains) continue;
          fix = { requires, next, note: result.note };
          break;
        }
        report.suggestions.push({
          ...diagnostic,
          name: fn.name,
          kind: 'failure',
          requires: fix?.requires,
          ...(fix?.note && { note: fix.note }),
        });
        if (!fix) break;
        added.push(fix.requires);
        failure = fix.next;
      }
    }
  }
  return report;
}
