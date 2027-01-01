import { basename } from 'node:path';
import ts from 'typescript';
import { javascriptFile, relativePath } from './extensions.js';
import { commentType, isNative } from './syntax.js';
import { bindingsOf, namesOf } from './scopes.js';
import { fail, findJsx, location } from './unsupported.js';
import { assigned } from './untrusted.js';
import { mayBeGlobal, moduleWrites, unwrap, wrapper } from './module-writes.js';

const contracts = '@verifyscript/core';

// `var` is hoisted: it belongs to the whole function or module, and it holds `undefined` until its declaration runs.
// A `var` for which that makes no difference is lowered like `let`, or like a constant at the top level.

/** The declarations of the variable or function that a name means. Without a checker, these are declared in its file. */
function declarationsOf(name: ts.Identifier, checker: ts.TypeChecker | undefined): readonly ts.Declaration[] {
  if (!checker) {
    const property = ts.isPropertyAccessExpression(name.parent) && name.parent.name === name;
    return property ? [] : bindingsOf(name).map((id) => id.parent as ts.Declaration);
  }
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : checker.getSymbolAtLocation(name);
  return symbol?.declarations ?? [];
}

/** The uses of a variable in a node, without its declarations. */
function uses(within: ts.Node, name: ts.Identifier, checker: ts.TypeChecker | undefined): ts.Identifier[] {
  const d = name.parent as ts.VariableDeclaration;
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name.text) {
      const declarations = declarationsOf(node, checker);
      if (declarations.includes(d) && !declarations.some((other) => ts.getNameOfDeclaration(other) === node))
        found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(within);
  return found;
}

const repeated = (name: string) =>
  `The var ${name} is declared again, or has the name of a parameter or a function. Give each variable a name of its own`;

/** The node that directly contains the statement or the `for` loop with a declaration, or that loop itself. */
const scopeOf = ({ parent: { parent } }: ts.VariableDeclaration) =>
  ts.isVariableStatement(parent) ? parent.parent : parent;

const inside = (node: ts.Node, outer: ts.Node) => node.pos >= outer.pos && node.end <= outer.end;

/**
 * The declaration that gives a local its value where it is used. All `var` declarations of a name share one symbol,
 * and `checkVars` makes sure that only one of them has the use in its scope.
 */
export function localDeclaration(use: ts.Node, checker: ts.TypeChecker): ts.Declaration | undefined {
  const symbol = ts.isShorthandPropertyAssignment(use.parent)
    ? checker.getShorthandAssignmentValueSymbol(use.parent)
    : checker.getSymbolAtLocation(use);
  return (
    symbol?.declarations?.find((d) => ts.isVariableDeclaration(d) && inside(use, scopeOf(d))) ??
    symbol?.valueDeclaration
  );
}

