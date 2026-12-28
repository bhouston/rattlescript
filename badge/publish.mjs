const branch = 'heads/rattlescript-badges';

export async function publish(coverage, request) {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(coverage) || Number(coverage) > 100)
    throw new Error('Expected a RattleScript coverage percentage from 0 to 100');
  const label = `RattleScript verified ${coverage}%`;
  const content = `<svg xmlns="http://www.w3.org/2000/svg" width="186" height="20" role="img" aria-label="${label}">
  <title>${label}</title>
  <clipPath id="corners"><rect width="186" height="20" rx="3"/></clipPath>
  <g clip-path="url(#corners)">
    <rect width="126" height="20" fill="#464d55"/>
    <rect x="126" width="60" height="20" fill="#096a74"/>
  </g>
  <g fill="white" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="63" y="14">RattleScript verified</text>
    <text x="156" y="14">${coverage}%</text>
  </g>
</svg>\n`;

  // Start an independent history. Preserve any other files on subsequent updates.
  const ref = await request('ref/' + branch);
  const parent = ref?.object.sha;
  const base = parent && (await request('commits/' + parent)).tree.sha;
  const tree = await request('trees', 'POST', {
    base_tree: base,
    tree: [{ path: 'verified.svg', mode: '100644', type: 'blob', content }],
  });
  if (tree.sha === base) return;
  const { sha } = await request('commits', 'POST', {
    message: 'Update RattleScript verified coverage to ' + coverage + '%',
    tree: tree.sha,
    parents: parent ? [parent] : [],
  });
  if (parent) await request('refs/' + branch, 'PATCH', { sha, force: false });
  else await request('refs', 'POST', { ref: 'refs/' + branch, sha });
}
