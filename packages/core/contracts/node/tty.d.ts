// tty.WriteStream, not fs.WriteStream. For example, process.stdout when isTTY is true.
interface WriteStream {
  readonly columns: NonNegativeInteger;
  readonly rows: NonNegativeInteger;
  readonly isTTY: boolean;

  // Bits per color. The environment can change between calls.
  /** @ensures result === 1 || result === 4 || result === 8 || result === 24 */
  getColorDepth(): uint32;

  /**
   * @requires count === undefined || count >= 2
   * @ensures count === undefined || count > 2 || result
   * @ensures count === undefined || count <= 16777216 || !result
   */
  hasColors(count?: NonNegativeInteger): boolean;
}
