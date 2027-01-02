---
title: Formal Verification of Three.js
sidebar_label: Three.js
---

# Formal Verification of Three.js

[Three.js](https://github.com/mrdoob/three.js) is a JavaScript library for rendering 3D scenes in a browser. We used VerifyScript to formally check contracts on **903 methods and accessors** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/three.js.git
cd three.js
npm ci
npm run verify
```

## Example contract

`Line3.at` writes a point on a line segment into a vector supplied by the caller. Halfway from 1 to 5, the x-coordinate should be 3, even if the caller uses the starting point as the output vector.

The x-coordinate clause on the study branch uses `old(...)` to read the endpoints as they were before the call.

```js
/**
 * @ensures result === target
 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : t === 1 ? old( this.end.x ) : old( this.start.x ) + ( old( this.end.x ) - old( this.start.x ) ) * t )
 */
```

## Bugs found

| Bug                                                                                                                                                                                                         | Affected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The output is also an input.** The method overwrites a value that it still has to read. `line.at(0.5, line.start)` returns 4 instead of 3 for a line from 1 to 5.                                         | `Box2.clampPoint`, `Box3.clampPoint`, `Box3.getBoundingSphere`, `Capsule.getCenter`, `Line3.at`, `Line3.closestPointToPoint`, `LineCurve.getPoint`, `LineCurve.getPointAt`, `LineCurve3.getPoint`, `LineCurve3.getPointAt`, `Matrix3.transposeIntoArray`, `OBB.clampPoint`, `Plane.projectPoint`, `Ray.at`, `Ray.closestPointToPoint`, `Ray.distanceSqToSegment`, `Sphere.clampPoint`, `SphericalHarmonics3.getAt`, `SphericalHarmonics3.getIrradianceAt`, `Triangle.getInterpolatedAttribute`, `Triangle.getInterpolation`, `Triangle.getMidpoint`, `Triangle.getNormal` |
| **An argument is part of the object being changed.** The first copy destroys the source of the second. `line.set(line.end, line.start)` turns 1, 5 into 5, 5.                                               | `Box2.copy`, `Box2.expandByVector`, `Box2.set`, `Box2.setFromCenterAndSize`, `Box2.setFromPoints`, `Box2.translate`, `Box2.union`, `Box3.copy`, `Box3.expandByVector`, `Box3.set`, `Box3.setFromCenterAndSize`, `Box3.setFromPoints`, `Box3.translate`, `Box3.union`, `Frustum.copy`, `Line3.applyMatrix4`, `Line3.copy`, `Line3.set`, `Plane.setFromNormalAndCoplanarPoint`, `Ray.copy`, `Ray.set`, `Sphere.setFromPoints`, `SphericalHarmonics3.scale`, `SphericalHarmonics3.set`, `Triangle.copy`, `Triangle.set`, `Triangle.setFromPointsAndIndices`                  |
| **An object can become its own ancestor.** Adding a parent to its descendant drops the subtree from the scene, and a traversal never ends.                                                                  | `Object3D.add`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **A Bézier track plays a wrong value near a flat time handle.** The search for the curve parameter stops early, so the track returns 6.44 instead of 4.64.                                                  | `BezierInterpolant.evaluate`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **A large sweep never returns.** The angle is reduced one turn at a time, which has no effect at `1e20`.                                                                                                    | `EllipseCurve.getPoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **The result leaves its range by a rounding error.** At 0.999999 the result is slightly above 1.                                                                                                            | `MathUtils.smootherstep`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **The endpoint is lost when the two ends differ greatly.** From `1e16` to 1, weight 1 gives 0.                                                                                                              | `Color.lerp`, `Color.lerpColors`, `MathUtils.mapLinear`, `Vector2.lerp`, `Vector2.lerpVectors`, `Vector3.lerp`, `Vector3.lerpVectors`, `Vector4.lerp`, `Vector4.lerpVectors`                                                                                                                                                                                                                                                                                                                                                                                              |
| **An intermediate result overflows or underflows.** The inputs and the right answer are finite, and the method returns infinity, NaN, zero or the wrong side of a test.                                     | `Box2.getCenter`, `Box3.getCenter`, `Line3.closestPointToPointParameter`, `LinearInterpolant.evaluate`, `MathUtils.inverseLerp`, `MathUtils.mapLinear`, `MathUtils.smootherstep`, `MathUtils.smoothstep`, `Ray.intersectsPlane`, `RectAreaLight.power`, `Sphere.containsPoint`, `Vector2.angleTo`, `Vector3.angleTo`                                                                                                                                                                                                                                                      |
| **A large integer is rounded to its neighbor.** `euclideanModulo(2, Number.MAX_SAFE_INTEGER)` returns 1.                                                                                                    | `MathUtils.ceilPowerOfTwo`, `MathUtils.euclideanModulo`, `MathUtils.floorPowerOfTwo`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **The documentation marks a required argument as optional.** `new Matrix3().set()` stores nine `undefined` values. The correction is [merged into Three.js](https://github.com/mrdoob/three.js/pull/36146). | `Audio.setPlaybackRate`, `Frustum.set`, `Matrix3.set`, `Matrix4.set`, `NodeBuilder.generateArray`, `NodeBuilder.generateArrayDeclaration`, `NodeBuilder.generateStruct`, `OBB.set`                                                                                                                                                                                                                                                                                                                                                                                        |

The two rows on shared objects, the scene graph and the Bézier track take ordinary numbers. The rows on lost endpoints, overflow and large integers take extreme ones. We ran every case against [unmodified Three.js](https://github.com/mrdoob/three.js/tree/dev), once with separate objects and once with a shared one where that applies. The maintainers may not consider each case a bug, since a library can ask for a separate target. The [full report](https://github.com/bhouston/three.js/blob/verifyscript-contracts/verification/threejs-formal-verification.md) has the inputs and ratings. The sections below work through five examples.

Three.js methods usually write their result into a vector you pass in, which avoids allocating a new object on every call. Most of the findings come from reusing an input as that destination: the method overwrites the vector while it is still reading it. Nothing throws and no value is unusual.

### The midpoint of 1 and 5 comes out as 4

`Line3.at` returns the point at a position along a segment. Storing the midpoint in the segment's own start is a natural way to shorten a line:

```js
import { Line3, Vector3 } from './src/Three.Core.js';

const a = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
console.log(a.at(0.5, new Vector3()).x); // 3
const b = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
console.log(b.at(0.5, b.start).x); // 4
```

**The error.** This is the upstream body of `at`, and the `Line3.at` part of the output when it is checked under the [example contract](#example-contract). The long source line is cut.

```js
return this.delta(target).multiplyScalar(t).add(this.start);
```

```console
$ npm run vsc -- check --isolated --float64 build/three/math/Line3.js
build/three/math/Line3.js:160:14  Postcondition failed
  160 | 	 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : …
      | 	            ^
  Counterexample  t = 1, this.end.x = 1, this.start.x = 1, this.end.y = 1, this.start.y = 1, this.end.z = 1, this.start.z = 1, alias.target.this.start = true
```

The useful part is `alias.target.this.start = true`: the target is the start. `delta(target)` writes `end - start` into the start, which is gone before `add(this.start)` reads it. In the counterexample the line runs from (1, 1, 1) to (1, 1, 1), and upstream returns (0, 0, 0).

**The correct behavior.** The midpoint is 3, whichever vector receives it. On the fork, `at` calls a method that reads each component before overwriting it, and it verifies for separate and shared targets alike:

```js
return target.lerpVectors(this.start, this.end, t);
```

### Reversing a segment collapses it

```js
const line = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
line.set(line.end, line.start);
console.log(line.start.x, line.end.x); // 5 5
```

**The contract.** `Line3.set` copies the two given vectors. On the fork:

```js
/**
 * @requires this.start !== this.end
 * @ensures result === this
 * @ensures Object.is( this.start.x, old( start.x ) )
 * @ensures Object.is( this.start.y, old( start.y ) )
 * @ensures Object.is( this.start.z, old( start.z ) )
 * @ensures Object.is( this.end.x, old( end.x ) )
 * @ensures Object.is( this.end.y, old( end.y ) )
 * @ensures Object.is( this.end.z, old( end.z ) )
 */
```

**The error.** The upstream body copies the start first:

```js
this.start.copy(start);
this.end.copy(end);
```

```console
$ npm run vsc -- check --isolated --float64 build/three/math/Line3.js
build/three/math/Line3.js:55:14  Postcondition failed
  55 | 	 * @ensures Object.is( this.end.x, old( end.x ) )
     | 	            ^
  Counterexample  start.x = 0, start.y = 1, start.z = 1, end.x = 1, end.y = 1, end.z = 1, alias.end.this.start = true
```

`alias.end.this.start = true` says that the incoming end is the line's current start. The first copy overwrites it, so the line's end gets `x = 0` instead of 1.

**The correct behavior.** `5 1`: each endpoint gets the value that its argument had when the method was called. The fork saves the incoming end before writing, and that version verifies:

```js
const x = end.x,
  y = end.y,
  z = end.z;

this.start.copy(start);
this.end.set(x, y, z);
```

### A large finite sweep never returns

`new EllipseCurve(0, 0, 1, 1, 0, 1e20).getPoint(0.5)` tried to [reduce the angle one turn at a time](https://github.com/bhouston/three.js/blob/verifyscript-contracts/src/extras/curves/EllipseCurve.js). At this magnitude, `1e20 - 2 * Math.PI === 1e20`. Neither this call nor its negative counterpart finished within 1.5 seconds in separate Node processes.

**The correct behavior.** Both calls return finite points. The fix on the fork ([#443](https://github.com/bhouston/three.js/pull/443), [#444](https://github.com/bhouston/three.js/pull/444)) uses a remainder and at most one addition, and it preserves full turns. For 13 turns the rounded product leaves a tiny positive remainder, which without that care puts the midpoint at X = 1 instead of −1 on the unit circle. Tests cover both signs, subtraction overflow, zero sweeps, full turns and nearby partial turns. The ellipse method remains outside the proof count.

### Parameters that only look optional

The Three.js documentation marked all nine arguments of `Matrix3.set` and all sixteen of `Matrix4.set` as optional. In JSDoc, the brackets around a name mean that a caller may leave the argument out. The method has no defaults and stores whatever it gets:

```js
const m = new Matrix3().set();
console.log(m.elements[0], m.determinant()); // undefined NaN
```

**The contract.** Each argument ends up in its element of the matrix. These are its first lines, with the original brackets:

```js
/**
 * @param {float64} [n11] - 1-1 matrix element.
 * @param {float64} [n12] - 1-2 matrix element.
 * ...
 * @requires this.elements.length === 9
 * @ensures result === this
 * @ensures Object.is( this.elements[ 0 ], n11 )
 * @ensures Object.is( this.elements[ 1 ], n21 )
 * ...
 */
```

**The error.** VerifyScript reads the brackets as they are written, so an argument can be `undefined`. The check fails at the first store:

```console
$ npm run vsc -- check --isolated --float64 build/three/math/Matrix3.js
build/three/math/Matrix3.js:114:13  Expected float64, got float64|undefined. Compare it with null or undefined first
  114 | 		te[ 0 ] = n11; te[ 1 ] = n21; te[ 2 ] = n31;
      | 		          ^
build/three/math/Matrix3.js:138:2  Unverified callee Matrix3.set
  138 | 	identity() {
      | 	^
```

Seven methods of `Matrix3` that call `set`, such as `identity` and `invert`, are rejected with `Unverified callee`, because their proofs depend on it.

**The correct behavior.** All nine arguments of `Matrix3.set` are required. The correction is merged into Three.js in [mrdoob/three.js#36146](https://github.com/mrdoob/three.js/pull/36146), together with the same mismatch in `Frustum.set`, `Audio.setPlaybackRate`, `OBB.set` and three methods of `NodeBuilder`. A separate issue remains in the constructors. For example, `new Matrix2(1)` supplies the first argument, which passes the constructor’s guard, but forwards three missing values to `set`. The revised documentation alone cannot establish the matrix proofs.

### A large divisor changes the remainder

The contract for `euclideanModulo` bounds the divisor to keep the intermediate sum exact.

```js
/**
 * @param {int} n
 * @param {int} m
 * @return {int} The Euclidean modulo.
 * @requires m > 0 && m <= 4503599627370496
 * @ensures 0 <= result && result < m
 * @ensures result === (n % m < 0 ? n % m + m : n % m)
 */
function euclideanModulo(n, m) {
  return ((n % m) + m) % m;
}
```

With `m` at most 2⁵², the sum in the middle is at most 2⁵³ − 1, the largest safe integer. Change the precondition to just `@requires m > 0` and VerifyScript reports `Unsafe integer arithmetic` for `n = 1` and `m = 9007199254740991`. The sum is still exactly representable for that input. Increasing `n` by one shows the first lost unit.

```js
import { MathUtils } from './src/Three.Core.js';

console.log(MathUtils.euclideanModulo(2, Number.MAX_SAFE_INTEGER)); // 1
```

The answer should be 2. The sum 9,007,199,254,740,993 rounds down to 9,007,199,254,740,992 before the second remainder. This happens on both the fork and unmodified Three.js.

## Why coverage stops here

VerifyScript proved contracts on **513 methods and accessors** in the [full source check](https://github.com/bhouston/verifyscript/actions/runs/53313121243). The [study inventory](https://github.com/bhouston/verifyscript/issues/3322) tracks 903. A failed contract can also prevent checks of methods that depend on it.

- `Material` reads `roughness` before a subclass sets it. VerifyScript can also block methods in unrelated classes that share the same base class ([#2349](https://github.com/bhouston/verifyscript/issues/2349)).
- A matrix constructor can pass `undefined` to a method that expects a number. This blocks checks that rely on the types of matrix elements.
- `BufferGeometry.copy` reads a dictionary of objects by key. VerifyScript cannot yet track the types of those entries through the copy ([#761](https://github.com/bhouston/verifyscript/issues/761)).
- A browser can round or reject a value written to a Web Audio object. The contract for `PositionalAudio.setRefDistance` would need to account for that behavior.

The study checks individual methods in isolation. It assumes that runtime values match their declared types. Some contracts also require distinct objects. For example, `Line3.set` requires the segment’s endpoints to be different vectors.
