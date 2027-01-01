interface Event {
  /** @range 0 3 */
  readonly eventPhase: uint32;
  /** @range 0 0 */
  readonly NONE: uint32;
  /** @range 1 1 */
  readonly CAPTURING_PHASE: uint32;
  /** @range 2 2 */
  readonly AT_TARGET: uint32;
  /** @range 3 3 */
  readonly BUBBLING_PHASE: uint32;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface UIEvent {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly view: Window | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

// A script can construct an event with any value of the Web IDL type, so documented ranges such as
// 0 to 4 for button are not assumed. CSSOM View lets coordinates be fractional.
interface MouseEvent {
  /** @range Int16.MIN_VALUE Int16.MAX_VALUE */
  readonly button: int;
  /** @range 0 Uint16.MAX_VALUE */
  readonly buttons: uint32;
  readonly clientX: FiniteNumber;
  readonly clientY: FiniteNumber;
  readonly pageX: FiniteNumber;
  readonly pageY: FiniteNumber;
  readonly screenX: FiniteNumber;
  readonly screenY: FiniteNumber;
  readonly offsetX: FiniteNumber;
  readonly offsetY: FiniteNumber;
  readonly movementX: FiniteNumber;
  readonly movementY: FiniteNumber;
  readonly x: FiniteNumber;
  readonly y: FiniteNumber;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly view: Window | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface PointerEvent {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly pointerId: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly tiltX: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly tiltY: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly twist: int;
  readonly width: FiniteNumber;
  readonly height: FiniteNumber;
  readonly pressure: FiniteNumber;
  readonly tangentialPressure: FiniteNumber;
  readonly altitudeAngle: FiniteNumber;
  readonly azimuthAngle: FiniteNumber;
  /** @range Int16.MIN_VALUE Int16.MAX_VALUE */
  readonly button: int;
  /** @range 0 Uint16.MAX_VALUE */
  readonly buttons: uint32;
  readonly clientX: FiniteNumber;
  readonly clientY: FiniteNumber;
  readonly pageX: FiniteNumber;
  readonly pageY: FiniteNumber;
  readonly screenX: FiniteNumber;
  readonly screenY: FiniteNumber;
  readonly offsetX: FiniteNumber;
  readonly offsetY: FiniteNumber;
  readonly movementX: FiniteNumber;
  readonly movementY: FiniteNumber;
  readonly x: FiniteNumber;
  readonly y: FiniteNumber;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly isPrimary: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly pointerType: string;
  readonly type: string;
  readonly view: Window | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface WheelEvent {
  readonly deltaX: FiniteNumber;
  readonly deltaY: FiniteNumber;
  readonly deltaZ: FiniteNumber;
  readonly deltaMode: uint32;
  /** @range 0 0 */
  readonly DOM_DELTA_PIXEL: uint32;
  /** @range 1 1 */
  readonly DOM_DELTA_LINE: uint32;
  /** @range 2 2 */
  readonly DOM_DELTA_PAGE: uint32;
  /** @range Int16.MIN_VALUE Int16.MAX_VALUE */
  readonly button: int;
  /** @range 0 Uint16.MAX_VALUE */
  readonly buttons: uint32;
  readonly clientX: FiniteNumber;
  readonly clientY: FiniteNumber;
  readonly pageX: FiniteNumber;
  readonly pageY: FiniteNumber;
  readonly screenX: FiniteNumber;
  readonly screenY: FiniteNumber;
  readonly offsetX: FiniteNumber;
  readonly offsetY: FiniteNumber;
  readonly movementX: FiniteNumber;
  readonly movementY: FiniteNumber;
  readonly x: FiniteNumber;
  readonly y: FiniteNumber;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly view: Window | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface DragEvent {
  /** @range Int16.MIN_VALUE Int16.MAX_VALUE */
  readonly button: int;
  /** @range 0 Uint16.MAX_VALUE */
  readonly buttons: uint32;
  readonly clientX: FiniteNumber;
  readonly clientY: FiniteNumber;
  readonly pageX: FiniteNumber;
  readonly pageY: FiniteNumber;
  readonly screenX: FiniteNumber;
  readonly screenY: FiniteNumber;
  readonly offsetX: FiniteNumber;
  readonly offsetY: FiniteNumber;
  readonly movementX: FiniteNumber;
  readonly movementY: FiniteNumber;
  readonly x: FiniteNumber;
  readonly y: FiniteNumber;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  readonly view: Window | null;
  readonly dataTransfer: DataTransfer | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface KeyboardEvent {
  readonly location: uint32;
  readonly keyCode: uint32;
  /** @range 0 0 */
  readonly DOM_KEY_LOCATION_STANDARD: uint32;
  /** @range 1 1 */
  readonly DOM_KEY_LOCATION_LEFT: uint32;
  /** @range 2 2 */
  readonly DOM_KEY_LOCATION_RIGHT: uint32;
  /** @range 3 3 */
  readonly DOM_KEY_LOCATION_NUMPAD: uint32;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly detail: int;
  readonly timeStamp: FiniteNumber;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly key: string;
  readonly code: string;
  readonly type: string;
  readonly view: Window | null;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface Touch {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly identifier: int;
  readonly clientX: FiniteNumber;
  readonly clientY: FiniteNumber;
  readonly pageX: FiniteNumber;
  readonly pageY: FiniteNumber;
  readonly screenX: FiniteNumber;
  readonly screenY: FiniteNumber;
  readonly radiusX: FiniteNumber;
  readonly radiusY: FiniteNumber;
  readonly rotationAngle: FiniteNumber;
  readonly force: FiniteNumber;
}

interface TouchList {
  readonly length: uint32;
}

interface DataTransfer {
  readonly dropEffect: string;
  readonly effectAllowed: string;
  readonly files: FileList;
  readonly items: DataTransferItemList;
}

interface DataTransferItemList {
  readonly length: uint32;
}

interface ProgressEvent {
  readonly loaded: FiniteNumber;
  readonly total: FiniteNumber;
  readonly timeStamp: FiniteNumber;
  readonly lengthComputable: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface CloseEvent {
  /** @range 0 Uint16.MAX_VALUE */
  readonly code: uint32;
  readonly timeStamp: FiniteNumber;
  readonly wasClean: boolean;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly reason: string;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface ErrorEvent {
  readonly lineno: uint32;
  readonly colno: uint32;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly message: string;
  readonly filename: string;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface AnimationEvent {
  readonly elapsedTime: FiniteNumber;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly animationName: string;
  readonly pseudoElement: string;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface TransitionEvent {
  readonly elapsedTime: FiniteNumber;
  readonly timeStamp: FiniteNumber;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean;
  readonly propertyName: string;
  readonly pseudoElement: string;
  readonly type: string;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}

interface AbortSignal {
  readonly aborted: boolean;
}
