---
title: Verifying Three.js with VerifyScript
sidebar_label: Three.js
---

# Verifying Three.js with VerifyScript

[Three.js](https://github.com/mrdoob/three.js) is a JavaScript library for rendering 3D scenes in a browser. Its math classes often let callers reuse an object to store the result. We verified contracts on **908 of 3,909 eligible declarations** (23.2%), including 381 of the 541 functions and methods in `src/math` (70.4%), and found 50 methods that give a wrong result when an object is used twice in one call.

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

The two rows on shared objects, the scene graph and the Bézier track take ordinary numbers. The rows on lost endpoints, overflow and large integers take extreme ones. We ran every case against [unmodified Three.js](https://github.com/mrdoob/three.js/tree/dev), once with separate objects and once with a shared one where that applies. The maintainers may not consider each case a bug, since a library can ask for a separate target. The [full report](https://github.com/bhouston/three.js/blob/proofscript-math/verification/threejs-formal-verification.md) has the inputs and ratings. The sections below work through five examples.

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

**The contract.** A contract can refer to a value before the call with `old(...)`. This is the `x` clause of `Line3.at` on the fork. The `y` and `z` clauses match it.

```js
/**
 * @ensures result === target
 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : t === 1 ? old( this.end.x ) : old( this.start.x ) + ( old( this.end.x ) - old( this.start.x ) ) * t )
 */
```

In words: the answer is computed from the line as it was when the method was called. Nothing in the contract mentions sharing. VerifyScript considers whether any of the objects might be the same one.

**The error.** This is the upstream body of `at`, and the `Line3.at` part of the output when it is checked under that contract. The long source line is cut.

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

`new EllipseCurve(0, 0, 1, 1, 0, 1e20).getPoint(0.5)` tried to [reduce the angle one turn at a time](https://github.com/bhouston/three.js/blob/proofscript-math/src/extras/curves/EllipseCurve.js). At this magnitude, `1e20 - 2 * Math.PI === 1e20`. Neither this call nor its negative counterpart finished within 1.5 seconds in separate Node processes.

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

**The correct behavior.** The code is right for every caller in the library, and the documentation was wrong. Without the brackets, the contract verifies, and so do the seven methods. The correction is merged into Three.js in [mrdoob/three.js#36146](https://github.com/mrdoob/three.js/pull/36146), together with the same mismatch in `Frustum.set`, `Audio.setPlaybackRate`, `OBB.set` and three methods of `NodeBuilder`. The matrix constructors keep their optional arguments, because they test whether the first one is there.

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

## Shared inputs to try in Node

Six of the methods read an array of objects while writing into one of its elements, or copy between objects that share parts. Run this example from the root of unmodified [Three.js](https://github.com/mrdoob/three.js/tree/dev) or of the fork.

```js
import { Box2, Box3, Frustum, Sphere, SphericalHarmonics3, Triangle, Vector3 } from './src/Three.Core.js';

const s = new Sphere();
s.setFromPoints([s.center, new Vector3(4, 2, 0), new Vector3(2, 4, 0)]);
console.log(s.radius, s.containsPoint(new Vector3())); // 2 false

for (const Box of [Box2, Box3]) {
  const box = new Box();
  box.min.setScalar(1);
  box.max.setScalar(5);
  box.setFromPoints([box.min, box.max]);
  console.log(box.min.x, box.max.x); // Infinity Infinity
}

const t = new Triangle(new Vector3(1, 0, 0), new Vector3(5, 0, 0), new Vector3(0, 1, 0));
t.setFromPointsAndIndices([t.a, t.b, t.c], 1, 0, 2);
console.log(t.a.x, t.b.x, t.getArea()); // 5 5 0

const f = new Frustum();
f.planes[0].constant = 1;
f.planes[1].constant = 5;
f.copy(new Frustum(f.planes[1], f.planes[0]));
console.log(f.planes[0].constant, f.planes[1].constant); // 5 5

const sh = new SphericalHarmonics3();
const c = sh.coefficients;
c[0].x = 1;
c[1].x = 5;
sh.set([c[1], c[0], ...c.slice(2)]);
console.log(c[0].x, c[1].x); // 5 5
```

- **Sphere.** The new center is (2, 2, 0). Storing it erases the origin from the list before the radius is computed. The sphere misses the original first point, which is √8 away.
- **Both boxes.** Clearing the bounds also clears the input points. The bounds should still be 1 and 5.
- **Triangle, frustum and spherical harmonics.** Each swap should give 5 and 1. The first copy destroys the second source. The triangle loses its entire area of 2.

Pass copies of the points, planes or coefficients to preserve their original values.

## Where the contracts and fixes are

The contracts and the fixes are on the fork, [bhouston/three.js](https://github.com/bhouston/three.js/tree/proofscript-math), branch `proofscript-math`. The [expanded contracts](https://github.com/bhouston/three.js/pull/449) are part of the branch and leave the implementation unchanged.

- **Fixed on the fork:** `Line3.at`, `Line3.set` and most other methods with a shared input and output. The [report](https://github.com/bhouston/three.js/blob/proofscript-math/verification/threejs-formal-verification.md) says for each finding whether the fork fixes it.
- **Open on the fork:** the error of `BezierInterpolant.evaluate` near a flat time handle, `Object3D.add` with an ancestor as the child, and many of the cases with extreme numbers.
- **Patches against the original code,** without contracts, are pull requests on the fork: [#395](https://github.com/bhouston/three.js/pull/395) for `Line3`, [#396](https://github.com/bhouston/three.js/pull/396) for `Ray`, [#397](https://github.com/bhouston/three.js/pull/397) for `BezierInterpolant` and [#378](https://github.com/bhouston/three.js/pull/378) for the other shared vectors.

### Which changes reached Three.js?

The upstream project merged the [optional parameter corrections](https://github.com/mrdoob/three.js/pull/36146) from the work in [#425](https://github.com/bhouston/three.js/pull/425) and [#427](https://github.com/bhouston/three.js/pull/427). The maintainer of the fork decides which other changes to submit upstream.

| Change                                                          | Status on the fork                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| Required `frame` and texture options                            | [Merged in #427](https://github.com/bhouston/three.js/pull/427)   |
| Nullable return values and string types for update methods      | [Merged in #434](https://github.com/bhouston/three.js/pull/434)   |
| Default for the storage texture store node                      | [Proposed in #431](https://github.com/bhouston/three.js/pull/431) |
| Constructor initialization and getter rewrites for verification | [Merged in #432](https://github.com/bhouston/three.js/pull/432)   |

The getter rewrite changes what subclasses can observe. For example, overriding `clearcoat` no longer changes `useClearcoat`. Keep this separate from the documentation corrections when preparing an upstream patch. [Issue #871](https://github.com/bhouston/verifyscript/issues/871) records the individual findings and reproductions.

## How it was integrated

[PR #447](https://github.com/bhouston/three.js/pull/447) shows the contracts, fixes and regression tests together. Three.js is plain JavaScript. The study uses JSDoc for types and contracts.

- **Contracts.** The fork's `src` has 3,268 `@ensures` and 689 `@requires` lines, next to the existing JSDoc of each method.
- **Number types.** `{number}` in the JSDoc of a checked method became `{float64}`, or a narrower type such as `{int}` or `{uint32}`.
- **The check.** `vsc check --isolated --float64` checks the annotated functions and methods of a JavaScript file. `npm run check` in the fork’s `verification` directory checks the whole study.

The code changes where the fork fixes a finding. [One rewrite](https://github.com/bhouston/three.js/pull/432) supports proofs for 21 functions.

Of the 908, 430 are among the 3,178 functions and methods outside math, and 97 among the 190 accessors. Constructors, static members and members with computed names are not counted.

The separate check of the static method `LoaderUtils.extractUrlBase` verifies that a URL without a slash yields `./` and that any other URL retains its prefix through the last slash. It falls outside the inventory.

## What the contracts guarantee

- **Spherical harmonics.** For `add`, `addScaledSH` and `lerp`, each of the nine output vectors must match the componentwise calculation on the original coefficients. Both arrays must have nine entries. A destination must be distinct from every later input and destination so that updates cannot erase values needed later.
- **Ray distance.** For finite origins, points and projected coordinates, `Ray.distanceSqToPoint` must return a nonnegative squared distance. The formula uses the origin for a point behind the ray and the projection otherwise.
- **Plane projection.** `Vector3.projectOnPlane` subtracts the component along the plane normal. A normal with zero squared length contributes a zero vector. The normal’s components must be free of NaNs.
- **Projection conversions.** For each of the [two conversions](https://github.com/bhouston/three.js/pull/440/files), the contract checks all 16 matrix entries against the original matrix.
- **`fromArray`.** [Five contracts](https://github.com/bhouston/three.js/pull/441/files) cover any valid offset in a large enough array. For example, `Vector3.fromArray([9, 1, 2, 3], 1)` must read 1, 2 and 3.
- **Line curves.** [Six contracts](https://github.com/bhouston/three.js/pull/443/files) cover `getPointAt`, `getTangent` and `getTangentAt` on the 2D and 3D line curves. The wrappers require a supplied target. The tangent contracts compare each component with the normalized difference of the original endpoints.

## Run it yourself

On the [study branch](https://github.com/bhouston/three.js/tree/proofscript-math), run `npm ci` and `npm run verify` to check `Line3.js`.

For the full study, run these commands from the root of the [fork](https://github.com/bhouston/three.js/tree/proofscript-math).

```sh
cd verification
npm ci
npm test
npm run check
```

The example verifies twelve methods of `Line3`. To see a failure, replace the body of `at` or `set` in a temporary copy of the source with the upstream body above or put the brackets back in `Matrix3.js`, then check the copy with `npm run vsc -- check --isolated --float64 path/to/Line3.js`.

## Limits to further coverage

The 3,001 remaining eligible declarations include most of the code outside math. Isolated checking cannot resolve the static and instance versions of `Triangle.getNormal` and `Triangle.isFrontFacing` that share a name. The solver also ran out of resources on the square root in `Ray.distanceToPoint`.

These checks establish properties of individual declarations. Rendering correctness and the frequency of these failures in real applications remain unknown. Many findings need an unusual shared object or extreme numbers.

### What a proof means here

- **The contracts were written for this project, not inferred by VerifyScript.** Upstream Three.js has none of them.
- **Many contracts restate the formula.** The contract for `addVectors` says that `x` is the sum of the two `x` values. Such a proof shows that the original inputs are used, even when objects are shared. It does not show that the formula is the right one.
- **Some proofs need extra conditions.** Several require distinct objects. `Line3.set`, for example, requires its own start and end to be different vectors.
- **The arithmetic is modeled.** Rounding, NaN and infinities follow 64-bit floating point. Square root is assumed to be correctly rounded, and the study uses abstract sine and cosine. It does not assume [small-angle accuracy on a particular runtime](../numbers.md#small-angles-on-a-known-runtime).
- **The object model is simplified.** Getters that only return an expression over fields are expanded. A getter that first computes a local constant needs a [checked contract](../classes/accessors.md). The model assumes that there are no proxies, that code in other modules does not replace methods or redefine fields, and that callbacks behave as declared.

To try shared objects at runtime on your own code, `vsc explore-aliases` runs a fixture in Node and tries pairs of its objects as one shared object. See [Explore aliases at runtime](../verification.md#explore-aliases-at-runtime).
