import { basename } from 'node:path';
import ts from 'typescript';
import { isAccess, lineage, objectUses, tested, throws } from './early-reads.js';
import { fieldChanges, type FieldChange } from './field-types.js';
import { misfitCodes, type Misfit } from './method-source.js';
import { misfitOf } from './methods.js';
import { isPattern, memberKey, wrapper } from './module-writes.js';
import { changes } from './outside-stores.js';
import { mayDerive } from './patches.js';
import { typeErrors } from './undone-checks.js';
import { acceptedErrors, assigned, suppresses, type AcceptedError } from './untrusted.js';
import { location } from './unsupported.js';
import { mayHold } from './wrong-stores.js';

// TypeScript trusts the type of a field. If a run accepts an error that says that a store gives the field a value of
// another type, any code that reads the field gets that value without an error. This follows the value from field to
// field, through variables, arguments, results and object literals.

/** The fields that can hold a value of another type, each with a message. */
export interface WrongFields {
  classes: ReadonlyMap<ts.ClassLikeDeclaration, ReadonlyMap<string, string>>;
  /** Members of interfaces and of types such as `{ x: number }`. */
  members: ReadonlyMap<ts.Node, string>;
}

const isFunction = (d: ts.Node) =>
  ts.isMethodDeclaration(d) ||
  ts.isMethodSignature(d) ||
  ts.isFunctionDeclaration(d) ||
  ts.isArrowFunction(d) ||
  ts.isFunctionExpression(d);

interface Source {
  message: string;
  /** The errors that seem to stay in their members, and that lead here. */
  roots: ReadonlySet<AcceptedError>;
  /** Whether it is a function that returns the value. */
  run?: boolean;
}

const nameOf = (name: ts.PropertyName) => (ts.isPrivateIdentifier(name) ? name.text : memberKey(name));

/** Built-in functions that read the fields of an argument and pass on what they hold. */
const readsFields = /^(Object\.(values|entries|assign|getOwnPropertyDescriptors?)|Reflect\.get|JSON\.stringify)$/;

/** The outermost expression that can have the value of a node, as in `a ?? node`. */
function whole(node: ts.Node): ts.Node {
  const { parent } = node;
  const operator = ts.isBinaryExpression(parent) ? parent.operatorToken.getText() : '';
  const passes =
    wrapper(parent) ||
    ['&&', '||', '??'].includes(operator) ||
    (operator === ',' && (parent as ts.BinaryExpression).right === node) ||
    (ts.isConditionalExpression(parent) && parent.condition !== node);
  return passes ? whole(parent) : node;
}

/** Whether the code uses a value only in a test, or in a way that throws if there is none. */
function stays(node: ts.Node): boolean {
  if (throws(node) || tested(node)) return true;
  const { parent } = whole(node);
  return (
    (ts.isBinaryExpression(parent) && ['instanceof', 'in'].includes(parent.operatorToken.getText())) ||
    ts.isExpressionStatement(parent) ||
    (ts.isTemplateSpan(parent) && !ts.isTaggedTemplateExpression(parent.parent.parent)) ||
    ts.isSwitchStatement(parent) ||
    ts.isForOfStatement(parent) ||
    ts.isForInStatement(parent) ||
    ts.isObjectBindingPattern(parent)
  );
}

/** Whether the code gives a field a value and does not use it, as in `this.x = 1` or `this.x += 1;`. */
const onlyStores = (node: ts.Node) =>
  assigned(node) &&
  (isPattern(node) || ts.isExpressionStatement(node.parent.parent) || ts.isForStatement(node.parent.parent));

/**
 * Follow the values that the accepted errors of a program store in its fields. If the code does something else with such
 * a value, an error that seemed to stay in its member does not.
 */
