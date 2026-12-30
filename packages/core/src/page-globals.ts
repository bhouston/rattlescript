// Top-level functions that read or write properties which the project declares on a global object, such as `gtag` in
// `interface Window { gtag?: Gtag }` or in `declare const w: { gtag?: Gtag }`. The global is a reference that can be
// absent, and `heap.ts` holds its properties, each a value that can be anything with the declared type as a fact at entry
// and an obligation at each write. No other code may run in between, so the function calls none, and none calls it.
import ts from 'typescript';
import { arrayUnion } from './records.js';
import { isAny, nilOf, scalarUnion, type Policy } from './declared-sorts.js';
import { declaredNames, isEntryCall } from './entry-value.js';
import {
  children,
  expressions,
  isArray,
  isCollection,
  statements,
  type Expr,
  type Param,
  type Stmt,
  numericRefinement,
} from '@verifyscript/ir';
import { packFile, platformFile, platformGlobal } from './library.js';
import { convert, generated, marker, type Lowering, type ObjectForms, type Signature } from './lowering.js';
import { assignments } from './patches.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';
import { isModule } from './var-scope.js';

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

/** The same without the casts, which could give an object another type. */
const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? bare(node.expression) : node;
/** The place where a name stands without the parentheses and `!` around it. */
const around = (node: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) ? around(node.parent) : node;

const outside = (d: ts.Declaration) => platformFile(d.getSourceFile()) || packFile(d.getSourceFile());

const isPlainObject = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Object) && !type.getCallSignatures().length;

const isAmbient = (d: ts.VariableDeclaration) =>
  !!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) ||
  !!ts.findAncestor(d, ({ flags }) => !!(flags & ts.NodeFlags.GlobalAugmentation));

/** Whether a name is `window`, or a variable that the project only declares, as in `declare const w: { x?: number }`. */
function isRoot(node: ts.Node, checker: ts.TypeChecker): node is ts.Identifier {
  if (!ts.isIdentifier(node)) return false;
  if (node.text === 'window' && platformGlobal(node, checker)) return true;
  const values = checker.getSymbolAtLocation(node)?.declarations?.filter((d) => !ts.isInterfaceDeclaration(d));
  return (
    !!values?.length &&
    values.every(
      (d) =>
        ts.isVariableDeclaration(d) &&
        !outside(d) &&
        isAmbient(d) &&
        isPlainObject(checker.getNonNullableType(checker.getTypeAtLocation(d))),
    )
  );
}

/** A property of such an object that the project declares, as `window.gtag`. */
function isProperty(node: ts.Node, checker: ts.TypeChecker): node is ts.PropertyAccessExpression {
  if (!ts.isPropertyAccessExpression(node) || !isRoot(bare(node.expression), checker)) return false;
  const declared = checker.getSymbolAtLocation(node.name)?.declarations;
  return !!declared?.length && declared.every((d) => ts.isPropertySignature(d) && !outside(d));
}

/** Whether a name is such an object where a function can use it. */
export function usesPage(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!isRoot(node, checker)) return false;
  const at = around(node);
  return ts.isTypeOfExpression(at.parent) || (isProperty(at.parent, checker) && at.parent.expression === at);
}

const typeofRoot = (node: ts.Node, checker: ts.TypeChecker): node is ts.TypeOfExpression =>
  ts.isTypeOfExpression(node) && isRoot(bare(node.expression), checker);

/** What the declared type says about a property. Nothing shows that the page has set it, so it can be undefined. */
function kindsOf(node: ts.PropertyAccessExpression, checker: ts.TypeChecker, policy: Policy): string | undefined {
  const symbol = checker.getSymbolAtLocation(node.name)!;
  const type = checker.getTypeOfSymbol(symbol);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
  const nil = { ...nilOf(type), undefined: true };
  const present = checker.getNonNullableType(type);
  const note = (symbol.declarations![0] as ts.PropertySignature).type;
  const kinds =
    checker.isArrayType(present) && !isAny(present)
      ? ['Array', nil.null && 'null', 'undefined'].filter(Boolean).join('|')
      : (scalarUnion(type, nil, true) ??
        (note && arrayUnion(note, type, checker, policy)?.kinds) ??
        single(present, nil.null));
  return (
    kinds ??
    fail(
      node,
      `The type of ${node.getText()} is unsupported in a property of a global. It can be a function, an array, string, number, bigint, boolean, unknown, or a union of these with null and undefined`,
    )
  );
}

