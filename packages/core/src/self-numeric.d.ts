// Compile concise numeric JSDoc before dist/annotations.d.ts exists.
// oxlint-disable-next-line typescript/consistent-type-imports -- an import statement would turn these global declarations into a module
type float64 = import('./annotations.js').float64;
// oxlint-disable-next-line typescript/consistent-type-imports -- an import statement would turn these global declarations into a module
type uint32 = import('./annotations.js').uint32;
