// TypeScript build counterparts of the verifier's Node pack.
// Kept local to this project. The verifier reads the selected packs directly.
type NodePerformance = Pick<typeof performance, 'now'>;
