---
title: 'Three.js: when the output is also an input'
---

# Three.js: when the output is also an input

**The midpoint of 1 and 5 came out as 4.** The call is `line.at( 0.5, line.start )` on a line from 1 to 5: it asks Three.js to store the midpoint in the line's own start point. With a new vector as the destination, the same call gives 3.

Three.js methods usually write their result into a vector you pass in, which avoids allocating a new object on every call. Reusing an input as that destination is what triggers the result: the method overwrites the vector while it is still reading it. Nothing throws and no value is unusual.

The solver did not find this one. We saw it at runtime or in review first. We then wrote a contract for the method, and the solver checked the contract and confirmed the result. [Who found what](#who-found-what) has the split for the other findings.

We call 3 the expected result. That is our reading, not a guarantee that Three.js gives. We do not speak for the Three.js maintainers, who may not consider these cases bugs. A library can reasonably require a separate target. The contracts and fixes live on [our fork](https://github.com/bhouston/three.js/tree/b17c9990551e132d17ff0a7039971d5fd3751a72), and no fix has been accepted upstream.

The runtime results are from unmodified Three.js at [a691def](https://github.com/mrdoob/three.js/tree/a691def3a43c3a367765b47fba569a3f0a1097bb), from 21 December 2026, on Node 26.3. The solver results and counts on this page are from RattleScript 0.0.15. [Run it yourself](#run-it-yourself) has the commands, and the [full report](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) lists every finding.

## Two results you can reproduce

Save this as `replay.mjs` in the root of an unmodified Three.js checkout and run `node replay.mjs`. The script also tries a ray.

```js
import { Line3, Ray, Vector3 } from './src/Three.Core.js';

const segment = () => new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
const ray = () => new Ray(new Vector3(2, 0, 0), new Vector3(1, 0, 0));

// The midpoint of 1 and 5.
const a = segment();
console.log(a.at(0.5, new Vector3()).x);
const b = segment();
console.log(b.at(0.5, b.start).x);

// Three units along +x from 2.
const c = ray();
console.log(c.at(3, new Vector3()).x);
const d = ray();
console.log(d.at(3, d.direction).x);
```

```text
3
4
5
8
```

The first and third calls use a new vector and are right. The second moves the start of a line to its midpoint and gets 4 instead of 3. The fourth reuses the ray's direction for the result and gets 8 instead of 5.

Moving an endpoint is a natural way to shorten a line. Reusing a ray's direction is less common.

## Why it happens

Here is the upstream `Line3.at`:

```js
at( t, target ) {

	return this.delta( target ).multiplyScalar( t ).add( this.start );

}
```

`delta( target )` writes `end - start` into `target`. When `target` is `this.start`, the start is gone before `add( this.start )` reads it. `Ray.at` has the same problem: it copies the origin into the target, then reads the direction.

## How the fork avoids it

On the fork, `Line3.at` calls a method that reads each component before overwriting it:

```js
return target.lerpVectors(this.start, this.end, t);
```

`Ray.at` works out all three components before writing any:

```js
return target.set(
  this.origin.x + this.direction.x * t,
  this.origin.y + this.direction.y * t,
  this.origin.z + this.direction.z * t,
);
```

Neither allocates. Both verify against [the contract below](#the-contract), for separate and shared targets alike:

```console
$ pnpm rts check --isolated --float64 submodules/three.js/src/math/Line3.js
✓ Line3.at
  0 preconditions, 4 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
```

That output is trimmed to one of the twelve methods the command verifies.

## The contract

A contract can refer to a value before the call with `old(...)`. This is the `x` clause of `Line3.at` on the fork. The `y` and `z` clauses match it.

```js
/**
 * @ensures result === target
 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : t === 1 ? old( this.end.x ) : old( this.start.x ) + ( old( this.end.x ) - old( this.start.x ) ) * t )
 */
```

In words: the answer is computed from the line as it was when the method was called. The special cases at 0 and 1 ask for exact endpoints, which is a separate floating-point question. Nothing in the contract mentions sharing. RattleScript considers whether any of the objects might be the same one.

## What the solver reports

We put the upstream body of `at` back under the fork's contract and ran the checker. This is the `Line3.at` part of the output, with the long source line cut:

```console
$ pnpm rts check --isolated --float64 build/three/math/Line3.js
build/three/math/Line3.js:160:14  Postcondition failed
  160 | 	 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : …
      | 	            ^
  Counterexample  t = 1, this.end.x = 1, this.start.x = 1, this.end.y = 1, this.start.y = 1, this.end.z = 1, this.start.z = 1, alias.target.this.start = true
```

The useful part is `alias.target.this.start = true`: the target is the start. The line runs from (1, 1, 1) to (1, 1, 1), so every point on it is (1, 1, 1). On unmodified upstream, `line.at( 1, line.start )` returns (0, 0, 0).

With the coordinates fixed to the first example by extra `@requires` lines, the solver makes the same choice: `t = 0.5`, start 1, end 5, `alias.target.this.start = true`.

`Ray.at` is harder. With no restriction on the inputs, the check ends as `Inconclusive solver result`, which is neither a proof nor a bug. With the origin, direction and distance fixed to the example above, the solver found the sharing: `alias.target.this.direction = true`.

## Parameters that only look optional

Our contract for `Matrix3.set` says that each argument ends up in its element of the matrix. It looks trivial, but it does not verify with the original JSDoc of the method. We had to correct the JSDoc first, and that is how we found this mistake.

The Three.js documentation marks all nine arguments of `Matrix3.set` and all sixteen of `Matrix4.set` as optional. In JSDoc, the brackets around a name mean that a caller may leave the argument out:

```js
/**
 * @param {number} [n11] - 1-1 matrix element.
 * ...
 */
set( n11, n12, n13, n21, n22, n23, n31, n32, n33 ) {

	const te = this.elements;

	te[ 0 ] = n11; te[ 1 ] = n21; te[ 2 ] = n31;
```

The method has no defaults and stores whatever it gets. A caller who trusts the documentation gets a broken matrix, and nothing throws:

```js
const m = new Matrix3().set();
console.log(m.elements[0], m.determinant()); // undefined NaN
```

RattleScript reads the brackets as they are written, so an argument can be `undefined`. The contract fails at the first store:

```text
Matrix3.js:114:13  Expected float64, got float64|undefined. Compare it with null or undefined first
  114 | 		te[ 0 ] = n11; te[ 1 ] = n21; te[ 2 ] = n31;
      | 		          ^
```

Seven other methods of `Matrix3` that call `set`, such as `invert` and `identity`, are then rejected too, because their proofs depend on it.

Without the brackets, the contract verifies, and so do the seven methods. The code stays as it is. We proposed it in [mrdoob/three.js#36146](https://github.com/mrdoob/three.js/pull/36146), together with the same mismatch in `Frustum.set`, `Audio.setPlaybackRate`, `OBB.set` and three methods of `NodeBuilder`. It is the one correction we proposed upstream, and it has not been accepted there. The matrix constructors keep their optional arguments, because they test whether the first one is there.

## Who found what

A checker that confirms a known problem is less impressive than one that finds it, so here is the split.

- **Seen at runtime or in review first.** Both `at` methods above, which the solver confirms. Also an [animation error on Bézier tracks with flat time handles](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) and `Object3D.add` accepting an ancestor as a child, which can disconnect a subtree.
- **Found by the solver first.** The setters and copies on lines, rays, triangles and boxes, and several box operations.
- **Found by writing a contract.** The parameters of `Matrix3.set` and `Matrix4.set` that are wrongly marked as optional. Their contracts verify only with the corrected JSDoc. The type rules report this, not the solver: a value that may be missing does not fit an array of numbers.
- **Not recorded.** For some findings, such as `Ray.closestPointToPoint`, our notes do not establish which came first.

To try shared objects at runtime on your own code, `rts explore-aliases` runs a fixture in Node and tries pairs of its objects as one shared object. See [Explore aliases at runtime](../verification.md#explore-aliases-at-runtime).

Here is one the solver found first. Reversing a segment looks harmless:

```js
const line = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
line.set(line.end, line.start);
console.log(line.start.x, line.end.x); // 5 5
```

The expected result is `5 1`. Upstream copies the new start first, which overwrites the vector it is about to read as the new end. With the upstream body under the fork's contract, the solver reports `alias.end.this.start = true`: the incoming end is the current start. The fork saves the incoming end before writing, and that version verifies.

## How much of Three.js was checked

RattleScript verifies **881 of 3,909 eligible declarations (22.5%)** on the fork. Of these, 376 are among the 541 functions and methods in `src/math` (69.5%). Outside math, it verifies 408 of 3,178 functions and methods. It also verifies 97 of 190 accessors. Constructors, static members and members with computed names are not counted.

Read those figures with these limits in mind:

- **The contracts were written for this project on a fork, not inferred by RattleScript.** Upstream Three.js has none of them.
- **Many contracts restate the formula.** The contract for `addVectors` says that `x` is the sum of the two `x` values. Such a proof shows that the original inputs are used, even when objects are shared. It does not show that the formula is the right one.
- **Some proofs need extra conditions.** Several require distinct objects. `Line3.set`, for example, requires its own start and end to be different vectors.
- **The arithmetic is modeled.** Rounding, NaN and infinities follow 64-bit floating point. Square root is assumed to be correctly rounded, and sine and cosine are abstract functions with no accuracy claim.
- **The object model is simplified.** Getters that only return an expression over fields are expanded, and other getters are rejected. The model assumes that there are no proxies, that code in other modules does not replace methods or redefine fields, and that callbacks behave as declared.

## What was not proved

- The other 3,028 eligible declarations, which include most of the code outside math.
- That anything renders correctly.
- That these failures happen in real applications. We have no usage data, and many of the findings need an unusual shared object or extreme numbers.
- That the fork is free of the remaining problems. The Bézier error and the scene graph cycle are open there.

## Run it yourself

From a [RattleScript checkout](https://github.com/bhouston/rattlescript):

```sh
git submodule update --init --depth 1 submodules/three.js
pnpm install --frozen-lockfile
pnpm build
pnpm rts check --isolated --float64 submodules/three.js/src/math/Line3.js
```

To see the failure, copy `submodules/three.js/src` to `build/three`, replace the body of `at` in `build/three/math/Line3.js` with the upstream body above, and check that file with the same flags.

`pnpm check:three` checks the whole fork and takes much longer. The [full report](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) lists every finding, including the ones that need extreme inputs.
