import { clauseSyntax } from './clause-syntax.js';
import ts from 'typescript';
import { tagExpression } from './contract-expression.js';
import { nilOf, type Policy } from './declared-sorts.js';
import type { Location } from '@verifyscript/ir';
import { resolveSymbol } from './module-scope.js';
import { conversions } from './scalar.js';
import { isNative, proofOnly, refinement, type Parsed } from './syntax.js';
import { location } from './unsupported.js';

// Contracts of compiled functions as JSDoc. The text has the meaning of the
// native clause when it is read again in the default numeric mode.

/** A clause that has no equivalent JSDoc tag. */
export class Inexpressible extends Error {
  constructor(
    readonly loc: Location,
    message: string,
  ) {
    super(message);
  }
}

export interface ContractSource {
  parsed: Parsed;
  policy: (fn: ts.FunctionDeclaration) => Policy;
}

type Replace = (node: ts.Node) => string | undefined;

// Print tokens with single spaces, which drops comments and line breaks.
function print(node: ts.Node, replace: Replace): string {
  const replaced = replace(node);
  if (replaced !== undefined) return replaced;
  const children = node.getChildren().filter((child) => !ts.isJSDoc(child));
  if (!children.length) return node.getText();
  return children
    .map((child, i) => (i && child.getFullStart() < child.getStart() ? ' ' : '') + print(child, replace))
    .join('');
}

// An arrow parameter gets its type from the context, and JavaScript has no place to write one.
const arrow = (node: ts.ArrowFunction, body: Replace) =>
  `(${node.parameters.map((p) => p.name.getText()).join(', ')}) => ${print(node.body, body)}`;

const written: Replace = (node) => (ts.isArrowFunction(node) ? arrow(node, written) : literal(node));

// An @ would start a tag and */ would end the comment. Both have an equivalent spelling inside a literal.
const literal: Replace = (node) => {
  if (!ts.isStringLiteral(node) && !ts.isRegularExpressionLiteral(node) && !ts.isTemplateLiteralToken(node)) return;
  let text = node.getText().replace(/(\\*)@/g, (_, slashes: string) => slashes.slice(slashes.length % 2) + '\\x40');
  if (ts.isRegularExpressionLiteral(node))
    text = text.replace(/(\\*)\*(?=\/\w*$)/, (_, slashes: string) =>
      slashes.length % 2 ? slashes.slice(1) + '[*]' : slashes + '{0,}',
    );
  return text.replaceAll('*/', '*\\/');
};

/** The code of a node in a form that a comment can hold, with the same meaning: no comments, and escapes in literals. */
export const commentText = (node: ts.Node) => print(node, literal);

const markers = new Map([
  ['__verifyscript_requires', 'requires'],
  ['__verifyscript_ensures', 'ensures'],
  ['__verifyscript_decreases', 'decreases'],
]);