/** Whether an inner function uses a name. One in a contract does not count, because it does not run. */
const captured = (use: ts.Node, within: ts.Node, checker: ts.TypeChecker) =>
  !!ts.findAncestor(use, (node) => (node === within ? 'quit' : ts.isFunctionLike(node))) &&
  !ts.findAncestor(
    use,
    (node) =>
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      declarationsOf(node.expression, checker).some(
        (d) =>
          ts.isImportSpecifier(d) && (d.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text === contracts,
      ),
  );

/** Whether a function inside the one that declares a variable uses it. A variable of the module counts as used. */
export function isCaptured(use: ts.Identifier, checker: ts.TypeChecker): boolean {
  const [d] = declarationsOf(use, checker);
  const owner = d && ts.findAncestor(d.parent, ts.isFunctionLike);
  const name = d && ts.getNameOfDeclaration(d);
  if (!owner || !name || !ts.isIdentifier(name)) return true;
  return uses(owner, name, checker).some((at) => captured(at, owner, checker));
}

/**
 * Whether an assignment such as `i = 0;` or `for (i = 0; ...)` runs before each use of a local without an initializer.
 * It covers what follows it in its block. No function may capture the local.
 */
export function assignedFirst(d: ts.VariableDeclaration, name: ts.Identifier, checker: ts.TypeChecker): boolean {
  const owner = ts.findAncestor(d, ts.isFunctionLike);
  const found = owner ? uses(owner, name, checker) : [];
  if (!found.length || isCaptured(found[0]!, checker)) return false;
  const covered = found.flatMap((use) => {
    const store = use.parent;
    if (!ts.isBinaryExpression(store) || store.left !== use || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
      return [];
    let at: ts.Expression = store;
    while (ts.isBinaryExpression(at.parent) && at.parent.operatorToken.kind === ts.SyntaxKind.CommaToken)
      at = at.parent;
    const { parent } = at;
    if (!ts.isExpressionStatement(parent) && !(ts.isForStatement(parent) && parent.initializer === at)) return [];
    return [{ use, from: store.end, within: ts.isBlock(parent.parent) ? parent.parent : parent }];
  });
  return found.every((use) =>
    covered.some((store) => store.use === use || (use.pos >= store.from && inside(use, store.within))),
  );
}

/**
 * Reject a local `var` that could differ from `let`. Its declaration runs before every use that follows it in its own
 * block, and one with an initializer runs again in each iteration of a loop around that block.
 * So another `var` of the name is a variable of its own if neither is in the scope of the other.
 */
function checkVar(d: ts.VariableDeclaration, within: ts.Node, checker: ts.TypeChecker) {
  const list = d.parent as ts.VariableDeclarationList;
  if (isNative(d.getSourceFile())) fail(list, 'Only let and const declarations are supported');
  // Lowering rejects a pattern.
  if (!ts.isIdentifier(d.name)) return;
  const name = d.name.text;
  const scope = scopeOf(d);
  const others = declarationsOf(d.name, checker).filter((other) => other !== d);
  const apart = (other: ts.Declaration) => {
    if (!ts.isVariableDeclaration(other) || inside(other, scope) || inside(d, scopeOf(other))) return false;
    if (d.initializer && other.initializer) return true;
    // Two unset declarations cannot observe one another when only one can run.
    return (
      !d.initializer &&
      !other.initializer &&
      ts.isBlock(scope) &&
      ts.isIfStatement(scope.parent) &&
      scopeOf(other).parent === scope.parent &&
      ts.isBlock(scopeOf(other))
    );
  };
  if (name === 'arguments' || !others.every(apart)) fail(d, repeated(name));
  const outer = ts.isForStatement(scope) ? scope.parent : scope;
  const loop = (node: ts.Node) => (node === within ? 'quit' : ts.isIterationStatement(node, false));
  if (!d.initializer && ts.findAncestor(outer, loop))
    fail(d, `The var ${name} keeps the value of the previous round of the loop. Declare it with let`);
  if (!ts.isBlock(scope) && !ts.isForStatement(scope))
    fail(d, `The declaration of the var ${name} might not run. Put it directly in a block`);
  for (const use of uses(within, d.name, checker)) {
    if (others.length && captured(use, within, checker))
      fail(
        use,
        `The var ${name} is declared again and used in an inner function. Give each variable a name of its own`,
      );
    if (others.some((other) => inside(use, scopeOf(other as ts.VariableDeclaration)))) continue;
    if (!inside(use, scope))
      fail(
        use,
        `The var ${name} is used outside the block that declares it, where it can be undefined. Declare it with let`,
      );
    if (use.pos < d.end)
      fail(use, `The var ${name} is used before its declaration, when it can be undefined. Declare it first`);
  }
}

/** A stable array binding can use the same IR as a const. Element writes have separate checks. */
export function checkArrayBinding(d: ts.VariableDeclaration) {
  if (d.parent.flags & ts.NodeFlags.Const) return;
  const name = d.name;
  if (
    !ts.isIdentifier(name) ||
    namesOf(d.getSourceFile())
      .get(name.text)
      ?.some((use) => assigned(use) && bindingsOf(use).includes(name))
  )
    fail(d, 'Array locals must be const or never assigned again');
}

/** Check each `var` of a function, so that lowering can treat it like `let`. */
export function checkVars(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  const visit = (node: ts.Node): void => {
    // Lowering allows only const in for...of, and no var in a nested function.
    if (
      ts.isVariableDeclarationList(node) &&
      !(node.flags & ts.NodeFlags.BlockScoped) &&
      !ts.isForOfStatement(node.parent) &&
      !ts.isForInStatement(node.parent)
    )
      for (const d of node.declarations) checkVar(d, fn, checker);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
}

export const contains = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || !!ts.forEachChild(node, (child) => contains(child, test));

/** Whether the code of a declaration stays in the JavaScript. Any other kind of declaration can be left out. */
const emitted = (d: ts.Declaration) =>
  !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) &&
  (ts.isVariableDeclaration(d) || ts.isClassDeclaration(d) || (ts.isFunctionDeclaration(d) && !!d.body));

/**
 * Whether a file is an ES module in every environment. The checker reads each file as one, so TypeScript does not
 * say, and the rewritten contracts import `@verifyscript/core`. In TypeScript, this counts only imports and exports
 * that no compiler leaves out. A JavaScript file needs no checker.
 */
export function isModule(file: ts.SourceFile, checker: ts.TypeChecker | undefined) {
  if (/\.m[jt]s$/.test(file.fileName)) return true;
  const typed = !javascriptFile.test(file.fileName);
  const value = (name: ts.Node) => ts.isIdentifier(name) && declarationsOf(name, checker!).some(emitted);
  return file.statements.some((node) => {
    if (ts.isImportDeclaration(node))
      return (node.moduleSpecifier as ts.StringLiteral).text !== contracts && !(typed && node.importClause);
    if (ts.isExportDeclaration(node)) {
      if (!typed) return true;
      const names = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : [];
      const own = !node.isTypeOnly && !node.moduleSpecifier;
      return (
        own &&
        names.some(
          (name) => !name.isTypeOnly && checker!.getExportSpecifierLocalTargetSymbol(name)?.declarations?.some(emitted),
        )
      );
    }
    if (ts.isExportAssignment(node)) return !node.isExportEquals && (!typed || value(node.expression));
    if (!ts.canHaveModifiers(node) || !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
      return false;
    return (
      !typed ||
      (ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [node]).some((d) =>
        emitted(d as ts.Declaration),
      )
    );
  });
}

/**
 * Why a top-level `let` could get another value. An importer cannot assign to it, so in a module only the code of its own
 * file can. A JavaScript file needs no checker, as in an isolated check.
 */
export function letProblem(d: ts.VariableDeclaration & { name: ts.Identifier }, checker?: ts.TypeChecker) {
  const file = d.getSourceFile();
  const { text } = d.name;
  const constant = 'Declare it with const';
  if (!isModule(file, checker))
    return `A file whose JavaScript has no import or export can run as a script, where other code can change the top-level let ${text}. ${constant}`;
  const names = namesOf(file);
  const write = names.get(text)!.find((use) => assigned(use) && bindingsOf(use).includes(d.name));
  if (write)
    return `The top-level let ${text} is assigned again at ${basename(file.fileName)}:${location(write).line}, so it can be another function. Remove the assignment and declare it with const`;
  return names.has('eval') ? `eval could assign to the top-level let ${text}. ${constant}` : undefined;
}

/**
 * Whether an expression gives a number, whatever the values of its names are. The types do not count, because a cast or
 * a value of type `any` can hide another one. `own` is a variable that holds a number before the expression runs.
 */
function calculatesNumber(given: ts.Expression, own: ts.Node, seen: readonly ts.Node[] = []): boolean {
  const node = unwrap(given);
  const recurse = (child: ts.Expression) => calculatesNumber(child, own, seen);
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    // A bigint stays one, except that unary plus throws. `!` gives a boolean.
    return (
      node.operator === ts.SyntaxKind.PlusToken ||
      (node.operator !== ts.SyntaxKind.ExclamationToken && recurse(node.operand))
    );
  if (ts.isConditionalExpression(node)) return recurse(node.whenTrue) && recurse(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.getText();
    if (operator === '=') return recurse(node.right);
    if (operator === '+') return recurse(node.left) && recurse(node.right);
    // Both operands are numbers or both are bigints, or the operator throws.
    return ['-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>'].includes(operator)
      ? recurse(node.left) || recurse(node.right)
      : operator === '>>>';
  }
  if (!ts.isIdentifier(node)) return false;
  const [name, ...others] = bindingsOf(node);
  if (!name) return node.text === 'NaN' || node.text === 'Infinity';
  if (others.length) return false;
  if (name === own) return true;
  const d = name.parent;
  return (
    ts.isVariableDeclaration(d) &&
    d.name === name &&
    !!(d.parent.flags & ts.NodeFlags.Const) &&
    !!d.initializer &&
    // The initializer of a `declare const` never runs. Other code gives the value. `bindingsOf` also finds the names in
    // `declare global` and in a namespace, which can be other variables.
    emitted(d) &&
    !ts.findAncestor(d, ts.isModuleBlock) &&
    !seen.includes(d) &&
    calculatesNumber(d.initializer, own, [...seen, d])
  );
}

const writesOf = (name: ts.Identifier) =>
  namesOf(name.getSourceFile())
    .get(name.text)!
    .filter((use) => assigned(use) && bindingsOf(use).includes(name));

/**
 * The assignment, `++` or `--` that gives a name its value. Undefined in a pattern, where the value comes from another
 * object. There, `count = 5` is only a default.
 */
function storeOf(use: ts.Identifier) {
  let node: ts.Node = use;
  while (wrapper(node.parent)) node = node.parent;
  const { parent } = node;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return parent;
  return ts.isBinaryExpression(parent) && !assigned(parent) ? parent : undefined;
}

/** Whether a variable with a number still holds one after code that `assigned` finds. */
function keepsNumber(use: ts.Identifier, own: ts.Node): boolean {
  const store = storeOf(use);
  if (!store || !ts.isBinaryExpression(store)) return !!store;
  return (
    !['=', '+=', '&&=', '||=', '??='].includes(store.operatorToken.getText()) || calculatesNumber(store.right, own)
  );
}

/** A default can bind any string when even unverified writes preserve the runtime type. */
export function stringDefault(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (
    !ts.isIdentifier(node) ||
    !ts.isParameter(node.parent) ||
    node.parent.initializer !== node ||
    node.parent.type?.kind !== ts.SyntaxKind.StringKeyword
  )
    return false;
  const d = checker.getSymbolAtLocation(node)?.valueDeclaration;
  const file = node.getSourceFile();
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableStatement(d.parent.parent) ||
    d.parent.parent.parent !== file ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let ||
    isNative(file) ||
    file.isDeclarationFile ||
    !emitted(d) ||
    !isModule(file, checker) ||
    namesOf(file).has('eval') ||
    !d.initializer ||
    !ts.isStringLiteralLike(unwrap(d.initializer))
  )
    return false;
  return writesOf(d.name).every((use) => {
    const store = storeOf(use);
    return (
      !!store &&
      ts.isBinaryExpression(store) &&
      store.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isStringLiteralLike(unwrap(store.right))
    );
  });
}

/**
 * Why a function cannot read a top-level `let` that starts with a number, or undefined if each read gives some number.
 * `false` stands for any other declaration.
 */
export function numberVariable(d: ts.Node, checker?: ts.TypeChecker): string | false | undefined {
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let ||
    isNative(d.getSourceFile()) ||
    d.getSourceFile().isDeclarationFile ||
    !emitted(d) ||
    (d.type ?? commentType(d) ?? { kind: ts.SyntaxKind.NumberKeyword }).kind !== ts.SyntaxKind.NumberKeyword ||
    !d.initializer ||
    !calculatesNumber(d.initializer, d.name)
  )
    return false;
  const { name } = d;
  const file = d.getSourceFile();
  if (!isModule(file, checker))
    return `A file whose JavaScript has no import or export can run as a script, where other code can change the top-level let ${name.text}. Pass its value as a parameter`;
  const names = namesOf(file);
  if (names.has('eval')) return `eval could assign to the top-level let ${name.text}. Pass its value as a parameter`;
  const write = writesOf(name).find((use) => !keepsNumber(use, name));
  return (
    write &&
    `The module variable ${name.text} may get a value that is no number at ${basename(file.fileName)}:${location(write).line}. Assign a calculation, such as ${name.text} + 1 or +value`
  );
}

/**
 * The least and the greatest value of a variable that `numberVariable` accepts, if code only counts with it, as in
 * `count++` and `count = 0`. Then it is never NaN. Counting stops at 2 ** 53, where adding 1 changes nothing.
 */
export function countedRange(d: ts.VariableDeclaration & { name: ts.Identifier }): [number, number] | undefined {
  const values: number[] = [];
  const add = (given: ts.Expression) => {
    const node = unwrap(given);
    const negative = ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken;
    const value = negative ? node.operand : node;
    return ts.isNumericLiteral(value) && !!values.push(negative ? -Number(value.text) : Number(value.text));
  };
  if (!add(d.initializer!)) return;
  for (const use of writesOf(d.name)) {
    const store = storeOf(use);
    if (!store) return;
    if (!ts.isBinaryExpression(store))
      values.push(store.operator === ts.SyntaxKind.PlusPlusToken ? 2 ** 53 : -(2 ** 53));
    else if (store.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !add(store.right)) return;
  }
  // Beyond 2 ** 53, adding 1 can round to a number that is 2 greater.
  return values.every((value) => Math.abs(value) <= 2 ** 53) ? [Math.min(...values), Math.max(...values)] : undefined;
}

/** A projection has no type checker to resolve imports or hoisting.
 * Accept a unique module var before any code could have run, with no
 * dependencies that could call into the module before initialization. */
export function stableModuleVar(d: ts.VariableDeclaration) {
  const source = d.getSourceFile();
  const list = d.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    !(list.flags & ts.NodeFlags.BlockScoped) &&
    list.declarations.length === 1 &&
    ts.isIdentifier(d.name) &&
    bindingsOf(d.name).length === 1 &&
    !letProblem(d as typeof d & { name: ts.Identifier }) &&
    !source.statements.some(
      (s) =>
        ts.isImportDeclaration(s) ||
        ts.isExportDeclaration(s) ||
        (s.pos < list.parent.pos && !ts.isFunctionDeclaration(s)),
    )
  );
}

