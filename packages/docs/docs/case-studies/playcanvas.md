---
title: Formal Verification of PlayCanvas
sidebar_label: PlayCanvas
---

# Formal Verification of PlayCanvas

[PlayCanvas](https://github.com/playcanvas/engine) is a 3D engine for the web with rendering, animation, physics, sound and input. We used VerifyScript to formally check contracts on **437 functions and methods** and found **24 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/engine.git
cd engine
npm ci
npm run verify
```

## Example contract

A texture has a chain of smaller copies, the mip levels. [`TextureUtils`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/platform/graphics/texture-utils.js) calculates the size of each one. The contract says that every level has at least one pixel and is not larger than the texture. The last clause is an example with fixed numbers.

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

**The contract.** The documentation says that a transition with an exit time is active in the frame in which the progress passes this time, and that values below 1 are checked in every loop. The engine tests this with [`isExitTimeInFrame`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/framework/anim/controller/anim-controller.js):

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

**The contract.** The children of a blend tree share the weight, so their weights add up to 1. The two 2D trees divide the weights by their sum. For [`AnimBlendTree1D`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/framework/anim/controller/anim-blend-tree-1d.js), the sum is 1 only if the parameter is between the first and the last point. The documentation does not name this limit, so no honest contract holds for all parameters.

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

**The contract.** The option `maxTextureSize` limits the size of the exported textures. A smaller image still needs at least one pixel in each direction. For the size that [`calcTextureSize`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/extras/exporters/core-exporter.js) calculates, this contract fails:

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

**The error.** Both functions in [`math.js`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/core/math/math.js) use bit operations, which drop the fraction.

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

**The error.** If the length is zero, the code in [`vec2.js`](https://github.com/bhouston/engine/blob/verifyscript-case-study/src/core/math/vec2.js), `vec3.js` and `vec4.js` writes nothing. That is right without a source, because the vector is then already zero.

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

The command reports 240 verified declarations and 92 diagnostics. The base constructor calls `initializeContextCaches` before the subclass sets `maxCombinedTextures`. This one early read blocks checks across the class hierarchy ([#2349](https://github.com/bhouston/verifyscript/issues/2349)). The script factory passes the constructor returned by `Object.setPrototypeOf` to the registry. That is the same object as its first argument. Using the returned value avoids a [verifier crash](https://github.com/bhouston/verifyscript/issues/4337).

The engine passes browser objects and callbacks through several layers. `flatShadedIndex` uses a local function ([#491](https://github.com/bhouston/verifyscript/issues/491)), while `DynamicSkyEffect` depends on imported constants ([#2216](https://github.com/bhouston/verifyscript/issues/2216)). Some numerical contracts restrict the input range, so the proofs apply only within the stated bounds.
