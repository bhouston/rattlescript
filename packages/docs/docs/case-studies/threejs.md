---
title: Formal Verification of Three.js
sidebar_label: Three.js
---

# Formal Verification of Three.js

[Three.js](https://github.com/mrdoob/three.js) is a JavaScript library for rendering 3D scenes in a browser. We used VerifyScript to formally check contracts on **920 functions and methods** and found **10 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/three.js.git
cd three.js
npm ci
npm run verify
```

## Example contract

`Line3.at` writes a point on a line segment into a vector supplied by the caller. Halfway from 1 to 5, the x-coordinate should be 3, even if the caller uses the starting point as the output vector.

The x-coordinate clause in [Line3.js](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/Line3.js) uses `old(...)` to read the endpoints as they were before the call.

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

We reproduced the ten findings through the public API of [unmodified Three.js](https://github.com/mrdoob/three.js/tree/dev). The [study branch](https://github.com/bhouston/three.js/tree/verifyscript-case-study) adds contracts to the original implementations. The table includes findings from running examples and checking the documentation. A single verification run can produce several diagnostics for one mistake, and some findings have no corresponding diagnostic.

Many methods write into a vector provided by the caller to avoid allocating a new one. We compared using a fresh vector with reusing an input. Our contracts allow reuse unless they explicitly require separate objects. A caller who always provides a fresh vector avoids these particular failures.

### The midpoint of 1 and 5 comes out as 4

`Line3.at` returns the point at a position along a segment. Storing the midpoint in the segment's own start is a natural way to shorten a line.

```js
import { Line3, Vector3 } from './src/Three.Core.js';

const a = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
console.log(a.at(0.5, new Vector3()).x); // 3
const b = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
console.log(b.at(0.5, b.start).x); // 4
```

**The error.** The [implementation of `at`](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/Line3.js) computes the difference in the target vector.

```js
return this.delta(target).multiplyScalar(t).add(this.start);
```

When the target is the start, `delta` overwrites 1 with 4. The next step halves 4 to get 2. The addition reads the same vector again and adds 2 instead of the original 1.

VerifyScript also finds this problem for a segment with both endpoints at (1, 1, 1). In the counterexample, `alias.target.this.start = true` means that the target and start are the same object. At `t = 1`, the method returns (0, 0, 0) instead of the endpoint.

**The correct behavior.** The midpoint in the example should be 3 with either target. To compute it, the method must read the original coordinates before overwriting them.

### Reversing a segment collapses it

```js
import { Line3, Vector3 } from './src/Three.Core.js';

const line = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
line.set(line.end, line.start);
console.log(line.start.x, line.end.x); // 5 5
```

**The contract.** `Line3.set` copies the two given vectors. Its endpoints must be separate objects, but a caller can pass those same objects in reverse order.

```js
/**
 * @requires this.start !== this.end
 * @ensures Object.is( this.start.x, old( start.x ) )
 * @ensures Object.is( this.end.x, old( end.x ) )
 */
```

**The error.** The method copies the start first.

```js
this.start.copy(start);
this.end.copy(end);
```

VerifyScript reports `alias.end.this.start = true`. The incoming end is the current start. The first copy overwrites it, so the second copy reads 5 instead of 1.

**The correct behavior.** The line should run from 5 to 1. Saving the coordinates of the incoming end before the first copy would preserve both values.

### A scene loses a subtree

Moving an object under one of its descendants creates a cycle. The [`add` method](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/core/Object3D.js) removes `a` from the root before adding it to `b`. A traversal from `a` now visits the same two objects until the stack overflows.

```js
import { Object3D } from './src/Three.Core.js';

const [root, a, b] = [new Object3D(), new Object3D(), new Object3D()];
root.add(a);
a.add(b);
b.add(a);
console.log(root.children.length, a.parent === b, b.parent === a); // 0 true true
```

The last call should leave the tree intact. This example checks the links directly, so it never starts the recursive traversal.

### A Bézier track plays the wrong value

The [Bézier interpolant](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/interpolants/BezierInterpolant.js) searches for the point on a curve that corresponds to the playback time. Here both time handles sit at the first key. The elapsed fraction is the cube of the curve parameter, so we can compute the expected value with a cube root.

```js
import { AnimationClip, AnimationMixer, InterpolateBezier, NumberKeyframeTrack, Object3D } from './src/Three.Core.js';

const key = 0.9999;
const track = new NumberKeyframeTrack('.position[x]', [key, key + 1], [0, 100], InterpolateBezier);
track.settings = {
  outTangents: new Float32Array([key, 100 / 3, 0, 0]),
  inTangents: new Float32Array([0, 0, key, 200 / 3]),
};
const object = new Object3D();
const mixer = new AnimationMixer(object);
mixer.clipAction(new AnimationClip('move', 2, [track])).play();
for (let i = 0; i < 60; i++) mixer.update(1 / 60);
const fraction = (mixer.time - track.times[0]) / (track.times[1] - track.times[0]);
console.log(object.position.x, 100 * Math.cbrt(fraction)); // about 6.44 and 4.64
```

Near the first key, the time curve is nearly flat. The search stops while the difference in value is still large. We found this with a synthetic animation track.

### A large finite sweep never returns

`new EllipseCurve(0, 0, 1, 1, 0, 1e20).getPoint(0.5)` [reduces the angle one turn at a time](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/extras/curves/EllipseCurve.js). At this magnitude, `1e20 - 2 * Math.PI === 1e20`. The loop never makes progress. We ran the positive and negative cases in separate Node processes and stopped both after 1.5 seconds.

**The correct behavior.** Each call should return a finite point. Reducing the sweep also has to preserve complete turns. For 13 turns on the unit circle, the midpoint has x-coordinate −1. A tiny positive remainder from floating-point division can put it near 1 instead. This is a runtime finding. The study has no postcondition on `EllipseCurve.getPoint`.

### Parameters that only look optional

The Three.js documentation marked all nine arguments of `Matrix3.set` and all sixteen of `Matrix4.set` as optional. In JSDoc, the brackets around a name mean that a caller may leave the argument out. The method has no defaults and stores whatever it gets.

```js
import { Matrix3 } from './src/Three.Core.js';

const m = new Matrix3().set();
console.log(m.elements[0], m.determinant()); // undefined NaN
```

**The contract.** Each argument goes into its corresponding matrix element. The [annotated method](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/Matrix3.js) requires all nine numbers. The first column starts with these two clauses.

```js
/**
 * @ensures Object.is( this.elements[ 0 ], n11 )
 * @ensures Object.is( this.elements[ 1 ], n21 )
 */
```

**The error.** The original brackets allowed callers to omit arguments. Reading a missing element during a determinant calculation gives `NaN`.

**The correct behavior.** Callers must pass all nine arguments. The [documentation correction](https://github.com/mrdoob/three.js/pull/36146) covers this and the other affected methods in the table.

VerifyScript points to a separate problem in the constructor. `new Matrix3(1)` passes the check that the first argument is defined. The constructor forwards all nine arguments to `set`, so eight missing values enter an array declared to hold numbers. This prevents proofs that rely on the element type.

### Rounding and overflow change interpolation

These calls exercise the original [math utilities](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/MathUtils.js) and [vector interpolation](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/Vector3.js) directly.

```js
import { MathUtils, Vector3 } from './src/Three.Core.js';

console.log(MathUtils.smootherstep(0.999999, 0, 1)); // 1.0000000000000018
console.log(new Vector3(1e16, 0, 0).lerp(new Vector3(1, 0, 0), 1).x); // 0
console.log(MathUtils.inverseLerp(-1e308, 1e308, 0)); // 0
```

Rounding puts the first result just above the upper bound of 1. The second call should return the endpoint 1, but subtracting `1e16` from 1 loses the unit. The third call should give 0.5 at the midpoint. The distance between the endpoints overflows to infinity before division.

### A large divisor changes the remainder

The [implementation of `euclideanModulo`](https://github.com/bhouston/three.js/blob/verifyscript-case-study/src/math/MathUtils.js) computes `((n % m) + m) % m`. Adding the divisor makes a negative remainder positive. For a large positive divisor, that same addition can lose a unit.

```js
import { MathUtils } from './src/Three.Core.js';

console.log(MathUtils.euclideanModulo(2, Number.MAX_SAFE_INTEGER)); // 1
```

The answer should be 2. The sum 9,007,199,254,740,993 rounds down to 9,007,199,254,740,992 before the second remainder. The study found this by testing integer bounds. The annotated source has no postcondition on this function.

## Why coverage stops here

VerifyScript proved contracts on **462 functions and methods** out of 5,725 declarations under `src`. The command reported 239 diagnostics and 84 unchecked items. It exits with status 1 because some contracts fail or cannot be checked. Open `coverage/verifyscript/index.html` to see which declarations verified.

Checking `Info.reset` alongside a curve class that also has a `points` field blocks a proof that succeeds in isolation ([#4341](https://github.com/bhouston/verifyscript/issues/4341)). The solver also runs out of memory on two `SphericalHarmonics3` contracts ([#4342](https://github.com/bhouston/verifyscript/issues/4342)).

The [root configuration](https://github.com/bhouston/three.js/blob/verifyscript-case-study/verify.config.js) discovers annotated source files under `src`. Across 209 files, 48 functions, 775 methods and 97 accessors have postconditions. The command checks methods in isolation with 64-bit floating-point arithmetic and assumes runtime values match their declared types.

The check can stop before it reaches a postcondition. For example, a matrix constructor can pass missing arguments to `set`. A read during material construction can also block checks in related classes ([#2349](https://github.com/bhouston/verifyscript/issues/2349)). The [study issue](https://github.com/bhouston/verifyscript/issues/3322) tracks these limits.