/** The files that a file imports or re-exports from. Undefined for one whose code is not read. */
function imports(file: ts.SourceFile, checker: ts.TypeChecker | undefined) {
  // Compiled JSX imports a package, and `require` can load any file, also under another name.
  if (findJsx(file) || contains(file, (node) => ts.isIdentifier(node) && /^(require|createRequire)$/.test(node.text)))
    return [undefined];
  return file.statements.flatMap((node): (ts.SourceFile | undefined)[] => {
    const module = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
    if (!module || !ts.isStringLiteral(module)) return [];
    if (module.text === contracts || module.text.startsWith('node:')) return [];
    const target = checker?.getSymbolAtLocation(module)?.declarations?.find(ts.isSourceFile);
    // A package can have other code than the file that describes it.
    return [relativePath(module.text) && !target?.isDeclarationFile ? target : undefined];
  });
}

/**
 * Whether a module that a file imports can import the file back. Then its functions can run before its variables have
 * values.
 */
function importsItself(file: ts.SourceFile, checker: ts.TypeChecker | undefined) {
  const seen = new Set<ts.SourceFile>();
  const pending = imports(file, checker);
  while (pending.length) {
    const next = pending.pop();
    if (!next || next === file) return true;
    if (!seen.has(next)) pending.push(...imports(next, checker));
    seen.add(next);
  }
  return false;
}

