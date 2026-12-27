interface NodeOS {
  readonly EOL: string;
  readonly devNull: string;
  /** @ensures result > 0 */
  availableParallelism(): NonNegativeInteger;

  // Bytes. The two calls sample at different times, so neither bounds the other.
  totalmem(): NonNegativeInteger;
  freemem(): NonNegativeInteger;
  /** @requires true */
  arch(): string;
  /** @requires true */
  hostname(): string;
  /** @requires true */
  machine(): string;
  /** @requires true */
  release(): string;
  /** @requires true */
  type(): string;
  /** @requires true */
  version(): string;
  /** @ensures result.length > 0 */
  tmpdir(): string;
}

// os.constants.signals. Only signals with the same number on every platform:
// POSIX fixes these in the kill utility, and libuv and the C runtime match on Windows.
interface SignalConstants {
  /** @range 1 1 */
  readonly SIGHUP: uint32;
  /** @range 2 2 */
  readonly SIGINT: uint32;
  /** @range 9 9 */
  readonly SIGKILL: uint32;
  /** @range 15 15 */
  readonly SIGTERM: uint32;
}
