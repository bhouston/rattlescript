/** Data properties an isolated method assumes on one object. */
export interface FieldAccess {
  /** Object path relative to the receiver or a parameter. */
  root: string;
  /** Fields that must be readable own data properties. */
  read: string[];
  /** Fields that must be writable own data properties. */
  write: string[];
}

/** Effect permissions declared for an isolated method. */
export interface Permissions {
  /** Field paths the method may read. */
  reads?: string[];
  /** Numeric slots protected against writes through any alias. */
  preserves?: string[];
  /** Field paths the method may write. */
  writes?: string[];
  /** Authorized notification callback. */
  notification?: string;
  /** Original layout requirements and range guarantees for a strided store. */
  ranges?: string[];
}
export type MethodFields = Map<string, FieldAccess[]> & {
  permissions?: Map<string, Permissions>;
  dependencies?: Map<string, string[]>;
};

/** The fields that a method body accesses, by the path of the object. */
export class FieldUsage {
  private paths = new Map<string, { read: Set<string>; write: Set<string> }>();
  private supported = true;

  get complete() {
    return this.supported;
  }

  unsupported() {
    this.supported = false;
  }

  add(root: string, field: string, kind: 'read' | 'write') {
    const path = root.replaceAll('$', '.');
    const fields = this.paths.get(path) ?? { read: new Set<string>(), write: new Set<string>() };
    fields[kind].add(field);
    this.paths.set(path, fields);
  }

  save(methods: MethodFields, name: string) {
    if (!this.supported) return;
    methods.set(
      name,
      [...this.paths].map(([root, { read, write }]) => ({
        root,
        read: [...read].toSorted(),
        write: [...write].toSorted(),
      })),
    );
  }
}