/** Whether a function declaration of a name stands outside every function, also in a block. */
const declaresFunction = (node: ts.Node, name: string): boolean =>
  ts.isFunctionLike(node)
    ? ts.isFunctionDeclaration(node) && node.name?.text === name
    : !!ts.forEachChild(node, (child) => declaresFunction(child, name));

/**
 * How code of a file that can run as a script changes a top-level `var` without its name. The `var` is a property of the
 * global object there, and a function in a block replaces it (ECMAScript, Annex B).
 */
function scriptWrite(file: ts.SourceFile, name: string) {
  if (declaresFunction(file, name)) return repeated(name);
  const { properties, unnamed } = moduleWrites(file);
  if (properties.has(name))
    return `The file assigns to a property ${name}, which is the top-level var ${name} if the object is the global one. Declare it with const`;
  if (unnamed.some((object) => mayBeGlobal(object)))
    return `The file gives the global object properties whose names are unknown here, and ${name} could be one of them. Declare it with const`;
  return undefined;
}

/**
 * Why a top-level `var` is no constant. In a module, only the code of its file can assign to it. It has its value
 * before any function runs if no earlier statement can call one and no module that the file imports needs the file.
 *
 * An isolated check has no type checker. It cannot follow relative imports, and it assumes that no other script changes
 * a variable of the file, as for its functions.
 */
