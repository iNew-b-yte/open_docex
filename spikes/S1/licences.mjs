// Lists the licence of every package in spikes/S1/package-lock.json and flags the ones that
// scripts/check-licenses.mjs (ALLOWED_LICENCES, evalSpdx) does not accept. Writes results/licences.json.
// Usage: node licences.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWED_LICENCES, evalSpdx } from '../../scripts/check-licenses.mjs';

const root = import.meta.dirname;
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const rows = [];
for (const [path, meta] of Object.entries(lock.packages)) {
  if (path === '') continue;
  const name = path.replace(/^.*node_modules\//, '');
  let licence = meta.license;
  let source = 'package-lock.json';
  if (licence === undefined) {
    const pj = join(root, path, 'package.json');
    if (existsSync(pj)) {
      const j = JSON.parse(readFileSync(pj, 'utf8'));
      licence = j.license ?? j.licenses;
      source = 'node_modules package.json';
    } else {
      source = 'not found';
    }
  }
  rows.push({
    name,
    version: meta.version,
    licence: licence ?? null,
    source,
    dev: meta.dev === true,
    optional: meta.optional === true,
    allowed: typeof licence === 'string' && evalSpdx(licence),
  });
}
rows.sort((a, b) => a.name.localeCompare(b.name));
const flagged = rows.filter((r) => !r.allowed);
const byLicence = {};
for (const r of rows) byLicence[String(r.licence)] = (byLicence[String(r.licence)] ?? 0) + 1;
const out = {
  allowlist: ALLOWED_LICENCES,
  packageCount: rows.length,
  proPackages: rows.filter((r) => r.name.startsWith('@univerjs-pro/')).map((r) => r.name),
  countsByLicence: byLicence,
  flagged,
  packages: rows,
};
writeFileSync(join(root, 'results', 'licences.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`${rows.length} packages; counts by licence: ${JSON.stringify(byLicence)}`);
console.log(`@univerjs-pro packages: ${out.proPackages.length}`);
console.log(`flagged (not satisfied by the allowlist): ${flagged.length}`);
for (const f of flagged) console.log(`  ${f.name}@${f.version}: ${JSON.stringify(f.licence)} (dev: ${f.dev}, optional: ${f.optional})`);
