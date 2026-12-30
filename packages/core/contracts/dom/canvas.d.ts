interface OffscreenCanvas {
  readonly width: NonNegativeInteger;
  readonly height: NonNegativeInteger;
}

// Opaque. Code can only pass them on to a context.
interface CanvasGradient {}
interface CanvasPattern {}

interface CanvasRenderingContext2D {
  readonly canvas: HTMLCanvasElement;

  // The drawing state. A read of fillStyle or strokeStyle can give a gradient or a pattern, and some browsers lack a
  // field that has no `get`. A value that the context does not take leaves the field as it is, and some browsers round a
  // number to float32. A color and a font are given back as another text, so nothing is known about them.
  set fillStyle(value: string | CanvasGradient | CanvasPattern);
  set strokeStyle(value: string | CanvasGradient | CanvasPattern);
  get globalAlpha(): NormalizedFloat;
  /** @ensures !(0 <= value && value <= 1 && Math.fround(value) === value) || this.globalAlpha === value */
  set globalAlpha(value: float64);
  get lineWidth(): float64;
  /** @ensures !(0 < value && value <= 1e38 && Math.fround(value) === value) || this.lineWidth === value */
  set lineWidth(value: float64);
  get miterLimit(): float64;
  /** @ensures !(0 < value && value <= 1e38 && Math.fround(value) === value) || this.miterLimit === value */
  set miterLimit(value: float64);
  get lineDashOffset(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.lineDashOffset === value */
  set lineDashOffset(value: float64);
  get shadowBlur(): float64;
  /** @ensures !(0 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowBlur === value */
  set shadowBlur(value: float64);
  get shadowOffsetX(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowOffsetX === value */
  set shadowOffsetX(value: float64);
  get shadowOffsetY(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowOffsetY === value */
  set shadowOffsetY(value: float64);
  get shadowColor(): string;
  set shadowColor(value: string);
  get lineCap(): string;
  /** @ensures !(value === 'butt' || value === 'round' || value === 'square') || this.lineCap === value */
  set lineCap(value: string);
  get lineJoin(): string;
  /** @ensures !(value === 'round' || value === 'bevel' || value === 'miter') || this.lineJoin === value */
  set lineJoin(value: string);
  get font(): string;
  set font(value: string);
  get textAlign(): string;
  /** @ensures !(value === 'start' || value === 'end' || value === 'left' || value === 'right' || value === 'center') || this.textAlign === value */
  set textAlign(value: string);
  get textBaseline(): string;
  /** @ensures !(value === 'top' || value === 'hanging' || value === 'middle' || value === 'alphabetic' || value === 'ideographic' || value === 'bottom') || this.textBaseline === value */
  set textBaseline(value: string);
  get globalCompositeOperation(): string;
  /** @ensures !(value === 'source-over' || value === 'source-in' || value === 'source-out' || value === 'source-atop' || value === 'destination-over' || value === 'destination-in' || value === 'destination-out' || value === 'destination-atop' || value === 'lighter' || value === 'copy' || value === 'xor' || value === 'multiply' || value === 'screen' || value === 'overlay' || value === 'darken' || value === 'lighten' || value === 'color-dodge' || value === 'color-burn' || value === 'hard-light' || value === 'soft-light' || value === 'difference' || value === 'exclusion' || value === 'hue' || value === 'saturation' || value === 'color' || value === 'luminosity') || this.globalCompositeOperation === value */
  set globalCompositeOperation(value: string);
  get imageSmoothingEnabled(): boolean;
  /** @ensures this.imageSmoothingEnabled === value */
  set imageSmoothingEnabled(value: boolean);
  get direction(): string;
  /** @ensures !(value === 'ltr' || value === 'rtl') || this.direction === value */
  set direction(value: string);
  set filter(value: string);
  set fontKerning(value: string);
  set fontStretch(value: string);
  set fontVariantCaps(value: string);
  set imageSmoothingQuality(value: string);
  set letterSpacing(value: string);
  set textRendering(value: string);
  set wordSpacing(value: string);

  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise?: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise?: boolean,
  ): void;

  moveTo(x: float64, y: float64): void;
  lineTo(x: float64, y: float64): void;
  quadraticCurveTo(cpx: float64, cpy: float64, x: float64, y: float64): void;
  bezierCurveTo(cp1x: float64, cp1y: float64, cp2x: float64, cp2y: float64, x: float64, y: float64): void;
  rect(x: float64, y: float64, w: float64, h: float64): void;
  /** @requires radii === undefined || radii >= 0 */
  roundRect(x: float64, y: float64, w: float64, h: float64, radii?: float64): void;
  /** @requires true */
  closePath(): void;
  clearRect(x: float64, y: float64, w: float64, h: float64): void;
  fillRect(x: float64, y: float64, w: float64, h: float64): void;
  strokeRect(x: float64, y: float64, w: float64, h: float64): void;
  /** @requires true */
  beginPath(): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  fill(fillRule?: string): void;
  /** @requires true */
  stroke(): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  clip(fillRule?: string): void;
  /** @requires true */
  save(): void;
  /** @requires true */
  restore(): void;
  /** @requires true */
  resetTransform(): void;
  translate(x: float64, y: float64): void;
  scale(x: float64, y: float64): void;
  rotate(angle: float64): void;
  transform(a: float64, b: float64, c: float64, d: float64, e: float64, f: float64): void;
  setTransform(a: float64, b: float64, c: float64, d: float64, e: float64, f: float64): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  isPointInPath(x: float64, y: float64, fillRule?: string): boolean;
  isPointInStroke(x: float64, y: float64): boolean;
}

interface OffscreenCanvasRenderingContext2D {
  readonly canvas: OffscreenCanvas;

  set fillStyle(value: string | CanvasGradient | CanvasPattern);
  set strokeStyle(value: string | CanvasGradient | CanvasPattern);
  get globalAlpha(): NormalizedFloat;
  /** @ensures !(0 <= value && value <= 1 && Math.fround(value) === value) || this.globalAlpha === value */
  set globalAlpha(value: float64);
  get lineWidth(): float64;
  /** @ensures !(0 < value && value <= 1e38 && Math.fround(value) === value) || this.lineWidth === value */
  set lineWidth(value: float64);
  get miterLimit(): float64;
  /** @ensures !(0 < value && value <= 1e38 && Math.fround(value) === value) || this.miterLimit === value */
  set miterLimit(value: float64);
  get lineDashOffset(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.lineDashOffset === value */
  set lineDashOffset(value: float64);
  get shadowBlur(): float64;
  /** @ensures !(0 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowBlur === value */
  set shadowBlur(value: float64);
  get shadowOffsetX(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowOffsetX === value */
  set shadowOffsetX(value: float64);
  get shadowOffsetY(): float64;
  /** @ensures !(-1e38 <= value && value <= 1e38 && Math.fround(value) === value) || this.shadowOffsetY === value */
  set shadowOffsetY(value: float64);
  get shadowColor(): string;
  set shadowColor(value: string);
  get lineCap(): string;
  /** @ensures !(value === 'butt' || value === 'round' || value === 'square') || this.lineCap === value */
  set lineCap(value: string);
  get lineJoin(): string;
  /** @ensures !(value === 'round' || value === 'bevel' || value === 'miter') || this.lineJoin === value */
  set lineJoin(value: string);
  get font(): string;
  set font(value: string);
  get textAlign(): string;
  /** @ensures !(value === 'start' || value === 'end' || value === 'left' || value === 'right' || value === 'center') || this.textAlign === value */
  set textAlign(value: string);
  get textBaseline(): string;
  /** @ensures !(value === 'top' || value === 'hanging' || value === 'middle' || value === 'alphabetic' || value === 'ideographic' || value === 'bottom') || this.textBaseline === value */
  set textBaseline(value: string);
  get globalCompositeOperation(): string;
  /** @ensures !(value === 'source-over' || value === 'source-in' || value === 'source-out' || value === 'source-atop' || value === 'destination-over' || value === 'destination-in' || value === 'destination-out' || value === 'destination-atop' || value === 'lighter' || value === 'copy' || value === 'xor' || value === 'multiply' || value === 'screen' || value === 'overlay' || value === 'darken' || value === 'lighten' || value === 'color-dodge' || value === 'color-burn' || value === 'hard-light' || value === 'soft-light' || value === 'difference' || value === 'exclusion' || value === 'hue' || value === 'saturation' || value === 'color' || value === 'luminosity') || this.globalCompositeOperation === value */
  set globalCompositeOperation(value: string);
  get imageSmoothingEnabled(): boolean;
  /** @ensures this.imageSmoothingEnabled === value */
  set imageSmoothingEnabled(value: boolean);
  get direction(): string;
  /** @ensures !(value === 'ltr' || value === 'rtl') || this.direction === value */
  set direction(value: string);
  set filter(value: string);
  set fontKerning(value: string);
  set fontStretch(value: string);
  set fontVariantCaps(value: string);
  set imageSmoothingQuality(value: string);
  set letterSpacing(value: string);
  set textRendering(value: string);
  set wordSpacing(value: string);

  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise?: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise?: boolean,
  ): void;

  moveTo(x: float64, y: float64): void;
  lineTo(x: float64, y: float64): void;
  quadraticCurveTo(cpx: float64, cpy: float64, x: float64, y: float64): void;
  bezierCurveTo(cp1x: float64, cp1y: float64, cp2x: float64, cp2y: float64, x: float64, y: float64): void;
  rect(x: float64, y: float64, w: float64, h: float64): void;
  /** @requires radii === undefined || radii >= 0 */
  roundRect(x: float64, y: float64, w: float64, h: float64, radii?: float64): void;
  /** @requires true */
  closePath(): void;
  clearRect(x: float64, y: float64, w: float64, h: float64): void;
  fillRect(x: float64, y: float64, w: float64, h: float64): void;
  strokeRect(x: float64, y: float64, w: float64, h: float64): void;
  /** @requires true */
  beginPath(): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  fill(fillRule?: string): void;
  /** @requires true */
  stroke(): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  clip(fillRule?: string): void;
  /** @requires true */
  save(): void;
  /** @requires true */
  restore(): void;
  /** @requires true */
  resetTransform(): void;
  translate(x: float64, y: float64): void;
  scale(x: float64, y: float64): void;
  rotate(angle: float64): void;
  transform(a: float64, b: float64, c: float64, d: float64, e: float64, f: float64): void;
  setTransform(a: float64, b: float64, c: float64, d: float64, e: float64, f: float64): void;
  /** @requires fillRule === undefined || fillRule === 'nonzero' || fillRule === 'evenodd' */
  isPointInPath(x: float64, y: float64, fillRule?: string): boolean;
  isPointInStroke(x: float64, y: float64): boolean;
}

interface Path2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise?: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise?: boolean,
  ): void;

  moveTo(x: float64, y: float64): void;
  lineTo(x: float64, y: float64): void;
  quadraticCurveTo(cpx: float64, cpy: float64, x: float64, y: float64): void;
  bezierCurveTo(cp1x: float64, cp1y: float64, cp2x: float64, cp2y: float64, x: float64, y: float64): void;
  rect(x: float64, y: float64, w: float64, h: float64): void;
  /** @requires radii === undefined || radii >= 0 */
  roundRect(x: float64, y: float64, w: float64, h: float64, radii?: float64): void;
  /** @requires true */
  closePath(): void;
}

interface HTMLCanvasElement {
  readonly width: uint32;
  readonly height: uint32;

  readonly childElementCount: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
  /** @range 1 11 */
  readonly nodeType: uint32;
  readonly parentNode: Node | null;
  readonly firstChild: Node | null;
  readonly lastChild: Node | null;
  readonly previousSibling: Node | null;
  readonly nextSibling: Node | null;
  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface ImageData {
  readonly width: uint32;
  readonly height: uint32;
}

interface ImageBitmap {
  readonly width: uint32;
  readonly height: uint32;
}

interface TextMetrics {
  readonly width: FiniteNumber;
  readonly actualBoundingBoxLeft: FiniteNumber;
  readonly actualBoundingBoxRight: FiniteNumber;
  readonly actualBoundingBoxAscent: FiniteNumber;
  readonly actualBoundingBoxDescent: FiniteNumber;
  readonly fontBoundingBoxAscent: FiniteNumber;
  readonly fontBoundingBoxDescent: FiniteNumber;
  readonly hangingBaseline: FiniteNumber;
  readonly alphabeticBaseline: FiniteNumber;
  readonly ideographicBaseline: FiniteNumber;
}