export function varProblem(d: ts.VariableDeclaration, checker?: ts.TypeChecker): string | undefined {
  const file = d.getSourceFile();
  const constant = 'Declare it with const';
  if (isNative(file)) return 'Only top-level const declarations are supported';
  if (!ts.isIdentifier(d.name)) return `Destructuring with a top-level var is unsupported. ${constant}`;
  const name = d.name.text;
  if (checker && !isModule(file, checker))
    return `A file whose JavaScript has no import or export can run as a script, where other code can change the top-level var ${name}. ${constant}`;
  if (declarationsOf(d.name, checker).length !== 1) return repeated(name);
  if (uses(file, d.name, checker).some(assigned))
    return `The top-level var ${name} is assigned again, so it is no constant`;
  const written = !isModule(file, checker) && scriptWrite(file, name);
  if (written) return written;
  if (contains(file, (node) => ts.isIdentifier(node) && node.text === 'eval'))
    return `eval could assign to the top-level var ${name}. ${constant}`;
  if (importsItself(file, checker) && (checker || !stableModuleVar(d)))
    return `This file imports a package, or a module that ${checker ? 'imports' : 'may import'} it back. That code could call a function before the top-level var ${name} has a value. ${constant}`;
  // Only a function declaration can be reached before the code that declares it.
  const early = (node: ts.Node) =>
    ts.isImportEqualsDeclaration(node) ||
    (ts.isIdentifier(node) &&
      (node.text === 'require' ||
        declarationsOf(node, checker).some(
          (other) => other === d || (ts.isFunctionDeclaration(other) && other.getSourceFile() === file),
        )));
  const runs = (node: ts.Node) =>
    !ts.isFunctionDeclaration(node) &&
    !ts.isImportDeclaration(node) &&
    !ts.isExportDeclaration(node) &&
    !(ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) &&
    contains(node, early);
  const list = d.parent as ts.VariableDeclarationList;
  if (
    file.statements.some((node) => node.pos < list.parent.pos && runs(node)) ||
    list.declarations.some((other) => other.pos < d.pos && runs(other))
  )
    return `Code before the top-level var ${name} could read it, when it is undefined. Move the var up, or declare it with const`;
  return undefined;
}