export function wrongFields(all: readonly ts.SourceFile[], checker: ts.TypeChecker): WrongFields {
  const files = all.filter((file) => !file.isDeclarationFile);
  const classes = new Map<ts.ClassLikeDeclaration, Map<string, string>>();
  const members = new Map<ts.Node, string>();
  if (!files.some(suppresses)) return { classes, members };
  /** The declarations that give such a value: fields, variables, parameters and functions, with the first errors. */
  const wrong = new Map<ts.Node, Source>();
  const keys = new Set<string>();
  const own: ts.ClassLikeDeclaration[] = [];
  /** The reads by the name that they use, and those without one. */
  const named = new Map<string, ts.Node[]>();
  const open: ts.Node[] = [];
  /** The types that a cast gives an object. */
  const casts: [ts.Type, Set<ts.Type>][] = [];
  const add = (key: string | undefined, node: ts.Node) => {
    if (key === undefined) open.push(node);
    else if (!named.get(key)?.push(node)) named.set(key, [node]);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isClassLike(node)) own.push(node);
    if (ts.isIdentifier(node)) add(node.text, node);
    if (ts.isPropertyAccessExpression(node)) add(node.name.text, node);
    if (ts.isElementAccessExpression(node) || ts.isSpreadAssignment(node)) open.push(node);
    if (ts.isCallExpression(node)) {
      const { expression } = node;
      const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
      const simple = (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) && !readsFields.test(expression.getText());
      add(simple ? name.text : undefined, node);
    }
    if (ts.isAssertionExpression(node)) {
      let value: ts.Expression = node;
      while (wrapper(value)) value = value.expression;
      casts.push([checker.getTypeAtLocation(value), new Set([checker.getTypeAtLocation(node)])]);
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken)
      add(memberKey((node.propertyName ?? node.name) as ts.PropertyName), node);
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && isPattern(node.parent))
      add(memberKey(node.name), node);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  const chains = new Map(own.map((cls) => [cls, lineage(cls, checker)]));
  const uses = objectUses(files, checker);
  let changed = 0;
  /** What the walk cannot follow. */
  const lost = new Map<ts.Node, Source>();

  const mark = (declaration: ts.Node, key: string, { message, roots }: Source) => {
    const known = wrong.get(declaration);
    if (known && [...roots].every((root) => known.roots.has(root))) return;
    changed++;
    wrong.set(declaration, {
      message: known?.message ?? message,
      roots: new Set([...(known?.roots ?? []), ...roots]),
      run: isFunction(declaration),
    });
    keys.add(key);
    if (ts.isPropertySignature(declaration)) members.set(declaration, known?.message ?? message);
  };
  const declared = (type: ts.Type, key: string): ts.Declaration[] => {
    const of = checker.getBaseConstraintOfType(type) ?? type;
    return of.isUnion() ? of.types.flatMap((t) => declared(t, key)) : (of.getProperty(key)?.declarations ?? []);
  };
  /** Whether the declarations of a field show where the code reads it. A type such as `Record` declares none. */
  const markFields = (declarations: readonly ts.Declaration[], key: string, source: Source) => {
    for (const d of declarations)
      if (ts.isPropertyDeclaration(d) && ts.isClassLike(d.parent)) markClass(d.parent, key, source);
      else markField(d, key, source);
    return declarations.length > 0;
  };
  const markField = (d: ts.Declaration, key: string, source: Source) => {
    if (ts.isSetAccessor(d)) markParameter(d.parameters[0], source);
    else if (!ts.isGetAccessor(d) && !ts.isMethodDeclaration(d)) mark(d, key, source);
  };
  const markClass = (cls: ts.ClassLikeDeclaration, key: string, source: Source) => {
    const found = classes.get(cls) ?? new Map<string, string>();
    if (!found.has(key)) classes.set(cls, found.set(key, source.message));
    for (const at of chains.get(cls) ?? [cls])
      for (const m of at.members) if (m.name && nameOf(m.name) === key) markField(m, key, source);
    for (const d of declared(checker.getTypeAtLocation(cls), key)) markField(d, key, source);
  };
  /** The fields that a store can change. */
  function store({ object, key, node }: FieldChange, source: Source) {
    const type = ts.isClassLike(object) ? undefined : checker.getTypeAtLocation(object);
    for (const name of key === undefined ? (type?.getProperties().map((p) => p.name) ?? []) : [key]) {
      if (!changes({ object, key, node }, name, checker)) continue;
      if (type) markFields(declared(type, name), name, source);
      for (const cls of own)
        if (mayHold(object, cls, checker) && declared(checker.getTypeAtLocation(cls), name).length)
          markClass(cls, name, source);
    }
  }
  function markParameter(param: ts.ParameterDeclaration | undefined, source: Source) {
    if (!param || param.dotDotDotToken || !ts.isIdentifier(param.name)) return false;
    if (/\barguments\b/.test((param.parent as ts.FunctionLikeDeclaration).body?.getText() ?? '')) return false;
    mark(param, param.name.text, source);
    if (ts.isParameterPropertyDeclaration(param, param.parent)) markClass(param.parent.parent, param.name.text, source);
    return true;
  }
  /** The functions that a call or an override of the method can run instead. */
  function versions(fn: ts.Node): ts.FunctionLikeDeclaration[] {
    if (!ts.isMethodDeclaration(fn) && !ts.isAccessor(fn))
      return (ts.isFunctionDeclaration(fn) ||
        ts.isArrowFunction(fn) ||
        ts.isFunctionExpression(fn) ||
        ts.isConstructorDeclaration(fn)) &&
        fn.body
        ? [fn]
        : [];
    const key = memberKey(fn.name);
    const { parent } = fn;
    if (ts.isObjectLiteralExpression(parent)) return [fn];
    if (!ts.isClassLike(parent) || key === undefined) return [];
    return own
      .filter((cls) => cls === parent || mayDerive(cls, parent, checker) || mayDerive(parent, cls, checker))
      .flatMap((cls) => cls.members.filter((m) => m.name && m.kind === fn.kind && memberKey(m.name) === key))
      .map((m) => m as ts.MethodDeclaration);
  }
  /** Follow the value of an expression. The result says whether all code that gets the value is found. */
  function follow(node: ts.Node, source: Source): boolean {
    const value = whole(node);
    const { parent } = value;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      mark(parent, parent.name.text, source);
      return true;
    }
    if (ts.isPropertyDeclaration(parent) && ts.isClassLike(parent.parent)) {
      const key = memberKey(parent.name);
      if (key !== undefined) markClass(parent.parent, key, source);
      return key !== undefined;
    }
    if (ts.isBinaryExpression(parent) && parent.right === value) {
      const operator = parent.operatorToken.getText();
      if (!['=', '??=', '||=', '&&='].includes(operator) || isPattern(parent)) return false;
      let target: ts.Expression = parent.left;
      while (wrapper(target)) target = target.expression;
      return into(target, source) && (ts.isExpressionStatement(parent.parent) || follow(parent, source));
    }
    if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === value)) {
      const fn = ts.findAncestor(parent, ts.isFunctionLike)!;
      const variable = ts.isVariableDeclaration(fn.parent) && !fn.parent.type && ts.isIdentifier(fn.parent.name);
      const name = variable
        ? (fn.parent as ts.VariableDeclaration).name
        : ts.isMethodDeclaration(fn) || ts.isGetAccessor(fn) || ts.isFunctionDeclaration(fn)
          ? fn.name
          : undefined;
      const key = name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) ? name.text : undefined;
      if (
        key === undefined ||
        ts.getCombinedModifierFlags(fn as ts.Declaration) & ts.ModifierFlags.Async ||
        (fn as ts.FunctionDeclaration).asteriskToken
      )
        return false;
      const run = versions(fn);
      for (const version of run) mark(version, key, source);
      if (ts.isObjectLiteralExpression(fn.parent) && !intoLiteral(fn.parent, key, source)) return false;
      return run.length > 0;
    }
    if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
      const key = memberKey(parent.name);
      if (key === undefined || isPattern(parent.parent)) return false;
      mark(parent, key, source);
      return intoLiteral(parent.parent, key, source);
    }
    if (ts.isCallOrNewExpression(parent) && parent.expression !== value) {
      const at = parent.arguments!.indexOf(value as ts.Expression);
      const callee = checker.getResolvedSignature(parent)?.declaration;
      const run = callee ? versions(callee) : [];
      return run.length > 0 && run.every((fn) => markParameter(fn.parameters[at], source));
    }
    return false;
  }
  /** The member of the type that the code gives to an object literal. */
  function intoLiteral(literal: ts.ObjectLiteralExpression, key: string, source: Source): boolean {
    const type = checker.getContextualType(literal);
    const found = type ? declared(type, key) : [];
    // Code without a source reads it.
    return !type || (markFields(found, key, source) && !found.some((d) => d.getSourceFile().isDeclarationFile));
  }
  function into(target: ts.Expression, source: Source): boolean {
    if (isAccess(target)) {
      const key = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : ts.isStringLiteralLike(target.argumentExpression)
          ? target.argumentExpression.text
          : undefined;
      if (key === undefined) return false;
      store({ object: target.expression, key, node: target }, source);
      const symbol = ts.isPropertyAccessExpression(target) && checker.getSymbolAtLocation(target.name);
      const found = (symbol && symbol.declarations) || declared(checker.getTypeAtLocation(target.expression), key);
      return markFields(found, key, source);
    }
    if (!ts.isIdentifier(target)) return false;
    const variable = checker.getSymbolAtLocation(target)?.valueDeclaration;
    if (!variable) return false;
    mark(variable, target.text, source);
    return true;
  }
  /** An object of one type that the code uses as one of another type. */
  function spread() {
    for (let last = -1; last !== changed;) {
      last = changed;
      for (const [from, types] of [...uses, ...casts])
        for (const key of keys) {
          const at = declared(from, key).find((d) => wrong.has(d));
          if (!at) continue;
          const source = wrong.get(at)!;
          for (const to of types) {
            const property = to.getProperty(key);
            const declarations = property?.declarations ?? [];
            if (!declarations.length && (property || to.getStringIndexType())) lost.set(at, source);
            for (const d of declarations)
              if (ts.isPropertySignature(d) || ts.isMethodSignature(d)) mark(d, key, source);
              else if (ts.isPropertyDeclaration(d) && ts.isClassLike(d.parent)) markClass(d.parent, key, source);
          }
        }
    }
  }
  const ofType = (object: ts.Node, names: Iterable<string>) => {
    const type = checker.getTypeAtLocation(object);
    for (const name of names) for (const d of declared(type, name)) if (wrong.has(d)) return wrong.get(d);
  };
  const callee = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression === node;
  /** The function behind a name, if it returns such a value. */
  function functionOf(node: ts.Identifier): ts.Node | undefined {
    if (ts.isShorthandPropertyAssignment(node.parent)) return;
    const d = checker.getSymbolAtLocation(node)?.valueDeclaration;
    const fn = d && ts.isVariableDeclaration(d) ? d.initializer : d;
    return fn && d !== node.parent && isFunction(fn) && wrong.has(fn) ? fn : undefined;
  }
  /** What a read gives, if it gives such a value. */
  function given(node: ts.Node, key: string | undefined): Source | undefined {
    if (ts.isIdentifier(node)) {
      const { parent } = node;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
      if (ts.isShorthandPropertyAssignment(parent) && !isPattern(parent.parent)) {
        const d = checker.getShorthandAssignmentValueSymbol(parent)?.valueDeclaration;
        return d && wrong.get(d);
      }
      const fn = functionOf(node);
      if (fn) return callee(node) ? undefined : wrong.get(fn);
      const d = ts.isExpression(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
      return d &&
        ts.getNameOfDeclaration(d) !== node &&
        (ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d))
        ? wrong.get(d)
        : undefined;
    }
    if (ts.isCallExpression(node)) {
      if (readsFields.test(node.expression.getText()))
        return node.arguments.map((arg) => ofType(arg, keys)).find(Boolean);
      const called = checker.getResolvedSignature(node)?.declaration;
      return called && wrong.get(called);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const d = checker.getSymbolAtLocation(node.name)?.declarations?.find((at) => wrong.has(at));
      return d && !(isFunction(d) && callee(node)) ? wrong.get(d) : undefined;
    }
    if (ts.isElementAccessExpression(node)) {
      const index = checker.getTypeAtLocation(node.argumentExpression);
      if (index.flags & ts.TypeFlags.NumberLike) return;
      const parts = index.isUnion() ? index.types : [index];
      const names = parts.flatMap((t) => (t.isStringLiteral() ? t.value : []));
      return ofType(node.expression, names.length === parts.length ? names : keys);
    }
    const names = key === undefined ? keys : [key];
    if (ts.isBindingElement(node)) return ofType(node.parent, names);
    if (ts.isSpreadAssignment(node)) return ofType(node.expression, keys);
    const pattern = node.parent.parent;
    if (ts.isBinaryExpression(pattern)) return ofType(pattern.right, names);
    // The object of an inner pattern can be any.
    for (const [d, source] of wrong) {
      const name = ts.getNameOfDeclaration(d as ts.Declaration);
      if (name && (key === undefined || name.getText() === key)) return source;
    }
  }
  /** Follow what a read gives. */
  function pass(node: ts.Node, source: Source): boolean {
    // The function itself, as in `this.get.bind(this)`.
    if (source.run && !ts.isCallExpression(node)) return callee(node);
    if (ts.isBindingElement(node)) {
      if (!ts.isIdentifier(node.name)) return true;
      mark(node, node.name.text, source);
      return true;
    }
    if (ts.isSpreadAssignment(node)) {
      const type = checker.getContextualType(node.parent);
      if (isPattern(node.parent)) return false;
      const from = checker.getTypeAtLocation(node.expression);
      for (const key of keys) {
        const at = declared(from, key).find((d) => wrong.has(d));
        if (at && type && !markFields(declared(type, key), key, wrong.get(at)!)) return false;
      }
      return true;
    }
    if (ts.isPropertyAssignment(node)) return into(node.initializer, source);
    if (ts.isShorthandPropertyAssignment(node)) {
      const d = checker.getShorthandAssignmentValueSymbol(node)?.valueDeclaration;
      if (d) mark(d, node.name.text, source);
      return !!d;
    }
    if (ts.isCallExpression(node) && readsFields.test(node.expression.getText())) return false;
    if ((isAccess(node) || ts.isIdentifier(node)) && onlyStores(node)) return true;
    if (ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent)) {
      mark(node.parent, node.text, source);
      return intoLiteral(node.parent.parent, node.text, source);
    }
    return stays(node) || follow(node, source);
  }

  /** Follow the value of an error that is not about a field, such as one about an argument, a variable or a result. */
  function begin(node: ts.Node, start: number, end: number, source: Source): void {
    if (node.end < end || node.pos > start) return;
    if (node.getStart() !== start || node.end !== end)
      return ts.forEachChild(node, (child) => begin(child, start, end, source));
    const { parent } = node;
    if (ts.isReturnStatement(node)) {
      if (node.expression) follow(node.expression, source);
    } else if (ts.isVariableDeclaration(parent) && parent.name === node) {
      if (ts.isIdentifier(node)) mark(parent, node.text, source);
    } else if (ts.isPropertyAssignment(parent) && parent.name === node) follow(parent.initializer, source);
    else if (ts.isExpression(node) && !assigned(node)) follow(node, source);
  }

  for (const file of files) {
    if (!suppresses(file)) continue;
    const errors = typeErrors(file, checker).flatMap(({ code, start, length, messageText }): Misfit[] =>
      misfitCodes.has(code) && start !== undefined
        ? [
            {
              start,
              end: start + length!,
              message: typeof messageText === 'string' ? messageText : messageText.messageText,
              provable: false,
            },
          ]
        : [],
    );
    if (!errors.length) continue;
    for (const { start, end, message } of errors) {
      const source = {
        message: `Some code in ${basename(file.fileName)} gives a value of another type: ${message}`,
        roots: new Set<AcceptedError>(),
      };
      begin(file, start, end, source);
    }
    for (const change of fieldChanges(file)) {
      const misfit = misfitOf(change.node, errors);
      if (!misfit) continue;
      const root = acceptedErrors.get(file)?.filter(({ start }) => start === misfit.start) ?? [];
      const field = change.key ?? 'a field';
      const message = `Some code in ${basename(file.fileName)} gives ${field} a value of another type: ${misfit.message}`;
      store(change, { message, roots: new Set(root.filter(({ inMember }) => inMember)) });
    }
  }

  for (let last = -1; last !== changed;) {
    last = changed;
    spread();
    const read = (node: ts.Node, key?: string) => {
      const source = given(node, key);
      if (source && !pass(node, source)) lost.set(node, source);
    };
    for (const node of open) read(node);
    for (const key of keys) for (const node of named.get(key) ?? []) read(node, key);
  }
  for (const [node, { message, roots }] of lost) {
    if (!roots.size) continue;
    for (const root of roots) root.inMember = false;
    const source = node.getSourceFile();
    const accepted = { start: node.getStart(source), problem: { ...location(node), message }, inMember: false };
    acceptedErrors.set(source, [...(acceptedErrors.get(source) ?? []), accepted]);
  }
  return { classes, members };
}
