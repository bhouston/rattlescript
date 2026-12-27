// 16-bit wire fields: RFC 1035 section 3.3.9 and RFC 2782.
interface MxRecord {
  /** @range 0 Uint16.MAX_VALUE */
  readonly priority: uint32;
  readonly exchange: string;
}

interface SrvRecord {
  /** @range 0 Uint16.MAX_VALUE */
  readonly priority: uint32;
  /** @range 0 Uint16.MAX_VALUE */
  readonly weight: uint32;
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
  readonly name: string;
}
