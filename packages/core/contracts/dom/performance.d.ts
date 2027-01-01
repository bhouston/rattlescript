// Each call to now() has a fresh result.
interface Performance {
  readonly timeOrigin: FiniteNumber;
  /** @ensures result >= 0 */
  now(): FiniteNumber;
}

interface PerformanceEntry {
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly name: string;
  readonly entryType: string;
}

interface PerformanceMark {
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly name: string;
  readonly entryType: string;
}

interface PerformanceMeasure {
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly name: string;
  readonly entryType: string;
}

interface PerformanceResourceTiming {
  readonly workerStart: FiniteNumber;
  readonly redirectStart: FiniteNumber;
  readonly redirectEnd: FiniteNumber;
  readonly fetchStart: FiniteNumber;
  readonly domainLookupStart: FiniteNumber;
  readonly domainLookupEnd: FiniteNumber;
  readonly connectStart: FiniteNumber;
  readonly connectEnd: FiniteNumber;
  readonly secureConnectionStart: FiniteNumber;
  readonly requestStart: FiniteNumber;
  readonly responseStart: FiniteNumber;
  readonly responseEnd: FiniteNumber;
  readonly transferSize: NonNegativeInteger;
  readonly encodedBodySize: NonNegativeInteger;
  readonly decodedBodySize: NonNegativeInteger;
  /** @range 0 Uint16.MAX_VALUE */
  readonly responseStatus: uint32;
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly initiatorType: string;
  readonly nextHopProtocol: string;
  readonly name: string;
  readonly entryType: string;
}

interface PerformanceNavigationTiming {
  readonly unloadEventStart: FiniteNumber;
  readonly unloadEventEnd: FiniteNumber;
  readonly domInteractive: FiniteNumber;
  readonly domContentLoadedEventStart: FiniteNumber;
  readonly domContentLoadedEventEnd: FiniteNumber;
  readonly domComplete: FiniteNumber;
  readonly loadEventStart: FiniteNumber;
  readonly loadEventEnd: FiniteNumber;
  /** @range 0 Uint16.MAX_VALUE */
  readonly redirectCount: uint32;
  readonly workerStart: FiniteNumber;
  readonly redirectStart: FiniteNumber;
  readonly redirectEnd: FiniteNumber;
  readonly fetchStart: FiniteNumber;
  readonly domainLookupStart: FiniteNumber;
  readonly domainLookupEnd: FiniteNumber;
  readonly connectStart: FiniteNumber;
  readonly connectEnd: FiniteNumber;
  readonly secureConnectionStart: FiniteNumber;
  readonly requestStart: FiniteNumber;
  readonly responseStart: FiniteNumber;
  readonly responseEnd: FiniteNumber;
  readonly transferSize: NonNegativeInteger;
  readonly encodedBodySize: NonNegativeInteger;
  readonly decodedBodySize: NonNegativeInteger;
  /** @range 0 Uint16.MAX_VALUE */
  readonly responseStatus: uint32;
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly type: string;
  readonly initiatorType: string;
  readonly nextHopProtocol: string;
  readonly name: string;
  readonly entryType: string;
}

interface PerformanceEventTiming {
  readonly processingStart: FiniteNumber;
  readonly processingEnd: FiniteNumber;
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly cancelable: boolean;
  readonly name: string;
  readonly entryType: string;
  readonly target: Node | null;
}

interface LargestContentfulPaint {
  readonly renderTime: FiniteNumber;
  readonly loadTime: FiniteNumber;
  readonly size: uint32;
  readonly startTime: FiniteNumber;
  readonly duration: FiniteNumber;
  readonly id: string;
  readonly url: string;
  readonly name: string;
  readonly entryType: string;
  readonly element: Element | null;
}
