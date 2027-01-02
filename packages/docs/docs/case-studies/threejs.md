---
title: Formal Verification of Three.js
sidebar_label: Three.js
---

# Formal Verification of Three.js

[Three.js](https://github.com/mrdoob/three.js) is a JavaScript library for rendering 3D scenes in a browser. Its math classes often let callers reuse an object to store the result. The [study inventory](https://github.com/bhouston/three.js/blob/verifyscript-contracts/verification/scripts/three-baseline.txt) tracks **903 of 3,909 eligible declarations**. The batch review verifies **688** of those declarations. The fork’s own check verifies **682** and fails its coverage requirement. We found 50 methods that give a wrong result when an object is used twice in one call.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 903 inventory entries in the batch review

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               688 |                23 |             18 |     5 |       642 |     215 |

The [batch review](https://github.com/bhouston/verifyscript/blob/next/scripts/extra-reviews.ts) takes three files at a time in inventory order. Of the 215 missing entries, 25 verify when checked one file at a time and 190 still do not. The table counts only the batch results. The 642 undecided entries all verified, but the review could not determine how tightly their contracts constrain the result.

The [fork’s check](https://github.com/bhouston/three.js/blob/verifyscript-contracts/verification/scripts/check-three.ts) groups annotated math files separately from the rest of the source. Both runs verify 679 of the same entries. Nine more verify only in the batch review and three only in the fork’s check. For example, `EventNode.isCacheable` verifies in the fork’s check but encounters a constructor diagnostic when the review includes `CubeMapNode.js` in the same batch. The [inventory investigation](https://github.com/bhouston/verifyscript/issues/3322) tracks these dependencies.

## Run it yourself

The [study branch](https://github.com/bhouston/three.js/tree/verifyscript-contracts) pins the verifier in its private verification package. The full regression baseline remains in place.

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/three.js.git
cd three.js/verification
npm ci --ignore-scripts
npm test
npm run vsc -- check --no-config --isolated --float64 ../src/math/Line3.js
npm run check
```

All 43 tests passed. The single-file command verifies 11 of the 12 tracked methods of `Line3`, including `at` and `set`. It rejects `applyMatrix4` because the `Matrix4` constructor can pass omitted arguments into `set`. The [full check](https://github.com/bhouston/verifyscript/actions/runs/53258734974) reports 221 missing entries and exits with an error. It also prints a success for the static method `LoaderUtils.extractUrlBase`, which the inventory excludes.

The failed inventory check prevents the script from running its second stage. Running `npx tsx scripts/check-three-regressions.ts` separately stops at `Sphere.containsPoint`. The proposed geometric bound has a concrete counterexample, but an earlier matrix diagnostic hides it in the [property suggestion result](https://github.com/bhouston/verifyscript/issues/4254).

For a negative control, replace the body of `at` or `set` in a temporary copy of the source with the upstream body [below](#bugs-found), then repeat the single-file command. Keep sibling files in their original relative locations.

## Example contract

A contract can refer to a value before the call with `old(...)`. This is the `x` clause of `Line3.at` on the fork. The `y` and `z` clauses match it.

```js
/**
 * @ensures result === target
 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : t === 1 ? old( this.end.x ) : old( this.start.x ) + ( old( this.end.x ) - old( this.start.x ) ) * t )
 */
```

For a segment from 1 to 5 on the x-axis, the midpoint must be 3 even when the caller stores it in `this.start`. The `old(...)` expressions preserve the original coordinates in the calculation. VerifyScript checks whether the result holds when the target is one of the endpoints.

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

The contracts and the fixes are on the fork, [bhouston/three.js](https://github.com/bhouston/three.js/tree/verifyscript-contracts), branch `verifyscript-contracts`. The [expanded contracts](https://github.com/bhouston/three.js/pull/449) are part of the branch and leave the implementation unchanged.

- **Fixed on the fork:** `Line3.at`, `Line3.set` and most other methods with a shared input and output. The [report](https://github.com/bhouston/three.js/blob/verifyscript-contracts/verification/threejs-formal-verification.md) says for each finding whether the fork fixes it.
- **Open on the fork:** the error of `BezierInterpolant.evaluate` near a flat time handle, `Object3D.add` with an ancestor as the child, and many of the cases with extreme numbers.
- **Patches against the original code,** without contracts, are pull requests on the fork: [#395](https://github.com/bhouston/three.js/pull/395) for `Line3`, [#396](https://github.com/bhouston/three.js/pull/396) for `Ray`, [#397](https://github.com/bhouston/three.js/pull/397) for `BezierInterpolant` and [#378](https://github.com/bhouston/three.js/pull/378) for the other shared vectors.

### Which changes reached Three.js?

The upstream project merged the [optional parameter corrections](https://github.com/mrdoob/three.js/pull/36146), which were prepared in [#426](https://github.com/bhouston/three.js/pull/426). The maintainer of the fork decides which other changes to submit upstream.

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

The inventory tracks 381 of the 541 functions and methods in `src/math`, 425 of the 3,178 outside math and 97 of the 190 accessors. The batch review verifies 304 math entries, 340 outside math and 44 accessors. The fork’s check verifies 304, 335 and 43 respectively. Constructors, static members and members with computed names are excluded.

The separate check of the static method `LoaderUtils.extractUrlBase` verifies that a URL without a slash yields `./` and that any other URL retains its prefix through the last slash. It falls outside the inventory.

## What the contracts specify

- **Spherical harmonics.** For `add`, `addScaledSH` and `lerp`, each of the nine output vectors must match the componentwise calculation on the original coefficients. Both arrays must have nine entries. A destination must be distinct from every later input and destination so that updates cannot erase values needed later.
- **Ray distance.** For finite origins, points and projected coordinates, `Ray.distanceSqToPoint` must return a nonnegative squared distance. The formula uses the origin for a point behind the ray and the projection otherwise.
- **Plane projection.** `Vector3.projectOnPlane` subtracts the component along the plane normal. A normal with zero squared length contributes a zero vector. The normal’s components must be free of NaNs.
- **Projection conversions.** For each of the [two conversions](https://github.com/bhouston/three.js/pull/440/files), the contract compares all 16 matrix entries with the original matrix. Both conversions are among the missing proofs.
- **`fromArray`.** [Five contracts](https://github.com/bhouston/three.js/pull/441/files) cover any valid offset in a large enough array. For example, `Vector3.fromArray([9, 1, 2, 3], 1)` must read 1, 2 and 3.
- **Line curves.** [Six contracts](https://github.com/bhouston/three.js/pull/443/files) cover `getPointAt`, `getTangent` and `getTangentAt` on the 2D and 3D line curves. The wrappers require a supplied target. The tangent contracts compare each component with the normalized difference of the original endpoints.

## Why coverage stops here

Three.js writes its types in comments for its documentation, and no compiler checks them. Many parameters and fields have no type, and many files name a class that they do not import. VerifyScript needs both, so types would extend coverage the most. We added the missing types and imports in a copy of the code to find out where these functions stop after that. The first row counts the ones that still stop at a type.

The table covers the 3,006 eligible declarations outside the tracked inventory. Each appears under its first blocker. The 215 missing review entries are separate from these rows.

In targeted checks of `Matrix2.js` and the batches containing `Material.js` and `UniformsGroup.js`, `--modular` gave the same results as the regular check. Adding both `--assume-stable-globals` and `--assume-no-external-aliasing` also left the diagnostics in place. Neither assumption applies to a constructor that reads a field too early or supplies an omitted argument.

| Limitation                                                                                                                                                                                                                                       | Functions | Example                             | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No type in the source, or one that says too little or does not fit: a parameter, a result or a field without a type, the type `Object`, a field that holds `null` although its type leaves it out, and calls of methods that only a subclass has | 592       | `AnimationAction.reset`             | [by design](../classes/isolated.md#check-a-read-only-method), [#2301](https://github.com/bhouston/verifyscript/issues/2301)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Parameters and results of the type `any`, a union, a list of `Object`, an object whose fields are objects, or a class with a type argument, such as `Node<vec4>`                                                                                 | 463       | `Curve.computeFrenetFrames`         | [#2264](https://github.com/bhouston/verifyscript/issues/2264), [#2559](https://github.com/bhouston/verifyscript/issues/2559), [#2611](https://github.com/bhouston/verifyscript/issues/2611), [#2634](https://github.com/bhouston/verifyscript/issues/2634), [#2869](https://github.com/bhouston/verifyscript/issues/2869), [#2911](https://github.com/bhouston/verifyscript/issues/2911), [#2962](https://github.com/bhouston/verifyscript/issues/2962), [#2963](https://github.com/bhouston/verifyscript/issues/2963), [#3042](https://github.com/bhouston/verifyscript/issues/3042), [#3043](https://github.com/bhouston/verifyscript/issues/3043), [#3045](https://github.com/bhouston/verifyscript/issues/3045)                                                                                                                                                                                                                                                           |
| Lists of instances in a loop, dictionaries, maps and typed arrays in fields, and array parameters that a function changes                                                                                                                        | 324       | `BufferAttribute.copyAt`            | [#761](https://github.com/bhouston/verifyscript/issues/761), [#2035](https://github.com/bhouston/verifyscript/issues/2035), [#2462](https://github.com/bhouston/verifyscript/issues/2462), [#2609](https://github.com/bhouston/verifyscript/issues/2609), [#2681](https://github.com/bhouston/verifyscript/issues/2681), [#2683](https://github.com/bhouston/verifyscript/issues/2683), [#2716](https://github.com/bhouston/verifyscript/issues/2716), [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2953](https://github.com/bhouston/verifyscript/issues/2953), [#2957](https://github.com/bhouston/verifyscript/issues/2957), [#2975](https://github.com/bhouston/verifyscript/issues/2975), [#3047](https://github.com/bhouston/verifyscript/issues/3047), [#3048](https://github.com/bhouston/verifyscript/issues/3048), [#3049](https://github.com/bhouston/verifyscript/issues/3049), [#3050](https://github.com/bhouston/verifyscript/issues/3050) |
| Calls of a function that is not verified for one of the other reasons                                                                                                                                                                            | 301       | `AnimationAction.fadeIn`            | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| No limitation: VerifyScript can check these functions, some of them with a precondition, and they have no contract yet. 93 of them have an empty body                                                                                            | 231       | `Audio.getOutput`                   | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Shared scratch vectors and other instances in module constants, static constants, and default values that read a constant, a field or a new object                                                                                               | 211       | `BufferAttribute.applyMatrix3`      | [#2216](https://github.com/bhouston/verifyscript/issues/2216), [#2284](https://github.com/bhouston/verifyscript/issues/2284), [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2532](https://github.com/bhouston/verifyscript/issues/2532), [#2970](https://github.com/bhouston/verifyscript/issues/2970), [#3051](https://github.com/bhouston/verifyscript/issues/3051)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Optional values other than instances in a field, `let` without a first value, `switch` in a method, `new` with a class that an expression selects, and `return` with a call that has no result                                                   | 167       | `Ray.intersectBox`                  | [#2265](https://github.com/bhouston/verifyscript/issues/2265), [#2615](https://github.com/bhouston/verifyscript/issues/2615), [#2802](https://github.com/bhouston/verifyscript/issues/2802), [#2849](https://github.com/bhouston/verifyscript/issues/2849), [#2912](https://github.com/bhouston/verifyscript/issues/2912), [#2973](https://github.com/bhouston/verifyscript/issues/2973), [#3039](https://github.com/bhouston/verifyscript/issues/3039), [#3052](https://github.com/bhouston/verifyscript/issues/3052), [#3053](https://github.com/bhouston/verifyscript/issues/3053), [#3054](https://github.com/bhouston/verifyscript/issues/3054)                                                                                                                                                                                                                                                                                                                          |
| Object literals in methods, and object patterns with several objects or in the parameters of a method                                                                                                                                            | 149       | `PerspectiveCamera.setViewOffset`   | [#2864](https://github.com/bhouston/verifyscript/issues/2864), [#3028](https://github.com/bhouston/verifyscript/issues/3028), [#3044](https://github.com/bhouston/verifyscript/issues/3044), [#3046](https://github.com/bhouston/verifyscript/issues/3046)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Functions as parameters, in fields, in lists of listeners and as results, among them the functions of the shading language                                                                                                                       | 116       | `EventDispatcher.dispatchEvent`     | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2696](https://github.com/bhouston/verifyscript/issues/2696), [#2697](https://github.com/bhouston/verifyscript/issues/2697)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Methods that other code replaces or defines as a field, or that a subclass overrides                                                                                                                                                             | 91        | `ReferenceBaseNode.updateReference` | [by design](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Objects of WebGL, WebGPU, Web Audio and the DOM, and `performance.now`                                                                                                                                                                           | 75        | `PositionalAudio.setRefDistance`    | [by design](../verification.md) for writes to a browser object, [#2713](https://github.com/bhouston/verifyscript/issues/2713), [#3062](https://github.com/bhouston/verifyscript/issues/3062)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Fields that share their name with a field of another class, and fields whose type is written in place                                                                                                                                            | 68        | `BufferGeometry.setDrawRange`       | [#3040](https://github.com/bhouston/verifyscript/issues/3040), [#3041](https://github.com/bhouston/verifyscript/issues/3041), [#3061](https://github.com/bhouston/verifyscript/issues/3061)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Accessors with statements or with a setter that a method uses, and a static method and a method with the same name                                                                                                                               | 64        | `Triangle.getNormal`                | [#2833](https://github.com/bhouston/verifyscript/issues/2833), [#2910](https://github.com/bhouston/verifyscript/issues/2910), [#3055](https://github.com/bhouston/verifyscript/issues/3055)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Asynchronous methods whose result is an object or a `Promise` without a type                                                                                                                                                                     | 53        | `ObjectLoader.loadAsync`            | [#2597](https://github.com/bhouston/verifyscript/issues/2597)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| New objects of a class with a base class in another file that has no constructor, with code before `super`, or with an array literal or a new object as the first value of a field                                                               | 50        | `Camera.clone`                      | [#2304](https://github.com/bhouston/verifyscript/issues/2304), [#3056](https://github.com/bhouston/verifyscript/issues/3056), [#3057](https://github.com/bhouston/verifyscript/issues/3057), [#3058](https://github.com/bhouston/verifyscript/issues/3058), [#3059](https://github.com/bhouston/verifyscript/issues/3059), [#3060](https://github.com/bhouston/verifyscript/issues/3060)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `arguments`, `for...in`, `delete`, `bind` and the `Array` constructor                                                                                                                                                                            | 35        | `AnimationObjectGroup.add`          | By design for [`arguments`](../supported/older-javascript.md#arguments), [`for...in`](../supported/older-javascript.md#for-in), [`delete`](../supported/older-javascript.md#delete), [`bind`](../supported/older-javascript.md#call-apply-and-bind) and [arrays with holes](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Constructors that leave a field without a value or read one before they set it, and classes that use such a class                                                                                                                                | 16        | `Renderer._onCanvasTargetResize`    | By design, [#2349](https://github.com/bhouston/verifyscript/issues/2349)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The scope of this study leaves out 540 constructors, 271 static members and members with a computed name, and 1,545 functions inside another function or a value. Most of the last group need support for closures ([#491](https://github.com/bhouston/verifyscript/issues/491)).

`Triangle.getNormal` and `Triangle.isFrontFacing` are in the row about accessors, because `Triangle` has a static method and a method with each of these names. `PositionalAudio.setRefDistance` and three similar methods have contracts. They write to a `PannerNode`, and a browser can round or reject the value, so the contract about the field after the write does not verify. `BufferGeometry.setDrawRange` also has a contract. `BufferAttribute` declares a narrower type for its own field `count`, and VerifyScript applies it to the draw range too.

These checks establish properties of individual declarations. Rendering correctness and the frequency of these failures in real applications remain unknown. Many findings need an unusual shared object or extreme numbers.

### What a proof means here

- **The contracts were written for this project, not inferred by VerifyScript.** Upstream Three.js has none of them.
- **Many contracts restate the formula.** The contract for `addVectors` says that `x` is the sum of the two `x` values. Such a proof shows that the original inputs are used, even when objects are shared. It does not show that the formula is the right one.
- **Some proofs need extra conditions.** Several require distinct objects. `Line3.set`, for example, requires its own start and end to be different vectors.
- **The arithmetic is modeled.** Rounding, NaN and infinities follow 64-bit floating point. Square root is assumed to be correctly rounded, and the study uses abstract sine and cosine. It does not assume [small-angle accuracy on a particular runtime](../numbers.md#small-angles-on-a-known-runtime).
- **The object model is simplified.** Getters that only return an expression over fields are expanded. A getter that first computes a local constant needs a [checked contract](../classes/accessors.md). The model assumes that there are no proxies, that code in other modules does not replace methods or redefine fields, and that callbacks behave as declared.

To try shared objects at runtime on your own code, `vsc explore-aliases` runs a fixture in Node and tries pairs of its objects as one shared object. See [Explore aliases at runtime](../verification.md#explore-aliases-at-runtime).