/** A module slot starts empty. Each store must take a parameter of the same plain record type directly. */
export function moduleRecord(d: ts.Node | undefined, checker: ts.TypeChecker) {
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let ||
    !emitted(d) ||
    d.initializer ||
    !d.type ||
    !ts.isUnionTypeNode(d.type) ||
    d.type.types.length !== 2 ||
    !d.type.types.some((type) => type.kind === ts.SyntaxKind.UndefinedKeyword)
  )
    return;
  const type = d.type.types.find(ts.isTypeReferenceNode);
  if (!type || type.typeArguments || !ts.isIdentifier(type.typeName)) return;
  const file = d.getSourceFile();
  if (!isModule(file, checker) || isNative(file) || javascriptFile.test(file.fileName) || namesOf(file).has('eval'))
    return;
  const symbol = checker.getSymbolAtLocation(type.typeName);
  const [shape, other] = symbol?.declarations ?? [];
  if (
    !shape ||
    other ||
    !ts.isInterfaceDeclaration(shape) ||
    shape.parent !== file ||
    shape.typeParameters ||
    shape.heritageClauses ||
    !shape.members.length ||
    !shape.members.every(
      (member) =>
        ts.isPropertySignature(member) &&
        !member.questionToken &&
        member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) &&
        member.type?.kind === ts.SyntaxKind.StringKeyword,
    )
  )
    return;
  for (const use of uses(file, d.name, checker).filter(assigned)) {
    const store = use.parent;
    if (
      !ts.isBinaryExpression(store) ||
      store.left !== use ||
      store.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(store.right) ||
      !ts.isExpressionStatement(store.parent)
    )
      return;
    const block = store.parent.parent;
    if (
      !ts.isBlock(block) ||
      block.statements.length !== 1 ||
      !ts.isFunctionDeclaration(block.parent) ||
      block.parent.parent !== file ||
      block.parent.parameters.length !== 1
    )
      return;
    const param = block.parent.parameters[0]!;
    if (
      !param.type ||
      !ts.isTypeReferenceNode(param.type) ||
      param.type.typeArguments ||
      checker.getSymbolAtLocation(param.type.typeName) !== symbol ||
      param.initializer ||
      param.questionToken ||
      param.dotDotDotToken ||
      checker.getSymbolAtLocation(store.right)?.valueDeclaration !== param
    )
      return;
  }
  return type;
}

