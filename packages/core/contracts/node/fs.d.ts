// The functions of node:fs that checked code can import. Any other name of the module gives an error at its call.
declare module 'verifyscript:fs' {
  // https://nodejs.org/api/fs.html#fsexistssyncpath
  // Either result is possible for every path. Another process can create or remove the file at any time, so two calls
  // are unrelated, and a call of statSync after it can still throw.
  /** @ensures true */
  export function existsSync(path: string): boolean;
}

interface Stats {
  // 64-bit identifiers, rounded to the nearest number.
  readonly dev: FiniteNumber;
  readonly ino: FiniteNumber;
  readonly mode: uint32;
  readonly nlink: NonNegativeInteger;
  readonly uid: NonNegativeInteger;
  readonly gid: NonNegativeInteger;
  readonly size: NonNegativeInteger;
  readonly blksize: NonNegativeInteger;
  readonly blocks: NonNegativeInteger;
  // Fractional milliseconds. Negative before 1970.
  readonly atimeMs: FiniteNumber;
  readonly mtimeMs: FiniteNumber;
  readonly ctimeMs: FiniteNumber;
  readonly birthtimeMs: FiniteNumber;

  // Every call is allowed. The results are unrelated to each other and to mode.
  /** @requires true */
  isFile(): boolean;
  /** @requires true */
  isDirectory(): boolean;
  /** @requires true */
  isSymbolicLink(): boolean;
}

interface ReadStream {
  readonly bytesRead: NonNegativeInteger;
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly readable: boolean;
  readonly readableAborted: boolean;
  readonly readableDidRead: boolean;
  readonly readableEnded: boolean;
  readonly readableObjectMode: boolean;
  readonly destroyed: boolean;
  readonly closed: boolean;
  readonly pending: boolean;
  readonly readableEncoding: string | null;
  readonly readableFlowing: boolean | null;
}
