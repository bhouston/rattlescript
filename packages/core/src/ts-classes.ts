import { TextBuilder, type TextEdit } from './text-edits.js';
import { bindingOf, namesOf } from './scopes.js';
import { contains } from './var-scope.js';
import { typescriptFile } from './extensions.js';
import ts from 'typescript';
import { numericConstructor, numericGetters } from './untrusted.js';
import { commentText as type } from './contract-docs.js';
import { intersectionFields, jsdocFields } from './records.js';
import { arrayType, scalarIn } from './declared-sorts.js';
import { knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import { hasContractTag, isClause, trustedBody } from './contract-expression.js';
import {
  contractClass,
  constantFieldName,
  fieldMixin,
  freshSymbol,
  isStaticMember,
  otherClass,
  plainClass,
} from './methods.js';
import { memberKey, moduleWrites, returnsOnly, storing } from './module-writes.js';
import { boundArrow, resolveSymbol, importsOne } from './module-scope.js';
import { mayDerive } from './patches.js';
import { viewNamed } from './lower-views.js';
import { platformFile } from './library.js';
import { enumValue } from './refused-features.js';

const typeTags = new Set([
  ts.SyntaxKind.JSDocParameterTag,
  ts.SyntaxKind.JSDocReturnTag,
  ts.SyntaxKind.JSDocTypeTag,
  ts.SyntaxKind.JSDocSatisfiesTag,
  ts.SyntaxKind.JSDocOverloadTag,
]);

const closed = (n: ts.Expression): boolean =>
  ts.isNumericLiteral(n) ||
  (ts.isParenthesizedExpression(n) && closed(n.expression)) ||
  (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && closed(n.operand)) ||
  (ts.isBinaryExpression(n) &&
    ['+', '-', '*', '/'].includes(n.operatorToken.getText()) &&
    closed(n.left) &&
    closed(n.right));

/** A closed return expression is safe to evaluate at a call that omits an argument.
 * Never use a function's body in place of a trusted contract or skip a precondition. */
function helperDefault(param: ts.ParameterDeclaration, checker: ts.TypeChecker) {
  const call = param.initializer;
  if (
    !call ||
    !ts.isCallExpression(call) ||
    call.arguments.length ||
    call.questionDotToken ||
    !ts.isIdentifier(call.expression) ||
    param.type?.kind !== ts.SyntaxKind.NumberKeyword
  )
    return;
  const fn = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  if (
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    !ts.isSourceFile(fn.parent) ||
    fn.parent !== param.getSourceFile() ||
    !fn.name ||
    moduleWrites(fn.parent).bindings.has(fn.name.text) ||
    fn.parameters.length ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    !fn.body ||
    fn.body.statements.length !== 1 ||
    trustedBody(fn) ||
    ts.getJSDocTags(fn).some((tag) => tag.tagName.text === 'requires')
  )
    return;
  const statement = fn.body.statements[0]!;
  if (!ts.isReturnStatement(statement) || !statement.expression) return;
  return closed(statement.expression) ? statement.expression : undefined;
}

// The isolated method checker reads JavaScript with JSDoc types. Rewrite the
// contract classes of a TypeScript module into that form: move each type
// annotation into JSDoc and drop TypeScript-only modifiers. Other plain classes
// are kept so that their accessors are known. The rest of the module is omitted
// except for the facts in `context`. `origin` maps an offset in the generated
// text back to the TypeScript source.

/** Whether a type means the same in every file. */
const universal = (node: ts.TypeNode): boolean =>
  ts.isToken(node) || ts.isLiteralTypeNode(node) || (ts.isUnionTypeNode(node) && node.types.every(universal));

const numberLike = (t: ts.Type): boolean =>
  t.isUnion() ? t.types.every(numberLike) : !!(t.flags & ts.TypeFlags.NumberLike);

// Fresh object results can use the inline record checker even when the annotation is an imported alias.
// Only the scalar shape matters. The method makes the object itself, so no accessor can come from the caller.
function freshResult(method: ts.MethodDeclaration, checker: ts.TypeChecker) {
  const node = method.type;
  if (!node || !ts.isTypeReferenceNode(node) || !method.body) return;
  const declarations = resolveSymbol(node.typeName, checker)?.declarations;
  if (declarations?.length !== 1) return;
  const alias = declarations[0]!;
  if (!ts.isTypeAliasDeclaration(alias)) return;
  const nullable =
    ts.isUnionTypeNode(alias.type) &&
    alias.type.types.length === 2 &&
    alias.type.types.some(ts.isTypeLiteralNode) &&
    alias.type.types.some((t) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword);
  if (
    !returnsOnly(
      method.body,
      (value) => ts.isObjectLiteralExpression(value) || (nullable && value.kind === ts.SyntaxKind.NullKeyword),
    )
  )
    return;
  // Preserve written field types for a direct scalar record. Parameters and methods
  // that can return their input keep the named type for identity checks.
  if (!nullable && alias.getSourceFile() === method.getSourceFile()) {
    if (!alias.typeParameters && jsdocFields(alias.type, 'float64')) return type(alias.type);
    return;
  }
  const whole = checker.getTypeFromTypeNode(node);
  const result = nullable ? checker.getNonNullableType(whole) : whole;
  if (
    !(result.flags & ts.TypeFlags.Object) ||
    result.getCallSignatures().length ||
    result.getConstructSignatures().length ||
    checker.getIndexInfosOfType(result).length
  )
    return;
  const fields: string[] = [];
  for (const field of result.getProperties()) {
    if (
      !(field.flags & ts.SymbolFlags.Property) ||
      field.flags & ts.SymbolFlags.Optional ||
      field.name === '__proto__' ||
      !/^[a-zA-Z_$][a-zA-Z_$0-9]*$/.test(field.name)
    )
      return;
    const value = checker.getTypeOfSymbolAtLocation(field, node);
    if (!(value.flags & (ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.Boolean | ts.TypeFlags.BigInt)))
      return;
    fields.push(field.name + ': ' + checker.typeToString(value));
  }
  if (fields.length) return '{ ' + fields.join(', ') + ' }' + (nullable ? '|null' : '');
}

// The members of an interface or object type as a class of data fields. The
// `structural` tag records that any object of that shape may be passed.
function structural(name: string, node: ts.Declaration, local: boolean, checker: ts.TypeChecker): string | undefined {
  const members = ts.isInterfaceDeclaration(node)
    ? !node.heritageClauses && !node.typeParameters && node.members
    : ts.isTypeAliasDeclaration(node) &&
      !node.typeParameters &&
      (ts.isTypeLiteralNode(node.type)
        ? node.type.members
        : ts.isIntersectionTypeNode(node.type) && intersectionFields(node.type, checker));
  if (!members) return;
  const simple = (t: ts.TypeNode): boolean =>
    (local && t.getSourceFile() === node.getSourceFile()) ||
    ts.isToken(t) ||
    ts.isLiteralTypeNode(t) ||
    (ts.isUnionTypeNode(t) && t.types.every(simple)) ||
    (ts.isArrayTypeNode(t) && universal(t.elementType)) ||
    (ts.isTypeReferenceNode(t) && !!knownNumericType(t.getText()));
  let text = '';
  for (const m of members) {
    if (!ts.isPropertySignature(m) || !ts.isIdentifier(m.name) || !m.type || !simple(m.type)) return;
    text += '/** @type {' + type(m.type) + (m.questionToken ? '|undefined' : '') + '} */ ' + m.name.text + ';\n';
  }
  const scalar = scalarIn(checker.getTypeAtLocation(node), checker);
  return '/** @structural' + (scalar ? '\n * @scalar ' + scalar : '') + ' */\nclass ' + name + ' {\n' + text + '}\n';
}

/**
 * Whether the type checker finds the same errors in a field without this `!`, which does nothing at run time. A method
 * must prove that the value is there either way. An element of an array is never undefined for the type checker.
 * A number that can be missing keeps the `!`, which says there that arithmetic needs its value.
 */
function idle(node: ts.NonNullExpression, checker: ts.TypeChecker): boolean {
  const { expression, parent } = node;
  if (ts.isElementAccessExpression(expression)) return true;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return true;
  if (ts.isCallExpression(parent)) return parent.expression === node;
  // These give the value itself, which can still be stored.
  const passesOn = [...storing, '??', '||', '&&', ','];
  if (!ts.isBinaryExpression(parent) || passesOn.includes(parent.operatorToken.getText())) return false;
  const present = checker.getNonNullableType(checker.getTypeAtLocation(expression));
  return !(present.flags & ts.TypeFlags.NumberLike);
}

// Derived classes by the names of their members, which may override those of a
// contract class. The suffix keeps the name apart from the type of that name.
function derived(source: ts.SourceFile, kept: readonly ts.ClassDeclaration[]) {
  let text = '';
  const visit = (node: ts.Node): void => {
    const base =
      ts.isClassLike(node) && node.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    // A class that is kept is there itself.
    if (base && !(node.parent === source && kept.includes(node as ts.ClassDeclaration))) {
      const members = (node as ts.ClassLikeDeclaration).members
        .filter((m) => m.name && !ts.isPrivateIdentifier(m.name) && !isStaticMember(m))
        .map((m) => {
          const key = memberKey(m.name!);
          return (
            (key === undefined ? '[this.key]' : JSON.stringify(key)) + (ts.isPropertyDeclaration(m) ? ';' : '() {}')
          );
        });
      const cls =
        'class ' +
        ((node as ts.ClassLikeDeclaration).name?.text ?? 'Anonymous') +
        '$ extends ' +
        (ts.isIdentifier(base.expression) ? base.expression.text : 'this.base') +
        ' {\n' +
        members.join('\n') +
        '\n}\n';
      text += node.parent === source && ts.isClassDeclaration(node) ? cls : '{\n' + cls + '}\n';
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return text;
}

// A signature can offer fewer arguments, but it must never admit a value outside the
// implementation's input type. TypeScript alone also accepts some wider overloads.
function optionalOverload(member: ts.MethodDeclaration, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(member.name) || member.typeParameters || hasContractTag(member)) return false;
  const implementation = checker
    .getSymbolAtLocation(member.name)
    ?.declarations?.find(
      (other): other is ts.MethodDeclaration =>
        ts.isMethodDeclaration(other) && other.parent === member.parent && !!other.body,
    );
  if (
    !implementation ||
    implementation.typeParameters ||
    member.type?.getText() !== implementation.type?.getText() ||
    member.parameters.length > implementation.parameters.length
  )
    return false;
  return implementation.parameters.every((param, i) => {
    if (param.dotDotDotToken || !param.type || !/^(number|string|boolean|bigint)$/.test(param.type.getText()))
      return false;
    const given = member.parameters[i];
    if (!given) return !!param.questionToken;
    return (
      !given.dotDotDotToken && given.type?.kind === param.type.kind && (!given.questionToken || !!param.questionToken)
    );
  });
}

// A parameter property declares a field that JavaScript would not.
function parameterProperty(cls: ts.ClassDeclaration): ts.Node | undefined {
  for (const member of cls.members) {
    if (!ts.isConstructorDeclaration(member)) continue;
    const found = member.parameters.find((node) => ts.isParameterPropertyDeclaration(node, member));
    if (!found) continue;
    if (
      numericConstructor(member) &&
      !cls.heritageClauses &&
      !cls.typeParameters &&
      cls.members.some(ts.isGetAccessorDeclaration) &&
      (numericGetters(cls) ||
        cls.members.every((m) => m === member || ts.isGetAccessorDeclaration(m) || ts.isPropertyDeclaration(m)))
    )
      continue;
    return found;
  }
}

// A generic arrow would be read as JSX when the class is parsed again as JavaScript.
function genericArrow(node: ts.Node): ts.ArrowFunction | undefined {
  return ts.isArrowFunction(node) && node.typeParameters ? node : ts.forEachChild(node, genericArrow);
}

/** A member with no faithful translation to the JavaScript form of its class. */
function unsupportedMember(cls: ts.ClassDeclaration) {
  const property = parameterProperty(cls);
  if (property)
    return {
      unsupported: property,
      message:
        'Parameter properties are unsupported in checked classes. Declare a field, and assign it in the constructor',
    };
  for (const member of cls.members) {
    const arrow = ts.forEachChild(member, genericArrow);
    if (arrow) return { unsupported: arrow, message: 'A function inside a function cannot have type parameters' };
    // The value of `size? = 1` would hide that the field can hold undefined.
    if (ts.isPropertyDeclaration(member) && member.questionToken && !member.type)
      return { unsupported: member, message: 'Declare the type of this optional member' };
    if (
      ts.isPropertyDeclaration(member) &&
      isStaticMember(member) &&
      member.initializer &&
      hasContractTag(member.initializer)
    )
      return { unsupported: member.initializer, message: 'Contracts are unsupported in the value of a static field' };
  }
}

/** Omitted classes remain in the context as unresolved references and possible overrides. */
export const keptClasses = (source: ts.SourceFile): ts.ClassDeclaration[] =>
  source.statements.filter((s): s is ts.ClassDeclaration => plainClass(s) && !unsupportedMember(s));

/** Says how to import a class of another file, or nothing if that file has no JavaScript form with the class. */
export type ImportClass = (cls: ts.ClassDeclaration) => { from: string; name: string } | undefined;

// What the omitted code means for the classes: the types it declares, names
// that would otherwise be read as numeric types, and members it replaces.
function context(
  source: ts.SourceFile,
  program: ts.SourceFile,
  checker: ts.TypeChecker,
  kept: ReadonlySet<string>,
  importClass: ImportClass,
  classArrays: ReadonlySet<ts.TypeAliasDeclaration>,
  callers: ReadonlySet<ts.FunctionDeclaration | ts.VariableStatement>,
) {
  let text = '';
  const unresolved = new Set<string>();
  const others = new Set<string>();
  // The classes that the methods can use, by their names in this file.
  const classes = new Map<string, ts.ClassDeclaration>();
  // An enum or a namespace has a value. A method that uses it gets the message of `refuseFeatures`.
  function named(name: string, d: ts.Declaration | undefined) {
    if (d && ts.isEnumDeclaration(d)) text += enumValue(name);
    else if (d && ts.isModuleDeclaration(d) && !d.getSourceFile().isDeclarationFile)
      text += 'namespace ' + name + ' { 0; }\n';
  }
  function declare(id: ts.Identifier) {
    if (knownNumericType(id.text)) {
      text += '/** @typedef {unknown} ' + id.text + ' */\n';
      return;
    }
    const symbol = checker.getSymbolAtLocation(id);
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const [declaration, ...rest] = target?.declarations ?? [];
    named(id.text, target?.valueDeclaration);
    const shape =
      declaration && !rest.length && structural(id.text, declaration, declaration.parent === program, checker);
    if (declaration && ts.isTypeAliasDeclaration(declaration) && classArrays.has(declaration))
      text += `/** @typedef {${type(declaration.type)}} ${id.text} */\n`;
    else if (shape) text += shape;
    // An alias or an enum that can be something else can still be a number too, which `===` does not compare by identity.
    else if (declaration && (ts.isTypeAliasDeclaration(declaration) || ts.isEnumDeclaration(declaration))) {
      const number = numberLike(checker.getDeclaredTypeOfSymbol(target!));
      // The value of an enum shows that its name is a number.
      if (number && ts.isEnumDeclaration(declaration)) unresolved.add(id.text);
      else text += '/** @typedef {' + (number ? 'number' : 'number|unknown') + '} ' + id.text + ' */\n';
    } else if (
      declaration &&
      // An interface of the same name can add members that the class does not show.
      !rest.length &&
      ts.isClassDeclaration(declaration) &&
      !declaration.getSourceFile().isDeclarationFile
    ) {
      const imported = declaration.getSourceFile() !== program && importClass(declaration);
      if (!imported) others.add(id.text);
      else {
        classes.set(id.text, declaration);
        text += `import { ${imported.name} as ${id.text} } from ${JSON.stringify(imported.from)};\n`;
      }
    } else unresolved.add(id.text);
  }
  // Only the program has symbols. Contracts on functions add an import of their helpers after the user's statements.
  for (const s of program.statements.slice(0, source.statements.length)) {
    if (ts.isImportDeclaration(s)) {
      const core = ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === '@verifyscript/core';
      const bindings = s.importClause?.namedBindings;
      if (s.importClause?.name) declare(s.importClause.name);
      if (bindings && ts.isNamespaceImport(bindings)) declare(bindings.name);
      else
        for (const e of bindings?.elements ?? [])
          if (!core || e.propertyName) declare(e.name);
          // The annotations of a loop are calls in the body of a method.
          else if (['invariant', 'decreases'].includes(e.name.text))
            text += 'import { ' + e.name.text + " } from '@verifyscript/core';\n";
    } else if (
      (ts.isClassDeclaration(s) && s.name && !kept.has(s.name.text)) ||
      ts.isInterfaceDeclaration(s) ||
      ts.isTypeAliasDeclaration(s) ||
      ts.isEnumDeclaration(s)
    )
      declare(s.name!);
    else if (ts.isModuleDeclaration(s) && ts.isIdentifier(s.name) && !(s.flags & ts.NodeFlags.GlobalAugmentation))
      named(s.name.text, checker.getSymbolAtLocation(s.name)?.valueDeclaration);
  }
  // A closed arithmetic initializer has no names to resolve in the projection.
  for (const s of source.statements) {
    if (!ts.isVariableStatement(s) || (s.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const)
      continue;
    for (const d of s.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      if (freshSymbol(d.initializer)) {
        text += 'const ' + d.name.getText() + ' = Symbol();\n';
        continue;
      }
      if (!closed(d.initializer)) continue;
      if (d.type && d.type.kind !== ts.SyntaxKind.NumberKeyword) continue;
      text += 'const ' + d.name.getText() + ' = ' + d.initializer.getText() + ';\n';
    }
  }
  // The ordinary pass checks the functions of the file, and calls link to them.
  for (const s of source.statements) {
    const name = ts.isFunctionDeclaration(s) ? s.name : boundArrow(s)?.name;
    if ((ts.isFunctionDeclaration(s) || ts.isVariableStatement(s)) && callers.has(s)) continue;
    if (name && !trustedBody(s) && !ts.getJSDocTags(s).some(({ tagName }) => /^(?:lemma|spec)$/.test(tagName.text)))
      unresolved.add(name.text);
  }
  if (unresolved.size) text += 'import { ' + [...unresolved].join(', ') + " } from 'unresolved';\n";
  if (others.size) text += `import { ${[...others].join(', ')} } from '${otherClass}';\n`;
  text += derived(source, keptClasses(source));
  // Restate the writes of the omitted code in a form the checker reads.
  const { bindings, properties, accessors, redefined } = moduleWrites(source);
  for (const c of program.statements)
    if (ts.isClassDeclaration(c) && c.name && kept.has(c.name.text)) classes.set(c.name.text, c);
  // Keep only the signature of a synchronous scalar trusted helper. The projection links to
  // the approved contract from the original TypeScript program, never to this stub's body.
  const scalar = (type?: ts.TypeNode) => type && /^(number|bigint|string|boolean)$/.test(type.getText());
  for (const fn of source.statements) {
    if (
      !ts.isFunctionDeclaration(fn) ||
      !fn.name ||
      !trustedBody(fn) ||
      !scalar(fn.type) ||
      fn.asteriskToken ||
      fn.typeParameters ||
      fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      bindings.has(fn.name.text) ||
      !/^[a-zA-Z_]\w*$/.test(fn.name.text) ||
      fn.parameters.some(
        (p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer || p.questionToken || !scalar(p.type),
      )
    )
      continue;
    const params = fn.parameters.map((p, i) => ` * @param {${p.type!.getText()}} arg${i}\n`).join('');
    text += `/** @trusted\n${params} * @returns {${fn.type!.getText()}} */\nfunction ${fn.name.text}(${fn.parameters.map((_, i) => 'arg' + i).join(',')}) { throw 0; }\n`;
  }
  const writes = [
    ...[...accessors.keys()].map((name) => 'Object.defineProperty(exports, ' + JSON.stringify(name) + ', exports.key)'),
    ...[...redefined.keys()].map(
      (name) => 'Object.defineProperty(exports, ' + JSON.stringify(name) + ', { value: 0 })',
    ),
    ...[...properties].map((name) => 'exports[' + JSON.stringify(name) + '] = 0'),
    ...moduleWrites(program).classes.flatMap(({ name, key, accessors }) => {
      const cls = resolveSymbol(name, checker)?.valueDeclaration;
      return [...classes]
        .filter(([found, c]) =>
          cls ? cls === c || (ts.isClassLike(cls) && mayDerive(cls, c, checker)) : found === name.text,
        )
        .map(([found]) =>
          key === undefined
            ? `Object.${accessors ? 'setPrototypeOf' : 'assign'}(${found}, exports.key)`
            : `Object.defineProperty(${found}.prototype, ${JSON.stringify(key)}, ${accessors ? 'exports.key' : '{ value: 0 }'})`,
        );
    }),
    ...[...bindings].filter((name) => kept.has(name)).map((name) => name + ' = 0'),
  ];
  return text + writes.map((line) => line + ';\n').join('');
}

/** A private stateless receiver is interchangeable with a fresh one if its identity never escapes. */
export function instanceCaller(fn: ts.FunctionDeclaration) {
  if (
    !fn.name ||
    !fn.body ||
    fn.asteriskToken ||
    fn.typeParameters ||
    !fn.type ||
    !/^(number|string|boolean|bigint)$/.test(fn.type.getText()) ||
    fn.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
    !ts.getJSDocTags(fn).some((tag) => tag.tagName.text === 'ensures') ||
    trustedBody(fn) ||
    !ts.isSourceFile(fn.parent) ||
    !typescriptFile.test(fn.parent.fileName) ||
    !fn.parameters.every(
      (p) =>
        ts.isIdentifier(p.name) &&
        p.type &&
        /^(number|string|boolean|bigint)$/.test(p.type.getText()) &&
        !p.initializer &&
        !p.questionToken &&
        !p.dotDotDotToken,
    )
  )
    return;
  const stmt = fn.body.statements.at(-1);
  if (!stmt || !ts.isReturnStatement(stmt) || !stmt.expression || !ts.isCallExpression(stmt.expression)) return;
  const call = stmt.expression;
  if (!ts.isPropertyAccessExpression(call.expression) || !ts.isIdentifier(call.expression.expression)) return;
  const receiver = call.expression.expression;
  const file = fn.parent;
  if (!ts.isExternalModule(file)) return;
  const d = bindingOf(receiver)?.parent;
  if (
    !d ||
    !ts.isVariableDeclaration(d) ||
    !ts.isVariableStatement(d.parent.parent) ||
    d.parent.parent.parent !== file ||
    !(d.parent.flags & ts.NodeFlags.Const) ||
    d.parent.parent.modifiers?.length ||
    !d.initializer ||
    !ts.isNewExpression(d.initializer) ||
    !ts.isIdentifier(d.initializer.expression) ||
    d.initializer.arguments?.length
  )
    return;
  const ctor = d.initializer.expression;
  const cls = bindingOf(ctor)?.parent;
  if (
    !cls ||
    !contractClass(cls) ||
    cls.parent !== file ||
    cls.modifiers?.length ||
    cls.heritageClauses ||
    cls.typeParameters ||
    !cls.members.every(
      (m) =>
        ts.isMethodDeclaration(m) &&
        !isStaticMember(m) &&
        !ts.getDecorators(m)?.length &&
        !contains(m, (n) => n.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(n) && n.text === 'arguments')),
    )
  )
    return;
  const names = namesOf(file);
  if (
    names.has('eval') ||
    names.get(receiver.text)?.some((n) => n !== receiver && n !== d.name) ||
    names.get(ctor.text)?.some((n) => n !== ctor && n !== cls.name)
  )
    return;
  return { receiver, ctor, cls };
}

/** A scalar from a static call on an imported class or a field of a newly constructed local class. */
export function scalarClassCaller(fn: ts.FunctionDeclaration, checker: ts.TypeChecker) {
  if (
    !fn.name ||
    !fn.body ||
    fn.parameters.length ||
    fn.asteriskToken ||
    fn.typeParameters ||
    !fn.type ||
    !/^(number|string|boolean|bigint)$/.test(fn.type.getText()) ||
    fn.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
    !ts.getJSDocTags(fn).some((tag) => tag.tagName.text === 'ensures') ||
    trustedBody(fn) ||
    !typescriptFile.test(fn.getSourceFile().fileName)
  )
    return false;
  const last = fn.body.statements.at(-1);
  if (!last || !ts.isReturnStatement(last) || !last.expression) return false;
  const call = ts.isPropertyAccessExpression(last.expression) ? last.expression.expression : last.expression;
  if (ts.isPropertyAccessExpression(last.expression) && !last.expression.questionDotToken) {
    const local = ts.isIdentifier(call) && checker.getSymbolAtLocation(call)?.valueDeclaration;
    const made =
      local &&
      ts.isVariableDeclaration(local) &&
      ts.isIdentifier(local.name) &&
      ts.isVariableDeclarationList(local.parent) &&
      local.parent.flags & ts.NodeFlags.Const &&
      local.parent.parent.parent === fn.body
        ? local.initializer
        : call;
    if (made && ts.isNewExpression(made) && ts.isIdentifier(made.expression)) {
      const target = checker.getSymbolAtLocation(made.expression)?.valueDeclaration;
      return !!target && target.parent === fn.parent && plainClass(target) && !unsupportedMember(target);
    }
  }
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
  const receiver = call.expression.expression;
  if (!ts.isIdentifier(receiver) || !checker.getSymbolAtLocation(receiver)?.declarations?.some(importsOne))
    return false;
  const cls = resolveSymbol(receiver, checker)?.valueDeclaration;
  return !!cls && contractClass(cls) && !cls.getSourceFile().isDeclarationFile;
}

/** A direct getter read in a scalar arrow needs the class heap and the getter's contract. */
export function getterCaller(statement: ts.Node) {
  if (
    !ts.isVariableStatement(statement) ||
    !ts.isSourceFile(statement.parent) ||
    !(statement.declarationList.flags & ts.NodeFlags.Const) ||
    statement.declarationList.declarations.length !== 1 ||
    trustedBody(statement) ||
    !ts.getJSDocTags(statement).some((t) => t.tagName.text === 'ensures')
  )
    return;
  const binding = statement.declarationList.declarations[0]!;
  const arrow = binding.initializer;
  if (
    !ts.isIdentifier(binding.name) ||
    !arrow ||
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers ||
    arrow.parameters.length !== 1 ||
    arrow.typeParameters ||
    !arrow.type ||
    !/^(number|string|boolean|bigint)$/.test(arrow.type.getText())
  )
    return;
  const p = arrow.parameters[0]!;
  if (
    !ts.isIdentifier(p.name) ||
    p.initializer ||
    p.dotDotDotToken ||
    p.questionToken ||
    !p.type ||
    !ts.isTypeReferenceNode(p.type) ||
    p.type.typeArguments ||
    !ts.isIdentifier(p.type.typeName)
  )
    return;
  const type = p.type.typeName.text;
  const cls = statement.parent.statements.find((c) => contractClass(c) && c.name?.text === type);
  if (!cls || !ts.isClassDeclaration(cls) || cls.typeParameters || !plainClass(cls) || unsupportedMember(cls)) return;
  // In the checked copy, contract calls precede a return even for an expression body.
  if (ts.isBlock(arrow.body) && !arrow.body.statements.slice(0, -1).every(isClause)) return;
  const last = ts.isBlock(arrow.body) && arrow.body.statements.at(-1);
  const body = ts.isBlock(arrow.body) ? last && ts.isReturnStatement(last) && last.expression : arrow.body;
  if (!body) return;
  const read =
    ts.isBinaryExpression(body) &&
    (body.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      body.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    ts.isLiteralExpression(body.right)
      ? body.left
      : body;
  if (
    !ts.isPropertyAccessExpression(read) ||
    read.questionDotToken ||
    !ts.isIdentifier(read.expression) ||
    read.expression.text !== p.name.text ||
    !cls.members.some(
      (m) => ts.isGetAccessorDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === read.name.text,
    )
  )
    return;
  return { name: binding.name.text, param: p.name.text, type, result: arrow.type.getText(), body: arrow.body };
}

/** A function calling a method of its one local class parameter needs the same heap as the method. */
export function classCaller(fn: ts.FunctionDeclaration) {
  if (
    !fn.name ||
    !fn.body ||
    fn.asteriskToken ||
    fn.typeParameters ||
    fn.parameters.length !== 1 ||
    fn.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
    !fn.type ||
    !/^(number|string|boolean|bigint|void)$/.test(fn.type.getText()) ||
    !ts.getJSDocTags(fn).some((tag) => tag.tagName.text === 'ensures') ||
    trustedBody(fn) ||
    !ts.isSourceFile(fn.parent)
  )
    return;
  const p = fn.parameters[0]!;
  if (
    !ts.isIdentifier(p.name) ||
    !p.type ||
    !ts.isTypeReferenceNode(p.type) ||
    !ts.isIdentifier(p.type.typeName) ||
    p.initializer ||
    p.dotDotDotToken ||
    p.questionToken
  )
    return;
  const name = p.type.typeName.text;
  const cls = fn.parent.statements.find((c) => contractClass(c) && c.name?.text === name);
  if (
    !cls ||
    !ts.isClassDeclaration(cls) ||
    (cls.typeParameters
      ? cls.typeParameters.length !== 1 ||
        cls.typeParameters[0]!.constraint?.kind !== ts.SyntaxKind.StringKeyword ||
        !p.type.typeArguments?.length
      : !!p.type.typeArguments) ||
    !plainClass(cls) ||
    unsupportedMember(cls)
  )
    return;
  const receiver = p.name.text;
  if (
    !fn.body.statements.some(
      (statement) =>
        ts.isExpressionStatement(statement) &&
        ts.isCallExpression(statement.expression) &&
        ts.isPropertyAccessExpression(statement.expression.expression) &&
        statement.expression.expression.expression.getText() === receiver,
    )
  )
    return;
  return { param: p, type: p.type, name, result: fn.type };
}

// Node's EventEmitter keeps the receiver. Reserve both the declared instance API and the
// implementation fields that the constructor and listener operations use.
function emitterBases(program: ts.SourceFile, checker: ts.TypeChecker) {
  const bases = new Map<string, Set<string>>();
  for (const s of program.statements) {
    if (
      !ts.isImportDeclaration(s) ||
      !ts.isStringLiteral(s.moduleSpecifier) ||
      s.moduleSpecifier.text !== 'node:events'
    )
      continue;
    const bindings = s.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const entry of bindings.elements) {
      if ((entry.propertyName ?? entry.name).text !== 'EventEmitter') continue;
      const symbol = resolveSymbol(entry.name, checker);
      const cls = symbol?.valueDeclaration;
      if (!symbol || !cls || !ts.isClassDeclaration(cls) || !platformFile(cls.getSourceFile())) continue;
      const members = checker
        .getDeclaredTypeOfSymbol(symbol)
        .getProperties()
        .map((p) => p.name);
      bases.set(entry.name.text, new Set([...members, '_events', '_eventsCount', '_maxListeners', 'domain']));
    }
  }
  return bases;
}

/** Propose lengths for private readonly views. Each must be proved at construction
 * and preserved by every method, as for a written class invariant. */
function viewInvariants(cls: ts.ClassDeclaration, checker: ts.TypeChecker) {
  if (
    !contractClass(cls) ||
    cls.heritageClauses ||
    cls.members.some(ts.isConstructorDeclaration) ||
    ts.getJSDocTags(cls).some((tag) => tag.tagName.text === 'invariant') ||
    cls.members.some((m) => !ts.isPropertyDeclaration(m) && !hasContractTag(m))
  )
    return [];
  return cls.members.flatMap((m) => {
    if (
      !ts.isPropertyDeclaration(m) ||
      isStaticMember(m) ||
      !ts.isIdentifier(m.name) ||
      !/^[A-Za-z_]\w*$/.test(m.name.text) ||
      !m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.PrivateKeyword) ||
      !m.modifiers.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword)
    )
      return [];
    const value = m.initializer;
    if (
      !value ||
      !ts.isNewExpression(value) ||
      !ts.isIdentifier(value.expression) ||
      !viewNamed(value.expression.text) ||
      value.arguments?.length !== 1 ||
      !ts.isNumericLiteral(value.arguments[0]!)
    )
      return [];
    const ctor = checker.getSymbolAtLocation(value.expression)?.valueDeclaration;
    if (!ctor || !platformFile(ctor.getSourceFile())) return [];
    const length = Number(value.arguments[0]!.text);
    return Number.isSafeInteger(length) ? [{ name: m.name.text, length }] : [];
  });
}

/** Classes whose annotations have the same meaning in the ordinary and method checkers.
 * More complex types still need the adaptations below. */
export function sourceClasses(source: ts.SourceFile, program: ts.SourceFile, checker: ts.TypeChecker) {
  const annotations = new Map<number, ts.TypeNode>();
  const primitive = new Set([
    ts.SyntaxKind.NumberKeyword,
    ts.SyntaxKind.BigIntKeyword,
    ts.SyntaxKind.BooleanKeyword,
    ts.SyntaxKind.StringKeyword,
  ]);
  const collections = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet']);
  function supported(type: ts.TypeNode): boolean {
    if (ts.isUnionTypeNode(type)) return type.types.every(supported);
    if (ts.isArrayTypeNode(type)) return supported(type.elementType);
    if (ts.isTypeOperatorNode(type))
      return type.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(type.type) && supported(type.type);
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && collections.has(type.typeName.text)) {
      const symbol = checker.getSymbolAtLocation(type.typeName);
      return (
        !!symbol?.declarations?.every((d) => platformFile(d.getSourceFile())) && !!type.typeArguments?.every(supported)
      );
    }
    return (
      primitive.has(type.kind) ||
      type.kind === ts.SyntaxKind.VoidKeyword ||
      type.kind === ts.SyntaxKind.UndefinedKeyword ||
      (ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword)
    );
  }
  function annotation(node: ts.TypeNode | undefined, checked: ts.TypeNode | undefined) {
    if (!node || !checked || node.kind !== checked.kind || node.getText() !== checked.getText()) return false;
    let type = checked;
    if (ts.isTypeReferenceNode(checked) && !checked.typeArguments) {
      const declarations = resolveSymbol(checked.typeName, checker)?.declarations;
      const declaration = declarations?.length === 1 ? declarations[0] : undefined;
      if (
        declaration &&
        ts.isTypeAliasDeclaration(declaration) &&
        !declaration.typeParameters &&
        primitive.has(declaration.type.kind) &&
        !knownNumericType(declaration.name.text)
      )
        type = declaration.type;
    }
    if (!supported(type)) return false;
    annotations.set(node.getStart(), type);
    return true;
  }
  function parameters(node: ts.SignatureDeclaration, same: ts.SignatureDeclaration) {
    return (
      node.parameters.length === same.parameters.length &&
      node.parameters.every(
        (p, i) =>
          ts.isIdentifier(p.name) &&
          annotation(p.type, same.parameters[i]?.type) &&
          !p.questionToken &&
          !p.initializer &&
          !p.dotDotDotToken &&
          !p.modifiers,
      )
    );
  }
  function eligible(node: ts.Statement, index: number) {
    const same = program.statements[index];
    if (!same || node.kind !== same.kind) return false;
    if (ts.isTypeAliasDeclaration(node))
      return !node.typeParameters && !knownNumericType(node.name.text) && primitive.has(node.type.kind);
    if (ts.isFunctionDeclaration(node) && ts.isFunctionDeclaration(same))
      return (
        !!node.body &&
        annotation(node.type, same.type) &&
        parameters(node, same) &&
        !node.typeParameters &&
        !classCaller(node) &&
        !instanceCaller(node)
      );
    if (
      !plainClass(node) ||
      !ts.isClassDeclaration(same) ||
      node.name?.text !== same.name?.text ||
      !node.name ||
      unsupportedMember(node) ||
      node.typeParameters ||
      node.heritageClauses ||
      scalarIn(checker.getTypeAtLocation(same), checker)
    )
      return false;
    return node.members.every((member, i) => {
      const other = same.members[i];
      if (!other || member.kind !== other.kind) return false;
      if (ts.isConstructorDeclaration(member) && ts.isConstructorDeclaration(other))
        return !!member.body && parameters(member, other);
      if (
        !member.name ||
        !ts.isIdentifier(member.name) ||
        other.name?.getText() !== member.name.text ||
        (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)
      )
        return false;
      if (ts.isPropertyDeclaration(member) && ts.isPropertyDeclaration(other))
        return !!member.initializer && annotation(member.type, other.type) && !member.questionToken;
      if (ts.isSetAccessorDeclaration(member) && ts.isSetAccessorDeclaration(other))
        return !!member.body && parameters(member, other);
      return (
        (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) &&
        (ts.isMethodDeclaration(other) || ts.isGetAccessorDeclaration(other)) &&
        !!member.body &&
        !member.typeParameters &&
        annotation(member.type, other.type) &&
        parameters(member, other)
      );
    });
  }
  if (!source.statements.every(eligible)) return;
  if (!source.statements.some(contractClass)) return;
  return {
    text: source.text,
    origin: (offset: number) => offset,
    typed: annotations,
    packageTypes: new Map<string, ts.Type>(),
    fixedViews: new Map<string, string[]>(),
    emitterBases: emitterBases(program, checker),
    outputDefaults: new Set<number>(),
    problems: [],
    hasContracts: true,
  };
}

