interface Gamepad {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly index: int;
  readonly timestamp: FiniteNumber;
  readonly connected: boolean;
  readonly id: string;
  readonly mapping: string;
}

interface GamepadButton {
  readonly value: NormalizedFloat;
  readonly pressed: boolean;
}

interface Geolocation {
  clearWatch(watchId: int): void;
}

interface GeolocationCoordinates {
  readonly latitude: FiniteNumber;
  readonly longitude: FiniteNumber;
  readonly accuracy: FiniteNumber;
  readonly altitude: FiniteNumber | null;
  readonly altitudeAccuracy: FiniteNumber | null;
  // The specification uses null for a stationary device, but browsers can return NaN:
  // https://developer.mozilla.org/en-US/docs/Web/API/GeolocationCoordinates/heading
  readonly heading: float64 | null;
  readonly speed: FiniteNumber | null;
}

interface GeolocationPosition {
  readonly timestamp: NonNegativeInteger;
  readonly coords: GeolocationCoordinates;
}

interface GeolocationPositionError {
  /** @range 1 3 */
  readonly code: uint32;
  /** @range 1 1 */
  readonly PERMISSION_DENIED: uint32;
  /** @range 2 2 */
  readonly POSITION_UNAVAILABLE: uint32;
  /** @range 3 3 */
  readonly TIMEOUT: uint32;
  readonly message: string;
}

interface DeviceMotionEvent {
  readonly interval: FiniteNumber;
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
