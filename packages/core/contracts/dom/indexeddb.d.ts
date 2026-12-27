interface IDBDatabase {
  readonly version: NonNegativeInteger;
  readonly name: string;
  readonly objectStoreNames: DOMStringList;
  /** @requires true */
  close(): void;
}

interface IDBVersionChangeEvent {
  readonly oldVersion: NonNegativeInteger;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly newVersion: NonNegativeInteger | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}
