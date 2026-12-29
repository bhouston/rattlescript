/**
 * Check JavaScript, TypeScript and VerifyScript contracts from Node.js.
 *
 * Start with {@link verify} to check existing code or {@link compile} to build
 * a native module. Use {@link requires} and {@link ensures} inside TypeScript
 * functions to specify caller obligations and return guarantees.
 *
 * @packageDocumentation
 */
export * from './annotations.js';
export {
  findPromiseCounterexample,
  replayPromises,
  type PromiseProperty,
  type PromiseObservation,
  type PromiseSearchOptions,
  type PromiseLimits,
} from './promise-order.js';
export * from './verify.js';
export { suggestContracts, type ContractSuggestion, type ContractSuggestionReport } from './suggest-contracts.js';
export type { FieldAccess, Permissions } from './field-access.js';
export type { Support, Premise } from './premises.js';
export type { Location } from './ir.js';
export {
  findCommandCounterexample,
  replayCommands,
  type CommandModel,
  type CommandOptions,
  type CommandReplay,
} from './model-commands.js';
export type { TrustedDeclaration } from './assumptions.js';
export { hasContract, loadProject, type Project, type ProjectSettings } from './project.js';
export { verifyWithReplay, type ReplayObservation, type ReplayReport } from './replay.js';
export { suggestAnnotations, type AnnotationSuggestion } from './suggest-annotations.js';
export { createLoopProof, verifyWithLoopProof, type LoopProof } from './loop-proof.js';
export { findCounterexample, type GenerationOptions } from './generated-inputs.js';
