import ts from 'typescript';
import { memberKey } from './module-writes.js';
import { bindingsOf } from './scopes.js';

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

  private lookup(id: ts.Identifier) {
    const program = this.program?.();
    const file = id.getSourceFile();
    if (!program) return;
    let source = this.matching.get(file);
    // withNumericTypes may append declarations. A rewrite of the body can
    // move a name to the position of another declaration.
    if (source === undefined) {
      const found = program.getSourceFile(file.fileName);
      source = found?.text.startsWith(file.text) ? found : null;
      this.matching.set(file, source);
    }
    if (!source) return;
    const name = this.at(id, source);
    if (!name) return;
    const checker = program.getTypeChecker();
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
      // A static assignment C.x = value adds a declaration of C in JavaScript, but does not bind C.
      if (ts.isIdentifier(declaration)) return bindingsOf(id);
      const name = ts.getNameOfDeclaration(declaration);
      if (!name || !ts.isIdentifier(name) || name.getSourceFile() !== known.source) return bindingsOf(id);
      const original = this.at(name, id.getSourceFile());
      if (!original || original.text !== id.text) return bindingsOf(id);
      values.push(original);
    }
    return values;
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
        const original = own.map((m) => cls.members[owner.members.indexOf(m)]);
        if (original.every((m): m is ts.ClassElement => !!m && matches(m))) return original;
      }
    }
    return cls.members.filter(matches);
  }
}
