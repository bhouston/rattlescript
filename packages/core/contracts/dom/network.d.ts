interface FileList {
  readonly length: uint32;
}

interface URL {
  readonly hash: string;
  readonly host: string;
  readonly hostname: string;
  readonly href: string;
  readonly origin: string;
  readonly password: string;
  readonly pathname: string;
  readonly port: string;
  readonly protocol: string;
  readonly search: string;
  readonly username: string;
  readonly searchParams: URLSearchParams;
}

interface URLSearchParams {
  readonly size: uint32;
  /** @requires true */
  has(name: string, value?: string): boolean;
}

// 64-bit fields are restricted to JavaScript safe integers.
interface Blob {
  readonly size: NonNegativeInteger;
  readonly type: string;
}

interface File {
  readonly size: NonNegativeInteger;
  readonly lastModified: int;
  readonly name: string;
  readonly type: string;
}

interface WebSocket {
  /** @range 0 3 */
  readonly readyState: uint32;
  readonly bufferedAmount: NonNegativeInteger;

  /** @range 0 0 */
  readonly CONNECTING: uint32;
  /** @range 1 1 */
  readonly OPEN: uint32;
  /** @range 2 2 */
  readonly CLOSING: uint32;
  /** @range 3 3 */
  readonly CLOSED: uint32;
  readonly url: string;
  readonly extensions: string;
  readonly protocol: string;
  readonly binaryType: string;
}

interface Response {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
  readonly redirected: boolean;
  readonly ok: boolean;
  readonly bodyUsed: boolean;
  readonly type: string;
  readonly url: string;
  readonly statusText: string;
}

interface XMLHttpRequest {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
  /** @range 0 4 */
  readonly readyState: uint32;

  readonly timeout: uint32;
  /** @range 0 0 */
  readonly UNSENT: uint32;
  /** @range 1 1 */
  readonly OPENED: uint32;
  /** @range 2 2 */
  readonly HEADERS_RECEIVED: uint32;
  /** @range 3 3 */
  readonly LOADING: uint32;
  /** @range 4 4 */
  readonly DONE: uint32;
  readonly withCredentials: boolean;
  readonly responseURL: string;
  readonly statusText: string;
  readonly responseType: string;
}

interface EventSource {
  /** @range 0 2 */
  readonly readyState: uint32;
  /** @range 0 0 */
  readonly CONNECTING: uint32;
  /** @range 1 1 */
  readonly OPEN: uint32;
  /** @range 2 2 */
  readonly CLOSED: uint32;
  readonly withCredentials: boolean;
  readonly url: string;
}

interface FileReader {
  /** @range 0 2 */
  readonly readyState: uint32;
  /** @range 0 0 */
  readonly EMPTY: uint32;
  /** @range 1 1 */
  readonly LOADING: uint32;
  /** @range 2 2 */
  readonly DONE: uint32;
}

interface RTCDataChannel {
  readonly bufferedAmount: uint32;
  readonly bufferedAmountLowThreshold: uint32;
  readonly ordered: boolean;
  readonly negotiated: boolean;
  readonly label: string;
  readonly protocol: string;
  readonly readyState: string;
  readonly binaryType: string;
  /** @range 0 Uint16.MAX_VALUE */
  readonly maxPacketLifeTime: uint32 | null;
  /** @range 0 Uint16.MAX_VALUE */
  readonly maxRetransmits: uint32 | null;
  /** @range 0 Uint16.MAX_VALUE */
  readonly id: uint32 | null;
}

interface CountQueuingStrategy {
  readonly highWaterMark: float64;
}

interface ByteLengthQueuingStrategy {
  readonly highWaterMark: float64;
}

interface BroadcastChannel {
  readonly name: string;
  /** @requires true */
  close(): void;
}

interface Request {
  readonly method: string;
}

// A literal name in has() is modeled as a Boolean input.
interface Headers {}
interface FormData {}
