const branch = 'heads/verifyscript-badges';

export async function publish(coverage, request, label = 'verified', file = 'verified.svg') {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(coverage) || Number(coverage) > 100)
    throw new Error('Expected a coverage percentage from 0 to 100');
  if (!/^[\w ]+$/.test(label)) throw new Error('Expected a label of letters, digits and spaces');
  if (!/^[\w-]+\.svg$/.test(file)) throw new Error('Expected the name of an SVG file');
  const verified = label === 'verified';
  const percentage = verified ? String(Math.round(Number(coverage))) : coverage;
  const content = verified ? verifiedBadge(percentage) : customBadge(label, percentage);

  // Start an independent history. Preserve any other files on subsequent updates.
  const ref = await request('ref/' + branch);
  const parent = ref?.object.sha;
  const base = parent && (await request('commits/' + parent)).tree.sha;
  const tree = await request('trees', 'POST', {
    base_tree: base,
    tree: [{ path: file, mode: '100644', type: 'blob', content }],
  });
  if (tree.sha === base) return;
  const { sha } = await request('commits', 'POST', {
    message: `Update ${file} to ${percentage}%`,
    tree: tree.sha,
    parents: parent ? [parent] : [],
  });
  if (parent) await request('refs/' + branch, 'PATCH', { sha, force: false });
  else await request('refs', 'POST', { ref: 'refs/' + branch, sha });
}

function verifiedBadge(percentage) {
  // Allow seven more pixels for each additional digit in Verdana at 11px.
  const right = 28 + 7 * (percentage.length - 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${52 + right}" height="20" role="img" aria-label="verified: ${percentage}%">
  <title>verified: ${percentage}%</title>
  <clipPath id="corners"><rect width="${52 + right}" height="20" rx="3"/></clipPath>
  <g clip-path="url(#corners)">
    <rect width="52" height="20" fill="#555"/>
    <rect x="52" width="${right}" height="20" fill="#ffce36"/>
  </g>
  <g font-family="Verdana, Geneva, DejaVu Sans, sans-serif" font-size="11" text-anchor="middle" text-rendering="geometricPrecision">
    <text x="26" y="14" fill="#fff">verified</text>
    <text x="${52 + right / 2}" y="14" fill="#000">${percentage}%</text>
  </g>
</svg>\n`;
}

function customBadge(label, coverage) {
  const title = `${label} ${coverage}%`;
  // About 6 pixels a character, with padding.
  const left = 6 * label.length;
  const width = left + 60;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}">
  <title>${title}</title>
  <clipPath id="corners"><rect width="${width}" height="20" rx="3"/></clipPath>
  <g clip-path="url(#corners)">
    <rect width="${left}" height="20" fill="#464d55"/>
    <rect x="${left}" width="60" height="20" fill="#096a74"/>
  </g>
  <g fill="white" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="${left / 2}" y="14">${label}</text>
    <text x="${left + 30}" y="14">${coverage}%</text>
  </g>
</svg>\n`;
}
