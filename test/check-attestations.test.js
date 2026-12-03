'use strict';
// scripts/check-attestations.sh on a small fake OCI layout: provenance and an SBOM with packages pass; a missing statement or an empty SBOM fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '..', 'scripts', 'check-attestations.sh');
const haveJq = spawnSync('jq', ['--version']).status === 0;

function layout({ provenance = true, sbomPackages = 30, sbom = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attest-'));
  fs.mkdirSync(path.join(dir, 'blobs', 'sha256'), { recursive: true });
  const put = value => {
    const body = typeof value === 'string' ? value : JSON.stringify(value);
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    fs.writeFileSync(path.join(dir, 'blobs', 'sha256', hash), body);
    return `sha256:${hash}`;
  };
  const layers = [];
  if (provenance) layers.push({ digest: put({ predicateType: 'https://slsa.dev/provenance/v1', predicate: { buildType: 'x' } }), annotations: { 'in-toto.io/predicate-type': 'https://slsa.dev/provenance/v1' } });
  if (sbom) layers.push({ digest: put({ predicateType: 'https://spdx.dev/Document', predicate: { spdxVersion: 'SPDX-2.3', packages: Array.from({ length: sbomPackages }, (_, i) => ({ name: `pkg${i}` })) } }), annotations: { 'in-toto.io/predicate-type': 'https://spdx.dev/Document' } });
  const attestation = put({ layers });
  const image = put({ layers: [] });
  const index = put({ manifests: [{ digest: image }, { digest: attestation, annotations: { 'vnd.docker.reference.type': 'attestation-manifest' } }] });
  return { dir, index };
}
const run = options => {
  const { dir, index } = layout(options);
  const out = path.join(dir, 'sbom.json');
  const result = spawnSync('bash', [script, dir, index, out], { encoding: 'utf8' });
  return { ...result, out };
};

test('provenance and an SBOM with packages pass, and the SBOM is written out', { skip: !haveJq && 'jq is not installed' }, () => {
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(result.out, 'utf8')).packages.length, 30);
});

test('a missing provenance statement fails', { skip: !haveJq && 'jq is not installed' }, () => {
  const result = run({ provenance: false });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no build provenance/);
});

test('a missing SBOM fails', { skip: !haveJq && 'jq is not installed' }, () => {
  const result = run({ sbom: false });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no SBOM/);
});

test('an SBOM that lists almost nothing fails', { skip: !haveJq && 'jq is not installed' }, () => {
  const result = run({ sbomPackages: 3 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /looks empty/);
});
