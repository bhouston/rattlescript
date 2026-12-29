---
title: Verifying Three.js with VerifyScript
sidebar_label: Three.js
---

# Verifying Three.js with VerifyScript

[Three.js](https://github.com/mrdoob/three.js) is a JavaScript library for creating and rendering 3D scenes in a browser. Its math classes handle vectors, matrices and geometry, often letting callers reuse an object to store the result.

We added contracts, as JSDoc comments, to a [fork of Three.js](https://github.com/bhouston/three.js/tree/adad9d3893e75d645dc6fc202a828b9c26e7c83b) and checked its source files with VerifyScript.

- **Verified** 898 of 3,909 eligible declarations (23.0%), among them 376 of the 541 functions and methods in `src/math` (69.5%).
- **Found** 41 methods that give a wrong result when an input is also the output, 2 other wrong results with ordinary numbers (`BezierInterpolant.evaluate` and `Object3D.add`), and 27 cases that mostly take extreme numbers. It also found parameters that the documentation wrongly marks as optional. That correction is [merged into Three.js](https://github.com/mrdoob/three.js/pull/36146).

The [full report](https://github.com/bhouston/verifyscript/blob/main/packages/three/threejs-formal-verification.md) lists the cases and includes examples. Some methods may require a separate output object.

We also reproduced [six shared-input cases](#shared-inputs-to-try-in-node) and [a rounding error](#a-large-divisor-changes-the-remainder) by running unmodified Three.js at [66e8c9b](https://github.com/mrdoob/three.js/tree/66e8c9b1d96946332886b8d14f13aff911b8efc1).

## How it was integrated

The fork is the branch `proofscript-math` of [bhouston/three.js](https://github.com/bhouston/three.js/tree/proofscript-math), and a submodule of the VerifyScript repository. Three.js is plain JavaScript with JSDoc, so the integration is comments:

- **Contracts.** The fork's `src` has 3,170 `@ensures` and 569 `@requires` lines, next to the existing JSDoc of each method.
- **Number types.** `{number}` in the JSDoc of a checked method became `{float64}`, or a narrower type such as `{int}` or `{uint32}`.
- **The check.** `vsc check --isolated --float64` checks the annotated functions and methods of a JavaScript file. `pnpm check:three` checks the whole fork.

The code changes where the fork fixes a finding. [One rewrite](https://github.com/bhouston/three.js/pull/432) supports proofs for 21 functions.

Of the 898, 425 are among the 3,178 functions and methods outside math, and 97 among the 190 accessors. Constructors, static members and members with computed names are not counted. Read the figures with these limits in mind:

- **The contracts were written for this project, not inferred by VerifyScript.** Upstream Three.js has none of them.
- **Many contracts restate the formula.** The contract for `addVectors` says that `x` is the sum of the two `x` values. Such a proof shows that the original inputs are used, even when objects are shared. It does not show that the formula is the right one.
- **Some proofs need extra conditions.** Several require distinct objects. `Line3.set`, for example, requires its own start and end to be different vectors.
- **The arithmetic is modeled.** Rounding, NaN and infinities follow 64-bit floating point. Square root is assumed to be correctly rounded, and sine and cosine are abstract functions with no accuracy claim.
- **The object model is simplified.** Getters that only return an expression over fields are expanded, and other getters are rejected. The model assumes that there are no proxies, that code in other modules does not replace methods or redefine fields, and that callbacks behave as declared.

## What changed in the latest check

We compared declaration names against [the earlier pin](https://github.com/bhouston/three.js/tree/b17c9990551e132d17ff0a7039971d5fd3751a72). All 881 previous proofs still pass. [Eleven more](https://github.com/bhouston/three.js/pull/440/files) cover two projection conversions and nine methods in the audio, shader and XR code. For each conversion the contract checks all 16 matrix entries against the original matrix. Changing an index or the depth formula in temporary copies produced counterexamples.

[Five `fromArray` contracts](https://github.com/bhouston/three.js/pull/441/files) now cover any valid offset in a large enough array. Previously they only covered offset zero and an array the size of the result. For example, `Vector3.fromArray([9, 1, 2, 3], 1)` must read 1, 2 and 3. The additional cases strengthen these five proofs without increasing the number of verified methods.

[Six more proofs](https://github.com/bhouston/three.js/pull/443/files) cover `getPointAt`, `getTangent` and `getTangentAt` on the 2D and 3D line curves. The wrappers require a supplied target. The tangent contracts compare each component with the normalized difference of the original endpoints. An endpoint mutation gave counterexamples in both dimensions. Reversing the tangent exhausted the solver’s memory. In Node, a line from the origin to the unit X vector returned a tangent with X equal to −1 instead of 1 after that change.

## Bugs found

### A large finite sweep never returns

On the [old fork](https://github.com/bhouston/three.js/blob/e54cfa4752f328013468826b7695bb7357c22656/src/extras/curves/EllipseCurve.js), `new EllipseCurve(0, 0, 1, 1, 0, 1e20).getPoint(0.5)` tried to reduce the angle one turn at a time. At this magnitude, `1e20 - 2 * Math.PI === 1e20`. Neither this call nor its negative counterpart finished within 1.5 seconds in separate Node processes.

The [fix on the fork](https://github.com/bhouston/three.js/pull/443) uses a remainder and at most one addition. Both calls returned finite points. A [second correction](https://github.com/bhouston/three.js/pull/444) preserves full turns. For 13 turns the rounded product leaves a tiny positive remainder, so the first fix put the midpoint at X = 1 instead of −1 on the unit circle. Tests now cover both signs, subtraction overflow, zero sweeps, full turns and nearby partial turns. This finding came from inspecting and running the curve code. The ellipse method remains outside the proof count.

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
$ pnpm vsc check --isolated --float64 build/three/math/Line3.js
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
$ pnpm vsc check --isolated --float64 build/three/math/Line3.js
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
$ pnpm vsc check --isolated --float64 build/three/math/Matrix3.js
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

The answer should be 2. The sum 9,007,199,254,740,993 rounds down to 9,007,199,254,740,992 before the second remainder. This happens on both the fork and the original code.

## Shared inputs to try in Node

We also tested methods that read an array of objects while writing into one of its elements, or copy between objects that share parts. These six findings come from running JavaScript. They are separate from the 41 methods in the original report. Run this example from the root of either Three.js revision linked above.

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

The contracts and the fixes are on the fork, [bhouston/three.js](https://github.com/bhouston/three.js/tree/proofscript-math), branch `proofscript-math`. This page describes it at [adad9d3](https://github.com/bhouston/three.js/tree/adad9d3893e75d645dc6fc202a828b9c26e7c83b).

- **Fixed on the fork:** `Line3.at`, `Line3.set` and most other methods with a shared input and output. The [report](https://github.com/bhouston/verifyscript/blob/main/packages/three/threejs-formal-verification.md) says for each finding whether the fork fixes it.
- **Open on the fork:** the error of `BezierInterpolant.evaluate` near a flat time handle, `Object3D.add` with an ancestor as the child, and many of the cases with extreme numbers.
- **Patches against the original code,** without contracts, are pull requests on the fork: [#395](https://github.com/bhouston/three.js/pull/395) for `Line3`, [#396](https://github.com/bhouston/three.js/pull/396) for `Ray`, [#397](https://github.com/bhouston/three.js/pull/397) for `BezierInterpolant` and [#378](https://github.com/bhouston/three.js/pull/378) for the other shared vectors.

Only the correction of the optional parameters has been proposed to Three.js. [Issue #871](https://github.com/bhouston/verifyscript/issues/871) tracks the fixes in the full report.

## Run it yourself

On the [study branch](https://github.com/bhouston/three.js/tree/proofscript-math), run `npm ci` and `npm run verify` to check `Line3.js`.

From a [VerifyScript checkout](https://github.com/bhouston/verifyscript/tree/main):

```sh
git submodule update --init --depth 1 submodules/three.js
pnpm install --frozen-lockfile
pnpm build
pnpm vsc check --isolated --float64 submodules/three.js/src/math/Line3.js
```

It verifies twelve methods of `Line3`. To see a failure, copy `submodules/three.js/src` to `build/three`, replace the body of `at` or `set` in `build/three/math/Line3.js` with the upstream body above, or put the brackets back in `build/three/math/Matrix3.js`, and check that file with the same flags.

`pnpm check:three` checks the whole fork.

## Limits to further coverage

- The other 3,024 eligible declarations, including most of the code outside math.
- That anything renders correctly.
- That these failures happen in real applications. We have no usage data, and many of the findings need an unusual shared object or extreme numbers.

To try shared objects at runtime on your own code, `vsc explore-aliases` runs a fixture in Node and tries pairs of its objects as one shared object. See [Explore aliases at runtime](../verification.md#explore-aliases-at-runtime).

See [floating-point solver limits](https://github.com/bhouston/verifyscript/issues/235) and [the Three.js findings](https://github.com/bhouston/verifyscript/issues/871).
