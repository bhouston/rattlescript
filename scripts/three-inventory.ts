import { strict as assert } from 'node:assert';

type Report = { proofLevels: { file: string; name: string }[] };

function proven(report: Report) {
  return new Set(
    report.proofLevels.map(
      ({ file, name }) =>
        file.replaceAll('\\', '/').replace(/^.*\btarget\/src\//, '') + '#' + name.replace(/ \(.*\)$/, ''),
    ),
  );
}

/** Recheck missing keys on their own source. Keep the batch evidence separate from the narrower check. */
export function compareThree(inventory: string[], batches: Report[], checkFile: (file: string) => Report) {
  assert.equal(new Set(inventory).size, inventory.length, 'Duplicate Three.js baseline key');
  const files = [...new Set(inventory.map((key) => key.split('#')[0]!))];
  assert.equal(batches.length, Math.ceil(files.length / 3), 'Incomplete Three.js batches');
  const proofs = batches.map(proven);
  const individual = new Map<string, Set<string>>();
  return inventory.map((key) => {
    const file = key.split('#')[0]!;
    const index = files.indexOf(file);
    const batch = Math.floor(index / 3);
    const report = 'three-' + batch * 3 + '.json';
    if (proofs[batch]!.has(key)) return { key, report, status: 'verified' };
    if (!individual.has(file)) individual.set(file, proven(checkFile(file)));
    return {
      key,
      report,
      individual: 'individual-' + index + '.json',
      status: individual.get(file)!.has(key) ? 'separate-only' : 'unverified',
    };
  });
}
