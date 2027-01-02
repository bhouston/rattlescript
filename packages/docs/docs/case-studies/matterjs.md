---
title: Formal Verification of Matter.js
sidebar_label: Matter.js
---

# Formal Verification of Matter.js

[Matter.js](https://github.com/liabru/matter-js) is a 2D physics engine for the web. We verified contracts on **76 of 359 functions and methods** and found that moving a composite leaves its nested composites behind, that a body with a time scale of 0 gets the position `NaN`, and that nine more inputs give wrong results.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 76 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                76 |                20 |              2 |    28 |        26 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/matter-js.git
cd matter-js
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 76 contract proofs.

## Example contract

Many functions take an output object that can also be an input. [`Vector.rotateAbout`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/geometry/Vector.js) keeps its promise for every combination, because the contract describes the inputs before the call.

```js
/**
 * Writes `vector` rotated about `point` to `output`, which can be `vector` or `point` itself.
 * @param {Vec} vector
 * @param {number} angle
 * @param {Vec} point
 * @param {Vec} output
 * @return {Vec}
 * @requires Number.isFinite(angle)
 * @ensures result === output
 * @ensures implies(output !== vector, Object.is(vector.x, old(vector.x)) && Object.is(vector.y, old(vector.y)))
 * @ensures implies(output !== point, Object.is(point.x, old(point.x)) && Object.is(point.y, old(point.y)))
 * @ensures Object.is(output.x, old(point.x) + ((old(vector.x) - old(point.x)) * Math.cos(angle) - (old(vector.y) - old(point.y)) * Math.sin(angle)))
 * @ensures Object.is(output.y, old(point.y) + ((old(vector.x) - old(point.x)) * Math.sin(angle) + (old(vector.y) - old(point.y)) * Math.cos(angle)))
 */
```

The same kind of contract for `Bounds.translate` gives a counterexample when the vector is `bounds.min`.

## Bugs found

| Bug                                                                                                                                                                   | Affected                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nested composites do not move.** The parameter is documented as `[recursive=true]`, but leaving it out acts like `false`.                                           | `Composite.translate`, `Composite.rotate`, `Composite.scale`                                                                                    |
| **A body with `timeScale: 0` gets `NaN` as its speed and position.** This happens within two updates.                                                                 | `Body.update`, `Body.updateVelocities`, `Body.getVelocity`, `Body.getSpeed`, `Body.getAngularVelocity`, `Body.getAngularSpeed`, `Engine.update` |
| **Setting the mass of a static body makes its inertia `NaN`.** Bodies that touch it get the position `NaN` ([known](https://github.com/liabru/matter-js/issues/640)). | `Body.setMass`, `Body.setDensity`                                                                                                               |
| **Looking at a point or a straight line gives `NaN` bounds.** This happens without padding, for example for `{ x: 100, y: 100 }`.                                     | `Render.lookAt`                                                                                                                                 |
| **A caret range below 1.0.0 ignores the major version.** Version 1.20.5 satisfies `^0.20.0`.                                                                          | `Plugin.versionSatisfies`, `Plugin.isFor`, `Plugin.use`                                                                                         |
| **One slow frame distorts the frame time.** A frame of 60 ms among frames of 16.7 ms gives 22.2 ms, although the code sorts the history to limit outliers.            | `Runner.tick`                                                                                                                                   |
| **A stiffness of 0 becomes 1.** The constraint is as stiff as possible. For a constraint of length 0 it becomes 0.7.                                                  | `Constraint.create`                                                                                                                             |
| **A corner on a straight edge can give `NaN` vertices.** This happens for the middle one of (0, 0), (1, 5) and (2, 10) with a radius of 1.                            | `Vertices.chamfer`                                                                                                                              |
| **An argument that belongs to the changed object is read too late.** Translating bounds by their own `min` moves `max` too far. This needs an unusual call.           | `Bounds.translate`, `Body.applyForce`, `Body.setCentre`, `Composite.translate`                                                                  |
| **A plugin named like an array method is not installed.** Names such as `map` and `sort` disappear without a warning. This needs an unusual name.                     | `Common.topologicalSort`, `Plugin.use`                                                                                                          |
| **A patch number of 10,000 or more counts as a minor version.** Version 1.2.20230101 satisfies `>=1.3.0`. This needs an unusual version, such as one with a date.     | `Plugin.versionSatisfies`, `Plugin.isFor`, `Plugin.use`                                                                                         |

### Moving a composite leaves its children behind

**The contract.** [`Composite.translate`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/body/Composite.js) promises to translate all children. Its documentation gives the last parameter as `{bool} [recursive=true]`, so leaving it out must mean `true`. A contract with this promise fails:

```text
@ensures implies(recursive === undefined, result)
Counterexample  recursive = undefined, $result = false
```

**The error.** The code tests `recursive ? … : …` and never sets the default.

```js
const outer = Composite.create();
const inner = Composite.create();
const body = Bodies.rectangle(0, 0, 10, 10);
Composite.add(inner, body);
Composite.add(outer, inner);
Composite.translate(outer, { x: 5, y: 5 });
body.position; // { x: 0, y: 0 }
```

**The correct behavior.** The body moves to (5, 5), as it does when the caller passes `true`.

### A body with a time scale of 0 disappears

**The contract.** The documentation of `body.timeScale` calls it per-body time scaling. For the whole engine, a time scale of 0 “freezes the simulation”. The correction for a changed time step must be a number:

```text
@ensures result >= 0
Counterexample  deltaTime = 0, lastDeltaTime = 0, $result = NaN
```

**The error.** [`Body.update`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/body/Body.js) stores a time step of 0. The velocity functions divide by it, and the next update calculates `0 / (0 || 0)`.

```js
const engine = Engine.create();
const body = Bodies.rectangle(0, 0, 10, 10, { timeScale: 0 });
Composite.add(engine.world, body);
Engine.update(engine);
body.speed; // NaN
Engine.update(engine);
body.position; // { x: NaN, y: NaN }
```

**The correct behavior.** The body stays where it is with a speed of 0.

### A caret range ignores the major version

**The contract.** [`Plugin.versionParse`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/core/Plugin.js) documents ranges as a strict subset of the ranges in npm. There, a version outside major version 0 never satisfies `^0.20.0`.

```text
@ensures implies(r.operator === '^' && result, v.major === r.major)
Counterexample  v.major = 1, v.minor = 0, v.patch = 0, r.major = 0, r.minor = 0, r.patch = 0, $result = true
```

**The error.** For major version 0 the code compares only the minor version and the patch. For `^0.0.3` it compares only the patch.

```js
Plugin.versionSatisfies('1.20.5', '^0.20.0'); // true
Plugin.versionSatisfies('1.5.3', '^0.0.3'); // true
```

A plugin for `matter-js@^0.20.0` therefore counts as made for version 1.20.0.

**The correct behavior.** Both calls return `false`.

### One slow frame distorts the frame time

**The contract.** [`Runner.tick`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/core/Runner.js) keeps the last frame times. Its comments say that it sorts them and samples “a central window to limit outliers”. One slow frame must then not change the result. We could not write this as an honest contract for the code.

**The error.** The code sorts a copy but takes the window from the unsorted history. It drops the oldest and newest frames, not the slowest and fastest ones.

```js
const engine = Engine.create();
const runner = Runner.create();
let time = 1000;
Runner.tick(runner, engine, time);
for (let i = 0; i < 10; i++) {
  time += i === 5 ? 60 : 1000 / 60;
  Runner.tick(runner, engine, time);
}
runner.frameDelta; // 22.22
```

**The correct behavior.** The result is 16.67, as without the slow frame.

### Looking at a point gives no view

**The contract.** [`Render.lookAt`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/render/Render.js) accepts objects that have only `x` and `y`, or only a `position`. The factors that fit the region into the view must be finite:

```text
@ensures Number.isFinite(result.x) && Number.isFinite(result.y)
Counterexample  width = -0, height = 0, viewWidth = 2.0000000000000004, viewHeight = 2.0000000000000004, $result.x = NaN, $result.y = 1
```

**The error.** The region has no width or height, so the code divides 0 by 0 or multiplies 0 by infinity. After this call on a render of 800 by 600, `min.x` and `max.x` of the view are `NaN`:

```js
Render.lookAt(render, { x: 100, y: 100 });
render.bounds; // { min: { x: NaN, y: 100 }, max: { x: NaN, y: 100 } }
```

**The correct behavior.** The bounds stay finite and have the point at their center.

## Suspected bugs

| Suspected bug                                                                                                                                      | Affected                               | Why we are not sure                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **A circle can get more sides than the maximum.** `Bodies.circle(0, 0, 100, {}, 25)` has 26 sides, and a maximum of 5 gives 10.                    | `Bodies.circle`                        | The documentation does not explain `maxSides`, and a comment says that the number is always even.             |
| **Setting the speed of a resting body does nothing.** `Body.setSpeed(body, 5)` leaves the speed at 0, while `Body.setAngularSpeed(body, 1)` works. | `Body.setSpeed`                        | The documentation says that the direction is maintained, and a resting body has none.                         |
| **A prerelease counts as the release.** Version 1.0.0-beta satisfies `>=1.0.0`.                                                                    | `Plugin.versionSatisfies`              | npm rejects it, but the documentation does not say how prereleases compare.                                   |
| **One object for both points turns twice.** If `pointA` and `pointB` are the same object, each body rotates it.                                    | `Constraint.create`                    | The documentation does not say whether the points may be shared.                                              |
| **Flat shapes give `NaN`.** This happens for the vertices (0, 0), (10, 0) and (20, 0).                                                             | `Vertices.centre`, `Vertices.inertia`  | A shape without an area has no centroid, and the documentation does not exclude it.                           |
| **Every point is inside an empty set of vertices.**                                                                                                | `Vertices.contains`                    | The functions may expect at least three vertices.                                                             |
| **A frame time becomes infinite.** This needs a frame longer than two seconds and a `maxFrameTime` above 2,000.                                    | `Runner.tick`                          | The default settings reject such a frame.                                                                     |
| **Tiny vectors have length 0.** This happens for `{ x: 1e-170, y: 0 }`.                                                                            | `Vector.magnitude`, `Vector.normalise` | It needs extreme numbers.                                                                                     |
| **The check for a plain object throws for `null`.**                                                                                                | `Common.isPlainObject`                 | The documentation says that it returns `false` for anything else, but it declares the parameter as an object. |

## Why coverage stops here

Matter.js uses CommonJS, which VerifyScript does not support by design. Its isolated mode still checks a top-level function on its own. So we moved methods and calculations out of the module wrappers and passed the state of a module as a parameter. A call to another module, such as `Common.extend`, stays out of reach. The module wrappers and these calls are the first blocker for 92 functions, and most of the others contain such calls too.

Apart from CommonJS, coverage would grow the most if a function could loop over an array and change the objects in it, and if it could call another function that changes its argument. Vertices, bodies and pairs all live in such arrays.

| Limitation                                                                                       | Functions | Example               | Issue                                                         |
| ------------------------------------------------------------------------------------------------ | --------- | --------------------- | ------------------------------------------------------------- |
| A call through a CommonJS module object, or the use of its state                                 | 62        | `Composite.translate` | By design                                                     |
| An array or a dictionary of objects that the function changes, returns or stores                 | 59        | `Vertices.translate`  | [#1628](https://github.com/bhouston/verifyscript/issues/1628) |
| The canvas, DOM events, timers and other browser objects                                         | 59        | `Render.bodies`       | No open issue                                                 |
| Options and objects with arbitrary fields, `arguments`, `for...in` and `Function.prototype.call` | 32        | `Body.create`         | [#1635](https://github.com/bhouston/verifyscript/issues/1635) |
| The function that wraps each CommonJS module                                                     | 30        | `Vector`              | By design                                                     |
| A statement that calls a function to change its argument                                         | 17        | `Body.setDensity`     | [#1629](https://github.com/bhouston/verifyscript/issues/1629) |
| A callback or a nested function inside a function that is not verified                           | 13        | `Bodies.fromVertices` | [#491](https://github.com/bhouston/verifyscript/issues/491)   |
| A returned object that comes from another function or holds other objects                        | 7         | `Contact.create`      | [#1632](https://github.com/bhouston/verifyscript/issues/1632) |
| An inconclusive proof about sums, turns or parsed numbers                                        | 3         | `Vertices.inertia`    | [#1643](https://github.com/bhouston/verifyscript/issues/1643) |
| `toString` with a radix                                                                          | 1         | `Pair.id`             | [#1647](https://github.com/bhouston/verifyscript/issues/1647) |

Each function counts once, under the first cause. `arguments`, `for...in` and `Function.prototype.call` are unsupported by design.

Other limitations made us rewrite code or drop a claim:

- In isolated functions, a changed parameter needs a class as its type ([#1630](https://github.com/bhouston/verifyscript/issues/1630)), a function with such a parameter cannot return a new object ([#1633](https://github.com/bhouston/verifyscript/issues/1633)), and a result cannot use a `@typedef` ([#1634](https://github.com/bhouston/verifyscript/issues/1634)).
- A test whether a built-in method exists is refused ([#1640](https://github.com/bhouston/verifyscript/issues/1640)).
- Proofs are undecided for a quotient with a default ([#1642](https://github.com/bhouston/verifyscript/issues/1642)) and for a loop over the edges of a shape ([#1641](https://github.com/bhouston/verifyscript/issues/1641)).

## Scope

The contracts cover all methods of `Vector`, and the arithmetic of bounds, vertices, bodies, contacts, constraints, filters and version ranges. Several of them cover one element of a loop, such as [`verticesRotateVertex`](https://github.com/bhouston/matter-js/blob/verifyscript-contracts/src/geometry/Vertices.js) for `Vertices.rotate`. The loop itself is not verified.

The counterexamples above come from contracts on such extracted calculations. Where a function on the branch has a contract, a `@requires` clause excludes the input. We confirmed every bug by calling the original functions.

Some contracts are partial. For example, the one for `Vertices.contains` covers the edge from the last vertex to the first, the exact value of `Vertices.area` is checked for triangles, and the averages are checked for at most one element. The contract for the snapped frame rate allows any whole number from 1, because a closer bound is inconclusive.

The test suite compares 46 example simulations with the previous release. It gives the same result with and without our changes. We did not run the browser demos.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 76 contracts in each of five runs on the same inputs. Modular checking split the work into separate batches. Assuming stable globals or no external aliases added no coverage. The two batches contained 16 and three files. Peak resident memory fell from 1,071 MiB to 962 MiB, with about 11 seconds of additional running time. The [repeat check](https://github.com/bhouston/verifyscript/actions/runs/53263646312) confirmed the modular default. See [how to interpret these checks](index.md#comparing-check-settings).
