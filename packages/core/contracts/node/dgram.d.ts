interface RemoteInfo {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
  readonly size: NonNegativeInteger;
  readonly address: string;
  readonly family: string;
}