/** One kind of scalar, which `scalarUnion` leaves to a sort of its own. */
function single(type: ts.Type, nil: boolean): string | undefined {
  const { NumberLike, StringLike, BigIntLike, BooleanLike } = ts.TypeFlags;
  const parts = type.isUnion() ? type.types : [type];
  const kind = (
    [
      ['number', NumberLike],
      ['string', StringLike],
      ['bigint', BigIntLike],
      ['boolean', BooleanLike],
    ] as const
  ).find(([, flags]) => parts.every((part) => part.flags & flags))?.[0];
  return kind && [kind, nil && 'null', 'undefined'].filter(Boolean).join('|');
}

/** The global whose properties a function uses, after a check of each place that names it. */
function rootOf(
  declaration: ts.FunctionDeclaration | ts.ArrowFunction,
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
) {
  const names: ts.Identifier[] = [];
  const used: ts.Expression[] = [];
  const inner = new Set<ts.Node>();
  const visit = (node: ts.Node, nested: boolean): void => {
    if (ts.isTypeNode(node)) return;
    if (isRoot(node, checker)) names.push(node);
    // A test of `window` alone needs no properties. See `typeTest`.
    if (isProperty(node, checker) || (typeofRoot(node, checker) && !platformGlobal(bare(node.expression), checker))) {
      used.push(node);
      if (nested) inner.add(node);
    }
    // The arrow of `ensures((result) => ...)` stands for a clause.
    const clause = ts.isArrowFunction(node) && ts.isCallExpression(node.parent) && generated(node.parent);
    ts.forEachChild(node, (child) => visit(child, nested || (ts.isFunctionLike(node) && !clause)));
  };
  ts.forEachChild(declaration, (child) => visit(child, false));
  const [first] = used;
  if (!first) return;
  const root = (bare((first as ts.PropertyAccessExpression | ts.TypeOfExpression).expression) as ts.Identifier).text;
  for (const node of used)
    if (inner.has(node)) fail(node, `Read ${node.getText()} into a const before the inner function`);
  for (const node of names) {
    if (node.text !== root)
      fail(node, `A function can use the properties of one global. ${root} and ${node.text} can be the same object`);
    const at = around(node);
    if (isProperty(at.parent, checker) && at.parent.expression === at) {
      const { name } = at.parent;
      // A function or variable of a script is a property of `window` too, so a write could replace a checked function.
      const script = files.find(
        (file) => !isModule(file, checker) && file.statements.some((s) => declaredNames(s).has(name.text)),
      );
      const known = checker.resolveName(name.text, undefined, ts.SymbolFlags.Value, false)?.declarations ?? [];
      const only = known.every((d) => ts.isVariableDeclaration(d) && !outside(d) && isAmbient(d));
      if (script || !only || name.text === '__proto__' || name.text === root)
        fail(
          name,
          `${at.parent.getText()} can be another global or the object itself. Use a property with another name`,
        );
      continue;
    }
    if (!ts.isTypeOfExpression(at.parent))
      fail(
        node,
        `${root} can appear here only in typeof ${root} === 'undefined' and before a property that the project declares`,
      );
  }
  return root;
}

/** The only escape of the unmapped arguments object is a single push to a queue of arbitrary values. */
function forwarding(declaration: ts.FunctionDeclaration | ts.ArrowFunction, checker: ts.TypeChecker) {
  if (
    !ts.isFunctionDeclaration(declaration) ||
    declaration.parameters.length ||
    declaration.asteriskToken ||
    !ts.isSourceFile(declaration.parent) ||
    !ts.isExternalModule(declaration.parent) ||
    !declaration.body
  )
    return;
  const steps = declaration.body.statements.filter((s) => {
    if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression) || !generated(s.expression)) return true;
    const kind = marker(checker, s.expression);
    return kind !== 'requires' && kind !== 'ensures';
  });
  if (steps.length !== 1) return;
  const statement = steps[0]!;
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return;
  const call = statement.expression;
  const method = call.expression;
  const arg = call.arguments[0];
  if (
    call.questionDotToken ||
    call.arguments.length !== 1 ||
    !arg ||
    !ts.isIdentifier(arg) ||
    arg.text !== 'arguments' ||
    checker.getSymbolAtLocation(arg)?.declarations ||
    !ts.isPropertyAccessExpression(method) ||
    method.questionDotToken ||
    method.name.text !== 'push' ||
    !isProperty(method.expression, checker) ||
    method.expression.questionDotToken ||
    !ts.isIdentifier(method.expression.expression)
  )
    return;
  const queue = method.expression;
  const type = checker.getTypeOfSymbol(checker.getSymbolAtLocation(queue.name)!);
  if (
    !checker.isArrayType(type) ||
    !(checker.getIndexTypeOfType(type, ts.IndexKind.Number)!.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))
  )
    return;
  return { statement, queue };
}

