# Library study protocol

Freeze the verifier at [8693762](https://github.com/bhouston/verifyscript/commit/869376274214628d4b7f897bf6c7e9039d12df2f) before inspecting or checking the sample. No hits for these packages in existing study or test code. Use exact npm releases, with no dependency install scripts.

## Fixed sample

Choose one family of easing curves, four summary operations and four general utilities. This is a purposive sample of small public APIs whose behavior can be tested independently. The denominator is the following 12 names. Keep failures and missing contracts in the table. No substitutions after seeing the implementations.

| Release                 | Names                                              | Intended properties                                                         |
| ----------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| d3-ease 3.0.1           | easeLinear, easeQuadIn, easeQuadOut, easeQuadInOut | Endpoint and midpoint values on [0,1]                                       |
| simple-statistics 7.8.8 | min, max, sign, sumSimple                          | A two-element sample with known extrema and total, signs of -1, 0 and 1     |
| lodash-es 4.17.21       | identity, eq, defaultTo, isNil                     | Boolean identity and equality, NaN fallback, null and undefined recognition |

## Rules

- Include the exact named function declaration from the published source, leaving its executable text unchanged. Place a fresh JSDoc contract immediately before it. Record extraction and dependency assumptions. No rewriting imports, adding wrappers, or replacing helpers to obtain green results. If an implementation is unavailable or depends on unsupported syntax, record that explicitly.
- Attempt each expressible contract separately via the ordinary JavaScript checker in binary64 mode with its default ES pack. Keep the default query budget. Use independent expected results on representative inputs, without copying the function formula. Count annotation lines and record setup effort separately.
- Assign each entry one status. Missing contract means the intended domain cannot be stated with the available annotations. Attempted entries split into verified, unsupported (including frontend diagnostics), inconclusive (unknown or timeout) and refuted (a counterexample). Investigate infra failures separately.
- After manual source inspection, replay the same cases on standalone pure functions in Node. For each verified example introduce a plausible wrong result or branch and compare the solver outcome with Node. Report introduced defects separately from any originals. Never execute unreviewed package code.
- Preserve provenance and licenses. Report recurring blockers and special recognizer requirements. Keep any later adaptations or different verifier revisions out of this baseline. These counts measure this selection and these properties only.
