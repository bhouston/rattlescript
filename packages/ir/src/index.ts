/**
 * The intermediate language of VerifyScript and the engine that checks it. `@verifyscript/core` lowers source code to
 * this language. Any release can change it.
 *
 * @packageDocumentation
 */
import * as sampling from './verified-sampling.js';
export * from './ir.js';
export * from './shapes.js';
export * from './settings.js';
export type { GoalEvidence, ProofGoal } from './answer.js';
export { type Binary64Range, corners, hull, operations } from './binary64-range.js';
export {
  type DerivationStep,
  type LinearProof,
  type LinearProofGoal,
  type LinearProofStep,
  ProofTape,
} from './certificates.js';
export { setters } from './dates.js';
export { dependencies, mayThrow, solve } from './engine.js';
export {
  type BoundContract,
  errorChecks,
  rank,
  withinAbsolute,
  withinMidpoint,
  withinRelative,
  withinUlps,
  predicate as boundPredicate,
} from './error-budget.js';
export { type GenerationOptions, findCounterexample } from './generated-inputs.js';
export { NullableElements, type TypeArguments, instantiateSort, recordFields, recordSort } from './generics.js';
export { ProofPass, type Wider } from './incremental.js';
export { declareInt, suggestIntegers, wholeType } from './number-types.js';
export { integerDomain, listed, numericRefinement, numericSort, predicate } from './numeric-refinement.js';
export type { Premise, Support } from './premises.js';
export {
  type Match,
  countDelimiter,
  coversSet,
  exactMatch,
  fixedText,
  literalParts,
  parseMatch,
  parseRegex,
} from './regex.js';
export {
  type ReplayInput,
  type ReplayRecord,
  type ReplayScalar,
  renderInputs,
  replayArrays,
  replayWitnesses,
} from './replay-arrays.js';
export type { ContractStrength, ContractSummary, NumericAssumptions, Review, ReviewCase } from './review.js';
export { resourceLimits } from './solver-limits.js';
export { maxRepeat, overlaps, quote } from './strings.js';
export { tags } from './terms.js';
export {
  integerInRange,
  normalizeClause,
  possibleCancellation,
  possibleUnderflow,
  trigArity,
  validIntegerBounds,
  validLoopCount,
  validMatrixIndex,
  validNormalizedValue,
  validQueryLimit,
  validSchemaLength,
} from './verified-es.js';
// The JSDoc of these uses number types that a program without core does not have.
export const nextState: (state: number) => number = sampling.nextState;
export const validSeed: (seed: number) => boolean = sampling.validSeed;
