interface Storage {
  readonly length: uint32;
}

interface History {
  readonly length: uint32;
  readonly scrollRestoration: string;
}

interface Window {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenX: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenY: int;
  readonly length: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenTop: int;
  readonly originAgentCluster: boolean;
  readonly isSecureContext: boolean;
  readonly crossOriginIsolated: boolean;
  readonly name: string;
  readonly origin: string;
  readonly document: Document;
  readonly location: Location;
  readonly history: History;
  readonly navigator: Navigator;
  readonly screen: Screen;
  readonly performance: Performance;
  readonly frameElement: Element | null;
  readonly visualViewport: VisualViewport | null;
  clearTimeout(id?: int): void;
  clearInterval(id?: int): void;
  cancelAnimationFrame(handle: uint32): void;
  cancelIdleCallback(handle: uint32): void;
}

interface Screen {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly width: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly height: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availHeight: int;
  readonly colorDepth: uint32;
  readonly pixelDepth: uint32;
  readonly orientation: ScreenOrientation;
}

interface Location {
  readonly hash: string;
  readonly host: string;
  readonly hostname: string;
  readonly href: string;
  readonly origin: string;
  readonly pathname: string;
  readonly port: string;
  readonly protocol: string;
  readonly search: string;
}

interface Navigator {
  /** @range 1 Number.MAX_SAFE_INTEGER */
  readonly hardwareConcurrency: NonNegativeInteger;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly maxTouchPoints: int;
  readonly userAgent: string;
  readonly geolocation: Geolocation;
  get cookieEnabled(): boolean;
  get language(): string;
  get onLine(): boolean;
}

interface ScreenOrientation {
  /** @range 0 Uint16.MAX_VALUE */
  readonly angle: uint32;
  readonly type: string;
}

interface VisualViewport {
  readonly width: FiniteNumber;
  readonly height: FiniteNumber;
  readonly offsetLeft: FiniteNumber;
  readonly offsetTop: FiniteNumber;
  readonly pageLeft: FiniteNumber;
  readonly pageTop: FiniteNumber;
  readonly scale: FiniteNumber;
}
