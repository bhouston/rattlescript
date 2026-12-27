// Lengths and high water marks count bytes, or objects in object mode.
interface Readable {
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly readable: boolean;
  readonly readableAborted: boolean;
  readonly readableDidRead: boolean;
  readonly readableEnded: boolean;
  readonly readableObjectMode: boolean;
  readonly destroyed: boolean;
  readonly closed: boolean;
  readonly readableEncoding: string | null;
  readonly readableFlowing: boolean | null;
}

interface Writable {
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly writableCorked: NonNegativeInteger;
  readonly writable: boolean;
  readonly writableEnded: boolean;
  readonly writableFinished: boolean;
  readonly writableNeedDrain: boolean;
  readonly writableObjectMode: boolean;
  readonly writableAborted: boolean;
  readonly destroyed: boolean;
  readonly closed: boolean;
}

interface Duplex {
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly writableCorked: NonNegativeInteger;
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
  readonly readableEncoding: string | null;
  readonly readableFlowing: boolean | null;
}
