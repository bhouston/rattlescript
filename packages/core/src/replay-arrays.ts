// Only complete scalar arrays can be replayed. Keep their cells with the model
// without adding implementation details to the public diagnostic.
export const replayArrays = new WeakMap<Record<string, string>, Map<string, readonly string[]>>();
