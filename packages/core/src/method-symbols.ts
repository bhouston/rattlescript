import ts from 'typescript';
import { commentReturnType, commentType } from './syntax.js';
import { boundNames, lostSignature } from './jsdoc-numeric.js';
import { memberKey } from './module-writes.js';
import { bindingsOf } from './scopes.js';

// Whether a statement at the top level of a module declares a name.
export const declares = (s: ts.Statement, name: string) =>
  ts.isVariableStatement(s)
    ? s.declarationList.declarations.some((d) => boundNames(d.name).some(({ text }) => text === name))
    : (s as ts.DeclarationStatement).name?.text === name;

/** Only an explicit annotation can expose a result type. Inferred types lose
 * the numeric names, and errors can be hidden in an unchecked method. */
export function resultAnnotation(fn: ts.SignatureDeclaration) {
  // The result is a promise or a generator.
  if (
    ts.getCombinedModifierFlags(fn as ts.Declaration) & ts.ModifierFlags.Async ||
    (fn as ts.MethodDeclaration).asteriskToken
  )
    return;
  const type = commentReturnType(fn) ?? commentType(fn) ?? fn.type;
  const lost = type ? undefined : lostSignature(fn);
  if (lost) throw new Error(lost);
  return type;
}

/** A declaration in the source program and the same declaration in the syntax
 * tree used to lower a method have different identities. Keep the latter, so
 * the tests for a write or a replacement still compare the original nodes. */
function names(file: ts.SourceFile) {
  const index = new Map<number, ts.Identifier>();
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) index.set(node.getStart(), node);
    else ts.forEachChild(node, visit);
  }
  visit(file);
  return index;
}

/** Resolve declarations, never infer a value from assignability. The source
 * program has imports and the numeric declarations, but can still have errors.
 * An isolated JSDoc name can lead to a sibling outside that program. */
export class MethodSymbols {
  private readonly matching = new WeakMap<ts.SourceFile, ts.SourceFile | null>();
  private readonly indexes = new WeakMap<ts.SourceFile, ReturnType<typeof names>>();
  constructor(private program?: () => ts.Program) {}

  private at(id: ts.Identifier, file: ts.SourceFile) {
    if (file === id.getSourceFile()) return id;
    let index = this.indexes.get(file);
    if (!index) this.indexes.set(file, (index = names(file)));
    const name = index.get(id.getStart());
    if (name?.end === id.end && name.text === id.text && name.parent.kind === id.parent.kind) return name;
  }

  private source(file: ts.SourceFile) {
    const program = this.program?.();
    if (!program) return;
    let source = this.matching.get(file);
    // withNumericTypes may append declarations. A rewrite of the body can
    // move a name to the position of another declaration.
    if (source === undefined) {
      const found = program.getSourceFile(file.fileName);
      source = found?.text.startsWith(file.text) ? found : null;
      this.matching.set(file, source);
    }
    if (source) return { checker: program.getTypeChecker(), source };
  }

  /** A binding declared in this file. The runtime import path must still be
   * checked, even if TypeScript can follow the alias to another module. */
  local<T extends ts.ClassDeclaration | ts.FunctionDeclaration | ts.VariableStatement>(
    file: ts.SourceFile,
    key: string,
    match: (s: ts.Statement) => s is T,
  ): T | undefined {
    const known = this.source(file);
    if (known) {
      const { source, checker } = known;
      const symbol = checker.resolveName(key, source, ts.SymbolFlags.Value, false);
      const d = symbol?.valueDeclaration;
      if (d && symbol.declarations?.length === 1 && d.getSourceFile() === source) {
        const node = ts.isVariableDeclaration(d) ? d.parent.parent : d;
        if (ts.isStatement(node) && node.parent === source) {
          const original = file.statements.at(source.statements.indexOf(node));
          if (original && match(original) && declares(original, key)) return original;
        }
      }
    }
    const local = file.statements.filter(match).filter((s) => declares(s, key));
    if (local.length === 1) return local[0];
  }

  private lookup(id: ts.Identifier) {
    const known = this.source(id.getSourceFile());
    if (!known) return;
    const { source, checker } = known;
    const name = this.at(id, source);
    if (!name) return;
    // A shorthand has two symbols. The property receives the value of the local binding.
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    if (symbol) return { checker, symbol, source, name };
  }

  bindings(id: ts.Identifier): ts.Identifier[] {
    const known = this.lookup(id);
    if (!known?.symbol.declarations?.length) return bindingsOf(id);
    const values: ts.Identifier[] = [];
    for (const declaration of known.symbol.declarations) {
      // A named export shares the symbol of its local class. It creates no
      // second binding, including in the JavaScript projection of a TS class.
      if (ts.isExportSpecifier(declaration)) continue;
      // A static assignment C.x = value adds a declaration of C in JavaScript, but does not bind C.
      if (ts.isIdentifier(declaration)) return bindingsOf(id);
      const name = ts.getNameOfDeclaration(declaration);
      if (!name || !ts.isIdentifier(name) || name.getSourceFile() !== known.source) return bindingsOf(id);
      const original = this.at(name, id.getSourceFile());
      if (!original || original.text !== id.text) return bindingsOf(id);
      values.push(original);
    }
    return values.length ? values : bindingsOf(id);
  }

  binding(id: ts.Identifier) {
    const values = this.bindings(id);
    if (values.length === 1) return values[0];
  }

  /** All declarations on this class, excluding inherited and synthetic ones.
   * The caller walks the actual bases and checks writes to the prototype. */
  members(cls: ts.ClassLikeDeclaration, key: string, statics = false): ts.ClassElement[] {
    const matches = (m: ts.ClassElement) =>
      !!m.name && memberKey(m.name) === key && !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) === statics;
    const known = cls.name && this.lookup(cls.name);
    if (known && ts.isClassLike(known.name.parent) && known.symbol.valueDeclaration === known.name.parent) {
      const { symbol, checker, name } = known;
      const owner = known.name.parent;
      const type = statics ? checker.getTypeOfSymbolAtLocation(symbol, name) : checker.getDeclaredTypeOfSymbol(symbol);
      const property = checker.getPropertyOfType(type, key);
      const own = property?.declarations?.filter(
        (m): m is ts.ClassElement => ts.isClassElement(m) && m.parent === owner,
      );
      if (own?.length) {
        const original = own.map((m) => cls.members.at(owner.members.indexOf(m)));
        if (original.every((m): m is ts.ClassElement => !!m && matches(m))) return original;
      }
    }
    return cls.members.filter(matches);
  }

  /** Undefined for an inherited member, [] for a non-callable member and
   * [undefined] when overloads disagree about the result. */
  signatures(cls: ts.ClassLikeDeclaration, key: string) {
    const named = this.members(cls, key);
    if (!named.length) return;
    const found = named.filter((m) => ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m));
    // A call can take any overload. No single inferred signature selects its result.
    const overloads = found.length > 1 ? found.filter((m) => !m.body) : found;
    return new Set(overloads.map((m) => (commentReturnType(m) ?? m.type)?.getText())).size > 1
      ? [undefined]
      : overloads.slice(0, 1);
  }
}
