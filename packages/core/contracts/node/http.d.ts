interface ServerResponse {
  // Any number can be assigned. Node checks the range when it sends the headers.
  readonly statusCode: float64;
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly headersSent: boolean;
  readonly sendDate: boolean;
  readonly strictContentLength: boolean;
  readonly writableEnded: boolean;
  readonly writableFinished: boolean;
  readonly socket: Socket | null;
}
