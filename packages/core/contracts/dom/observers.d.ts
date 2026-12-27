// The constructor accepts any finite ratio, so it is not limited to 0 through 1.
interface IntersectionObserverEntry {
  readonly intersectionRatio: FiniteNumber;
  readonly time: FiniteNumber;
  readonly isIntersecting: boolean;
  readonly boundingClientRect: DOMRectReadOnly;
  readonly intersectionRect: DOMRectReadOnly;
  readonly target: Element;
  readonly rootBounds: DOMRectReadOnly | null;
}

interface ResizeObserverSize {
  readonly inlineSize: float64;
  readonly blockSize: float64;
}

interface IntersectionObserver {
  readonly rootMargin: string;
  /** @requires true */
  disconnect(): void;
}

interface ResizeObserver {
  /** @requires true */
  disconnect(): void;
}

interface MutationObserver {
  /** @requires true */
  disconnect(): void;
}

interface PerformanceObserver {
  /** @requires true */
  disconnect(): void;
}