// The parameter can still belong to another caller. Never infer that its fields retain their
// values across reads, and never give the snapshot an identity to compare or pass on.
export function snapshotReads(local: ts.Identifier, body: ts.Node, checker: ts.TypeChecker) {
  const seen = new Set<string>();
  for (const use of uses(body, local, checker)) {
    for (let node: ts.Node = use; node !== body; node = node.parent)
      if (
        ts.isFunctionLike(node) ||
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node)
      )
        return false;
    const parent = use.parent;
    if (
      ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    ) {
      const other = parent.left === use ? parent.right : parent.left;
      if (ts.isIdentifier(other) && other.text === 'undefined') continue;
    }
    if (
      !ts.isPropertyAccessExpression(parent) ||
      parent.expression !== use ||
      assigned(parent) ||
      seen.has(parent.name.text)
    )
      return false;
    seen.add(parent.name.text);
  }
  return true;
}

/** A module boolean or string. Like moduleRecord, accept a direct store from a required setter parameter. */
export function moduleScalar(
  d: ts.Node,
  checker: ts.TypeChecker,
  checkSetter?: (fn: ts.FunctionDeclaration, sort: 'string' | 'boolean') => boolean,
) {
  if (
    !ts.isVariableDeclaration(d) ||
    !ts.isIdentifier(d.name) ||
    !ts.isVariableStatement(d.parent.parent) ||
    !ts.isSourceFile(d.parent.parent.parent) ||
    (d.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let ||
    !d.initializer ||
    !emitted(d)
  )
    return;
  const file = d.getSourceFile();
  if (
    file.isDeclarationFile ||
    !isModule(file, checker) ||
    isNative(file) ||
    javascriptFile.test(file.fileName) ||
    namesOf(file).has('eval')
  )
    return;
  const literal = (e: ts.Expression) =>
    ts.isStringLiteralLike(e)
      ? 'string'
      : e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword
        ? 'boolean'
        : undefined;
  const sort = literal(unwrap(d.initializer));
  const kind = sort === 'boolean' ? ts.SyntaxKind.BooleanKeyword : ts.SyntaxKind.StringKeyword;
  if (!sort || (d.type && d.type.kind !== kind)) return;
  for (const use of writesOf(d.name)) {
    const store = storeOf(use);
    if (!store || !ts.isBinaryExpression(store) || store.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    if (literal(unwrap(store.right)) === sort) continue;
    if (!ts.isIdentifier(store.right) || !ts.isExpressionStatement(store.parent)) return;
    const block = store.parent.parent;
    if (
      !ts.isBlock(block) ||
      block.statements.length !== 1 ||
      !ts.isFunctionDeclaration(block.parent) ||
      block.parent.parent !== file ||
      block.parent.parameters.length !== 1
    )
      return;
    const param = block.parent.parameters[0]!;
    if (
      (checkSetter && !checkSetter(block.parent, sort)) ||
      param.type?.kind !== kind ||
      param.initializer ||
      param.questionToken ||
      param.dotDotDotToken ||
      checker.getSymbolAtLocation(store.right)?.valueDeclaration !== param
    )
      return;
  }
  return sort;
}
