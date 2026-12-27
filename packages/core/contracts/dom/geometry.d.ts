// Web IDL unrestricted doubles. NaN and infinities are possible, and width and height can be negative.
interface DOMPointReadOnly {
  readonly x: float64;
  readonly y: float64;
  readonly z: float64;
  readonly w: float64;
}

interface DOMPoint {
  readonly x: float64;
  readonly y: float64;
  readonly z: float64;
  readonly w: float64;
}

interface DOMRectReadOnly {
  readonly x: float64;
  readonly y: float64;
  readonly width: float64;
  readonly height: float64;
  readonly top: float64;
  readonly right: float64;
  readonly bottom: float64;
  readonly left: float64;
}

interface DOMRect {
  readonly x: float64;
  readonly y: float64;
  readonly width: float64;
  readonly height: float64;
  readonly top: float64;
  readonly right: float64;
  readonly bottom: float64;
  readonly left: float64;
}

interface DOMMatrixReadOnly {
  readonly a: float64;
  readonly b: float64;
  readonly c: float64;
  readonly d: float64;
  readonly e: float64;
  readonly f: float64;
  readonly m11: float64;
  readonly m12: float64;
  readonly m13: float64;
  readonly m14: float64;
  readonly m21: float64;
  readonly m22: float64;
  readonly m23: float64;
  readonly m24: float64;
  readonly m31: float64;
  readonly m32: float64;
  readonly m33: float64;
  readonly m34: float64;
  readonly m41: float64;
  readonly m42: float64;
  readonly m43: float64;
  readonly m44: float64;
  readonly is2D: boolean;
  readonly isIdentity: boolean;
}

interface DOMMatrix {
  readonly a: float64;
  readonly b: float64;
  readonly c: float64;
  readonly d: float64;
  readonly e: float64;
  readonly f: float64;
  readonly m11: float64;
  readonly m12: float64;
  readonly m13: float64;
  readonly m14: float64;
  readonly m21: float64;
  readonly m22: float64;
  readonly m23: float64;
  readonly m24: float64;
  readonly m31: float64;
  readonly m32: float64;
  readonly m33: float64;
  readonly m34: float64;
  readonly m41: float64;
  readonly m42: float64;
  readonly m43: float64;
  readonly m44: float64;
  readonly is2D: boolean;
  readonly isIdentity: boolean;
}

interface DOMRectList {
  readonly length: uint32;
}
