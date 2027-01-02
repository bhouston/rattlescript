---
title: Formal Verification of PlayCanvas
sidebar_label: PlayCanvas
---

# Formal Verification of PlayCanvas

[PlayCanvas](https://github.com/playcanvas/engine) is a 3D engine for the web with rendering, animation, physics, sound and input. We previously verified contracts on **437 of 10,452 functions and methods** and found that an animation can miss its exit time and loop forever, that a character can freeze if its speed is above the last point of a blend tree, and that the exporters can write a texture without rows.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 437 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               383 |                 9 |              4 |    64 |       306 |      54 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/engine.git
cd engine
npm ci
npm run verify
```

The batch review reproduced 383 of the 437 contract proofs and left 54 unmatched.

## Example contract

A texture has a chain of smaller copies, the mip levels. [`TextureUtils`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/platform/graphics/texture-utils.js) calculates the size of each one. The contract says that every level has at least one pixel and is not larger than the texture. The last clause is an example with fixed numbers.

```js
/**
 * Calculate the dimension of a texture at a specific mip level.
 *
 * @param {number} dimension - Texture dimension at level 0.
 * @param {number} mipLevel - Mip level.
 * @returns {number} The dimension of the texture at the specified mip level.
 * @requires Number.isInteger(dimension) && 1 <= dimension && dimension <= 65536 && Number.isInteger(mipLevel) && 0 <= mipLevel && mipLevel <= 16
 * @ensures 1 <= result && result <= dimension
 * @ensures implies(mipLevel === 0, result === dimension)
 * @ensures implies(dimension === 1024 && mipLevel === 3, result === 128)
 */
static calcLevelDimension(dimension, mipLevel) {
    return Math.max(dimension >> mipLevel, 1);
}
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                       | Affected                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **A transition near the end of a loop can be skipped forever.** With a clip of 1 second, an `exitTime` of 0.9 and steps of 1/8 second, the state is still active after 250 loops.                                                                                                         | `AnimComponent.loadStateGraph`, `AnimController.update`                                                 |
| **A 1D blend tree freezes outside its points.** With a walk at speed 1 and a run at speed 2, the entity keeps its last pose at speed 3.                                                                                                                                                   | `AnimBlendTree1D.calculateWeights`                                                                      |
| **A new animation also replaces the animation of other states.** While the state `RunFast` plays, `assignAnimation('Run', track)` replaces its animation, because the name contains `Run`. A new animation for a playing node of a blend tree has no effect until the state starts again. | `AnimComponent.assignAnimation`, `AnimComponentLayer.assignAnimation`                                   |
| **The events of a new animation are never fired.** A looping clip has events at 0.25 and 0.75. After half a second, a clip with one event at 0.6 replaces it. In the next 10 loops, this event does not fire once.                                                                        | `AnimComponent.assignAnimation`, `AnimComponentLayer.assignAnimation`                                   |
| **A blend with no duration does nothing.** After `layer.blendToWeight(0, 0)`, the weight stays 1.                                                                                                                                                                                         | `AnimComponentLayer.blendToWeight`                                                                      |
| **The progress of a transition is not a number.** After `layer.transition('B')`, which has a time of 0 by default, `transitionProgress` is `NaN` until the next update.                                                                                                                   | `AnimComponentLayer.transitionProgress`                                                                 |
| **A blend tree with 12 or more animations mixes up its points.** Halfway between a clip at 0 and a clip at 10, the entity is at 6.67 instead of 5 ([known](https://github.com/playcanvas/engine/pull/10516)).                                                                             | `AnimBlendTreeCartesian2D.calculateWeights`, `AnimBlendTreeDirectional2D.calculateWeights`              |
| **The rotation between two similar quaternions ignores the factor.** `slerp(a, b, 0)` and `slerp(a, b, 1)` both give the middle if the angle between them is below about 0.1 degrees ([known](https://github.com/playcanvas/engine/pull/10254)).                                          | `Quat.slerp`                                                                                            |
| **An exported texture can have no rows.** With `maxTextureSize: 256`, a texture of 1024 × 1 pixels becomes 256 × 0.                                                                                                                                                                       | `GltfExporter.build`, `UsdzExporter.build`                                                              |
| **A fraction can be a power of two.** `isPowerOfTwo(2.5)` is true, and `nextPowerOfTwo(4.5)` is 4, which is below the input.                                                                                                                                                              | `math.isPowerOfTwo`, `math.nextPowerOfTwo`                                                              |
| **`normalize` keeps the old vector for a zero source.** `new Vec3(1, 2, 3).normalize(Vec3.ZERO)` is `[1, 2, 3]` instead of zero.                                                                                                                                                          | `Vec2.normalize`, `Vec3.normalize`, `Vec4.normalize`                                                    |
| **A query value with `&` or `=` is read wrongly.** After `setQuery({ a: 'b&c=d' })`, `getQuery()` gives `{ a: 'b', c: 'd' }` ([known](https://github.com/playcanvas/engine/pull/10312)).                                                                                                  | `URI.getQuery`                                                                                          |
| **`format` replaces a placeholder only once.** `string.format('{0} {0}', 'a')` is `'a {0}'` ([known](https://github.com/playcanvas/engine/pull/10107)).                                                                                                                                   | `string.format`                                                                                         |
| **Leading parent folders are lost.** `path.normalize('../../a')` is `'a'` ([known](https://github.com/playcanvas/engine/pull/10309)).                                                                                                                                                     | `path.normalize`                                                                                        |
| **An empty section removes the separator.** `path.join('a', '', 'b')` is `'ab'` ([known](https://github.com/playcanvas/engine/pull/10509)).                                                                                                                                               | `path.join`                                                                                             |
| **The first key of a list can be added twice.** A second `push('a', 2)` throws an error for every other key, but not for the first one.                                                                                                                                                   | `IndexedList.push`                                                                                      |
| **The first ring of a kernel can have too few points.** `Kernel.concentric(3, 15)` has 14 points in its first ring.                                                                                                                                                                       | `Kernel.concentric`                                                                                     |
| **A ray that misses an oriented box changes the hit point.** `intersectsRay` returns false, and the point changes from `[1, 2, 3]` to `[11, 2, 3]`.                                                                                                                                       | `OrientedBox.intersectsRay`                                                                             |
| **The deprecated wheel value is not a number.** `ElementInput.wheel` is always `NaN`, because only the mouse event has the value that it reads.                                                                                                                                           | `ElementInput.wheel`                                                                                    |
| **A box around no points keeps the values of another box.** `new BoundingBox().compute([])` takes the center and the size of the previous call. This needs an empty list.                                                                                                                 | `BoundingBox.compute`                                                                                   |
| **Some methods read an argument after they change it.** `box.setMinMax(box.center, max)` gives a wrong size. This needs an argument that belongs to the object.                                                                                                                           | `BoundingBox.setMinMax`, `Plane.setFromPointNormal`, `Ray.set`, `Tri.set`                               |
| **A hit point that is written to the origin of the ray is wrong.** `plane.intersectsRay(ray, ray.origin)` gives `[0, -8, 0]` instead of `[0, 1, 0]`. This needs the ray's own origin as the output.                                                                                       | `Plane.intersectsRay`, `BoundingBox.intersectsRay`, `BoundingSphere.intersectsRay`, `Tri.intersectsRay` |
| **`smootherstep` can be above 1.** `smootherstep(0, 1, 0.999999)` is 1.0000000000000018, and the documented range ends at 1. This needs an input just below the end.                                                                                                                      | `math.smootherstep`                                                                                     |
| **`lerp` can miss its end.** `lerp(1e16, 1, 1)` is 0 instead of 1. This needs two numbers of very different sizes.                                                                                                                                                                        | `math.lerp`, `Vec2.lerp`, `Vec3.lerp`, `Vec4.lerp`, `Color.lerp`                                        |

### A transition near the end of a loop is skipped

**The contract.** The documentation says that a transition with an exit time is active in the frame in which the progress passes this time, and that values below 1 are checked in every loop. The engine tests this with [`isExitTimeInFrame`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/framework/anim/controller/anim-controller.js):

```text
@ensures implies(progressBefore < exitTime && exitTime <= progress, result)
Counterexample  progressBefore = 0, progress = 1.0000610277056843, exitTime = 0.00015258789062500008, loop = true, $result = false
```

**The error.** For a looping state, the code first removes the whole loops from both values. In the frame that starts a new loop, the progress goes from 0.875 to 0. An exit time of 0.9 is then after both values. If each loop has the same steps, the transition never happens.

```js
// The state Move loops a clip of 1 second.
entity.anim.loadStateGraph({
  layers: [
    {
      name: 'Base',
      states: [{ name: 'START' }, { name: 'Move', loop: true }, { name: 'Other' }],
      transitions: [
        { from: 'START', to: 'Move' },
        { from: 'Move', to: 'Other', exitTime: 0.9 },
      ],
    },
  ],
  parameters: {},
});
entity.anim.assignAnimation('Move', moveTrack);
entity.anim.assignAnimation('Other', otherTrack);

for (let i = 0; i < 2000; i++) app.systems.anim.onAnimationUpdate(1 / 8);
entity.anim.baseLayer.activeState; // 'Move' after 250 loops
```

At 60 frames per second, the same clip with an exit time of 0.99 changes its state after the second loop instead of the first one.

**The correct behavior.** The state changes to `Other` in the frame in which the progress passes 0.9.

### A 1D blend tree freezes outside its points

**The contract.** The children of a blend tree share the weight, so their weights add up to 1. The two 2D trees divide the weights by their sum. For [`AnimBlendTree1D`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/framework/anim/controller/anim-blend-tree-1d.js), the sum is 1 only if the parameter is between the first and the last point. The documentation does not name this limit, so no honest contract holds for all parameters.

**The error.** Outside the points, all weights are 0. No animation moves the entity, and it keeps the pose of the last frame.

```js
// Walk has the point 1 and puts the entity at x = 5. Run has the point 2 and x = 10.
entity.anim.setFloat('speed', 1.5);
app.systems.anim.onAnimationUpdate(0.1);
entity.getLocalPosition().x; // 7.5

entity.anim.setFloat('speed', 3);
app.systems.anim.onAnimationUpdate(0.1);
entity.getLocalPosition().x; // 7.5
```

**The correct behavior.** The run plays alone, and x is 10. The 2D Cartesian tree gives this result for the same points on a line.

### An exported texture has no rows

**The contract.** The option `maxTextureSize` limits the size of the exported textures. A smaller image still needs at least one pixel in each direction. For the size that [`calcTextureSize`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/extras/exporters/core-exporter.js) calculates, this contract fails:

```text
@ensures result.height >= 1
Counterexample  width = 4096, height = 1, maxTextureSize = 256, $result.width = 256, $result.height = 0
```

**The error.** The code scales both sides by the same factor and rounds them. The short side of a thin texture, such as a color ramp, becomes 0.

```js
new GltfExporter().calcTextureSize(1024, 2, 256); // { width: 256, height: 1 }
new GltfExporter().calcTextureSize(1024, 1, 256); // { width: 256, height: 0 }
```

**The correct behavior.** The height is 1.

### A fraction is a power of two

**The contract.** `isPowerOfTwo` returns true if its argument is a power of two. All powers of two from 1 are whole numbers, and the next power of two is not below the input:

```text
@ensures implies(result, Number.isInteger(x))
Counterexample  x = 0.003906250000000014, $result = true

@ensures result >= val
Counterexample  val = 4194304.469208678, $result = 4194304
```

**The error.** Both functions in [`math.js`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/core/math/math.js) use bit operations, which drop the fraction.

```js
math.isPowerOfTwo(2.5); // true
math.isPowerOfTwo(3); // false
math.nextPowerOfTwo(4.5); // 4
math.nextPowerOfTwo(5); // 8
```

**The correct behavior.** `isPowerOfTwo(2.5)` is false, and `nextPowerOfTwo(4.5)` is 8.

### normalize keeps the old vector for a zero source

**The contract.** The documentation says that the elements are set to zero if the vector has a length of zero. The method takes an optional source, so this is about the source:

```text
@ensures implies(x0 === 0 && y0 === 0, this.x === 0 && this.y === 0)
Counterexample  src.x = -0, this.x = 1.2882297539194272e-231, src.y = -0, this.y = 2.225073858507202e-308
```

**The error.** If the length is zero, the code in [`vec2.js`](https://github.com/bhouston/engine/blob/verifyscript-contracts/src/core/math/vec2.js), `vec3.js` and `vec4.js` writes nothing. That is right without a source, because the vector is then already zero.

```js
const direction = new Vec3(1, 2, 3);
direction.normalize(Vec3.ZERO); // [1, 2, 3]
```

**The correct behavior.** The result is `[0, 0, 0]`.

## Suspected bugs

| Suspected bug                                                                                                                      | Affected                           | Why we are not sure                                   |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------- |
| **The nearest power of two is not always the nearest.** `nearestPowerOfTwo(23)` is 32, and 16 is closer.                           | `math.nearestPowerOfTwo`           | On a logarithmic scale, 32 is closer.                 |
| **An exit time of 0 counts as no exit time.** With `exitTime: 0`, `hasExitTime` is false.                                          | `AnimTransition.hasExitTime`       | The value 0 can mean that there is no exit time.      |
| **Two points at the same place get too much weight.** With the points 0, 0 and 1 and the parameter 0.5, the weights add up to 1.5. | `AnimBlendTree1D.calculateWeights` | Two equal points can be a mistake in the state graph. |
| **`project` on a zero vector gives `NaN`.** This happens with `new Vec3(1, 2, 3).project(new Vec3(0, 0, 0))`.                      | `Vec3.project`                     | This projection has no mathematical value.            |

## Why coverage stops here

Most of the engine works with objects that hold other objects, with callbacks, and with the browser. The types are comments, and many fields, parameters and results have no type or the type `any`. Support for functions inside other functions would extend coverage the most, followed by results that are new objects and by classes that extend `Map`, because these also stop the methods that use a `Map` in a field, such as the events of the components.

The table lists all 10,015 functions that are not verified. Some have more than one blocker, and the table counts them once, under the first one.

| Limitation                                                                                                                                                            | Functions | Example                           | Issue                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fields, parameters and locals without a type, or with the type `any`, `object`, a library type or a type of another file                                              | 1,859     | `AnimBlendTree.getChild`          | [#1635](https://github.com/bhouston/verifyscript/issues/1635), [#1655](https://github.com/bhouston/verifyscript/issues/1655), [#1926](https://github.com/bhouston/verifyscript/issues/1926), [#2012](https://github.com/bhouston/verifyscript/issues/2012), [#2210](https://github.com/bhouston/verifyscript/issues/2210)                                                                |
| Functions inside other functions, such as callbacks                                                                                                                   | 1,837     | `flatShadedIndex`                 | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                              |
| Functions that only return or set a field, return a constant or do nothing. We wrote no contract, because it would repeat the body                                    | 1,680     | `Texture.width`                   |                                                                                                                                                                                                                                                                                                                                                                                          |
| Calls of functions, constructors and methods that are not verified for one of the other reasons, and static calls as a statement                                      | 1,591     | `Keyboard.wasReleased`            | [#1663](https://github.com/bhouston/verifyscript/issues/1663), [#2215](https://github.com/bhouston/verifyscript/issues/2215), [#2261](https://github.com/bhouston/verifyscript/issues/2261)                                                                                                                                                                                              |
| Arrays, typed arrays and sets: writes to elements, arrays of objects, and fields that hold them                                                                       | 551       | `IndexedList.remove`              | [#1628](https://github.com/bhouston/verifyscript/issues/1628), [#1653](https://github.com/bhouston/verifyscript/issues/1653), [#1842](https://github.com/bhouston/verifyscript/issues/1842), [#1881](https://github.com/bhouston/verifyscript/issues/1881), [#2062](https://github.com/bhouston/verifyscript/issues/2062), [#2064](https://github.com/bhouston/verifyscript/issues/2064) |
| Fields that the constructor reads before it sets them, untyped boolean fields and fields that take a value of another type                                            | 526       | `MorphInstance.destroy`           | [#1838](https://github.com/bhouston/verifyscript/issues/1838), [#1723](https://github.com/bhouston/verifyscript/issues/1723), [#1724](https://github.com/bhouston/verifyscript/issues/1724), [#2301](https://github.com/bhouston/verifyscript/issues/2301)                                                                                                                               |
| Objects of the browser, WebGL, WebGPU and other libraries, and code that TypeScript does not accept                                                                   | 411       | `WebglGraphicsDevice.setViewport` | [#1638](https://github.com/bhouston/verifyscript/issues/1638), [#1852](https://github.com/bhouston/verifyscript/issues/1852), [#1858](https://github.com/bhouston/verifyscript/issues/1858), [#1860](https://github.com/bhouston/verifyscript/issues/1860)                                                                                                                               |
| Accessors that are not a single expression, that read the same field of another object, or that write through another accessor                                        | 265       | `CurveSet.type`                   | [#1721](https://github.com/bhouston/verifyscript/issues/1721), [#1729](https://github.com/bhouston/verifyscript/issues/1729), [#1730](https://github.com/bhouston/verifyscript/issues/1730), [#2211](https://github.com/bhouston/verifyscript/issues/2211), [#2214](https://github.com/bhouston/verifyscript/issues/2214)                                                                |
| Static methods in a file that writes to a calculated key, and members that the project defines at run time                                                            | 205       | `Vec2.angleRad`                   | [#1722](https://github.com/bhouston/verifyscript/issues/1722)                                                                                                                                                                                                                                                                                                                            |
| Objects that can be missing, and optional access                                                                                                                      | 187       | `EventHandler.off`                | [#1723](https://github.com/bhouston/verifyscript/issues/1723), [#1724](https://github.com/bhouston/verifyscript/issues/1724), [#1725](https://github.com/bhouston/verifyscript/issues/1725)                                                                                                                                                                                              |
| Results: copies of an object, arrays, `this` and `Readonly` objects                                                                                                   | 158       | `Quat.clone`                      | [#1585](https://github.com/bhouston/verifyscript/issues/1585), [#1632](https://github.com/bhouston/verifyscript/issues/1632), [#1633](https://github.com/bhouston/verifyscript/issues/1633), [#1650](https://github.com/bhouston/verifyscript/issues/1650), [#2209](https://github.com/bhouston/verifyscript/issues/2209)                                                                |
| Classes that extend `Map`, and methods that use a `Map` in a field while such a class exists                                                                          | 156       | `EventHandler.initEventHandler`   | [#2303](https://github.com/bhouston/verifyscript/issues/2303)                                                                                                                                                                                                                                                                                                                            |
| Destructuring, locals without an initial value, and assignments to a destructured name                                                                                | 130       | `Frustum.clone`                   | [#823](https://github.com/bhouston/verifyscript/issues/823)                                                                                                                                                                                                                                                                                                                              |
| Constants of other modules, tables, and module variables that change                                                                                                  | 114       | `DynamicSkyEffect._hasClouds`     | [#1656](https://github.com/bhouston/verifyscript/issues/1656), [#1743](https://github.com/bhouston/verifyscript/issues/1743), [#2059](https://github.com/bhouston/verifyscript/issues/2059), [#2121](https://github.com/bhouston/verifyscript/issues/2121), [#2166](https://github.com/bhouston/verifyscript/issues/2166), [#2216](https://github.com/bhouston/verifyscript/issues/2216) |
| Methods in an object literal                                                                                                                                          | 95        | `generateLightsKey`               | [#1841](https://github.com/bhouston/verifyscript/issues/1841)                                                                                                                                                                                                                                                                                                                            |
| Expressions and statements: `instanceof`, `typeof`, `new` in an expression, `delete`, `arguments` and loops without a bound                                           | 77        | `TextureRenderer.channels`        | [#2005](https://github.com/bhouston/verifyscript/issues/2005), [#2160](https://github.com/bhouston/verifyscript/issues/2160)                                                                                                                                                                                                                                                             |
| Claims that the solver cannot decide, functions where the check gives no useful claim, and arguments of `Math.pow`, `Math.log2` and `Math.sqrt` without a known range | 53        | `Vec4.normalize`                  | [#1642](https://github.com/bhouston/verifyscript/issues/1642), [#2015](https://github.com/bhouston/verifyscript/issues/2015), [#2165](https://github.com/bhouston/verifyscript/issues/2165)                                                                                                                                                                                              |
| A new object as the default of a parameter                                                                                                                            | 48        | `Mat4.getX`                       | [#2304](https://github.com/bhouston/verifyscript/issues/2304)                                                                                                                                                                                                                                                                                                                            |
| Files where the project suppresses a type error                                                                                                                       | 28        | `Picker.getSelectionAsync`        | [on purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                                                                                                                                                      |
| Numbers: the remainder of a fraction, a fraction as text and `Math.clz32`                                                                                             | 17        | `Vec3.toString`                   | [#1577](https://github.com/bhouston/verifyscript/issues/1577), [#1848](https://github.com/bhouston/verifyscript/issues/1848)                                                                                                                                                                                                                                                             |
| Static methods that use `this`                                                                                                                                        | 15        | `Preprocessor.run`                | [#1840](https://github.com/bhouston/verifyscript/issues/1840)                                                                                                                                                                                                                                                                                                                            |
| Asynchronous and generic functions                                                                                                                                    | 12        | `setLocalPosition`                | [#1660](https://github.com/bhouston/verifyscript/issues/1660)                                                                                                                                                                                                                                                                                                                            |

Other limitations made us rewrite code or drop a claim:

- An imported arrow function cannot be called ([#2215](https://github.com/bhouston/verifyscript/issues/2215)), so the branch turns some of them into function declarations.
- The class for a reference to an asset reads its fields before the constructor sets them ([#1838](https://github.com/bhouston/verifyscript/issues/1838)). This stops the check of every method that reaches it, so the branch sets these fields first.
- A boolean field, a setter and a field with an object need a type comment, which the branch adds. The value or the getter shows the type already ([#2301](https://github.com/bhouston/verifyscript/issues/2301), [#2302](https://github.com/bhouston/verifyscript/issues/2302)).
- The remainder of a number with a fraction is not supported ([#1848](https://github.com/bhouston/verifyscript/issues/1848)), so no contract covers the wrapped time of a clip.
- The ranges of many quotients and products are undecided ([#1642](https://github.com/bhouston/verifyscript/issues/1642), [#2165](https://github.com/bhouston/verifyscript/issues/2165)), so these contracts name a special value or an example in place of the exact result.
- Five methods verify in their own file and are refused if other files are checked too, because a class there replaces a getter ([#1729](https://github.com/bhouston/verifyscript/issues/1729)) or extends `Map` ([#2303](https://github.com/bhouston/verifyscript/issues/2303)). They have no contract, because one command checks all files.
- A result of the type `Readonly<Vec3>` is not accepted ([#2305](https://github.com/bhouston/verifyscript/issues/2305)).
- The check of some combinations of files ends with an internal error ([#2306](https://github.com/bhouston/verifyscript/issues/2306)). The branch has no contract that causes it.

## Scope

The contracts cover vectors, colors, curves, quaternions, boxes, spheres, planes and rays, texts, paths and sorted lists, texture and vertex formats, render states, animation clips and transitions, lights, cameras, batches of splats, and calculations of the components. Several contracts state a range, a special value or the fields that a method changes, and not the exact result.

A `@requires` clause that is narrower than the documentation names a limit from the table of bugs, or a range in which the solver can decide the claim. We confirmed every bug by calling the original code through the public API.

The project's Node tests pass as before: 5,617 pass and 78 are skipped. We did not run the tests that need a browser or a GPU.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258978411) verified 383 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. All 155 files stayed together. The regular run used 2,650 MiB at peak and finished in 714 seconds. Modular checking used 7,662 MiB and took 997 seconds. The study keeps regular checking. See [how to interpret these checks](index.md#comparing-check-settings).
