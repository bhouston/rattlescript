// The node:path namespace, node:path/posix or node:path/win32. The methods never read the file system.
interface NodePath {
  readonly delimiter: string;
  readonly sep: string;
  readonly posix: NodePath;
  readonly win32: NodePath;

  /** @ensures result.length <= path.length */
  basename(path: string, suffix?: string): string;

  // An empty path has the directory '.'.
  /** @ensures 0 < result.length && (result.length <= path.length || result === '.') */
  dirname(path: string): string;

  /** @ensures result.length < path.length || result === '' */
  extname(path: string): string;

  /** @ensures path !== '' || !result */
  isAbsolute(path: string): boolean;

  /** @ensures result.length > 0 */
  normalize(path: string): string;

  /** @ensures result.length > 0 */
  join(first: string, second: string): string;
}
