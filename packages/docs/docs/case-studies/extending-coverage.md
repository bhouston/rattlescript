---
title: Which changes could extend coverage
sidebar_label: Extending coverage
---

# Which changes could extend coverage?

A function can fail several checks. Counting the first diagnostic overstates the benefit of fixing it. For example, accepting `ArrayLike<T>` as a dense array in an exploratory copy of es-toolkit removed the first obstacle for 30 functions. None verified and 22 next needed nullable arrays. A real array-like object can have holes and a fractional length.

The [blocker survey](https://github.com/bhouston/verifyscript/issues/813) measured groups of changes together. The table orders candidates by the upper bound in those probes. Each row counts functions with no other known obstacle. The projects used different inventories, and the bounds are not counts of proofs.

| Project    | Changes to investigate together                                                                                              |   Upper bound |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------: |
| PixiJS     | Resolve class dependencies, strict type errors, receiver identities and allocations before base classes and optional members |   910 methods |
| Recharts   | Read optional, nested and union records, return records and follow array expressions                                         | 165 functions |
| Hono       | Model platform objects, application records and the classes that use both                                                    |  31 functions |
| es-toolkit | Combine typed callbacks with map and set operations and array expressions in the collection helpers                          |  18 functions |

Start with a small group of callers and their dependencies. In PixiJS the bound was just 59 before resolving base classes, then 531 with them. The [study artifacts](https://github.com/bhouston/verifyscript/actions/runs/52666500754) show how to check a change against actual contracts. Compare the names in `baseline.json` and `expanded.json`. PixiJS retains all 103 baseline names among 105 expanded proofs. The separate warning for the replacement of `Rectangle.containsRect` remains.