export function classesAsJavaScript(
  source: ts.SourceFile,
  // The same module as the type checker sees it.
  program: ts.SourceFile,
  checker: ts.TypeChecker,
  importClass: ImportClass,
) {
  const problems = source.statements.filter(contractClass).flatMap((cls) => unsupportedMember(cls) ?? []);
  const classes = keptClasses(source);
  const fixedViews = new Map<string, string[]>();
  const projected = new Set(
    source.statements.filter(ts.isFunctionDeclaration).flatMap((fn) => classCaller(fn)?.name ?? []),
  );
  // Sorted edits on the original text: replace [start, end) with text.
  const edits: TextEdit[] = [];
  const remove = (node: ts.Node, from = node.getStart()) => edits.push({ start: from, end: node.end, text: '' });
  // Add tags to the last JSDoc block, or create one before the declaration.
  function document(node: ts.Node, tags: string[]) {
    const doc = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).at(-1);
    const lines = tags.map((t) => ' * ' + t + '\n').join('');
    if (doc) edits.push({ start: doc.end - 2, end: doc.end - 2, text: '\n' + lines + ' ' });
    else edits.push({ start: node.getStart(), end: node.getStart(), text: '\n/**\n' + lines + ' */\n' });
  }
  const literals = (node: ts.TypeNode | undefined) => {
    if (!node) return;
    const item = checker.getTypeFromTypeNode(node);
    if (item.isUnion() && item.types.every((t) => t.isStringLiteral())) return item.types.map((t) => t.value);
  };
  const classArrays = new Set<ts.TypeAliasDeclaration>();
  // A union of numeric literals can use the number heap. A read may give any number.
  function numericArray(same: ts.TypeNode | undefined) {
    if (!same || !ts.isTypeReferenceNode(same)) return;
    const array = arrayType(same, checker);
    if (!array || array.type !== same || array.readonly || !ts.isTypeReferenceNode(array.element)) return;
    const items = checker.getTypeFromTypeNode(array.element);
    if (items.isUnion() && items.types.every((item) => item.isNumberLiteral())) return 'Array<number>';
  }
  // The names of the program have symbols. The numeric types mean the same in every file.
  function stringBound(node: ts.TypeNode, same: ts.TypeNode | undefined): string | undefined {
    if (!same) return;
    if (ts.isUnionTypeNode(node) && ts.isUnionTypeNode(same)) {
      const parts = node.types.map((part, i) => stringBound(part, same.types[i]));
      if (parts.some(Boolean)) return parts.map((part, i) => part ?? type(node.types[i]!)).join('|');
    }
    if (!ts.isTypeReferenceNode(same) || !ts.isTypeReferenceNode(node)) return;
    const parameter = checker.getSymbolAtLocation(same.typeName)?.declarations?.[0];
    if (
      parameter &&
      ts.isTypeParameterDeclaration(parameter) &&
      ts.isClassDeclaration(parameter.parent) &&
      parameter.constraint?.kind === ts.SyntaxKind.StringKeyword &&
      parameter.parent.name &&
      projected.has(parameter.parent.name.text)
    )
      return 'string';
  }
  // A namespace-qualified interface or an instantiated alias has no usable declaration
  // in the method copy. Give each resolved type its own name and keep its type for store checks.
  const packageTypes = new Map<string, ts.Type>();
  let declarations = '';
  function packageRecord(ref: ts.TypeNode | undefined) {
    if (!ref || !ts.isTypeReferenceNode(ref)) return;
    const resolved = checker.getTypeFromTypeNode(ref);
    const [decl, ...others] = resolved.symbol?.declarations ?? [];
    if (
      !decl ||
      others.length ||
      !ts.isInterfaceDeclaration(decl) ||
      decl.heritageClauses ||
      !decl.getSourceFile().isDeclarationFile ||
      platformFile(decl.getSourceFile()) ||
      (!ts.isQualifiedName(ref.typeName) && !decl.typeParameters)
    )
      return;
    for (const [name, known] of packageTypes) if (known === resolved) return name;
    let fields = '';
    for (const member of decl.members) {
      if (
        !ts.isPropertySignature(member) ||
        !ts.isIdentifier(member.name) ||
        member.questionToken ||
        member.name.text === 'constructor' ||
        !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        !/^[a-zA-Z_$][a-zA-Z_$0-9]*$/.test(member.name.text)
      )
        return;
      const property = resolved.getProperty(member.name.text);
      if (!property) return;
      const value = checker.getTypeOfSymbolAtLocation(property, ref);
      const primitive =
        value.flags & ts.TypeFlags.StringLike
          ? 'string'
          : value.flags & ts.TypeFlags.NumberLike
            ? 'number'
            : value.flags & ts.TypeFlags.BooleanLike
              ? 'boolean'
              : value.flags & ts.TypeFlags.BigIntLike
                ? 'bigint'
                : undefined;
      if (!primitive) return;
      fields += '/** @type {' + primitive + '} */ ' + member.name.text + ';\n';
    }
    if (!fields || scalarIn(resolved, checker)) return;
    let name = '__packageRecord' + packageTypes.size;
    while (source.text.includes(name)) name += '_';
    packageTypes.set(name, resolved);
    declarations += '/** @structural */\nclass ' + name + ' {\n' + fields + '}\n';
    return name;
  }
  function aliasBody(ref: ts.TypeNode | undefined) {
    if (!ref || !ts.isTypeReferenceNode(ref) || ref.typeArguments) return;
    const declarations = resolveSymbol(ref.typeName, checker)?.declarations;
    const declaration = declarations?.length === 1 ? declarations[0] : undefined;
    if (declaration && ts.isTypeAliasDeclaration(declaration) && !declaration.typeParameters) return declaration.type;
  }
  function annotation(node: ts.TypeNode, same: ts.TypeNode | undefined) {
    const record = packageRecord(same);
    if (record) return record;
    const body = aliasBody(same);
    if (
      body &&
      !numericAnnotationName(same, checker) &&
      (body.kind === ts.SyntaxKind.NumberKeyword || body.kind === ts.SyntaxKind.StringKeyword)
    )
      return type(body);
    if (same && ts.isTypeReferenceNode(same)) {
      const parameter = checker.getSymbolAtLocation(same.typeName)?.declarations?.[0];
      if (
        parameter &&
        ts.isTypeParameterDeclaration(parameter) &&
        ts.isMethodDeclaration(parameter.parent) &&
        parameter.constraint?.kind === ts.SyntaxKind.ObjectKeyword
      )
        return 'object';
    }
    const bound = stringBound(node, same);
    if (bound) return bound;
    const array = arrayType(same, checker);
    if (!array || array.type === same) return type(node);
    const { element, readonly } = array;
    // A class in another file or in a namespace can share the name of one here.
    const alias = ts.findAncestor(element, ts.isTypeAliasDeclaration);
    const here = alias ? alias.parent === program : element.getSourceFile() === program;
    const known = universal(element) || (ts.isTypeReferenceNode(element) && here);
    // Expanding a module alias inside a generic method can capture its element name.
    if (
      alias?.parent === program &&
      array.type === alias.type &&
      ts.isTypeReferenceNode(array.type) &&
      ts.isTypeReferenceNode(element) &&
      ts.isIdentifier(element.typeName) &&
      resolveSymbol(element.typeName, checker)?.declarations?.some(ts.isClassDeclaration) &&
      same &&
      ts.isTypeReferenceNode(same) &&
      resolveSymbol(same.typeName, checker)?.declarations?.includes(alias) &&
      checker.resolveName(element.typeName.text, same, ts.SymbolFlags.Type, false)?.flags ===
        ts.SymbolFlags.TypeParameter
    ) {
      classArrays.add(alias);
      return type(node);
    }
    // Keep an imported alias's numeric element independent of any local type of the same name.
    const numeric = numericAnnotationName(element, checker);
    const name =
      numeric && !here ? `import('@verifyscript/core').${numeric}` : (numeric ?? (known ? type(element) : undefined));
    if (!name) return type(node);
    if (ts.isUnionTypeNode(element)) return `${readonly ? 'Readonly' : ''}Array<${name}>`;
    return readonly ? `readonly ${name}[]` : ts.isArrayTypeNode(array.type) ? `${name}[]` : `Array<${name}>`;
  }
  const outputDefaults = new Set<number>();
  // An optional output argument of type P is replaced with a fresh literal before use.
  // Only the fields of its upper bound can be observed. Never assume that the cast
  // established any extra properties of a particular instantiation of P.
  function outputDefault(method: ts.MethodDeclaration) {
    if (method.typeParameters?.length !== 1 || !method.body || !method.type) return;
    const parameter = method.typeParameters[0]!;
    const bound = parameter.constraint;
    if (
      !bound ||
      !ts.isTypeReferenceNode(bound) ||
      !ts.isIdentifier(bound.typeName) ||
      bound.typeArguments ||
      parameter.default?.getText() !== bound.getText() ||
      method.type.getText() !== parameter.name.text
    )
      return;
    const types = resolveSymbol(bound.typeName, checker)?.declarations;
    const shape = types?.length === 1 && types[0]!;
    if (
      !shape ||
      !ts.isInterfaceDeclaration(shape) ||
      shape.getSourceFile() !== program ||
      shape.heritageClauses ||
      shape.typeParameters ||
      !shape.members.length
    )
      return;
    const first = method.body.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isBinaryExpression(first.expression)) return;
    const { left, operatorToken, right } = first.expression;
    if (
      !ts.isIdentifier(left) ||
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isAsExpression(right) ||
      right.type.getText() !== parameter.name.text ||
      !ts.isParenthesizedExpression(right.expression)
    )
      return;
    const choice = right.expression.expression;
    if (
      !ts.isBinaryExpression(choice) ||
      choice.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
      !ts.isIdentifier(choice.left) ||
      choice.left.text !== left.text ||
      !ts.isObjectLiteralExpression(choice.right)
    )
      return;
    const given = checker.getSymbolAtLocation(left)?.valueDeclaration;
    if (
      !given ||
      !ts.isParameter(given) ||
      given.parent !== method ||
      !given.questionToken ||
      given.type?.getText() !== parameter.name.text
    )
      return;
    const names = new Set<string>();
    for (const prop of choice.right.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        !ts.isIdentifier(prop.name) ||
        !ts.isNumericLiteral(prop.initializer) ||
        Number(prop.initializer.text) !== 0
      )
        return;
      names.add(prop.name.text);
    }
    if (
      names.size !== choice.right.properties.length ||
      names.size !== shape.members.length ||
      !shape.members.every(
        (m) =>
          ts.isPropertySignature(m) &&
          ts.isIdentifier(m.name) &&
          names.has(m.name.text) &&
          m.name.text !== '__proto__' &&
          !m.questionToken &&
          m.type?.kind === ts.SyntaxKind.NumberKeyword,
      )
    )
      return;
    return {
      given,
      bound: bound.typeName.text,
      expression: first.expression,
      replacement: left.text + ' ||= ' + choice.right.getText(),
    };
  }
  const typeOnly = new Set([
    ts.SyntaxKind.PublicKeyword,
    ts.SyntaxKind.PrivateKeyword,
    ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.ReadonlyKeyword,
    ts.SyntaxKind.OverrideKeyword,
    ts.SyntaxKind.AbstractKeyword,
  ]);
  function modifiers(node: ts.Node) {
    for (const m of ts.getModifiers(node as ts.HasModifiers) ?? [])
      if (typeOnly.has(m.kind)) edits.push({ start: m.getStart(), end: m.end, text: '' });
  }
  // JavaScript cannot parse type arguments in an expression, as in new Map<string, number>().
  // `same` is the node in the program, because only that one has types. The source can be another parse of the text.
  function typeSyntax(node: ts.Node, same: ts.Node) {
    if (
      ts.isAsExpression(node) &&
      ts.isAsExpression(same) &&
      ts.isIdentifier(same.expression) &&
      ts.isCallExpression(same.parent) &&
      ts.isPropertyAccessExpression(same.parent.expression) &&
      same.parent.expression.name.text === 'includes' &&
      ts.isReturnStatement(same.parent.parent) &&
      ts.isPropertyAccessExpression(same.parent.expression.expression) &&
      same.parent.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      literals(same.type) &&
      checker.getTypeAtLocation(same.expression).flags === ts.TypeFlags.String
    )
      remove(node, node.expression.end);
    if (ts.isNonNullExpression(node) && idle(same as ts.NonNullExpression, checker)) remove(node, node.expression.end);
    if (
      (ts.isCallOrNewExpression(node) ||
        ts.isTaggedTemplateExpression(node) ||
        ts.isExpressionWithTypeArguments(node)) &&
      node.typeArguments
    ) {
      const tokens = node.getChildren();
      const open = tokens.find((t) => t.kind === ts.SyntaxKind.LessThanToken)!;
      remove(
        tokens.find((t) => t.kind === ts.SyntaxKind.GreaterThanToken)!,
        open.getStart(),
      );
    }
    const parts: ts.Node[] = [];
    ts.forEachChild(same, (part) => void parts.push(part));
    let i = 0;
    ts.forEachChild(node, (part) => typeSyntax(part, parts[i++]!));
  }
  // TypeScript ignores a type in a comment, but in JavaScript it would count, also before the generated tag.
  // Keep the description separate from any preceding contract clause.
  function ignoreTypes(node: ts.Node) {
    // One on an assignment stays, because it is only compared with the declared type, and a conflict is an error. At the
    // top level of a constructor it would declare the field.
    const compared = (at: ts.Node) =>
      ts.isExpressionStatement(at) && !(ts.isBlock(at.parent) && ts.isConstructorDeclaration(at.parent.parent));
    for (const tag of ts.getJSDocTags(node))
      if (typeTags.has(tag.kind) && !compared(tag.parent.parent))
        edits.push({ start: tag.tagName.getStart(), end: tag.tagName.end, text: 'remarks' });
    ts.forEachChild(node, ignoreTypes);
  }
  for (const cls of classes) {
    ignoreTypes(cls);
    modifiers(cls);
    // `implements` has no effect at run time. The base class keeps its name, without type arguments.
    const twin = program.statements[source.statements.indexOf(cls)] as ts.ClassDeclaration;
    // An explicit empty body lets the ordinary constructor lowering run the instance initializers.
    const createsSelf = (node: ts.Node): boolean =>
      (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === cls.name?.text) ||
      !!ts.forEachChild(node, createsSelf);
    if (
      !cls.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword) &&
      !cls.members.some(ts.isConstructorDeclaration) &&
      cls.members.some((m) => ts.isMethodDeclaration(m) && isStaticMember(m) && createsSelf(m))
    ) {
      const start = cls.members.pos;
      edits.push({ start, end: start, text: 'constructor() {}\n' });
    }
    const scalar = scalarIn(checker.getTypeAtLocation(twin), checker);
    const lengths = viewInvariants(twin, checker);
    if (lengths.length && cls.name) {
      fixedViews.set(
        cls.name.text,
        lengths.map(({ name }) => name),
      );
      document(
        cls,
        lengths.map(({ name, length }) => '@invariant this.' + name + '.length === ' + length),
      );
      // Lower the implicit constructor through the heap so it proves the lengths.
      const start = cls.members.pos;
      edits.push({ start, end: start, text: '\nconstructor() {}\n' });
    }
    if (scalar) document(cls, ['@scalar ' + scalar]);
    for (const [i, clause] of (cls.heritageClauses ?? []).entries())
      if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
        const base = clause.types[0]!.expression;
        const mixin = fieldMixin(base, cls);
        if (!mixin) typeSyntax(clause, twin.heritageClauses![i]!);
        else {
          edits.push({ start: base.getStart(), end: base.end, text: mixin.name });
          edits.push({ start: cls.members.pos, end: cls.members.pos, text: mixin.fields });
        }
      } else remove(clause);
    for (const member of cls.members) {
      if (
        ts.isMethodDeclaration(member) &&
        !member.body &&
        (numericGetters(cls) ||
          optionalOverload(twin.members[cls.members.indexOf(member)] as ts.MethodDeclaration, checker))
      ) {
        remove(member, member.getFullStart());
        continue;
      }
      if (ts.isIndexSignatureDeclaration(member)) {
        remove(member);
        continue;
      }
      modifiers(member);
      // The value of a static field is code of the module, which `context` restates.
      const dropped = ts.isPropertyDeclaration(member) && isStaticMember(member) && member.initializer;
      if (!dropped) typeSyntax(member, twin.members[cls.members.indexOf(member)]!);
      // Contracted arrow fields keep their own initializer. Document their signatures
      // just like methods so the JavaScript projection can check their bodies.
      const arrow =
        ts.isPropertyDeclaration(member) &&
        !dropped &&
        member.initializer &&
        ts.isArrowFunction(member.initializer) &&
        hasContractTag(member)
          ? member.initializer
          : undefined;
      if (ts.isPropertyDeclaration(member) && !arrow) {
        const key = constantFieldName(member);
        if (key) edits.push({ start: member.name.getStart(), end: member.name.end, text: key });
        const last = source.text[member.end - 1] === ';' ? member.end - 1 : member.end;
        const start = dropped ? (member.type ?? member.exclamationToken ?? member.name).end : last;
        // Without it, a field named `get` or `set` would join the next member.
        edits.push({ start, end: member.end, text: ';' });
        if (member.exclamationToken) remove(member.exclamationToken);
        if (member.questionToken) remove(member.questionToken);
        if (member.type) {
          const same = twin.members[cls.members.indexOf(member)] as ts.PropertyDeclaration;
          const ref = same.type;
          const body = aliasBody(ref);
          const code =
            packageRecord(ref) ??
            stringBound(member.type, ref) ??
            numericArray(ref) ??
            (body &&
            ts.isUnionTypeNode(body) &&
            body.types.every((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))
              ? type(body)
              : type(member.type));
          const whole = ts.isFunctionOrConstructorTypeNode(member.type) || ts.isConditionalTypeNode(member.type);
          const declared = member.questionToken ? `${whole ? `(${code})` : code}|undefined` : code;
          document(member, [`@type {${declared}}`]);
          remove(member.type, member.type.getFullStart() - 1);
        } else if (!dropped && member.initializer) {
          // TypeScript gives such a field this type and checks every store.
          const { kind } = member.initializer;
          if (kind === ts.SyntaxKind.TrueKeyword || kind === ts.SyntaxKind.FalseKeyword)
            document(member, ['@type {boolean}']);
          else if (ts.isStringLiteral(member.initializer)) document(member, ['@type {string}']);
          else {
            const same = twin.members[cls.members.indexOf(member)]!;
            const init = member.initializer;
            if (
              ts.isNewExpression(init) &&
              ts.isIdentifier(init.expression) &&
              init.expression.text === 'Map' &&
              init.typeArguments?.length === 2 &&
              checker.getTypeAtLocation(same).getSymbol() ===
                checker.resolveName('Map', undefined, ts.SymbolFlags.Type, false)
            )
              document(member, [`@type {Map<${init.typeArguments.map((arg) => type(arg)).join(', ')}>}`]);
            const symbol = checker.getTypeAtLocation(same).getSymbol();
            const view = viewNamed(symbol?.name);
            if (view && checker.resolveName(view, undefined, ts.SymbolFlags.Type, false) === symbol)
              document(member, ['@type {' + view + '}']);
          }
        }
        continue;
      }
      // A plain class has only fields, methods, constructors and accessors.
      const method = arrow ?? (member as ts.MethodDeclaration | ts.ConstructorDeclaration | ts.AccessorDeclaration);
      const tags: string[] = [];
      const original = twin.members[cls.members.indexOf(member)]!;
      const same = (ts.isPropertyDeclaration(original) ? original.initializer : original) as typeof method;
      const output = ts.isMethodDeclaration(same) && outputDefault(same);
      if (output) outputDefaults.add(output.given.name.getStart());
      if (output)
        edits.push({ start: output.expression.getStart(), end: output.expression.end, text: output.replacement });
      for (const [i, param] of method.parameters.entries()) {
        if (ts.isConstructorDeclaration(method) && ts.isParameterPropertyDeclaration(param, method)) {
          // Instance field initializers run before the constructor assigns these
          // properties. The default belongs to the parameter, not the field.
          modifiers(param);
          const start = method.body!.getStart() + 1;
          const name = param.name.getText();
          edits.push({ start, end: start, text: '\n/** @type {number} */ this.' + name + ' = ' + name + ';' });
        }
        const helper = helperDefault(same.parameters[i]!, checker);
        if (helper && param.initializer && ts.isCallExpression(param.initializer) && !param.initializer.typeArguments)
          edits.push({ start: param.initializer.getStart(), end: param.initializer.end, text: helper.getText() });
        const optional = param.questionToken;
        if (optional) remove(optional);
        if (!param.type) {
          if (param.initializer && ts.isIdentifier(param.name)) {
            const inferred = checker.getTypeAtLocation(same.parameters[i]!);
            if (inferred.flags & ts.TypeFlags.Number) tags.push('@param {number} ' + param.name.text);
            else if (inferred.flags & ts.TypeFlags.String) tags.push('@param {string} ' + param.name.text);
            else if (inferred.flags & ts.TypeFlags.Boolean) tags.push('@param {boolean} ' + param.name.text);
          }
          continue;
        }
        const given =
          output && output.given === same.parameters[i]
            ? output.bound
            : annotation(param.type, same.parameters[i]!.type);
        tags.push('@param {' + (optional ? `(${given})|undefined` : given) + '} ' + param.name.getText());
        remove(param.type, param.type.getFullStart() - 1);
      }
      if (method.type) {
        const record = output ? output.bound : ts.isMethodDeclaration(same) ? freshResult(same, checker) : undefined;
        const array = arrayType(same.type, checker);
        const strings =
          ts.isMethodDeclaration(same) && isStaticMember(same) && array?.readonly && literals(array.element);
        const predicate =
          ts.isMethodDeclaration(same) &&
          isStaticMember(same) &&
          same.body?.statements.length === 1 &&
          ts.isReturnStatement(same.body.statements[0]!) &&
          same.type &&
          ts.isTypePredicateNode(same.type) &&
          !same.type.assertsModifier &&
          ts.isIdentifier(same.type.parameterName)
            ? same.type
            : undefined;
        const types = predicate && literals(predicate.type);
        if (
          types &&
          predicate &&
          types.every((s) => /^[a-zA-Z0-9_-]+$/.test(s)) &&
          same.parameters.some(
            (p) =>
              !p.initializer &&
              !p.questionToken &&
              p.name.getText() === predicate.parameterName.getText() &&
              p.type?.kind === ts.SyntaxKind.StringKeyword,
          )
        ) {
          tags.push(
            '@returns {boolean}',
            '@ensures result === (' +
              types
                .map((value) => 'old(' + predicate.parameterName.getText() + ') === ' + JSON.stringify(value))
                .join(' || ') +
              ')',
          );
        } else
          tags.push(
            '@returns {' +
              (strings
                ? 'readonly string[]'
                : (record ?? numericArray(same.type) ?? annotation(method.type, same.type))) +
              '}',
          );
        remove(method.type, method.type.getFullStart() - 1);
      }
      document(member, tags);
    }
  }
  const callers = new Set<ts.FunctionDeclaration | ts.VariableStatement>();
  for (const [i, fn] of source.statements.entries()) {
    if (ts.isVariableStatement(fn)) {
      const getter = getterCaller(fn);
      if (!getter) continue;
      callers.add(fn);
      ignoreTypes(fn);
      document(fn, ['@param {' + getter.type + '} ' + getter.param, '@returns {' + getter.result + '}']);
      edits.push({
        start: fn.getStart(),
        end: getter.body.getStart(),
        text: 'function ' + getter.name + '(' + getter.param + ') ' + (ts.isBlock(getter.body) ? '' : '{ return '),
      });
      if (!ts.isBlock(getter.body)) edits.push({ start: getter.body.end, end: fn.end, text: '; }' });
      continue;
    }
    if (!ts.isFunctionDeclaration(fn)) continue;
    const instance = instanceCaller(fn);
    if (instance) {
      callers.add(fn);
      ignoreTypes(fn);
      const start = instance.cls.members.pos;
      edits.push({ start, end: start, text: ' constructor() {} ' });
      const tags = fn.parameters.map((p) => {
        remove(p.type!, p.type!.getFullStart() - 1);
        return '@param {' + p.type!.getText() + '} ' + p.name.getText();
      });
      document(fn, [...tags, '@returns {' + fn.type!.getText() + '}']);
      remove(fn.type!, fn.type!.getFullStart() - 1);
      edits.push({
        start: instance.receiver.getStart(),
        end: instance.receiver.end,
        text: 'new ' + instance.ctor.getText() + '()',
      });
      continue;
    }
    const caller = classCaller(fn);
    if (!caller) {
      const typed = program.statements[i]!;
      if (ts.isFunctionDeclaration(typed) && scalarClassCaller(typed, checker)) {
        callers.add(fn);
        ignoreTypes(fn);
        document(fn, ['@returns {' + fn.type!.getText() + '}']);
        remove(fn.type!, fn.type!.getFullStart() - 1);
      }
      continue;
    }
    callers.add(fn);
    ignoreTypes(fn);
    document(fn, [
      '@param {' + caller.name + '} ' + caller.param.name.getText(),
      '@returns {' + caller.result.getText() + '}',
    ]);
    remove(caller.type, caller.type.getFullStart() - 1);
    remove(caller.result, caller.result.getFullStart() - 1);
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  // Copied text maps offset by offset; inserted text maps to where it was inserted.
  const output = new TextBuilder();
  const kept = new Set<string>();
  for (const cls of [...classes, ...callers]) {
    let cursor = cls.getFullStart();
    for (const edit of edits) {
      if (edit.start < cursor || edit.end > cls.end) continue;
      output.copy(source.text.slice(cursor, edit.start), cursor);
      output.append(edit.text, edit.start);
      cursor = edit.end;
    }
    output.copy(source.text.slice(cursor, cls.end) + '\n', cursor);
    if (ts.isClassDeclaration(cls) && cls.name) kept.add(cls.name.text);
  }
  let text = '';
  // Another file imports each class by its own name. Re-exporting a named export
  // gives its symbol a second declaration, so classProblem cannot identify its fields.
  const missing = new Set(kept);
  for (const cls of classes) {
    const flags = ts.getCombinedModifierFlags(cls);
    if (cls.name && flags & ts.ModifierFlags.Export && !(flags & ts.ModifierFlags.Default))
      missing.delete(cls.name.text);
  }
  if (missing.size) text += `export { ${[...missing].join(', ')} };\n`;
  text += context(source, program, checker, kept, importClass, classArrays, callers);
  output.append(text + declarations, source.getStart());
  return {
    ...output.finish(),
    packageTypes,
    fixedViews,
    emitterBases: emitterBases(program, checker),
    outputDefaults,
    problems,
    hasContracts: classes.some(contractClass) || callers.size > 0,
  };
}