type Forward = NonNullable<ReturnType<typeof forwarding>>;

/** The signature of a function that uses such properties, made from the one that it has as any other function. */
export function pageSignature(
  base: Signature,
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
): Signature | undefined {
  const { declaration, policy, fn } = base;
  if (!ts.isFunctionDeclaration(declaration) && !ts.isArrowFunction(declaration)) return;
  const root = rootOf(declaration, checker, files);
  if (!root) return;
  if (fn.spec || fn.lemma || fn.promise)
    fail(
      declaration,
      `${fn.promise ? 'An async function' : 'A specification or lemma'} cannot use properties of ${root}, which other code can change`,
    );
  if (
    base.objects.size ||
    fn.records ||
    fn.functions ||
    fn.callback ||
    fn.fields ||
    fn.arrayResult ||
    fn.recordResult ||
    fn.params.some((p) => isArray(p.sort) || isCollection(p.sort) || p.name === root)
  )
    fail(
      declaration,
      `A function that uses properties of ${root} takes and returns only scalars and values that nothing reads into. An object parameter could be ${root} itself`,
    );
  const forward = forwarding(declaration, checker);
  const heap: NonNullable<Signature['fn']['heap']> = [];
  return {
    ...base,
    ...(forward && { nativeQueuePush: forward.queue.getText() }),
    methods: forms(root, heap, checker, policy, forward),
    fn: { ...fn, page: root, heap, params: [{ name: root, sort: 'object', nullable: 'undefined' }, ...fn.params] },
  };
}

