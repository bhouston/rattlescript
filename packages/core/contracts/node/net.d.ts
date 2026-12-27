interface SocketAddress {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
  readonly address: string;
  readonly family: string;
}

// The object that server.address() returns for an IP socket.
interface AddressInfo {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
  readonly address: string;
  readonly family: string;
}

// net.Socket, not dgram.Socket.
interface Socket {
  readonly bytesRead: NonNegativeInteger;
  readonly bytesWritten: NonNegativeInteger;
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly readable: boolean;
  readonly readableAborted: boolean;
  readonly readableDidRead: boolean;
  readonly readableEnded: boolean;
  readonly readableObjectMode: boolean;
  readonly writable: boolean;
  readonly writableEnded: boolean;
  readonly writableFinished: boolean;
  readonly writableNeedDrain: boolean;
  readonly writableObjectMode: boolean;
  readonly destroyed: boolean;
  readonly closed: boolean;
  readonly allowHalfOpen: boolean;
  readonly connecting: boolean;
  readonly pending: boolean;
  readonly readableEncoding: string | null;
  readonly readableFlowing: boolean | null;
}
