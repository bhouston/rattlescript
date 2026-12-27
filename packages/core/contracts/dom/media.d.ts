interface HTMLImageElement {
  readonly width: uint32;
  readonly height: uint32;
  readonly naturalWidth: uint32;
  readonly naturalHeight: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly x: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly y: int;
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
  readonly isMap: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly alt: string;
  readonly src: string;
  readonly srcset: string;
  readonly sizes: string;
  readonly useMap: string;
  readonly currentSrc: string;
  readonly referrerPolicy: string;
  readonly decoding: string;
  readonly loading: string;
  readonly fetchPriority: string;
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
  readonly crossOrigin: string | null;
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

// The floating fields of HTMLMediaElement are left out, because safe-integer mode rejects an interface
// that has any.
interface HTMLVideoElement {
  readonly width: uint32;
  readonly height: uint32;
  readonly videoWidth: uint32;
  readonly videoHeight: uint32;
  /** @range 0 4 */
  readonly readyState: uint32;
  /** @range 0 3 */
  readonly networkState: uint32;
  /** @range 0 0 */
  readonly HAVE_NOTHING: uint32;
  /** @range 1 1 */
  readonly HAVE_METADATA: uint32;
  /** @range 2 2 */
  readonly HAVE_CURRENT_DATA: uint32;
  /** @range 3 3 */
  readonly HAVE_FUTURE_DATA: uint32;
  /** @range 4 4 */
  readonly HAVE_ENOUGH_DATA: uint32;
  /** @range 0 0 */
  readonly NETWORK_EMPTY: uint32;
  /** @range 1 1 */
  readonly NETWORK_IDLE: uint32;
  /** @range 2 2 */
  readonly NETWORK_LOADING: uint32;
  /** @range 3 3 */
  readonly NETWORK_NO_SOURCE: uint32;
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
  readonly disablePictureInPicture: boolean;
  readonly seeking: boolean;
  readonly paused: boolean;
  readonly preservesPitch: boolean;
  readonly ended: boolean;
  readonly autoplay: boolean;
  readonly loop: boolean;
  readonly controls: boolean;
  readonly muted: boolean;
  readonly defaultMuted: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly poster: string;
  readonly src: string;
  readonly currentSrc: string;
  readonly preload: string;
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
  readonly textTracks: TextTrackList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly error: MediaError | null;
  readonly crossOrigin: string | null;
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

// currentTime reads the official playback position, which HTML keeps stable while scripts run.
interface HTMLMediaElement {
  readonly volume: NormalizedFloat;
  readonly currentTime: FiniteNumber;
  readonly playbackRate: FiniteNumber;
  readonly defaultPlaybackRate: FiniteNumber;
  readonly duration: float64;
  /** @range 0 4 */
  readonly readyState: uint32;
  /** @range 0 3 */
  readonly networkState: uint32;
  /** @range 0 0 */
  readonly HAVE_NOTHING: uint32;
  /** @range 1 1 */
  readonly HAVE_METADATA: uint32;
  /** @range 2 2 */
  readonly HAVE_CURRENT_DATA: uint32;
  /** @range 3 3 */
  readonly HAVE_FUTURE_DATA: uint32;
  /** @range 4 4 */
  readonly HAVE_ENOUGH_DATA: uint32;
  /** @range 0 0 */
  readonly NETWORK_EMPTY: uint32;
  /** @range 1 1 */
  readonly NETWORK_IDLE: uint32;
  /** @range 2 2 */
  readonly NETWORK_LOADING: uint32;
  /** @range 3 3 */
  readonly NETWORK_NO_SOURCE: uint32;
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
  readonly seeking: boolean;
  readonly paused: boolean;
  readonly preservesPitch: boolean;
  readonly ended: boolean;
  readonly autoplay: boolean;
  readonly loop: boolean;
  readonly controls: boolean;
  readonly muted: boolean;
  readonly defaultMuted: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly src: string;
  readonly currentSrc: string;
  readonly preload: string;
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
  readonly textTracks: TextTrackList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly error: MediaError | null;
  readonly crossOrigin: string | null;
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

interface HTMLAudioElement {
  readonly volume: NormalizedFloat;
  readonly currentTime: FiniteNumber;
  readonly playbackRate: FiniteNumber;
  readonly defaultPlaybackRate: FiniteNumber;
  readonly duration: float64;
  /** @range 0 4 */
  readonly readyState: uint32;
  /** @range 0 3 */
  readonly networkState: uint32;
  /** @range 0 0 */
  readonly HAVE_NOTHING: uint32;
  /** @range 1 1 */
  readonly HAVE_METADATA: uint32;
  /** @range 2 2 */
  readonly HAVE_CURRENT_DATA: uint32;
  /** @range 3 3 */
  readonly HAVE_FUTURE_DATA: uint32;
  /** @range 4 4 */
  readonly HAVE_ENOUGH_DATA: uint32;
  /** @range 0 0 */
  readonly NETWORK_EMPTY: uint32;
  /** @range 1 1 */
  readonly NETWORK_IDLE: uint32;
  /** @range 2 2 */
  readonly NETWORK_LOADING: uint32;
  /** @range 3 3 */
  readonly NETWORK_NO_SOURCE: uint32;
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
  readonly seeking: boolean;
  readonly paused: boolean;
  readonly preservesPitch: boolean;
  readonly ended: boolean;
  readonly autoplay: boolean;
  readonly loop: boolean;
  readonly controls: boolean;
  readonly muted: boolean;
  readonly defaultMuted: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly src: string;
  readonly currentSrc: string;
  readonly preload: string;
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
  readonly textTracks: TextTrackList;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly error: MediaError | null;
  readonly crossOrigin: string | null;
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

interface TimeRanges {
  readonly length: uint32;
  /** @requires index < this.length */
  start(index: uint32): FiniteNumber;
  /** @requires index < this.length */
  end(index: uint32): FiniteNumber;
}

interface MediaError {
  /** @range 1 4 */
  readonly code: uint32;
  /** @range 1 1 */
  readonly MEDIA_ERR_ABORTED: uint32;
  /** @range 2 2 */
  readonly MEDIA_ERR_NETWORK: uint32;
  /** @range 3 3 */
  readonly MEDIA_ERR_DECODE: uint32;
  /** @range 4 4 */
  readonly MEDIA_ERR_SRC_NOT_SUPPORTED: uint32;
  readonly message: string;
}

interface HTMLTrackElement {
  /** @range 0 3 */
  readonly readyState: uint32;
  /** @range 0 0 */
  readonly NONE: uint32;
  /** @range 1 1 */
  readonly LOADING: uint32;
  /** @range 2 2 */
  readonly LOADED: uint32;
  /** @range 3 3 */
  readonly ERROR: uint32;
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
  readonly default: boolean;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;
  readonly kind: string;
  readonly src: string;
  readonly srclang: string;
  readonly label: string;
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

interface TextTrackCue {
  readonly startTime: FiniteNumber;
  readonly endTime: float64;
  readonly pauseOnExit: boolean;
  readonly id: string;
}

interface VTTCue {
  readonly size: FiniteNumber;
  readonly startTime: FiniteNumber;
  readonly endTime: float64;
  readonly snapToLines: boolean;
  readonly pauseOnExit: boolean;
  readonly vertical: string;
  readonly align: string;
  readonly text: string;
  readonly id: string;
}

interface TextTrackCueList {
  readonly length: uint32;
}

interface TextTrackList {
  readonly length: uint32;
}

interface VideoPlaybackQuality {
  readonly creationTime: FiniteNumber;
  readonly totalVideoFrames: uint32;
  readonly droppedVideoFrames: uint32;
}

interface MediaSource {
  readonly duration: float64;
  readonly readyState: string;
  readonly sourceBuffers: SourceBufferList;
  readonly activeSourceBuffers: SourceBufferList;
}

interface SourceBuffer {
  readonly timestampOffset: FiniteNumber;
  readonly appendWindowStart: FiniteNumber;
  readonly appendWindowEnd: float64;
  readonly updating: boolean;
  readonly mode: string;
}

interface SourceBufferList {
  readonly length: uint32;
}

interface MediaRecorder {
  readonly audioBitsPerSecond: uint32;
  readonly videoBitsPerSecond: uint32;
  readonly mimeType: string;
  readonly state: string;
}

interface BlobEvent {
  readonly timecode: FiniteNumber;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly data: Blob;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface MediaStreamTrack {
  readonly enabled: boolean;
  readonly muted: boolean;
  readonly kind: string;
  readonly id: string;
  readonly label: string;
  /** @requires true */
  stop(): void;
}

interface PictureInPictureWindow {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly width: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly height: int;
}