export function contractDocs(source: ts.SourceFile, checker: ts.TypeChecker, input: ContractSource) {
  const { parsed, policy } = input;
  // A type as it can be written in a comment of either output, where the
  // module's own type declarations are missing or have lost their numeric names.
  function typeText(node: ts.Node, safeInteger: boolean, open: readonly unknown[] = []): string {
    const record = (members: readonly ts.TypeElement[]) => {
      if (open.includes(members)) throw new Inexpressible(location(node), 'A recursive type has no JSDoc form');
      const inside = [...open, members];
      return '{ ' + members.map((m) => typeText(m, safeInteger, inside).replace(/[;,]$/, '')).join('; ') + ' }';
    };
    return print(node, (child) => {
      if (child.kind === ts.SyntaxKind.NumberKeyword && safeInteger) return 'int';
      if (ts.isTypeLiteralNode(child)) return record(child.members);
      if (!ts.isTypeReferenceNode(child) || !ts.isIdentifier(child.typeName)) return literal(child);
      // The definition replaces the name, also if it is in another .vts file.
      const type = resolveSymbol(child.typeName, checker)?.declarations?.find(
        (d) => (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) && isNative(d.getSourceFile()),
      );
      if (type && ts.isInterfaceDeclaration(type)) return record(type.members);
      if (type && ts.isTypeAliasDeclaration(type)) return typeText(type.type, safeInteger, open);
      const symbol = checker.getSymbolAtLocation(child.typeName);
      // A constant or function can share the name of the type.
      const binding = symbol?.declarations?.find((d) => d !== symbol.valueDeclaration);
      if (binding && ts.isImportSpecifier(binding)) {
        const name = (binding.propertyName ?? binding.name).text;
        const module = (binding.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text;
        if (module !== '@verifyscript/core') return `import('${module}').${name}`;
        if (name !== 'IncreasingBigInt' && name !== 'GrowingStep') return name;
        const args = child.typeArguments ? `<${child.typeArguments.map((a) => typeText(a, false)).join(', ')}>` : '';
        return `import('${module}').${name}${args}`;
      }
    });
  }

  function clauses(node: ts.FunctionDeclaration, declarations: boolean): string[] {
    const { floating, mixed } = policy(node);
    const pure = floating && !mixed;
    let expanded = false;
    const names = new Set<string>();
    (function collect(child: ts.Node) {
      if (ts.isIdentifier(child)) names.add(child.text);
      ts.forEachChild(child, collect);
    })(node);

    // Specifications are erased, so their definitions replace their calls.
    function expression(root: ts.Expression, bound: Map<ts.Symbol, string>, at: Location): string {
      return print(root, (child) => {
        if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) {
          const spec = resolveSymbol(child.expression, checker)?.declarations?.[0];
          if (spec && ts.isFunctionDeclaration(spec) && proofOnly(spec)) {
            // TypeScript narrows only a name, and the definition repeats the argument.
            for (const arg of child.arguments) {
              const nil = nilOf(checker.getTypeAtLocation(arg));
              if ((nil.null || nil.undefined) && !ts.isIdentifier(arg))
                throw new Inexpressible(
                  at,
                  'An argument that can be null or undefined has a JSDoc form only as a name',
                );
            }
            return inline(
              spec,
              spec.parameters.map((_, i) =>
                converted(expression(child.arguments[i]!, bound, at), child.arguments[i]!, at),
              ),
              at,
            );
          }
        }
        if (ts.isArrowFunction(child)) {
          const inner = new Map(bound);
          const parameters = child.parameters.map((p) => {
            let name = p.name.getText();
            // The binder of an expanded definition must not capture a name of this function.
            const taken = () =>
              names.has(name) || [...inner.values()].some((text) => text.split(/[^\w$]+/).includes(name));
            if (ts.findAncestor(child, ts.isFunctionDeclaration) !== node) while (taken()) name += '_';
            inner.set(checker.getSymbolAtLocation(p.name)!, name);
            return name;
          });
          return `(${parameters.join(', ')}) => ${expression(child.body as ts.Expression, inner, at)}`;
        }
        if (ts.isIdentifier(child)) {
          const symbol = checker.getSymbolAtLocation(child);
          const replacement = symbol && bound.get(symbol);
          if (replacement !== undefined) return replacement;
          const constant = symbol?.valueDeclaration;
          if (
            constant &&
            ts.isVariableDeclaration(constant) &&
            constant.initializer &&
            ts.isSourceFile(constant.parent.parent.parent) &&
            (declarations || constant.getSourceFile() !== source)
          ) {
            expanded = true;
            return '(' + expression(constant.initializer, new Map(), at) + ')';
          }
        }
        // Without int, whole number literals are binary64 in this mode too.
        if (
          pure &&
          ts.isNumericLiteral(child) &&
          (!Number.isSafeInteger(Number(child.text)) ||
            (ts.isBinaryExpression(child.parent) && ['+', '-', '*'].includes(child.parent.operatorToken.getText())))
        ) {
          expanded = true;
          return child.text.replace(/^\d+$/, '$&.0');
        }
        return literal(child);
      });
    }
    function converted(text: string, from: ts.Node, at: Location) {
      const target = conversions.get(from);
      if (target && target !== 'float64')
        throw new Inexpressible(at, `A conversion to ${target === 'number' ? 'int' : target} has no JSDoc form`);
      if (target || pure) if (/^-?\d+$/.test(text)) return `(${text}.0)`;
      if (target) return `((${text}) * 1.0)`;
      return /^[\w$.]+$/.test(text) ? text : '(' + text + ')';
    }
    function inline(spec: ts.FunctionDeclaration, args: string[], at: Location) {
      expanded = true;
      const bound = new Map(spec.parameters.map((p, i) => [checker.getSymbolAtLocation(p.name)!, args[i]!]));
      const { expression: value } = spec.body!.statements[0] as ts.ReturnStatement;
      return converted(expression(value!, bound, at), value!, at);
    }

    const lines: string[] = [];
    function add(tag: string, text: string, at: Location) {
      if (!tagExpression(clauseSyntax(text.replace(/^[A-Za-z_]\w*: /, ''))))
        throw new Inexpressible(at, `This ${tag} clause has no JSDoc form`);
      lines.push(`@${tag} ${text}`);
    }
    // A refined type is its base type and a clause for the predicate.
    function refined(type: ts.TypeNode | undefined, tag: string, value: string, at: ts.Node) {
      if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
      const alias = resolveSymbol(type.typeName, checker)?.declarations?.find(ts.isTypeAliasDeclaration);
      const name = alias && refinement(alias.getSourceFile(), alias.name.text);
      if (!name) return;
      const spec = alias.getSourceFile().statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
      const text = inline(spec as ts.FunctionDeclaration, [converted(value, type, location(at))], location(at));
      // The predicate says nothing about an optional parameter that is left out.
      const optional = ts.isParameter(at) && at.questionToken && !at.initializer;
      add(tag, optional ? `${value} === undefined || ${text}` : text, location(at));
    }
    for (const p of node.parameters) refined(p.type, 'requires', p.name.getText(), p);
    refined(node.type, 'ensures', 'result', node.type!);
    for (const statement of node.body!.statements) {
      const call = ts.isExpressionStatement(statement) && statement.expression;
      const tag = call && ts.isCallExpression(call) && markers.get(call.expression.getText());
      if (!call || !ts.isCallExpression(call) || !tag) break;
      const [argument] = call.arguments;
      const value = tag === 'ensures' ? ((argument as ts.ArrowFunction).body as ts.Expression) : argument!;
      const at = location(value);
      const { clause, text } = parsed.written!(value.getStart(), call.end - 1);
      expanded = false;
      const rewritten = expression(value, new Map(), at);
      // Keep the author's spelling, such as implies(a, b), unless a definition had to be expanded.
      const tree = ts.createSourceFile('clause.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
      const own = ((tree.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression).expression;
      add(tag, (clause ? clause + ': ' : '') + (expanded ? rewritten : print(own, written)), at);
    }
    return lines;
  }
  return { clauses, typeText };
}
