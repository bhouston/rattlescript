interface DataView {
  readonly buffer: ArrayBuffer;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;

  /**
   * @range Int8.MIN_VALUE Int8.MAX_VALUE
   * @reads 1
   * @encoding view
   */
  getInt8(byteOffset: NonNegativeInteger): int;

  /**
   * @reads 1
   * @encoding view
   */
  getUint8(byteOffset: NonNegativeInteger): uint8;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getInt16(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getUint16(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding view
   */
  getInt32(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @reads 4
   * @encoding view
   */
  getUint32(byteOffset: NonNegativeInteger, littleEndian?: boolean): uint32;

  /** @requires byteOffset <= this.byteLength - 4 */
  getFloat32(byteOffset: NonNegativeInteger, littleEndian: boolean): float32;

  /** @requires byteOffset <= this.byteLength - 8 */
  getFloat64(byteOffset: NonNegativeInteger, littleEndian: boolean): float64;

  /**
   * @requires byteOffset <= this.byteLength - 8
   * @ensures Int64.MIN_VALUE <= result && result <= Int64.MAX_VALUE
   */
  getBigInt64(byteOffset: NonNegativeInteger, littleEndian: boolean): bigint;

  /**
   * @requires byteOffset <= this.byteLength - 8
   * @ensures Uint64.MIN_VALUE <= result && result <= Uint64.MAX_VALUE
   */
  getBigUint64(byteOffset: NonNegativeInteger, littleEndian: boolean): bigint;
}