function forms(
  root: string,
  heap: NonNullable<Signature['fn']['heap']>,
  checker: ts.TypeChecker,
  policy: Policy,
  forward?: Forward,
): ObjectForms {
  let stores = 0;
  const count = ({ fn }: Lowering, node: ts.Node, name: string): Expr => {
    const loc = location(node);
    if (!fn.params.some((p) => p.name === name)) {
      fn.params.push({ name, sort: 'number', refinement: 'uint32' });
      fn.requires.unshift(numericRefinement('uint32', name, loc, false, 'number')!);
    }
    return { kind: 'var', name, loc };
  };
  const queueOf = (node: ts.Expression) =>
    forward &&
    isProperty(node, checker) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === root &&
    node.name.text === forward.queue.name.text;
  const queueLength = (node: ts.Expression) =>
    ts.isPropertyAccessExpression(node) && node.name.text === 'length' && queueOf(node.expression);
  const argumentsOf = (node: ts.Expression) => {
    if (ts.isIdentifier(node) && node.text === 'arguments') return true;
    if (!ts.isElementAccessExpression(node) || !queueOf(node.expression)) return false;
    const index = node.argumentExpression;
    return (
      ts.isCallExpression(index) &&
      isEntryCall(index, checker) &&
      index.arguments.length === 1 &&
      queueLength(index.arguments[0]!)
    );
  };
  /** An input of which only its kind is known, such as a function of the file. */
  const input = ({ fn }: Lowering, name: string, refinement: string, node: ts.Node): Typed => {
    if (!fn.params.some((p) => p.name === name)) {
      const param: Param = { name, sort: 'unknown', refinement };
      fn.params.push(param);
      fn.requires.unshift(numericRefinement(refinement, name, location(node), false, 'unknown')!);
    }
    return { sort: 'unknown', expr: { kind: 'var', name, loc: location(node) } };
  };
  const field = (node: ts.PropertyAccessExpression) => {
    const refinement = kindsOf(node, checker, policy);
    const name = node.name.text;
    if (!heap.some((known) => known.name === name))
      heap.push({ name, sort: 'unknown', ...(refinement && { refinement }) });
    return { name, refinement };
  };
  const object = (node: ts.Node): Expr => ({ kind: 'var', name: root, loc: location(node) });
  /** Whether an expression is a value that a write stores, also as a part of `a || b` or `a ?? b`. */
  const isStored = (node: ts.Node): boolean => {
    const { parent } = node;
    if (!ts.isBinaryExpression(parent))
      return (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) && isStored(parent);
    const op = parent.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return isStored(parent);
    return parent.right === node && isProperty(parent.left, checker);
  };
  const inLoop = (node: ts.Node): boolean =>
    !ts.isFunctionLike(node) && (ts.isIterationStatement(node, false) || inLoop(node.parent));
  const text = 'only as window.x = value, ||=, &&= or ??= in a statement of its own'.replace('window', root);

  return {
    known: new Map(),
    nullable: true,
    refers: () => false,
    expression: (lowering, node, scope, mode) => {
      if (forward && mode.post && !mode.inCallback && !mode.quantified) {
        const loc = location(node);
        if (queueLength(node)) {
          const left = count(lowering, node, '#queue.length');
          return {
            sort: 'number',
            expr: mode.entry ? left : { kind: 'binary', op: '+', left, right: { kind: 'literal', value: 1, loc }, loc },
          };
        }
        if (
          !mode.entry &&
          ts.isPropertyAccessExpression(node) &&
          node.name.text === 'length' &&
          argumentsOf(node.expression)
        )
          return { sort: 'number', expr: count(lowering, node, '#arguments.length') };
        // A missing argument is left unconstrained too. Both reads observe the same native object.
        if (
          !mode.entry &&
          ts.isElementAccessExpression(node) &&
          ts.isNumericLiteral(node.argumentExpression) &&
          argumentsOf(node.expression) &&
          Number.isSafeInteger(Number(node.argumentExpression.text))
        ) {
          const name = '#arguments[' + node.argumentExpression.text + ']';
          if (!lowering.fn.params.some((p) => p.name === name)) lowering.fn.params.push({ name, sort: 'unknown' });
          return { sort: 'unknown', expr: { kind: 'var', name, loc } };
        }
        if (!mode.entry && argumentsOf(node)) {
          const name = '#arguments';
          if (!lowering.fn.params.some((p) => p.name === name)) lowering.fn.params.push({ name, sort: 'object' });
          return { sort: 'object', expr: { kind: 'var', name, loc } };
        }
      }
      if (isEntryCall(node, checker)) {
        if (!mode.post) fail(node, 'old() is available only in @ensures');
        return lowering.expression((node as ts.CallExpression).arguments[0]!, scope, { ...mode, entry: true });
      }
      if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
        const [question, answer] = typeofRoot(unwrap(node.left), checker)
          ? [node.left, node.right]
          : [node.right, node.left];
        if (typeofRoot(unwrap(question), checker)) {
          const kind = unwrap(answer);
          if (!ts.isStringLiteral(kind) || kind.text !== 'undefined')
            fail(node, `The only test of a global is whether it exists, as in typeof ${root} === 'undefined'`);
          const loc = location(node);
          const op = node.operatorToken.getText()[0] === '!' ? '!==' : '===';
          return {
            sort: 'boolean',
            expr: { kind: 'binary', op, left: object(node), right: { kind: 'null', loc }, loc },
          };
        }
      }
      if (ts.isDeleteExpression(node)) fail(node, 'delete is unsupported. Assign undefined to the property');
      if (ts.isPropertyAccessExpression(node) && isProperty(node, checker)) {
        if (node.questionDotToken) fail(node, `Test typeof ${root} instead, because ?. throws where ${root} is absent`);
        if (mode.quantified || mode.inCallback)
          fail(node, `Read ${node.getText()} into a const before the quantifier or the callback`);
        return {
          sort: 'unknown',
          expr: {
            kind: 'field',
            object: object(node),
            field: field(node).name,
            loc: location(node),
            ...(mode.entry && { entry: true }),
          },
        };
      }
      if (ts.isIdentifier(node)) {
        const declared = checker.getSymbolAtLocation(node)?.valueDeclaration;
        if (
          !declared ||
          !ts.isFunctionDeclaration(declared) ||
          !declared.body ||
          !ts.isSourceFile(declared.parent) ||
          declared.parent !== lowering.declaration.getSourceFile()
        )
          return;
        assignments(declared.parent, (name) => {
          if (name !== declared.name && checker.getSymbolAtLocation(name) === checker.getSymbolAtLocation(node))
            fail(name, `${node.text} is also the value of a property of ${root} here, so nothing can assign it`);
        });
        return input(lowering, declared.name!.text + ' (function)', 'Function', node);
      }
      // Of the new array, only that it is one is known, not that it differs from every other value.
      if (ts.isArrayLiteralExpression(node) && !node.elements.length && isStored(node)) {
        if (inLoop(node)) fail(node, 'Create the array before the loop');
        const { line, column } = location(node);
        return input(lowering, `[] (${line}:${column})`, 'Array', node);
      }
    },
    statement: (lowering, node, scope): Stmt[] | undefined => {
      if (forward && node === forward.statement) {
        const loc = location(node);
        const missing: Expr = { kind: 'binary', op: '===', left: object(node), right: { kind: 'null', loc }, loc };
        const queue: Expr = { kind: 'field', object: object(node), field: field(forward.queue).name, loc };
        const absent: Expr = {
          kind: 'binary',
          op: '===',
          left: queue,
          right: { kind: 'literal', value: undefined, loc },
          loc,
        };
        const full: Expr = {
          kind: 'binary',
          op: '===',
          left: count(lowering, node, '#queue.length'),
          right: { kind: 'literal', value: 4294967295, loc },
          loc,
        };
        return [missing, absent, full].map((test): Stmt => ({
          kind: 'if',
          test,
          yes: [{ kind: 'throw', values: [], loc }],
          else: [],
          loc,
        }));
      }
      if (!ts.isExpressionStatement(node)) return;
      const update = unwrap(node.expression);
      if (!ts.isBinaryExpression(update) || !isProperty(update.left, checker)) return;
      const target = update.left;
      const op = update.operatorToken.kind;
      const loc = location(update);
      const { name, refinement } = field(target);
      const literal = (value: null): Expr => ({ kind: 'literal', value, loc });
      const value = convert(lowering.expression(update.right, scope, {}), 'unknown', update.right);
      const before: Expr = { kind: 'field', object: object(target), field: name, loc: location(target) };
      // An assignment that keeps the value stores it again, which changes nothing in a data property.
      const truthy = lowering.condition(target, scope, {});
      const stored: Record<number, () => Expr> = {
        [ts.SyntaxKind.EqualsToken]: () => value,
        [ts.SyntaxKind.QuestionQuestionEqualsToken]: () => ({
          kind: 'conditional',
          test: { kind: 'binary', op: '==', left: before, right: literal(null), loc },
          yes: value,
          else: before,
          loc,
        }),
        [ts.SyntaxKind.BarBarEqualsToken]: () => ({ kind: 'conditional', test: truthy, yes: before, else: value, loc }),
        [ts.SyntaxKind.AmpersandAmpersandEqualsToken]: () => ({
          kind: 'conditional',
          test: truthy,
          yes: value,
          else: before,
          loc,
        }),
      };
      const expr = stored[op]?.() ?? fail(update, `Assign ${target.getText()} ${text}`);
      const id = '#stored' + stores++;
      // Every other function relies on the declared type.
      const domain = refinement && numericRefinement(refinement, id, loc, false, 'unknown');
      return [
        { kind: 'const', name: id, expr, loc },
        ...(domain ? [{ kind: 'assert', expr: domain, refinement, loc } as Stmt] : []),
        { kind: 'write', object: object(target), field: name, value: { kind: 'var', name: id, loc }, loc },
      ];
    },
    /** Code that is not checked here could change the properties, also the `toString` of an object. */
    finished: ({ fn, signatures, declaration }) => {
      const runs = (e: Expr): boolean =>
        e.kind === 'external' ||
        e.kind === 'apply' ||
        e.kind === 'increase' ||
        (e.kind === 'coerce' && !e.text && !e.primitive) ||
        (e.kind === 'call' && !signatures.get(e.name)?.fn.spec && !signatures.get(e.name)?.fn.lemma) ||
        children(e).some(runs);
      for (const stmt of statements(fn.body)) {
        const found = ['external', 'wait', 'start'].includes(stmt.kind) || expressions(stmt).some(runs);
        if (found)
          fail(
            declaration,
            `The code on line ${stmt.loc.line} can run other code, which could change the properties of ${root}. Move it to another function`,
          );
      }
    },
  };
}
