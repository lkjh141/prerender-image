'use strict';
// The release gate (hardening plan, phase P1): the image is built once, scanned and tested, and only that archive is published, and only
// when every gate has passed. These checks read .github/workflows/build.yml as text, so a change that rebuilds in the publish job, drops a
// gate from it, or publishes without the checksum check fails here before it can reach main.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build.yml'), 'utf8');
const job = name => {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][a-z-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
};
const needs = body => {
  const match = /\n    needs: (\[[^\]]*\]|[a-z-]+)/.exec(body);
  assert.ok(match, 'the job declares needs');
  return match[1].replace(/[\[\]\s]/g, '').split(',');
};

test('the image job builds one OCI archive and keeps it for the publish job', () => {
  const image = job('image');
  assert.match(image, /type=oci,dest=\$\{\{ runner\.temp \}\}\/image\.oci\.tar/);
  assert.match(image, /provenance: mode=max/);
  assert.match(image, /sbom: true/);
  assert.match(image, /no-cache: true/, 'a fresh `apk upgrade` on every build');
  assert.match(image, /archive_sha256/);
  assert.match(image, /actions\/upload-artifact@[0-9a-f]{40}/);
  assert.match(image, /skopeo copy --override-os linux --override-arch amd64 "oci-archive:/, 'the tests and the scan run on the image loaded from the archive');
  assert.match(image, /image-ref: prerender-image:ci/);
  assert.match(image, /Rehearse the promotion/, 'every run rehearses the copy of the archive with its attestations');
});

test('the image job applies the scanning policy: Trivy (fixable, secrets, misconfiguration), Grype, dated exceptions and the SBOM', () => {
  const image = job('image');
  assert.match(image, /scripts\/vuln-policy\.js --exceptions security\/vulnerability-exceptions\.json --trivyignore/, 'the exceptions reach Trivy');
  assert.match(image, /trivyignores: \$\{\{ runner\.temp \}\}\/trivyignore/);
  assert.match(image, /scanners: secret/);
  assert.match(image, /scan-type: config/);
  assert.match(image, /anchore\/scan-action@[0-9a-f]{40}/);
  assert.match(image, /scripts\/vuln-policy\.js --grype/, 'the Grype report goes through the policy');
  assert.match(image, /scripts\/check-attestations\.sh/);
  assert.match(image, /name: sbom-spdx/);
  assert.doesNotMatch(image, /continue-on-error/, 'no scan in the image job may fail softly');
  assert.doesNotMatch(image, /exit-code: '0'/, 'no scan may be told to pass');
});

test('the publish job never builds', () => {
  const publish = job('publish');
  assert.doesNotMatch(publish, /build-push-action|docker build|buildx build|setup-buildx/);
  assert.doesNotMatch(publish, /actions\/checkout/, 'no source is needed to copy an archive');
  assert.match(publish, /actions\/download-artifact@[0-9a-f]{40}/);
  assert.match(publish, /skopeo copy --all /);
});

test('the publish job starts only when every gate has passed', () => {
  const list = needs(job('publish'));
  for (const gate of ['image', 'secrets', 'workflow-lint', 'dockerfile-lint']) assert.ok(list.includes(gate), `publish needs ${gate}`);
  assert.match(job('publish'), /if: github\.event_name != 'pull_request' && \(github\.ref == 'refs\/heads\/main' \|\| startsWith\(github\.ref, 'refs\/tags\/v'\)\)/, 'only main and release tags publish');
  const verified = needs(job('verified'));
  for (const name of ['test', 'adversarial', 'image', 'publish', 'verify-published', 'secrets', 'workflow-lint', 'dockerfile-lint']) assert.ok(verified.includes(name), `Verified needs ${name}`);
});

test('the publish job checks the archive against the checksum of the one that was scanned, and that every tag got the same digest', () => {
  const publish = job('publish');
  assert.match(publish, /needs\.image\.outputs\.archive_sha256/);
  assert.match(publish, /sha256sum "\$RUNNER_TEMP\/archive\/image\.oci\.tar"/);
  assert.match(publish, /\[ "\$actual" = "\$EXPECTED" \]/);
  assert.match(publish, /\[ "\$this" = "\$digest" \]/);
});

test('the published image is verified: it runs, carries its attestations and its provenance verifies', () => {
  const verify = job('verify-published');
  assert.match(verify, /scripts\/smoke\.sh/);
  assert.match(verify, /attestation-manifest/);
  assert.match(verify, /gh attestation verify/);
});

test('every action in the workflow is pinned to a full commit SHA', () => {
  const uses = [...text.matchAll(/^\s*-?\s*uses: ([^\s#]+)/gm)].map(match => match[1]);
  assert.ok(uses.length > 5);
  for (const ref of uses) assert.match(ref, /@[0-9a-f]{40}$/, `${ref} is pinned`);
});

// ---- Hardening plan (2026-12-04): runner monitoring (H), the attested SBOM (P4) and the weekly nuclei scan (P6) ----------------------------
const workflowDir = path.join(__dirname, '..', '.github', 'workflows');
const workflows = fs.readdirSync(workflowDir).filter(name => name.endsWith('.yml')).map(name => [name, fs.readFileSync(path.join(workflowDir, name), 'utf8')]);

test('every action in every workflow is pinned to a full commit SHA with a version comment', () => {
  let count = 0;
  for (const [name, body] of workflows) {
    for (const match of body.matchAll(/^\s*-?\s*uses: (\S+)(.*)$/gm)) {
      count += 1;
      assert.match(match[1], /@[0-9a-f]{40}$/, `${name}: ${match[1]} is pinned`);
      assert.match(match[2], /# v\d/, `${name}: ${match[1]} names its version in a comment`);
    }
  }
  assert.ok(count > 25);
});

test('harden-runner watches the network (audit only) as the first step of every job, and blocks nothing', () => {
  const first = /^    steps:\n      - name: Watch the runner's network connections \(audit only, plan H\)\n        uses: step-security\/harden-runner@[0-9a-f]{40} # v\d+\.\d+\.\d+\n        with:\n          egress-policy: audit\n\n/gm;
  let jobs = 0;
  for (const [name, body] of workflows) {
    const steps = (body.match(/^    steps:\n/gm) || []).length;
    jobs += steps;
    assert.equal((body.match(first) || []).length, steps, `${name}: every job starts with the audit step`);
    assert.doesNotMatch(body, /egress-policy: block/, `${name}: block mode is the owner's decision after the reports`);
    assert.doesNotMatch(body, /disable-sudo|allowed-endpoints/, `${name}: no allow-list before two weeks of reports`);
  }
  assert.ok(jobs >= 17, 'all jobs of all workflows were counted');
});

test('the SBOM of the scanned image is attested for the published digest, and verified after publishing', () => {
  const publish = job('publish');
  assert.match(publish, /actions\/download-artifact@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+name: sbom-spdx/, 'the SBOM comes from the image job, not from a rebuild');
  assert.match(publish, /actions\/attest-sbom@[0-9a-f]{40} # v4/);
  assert.match(publish, /sbom-path: \$\{\{ runner\.temp \}\}\/sbom\/sbom\.spdx\.json/);
  assert.match(publish, /subject-digest: \$\{\{ steps\.publish\.outputs\.digest \}\}\n\s+sbom-path/, 'the SBOM is attested for the digest that was published');
  assert.match(publish, /sbom_predicate_type: \$\{\{ steps\.sbom_type\.outputs\.predicate_type \}\}/);
  assert.match(publish, /https:\/\/spdx\.dev\/Document\*\) ;;/, 'only an SPDX predicate type is accepted');
  assert.ok(publish.indexOf('attest-build-provenance') < publish.indexOf('attest-sbom'), 'provenance first, then the SBOM');
  const verify = job('verify-published');
  assert.match(verify, /gh attestation verify "oci:\/\/\$\{IMAGE\}@\$\{DIGEST\}" --repo "\$GITHUB_REPOSITORY" --predicate-type "\$PREDICATE_TYPE"/);
  assert.match(verify, /needs\.publish\.outputs\.sbom_predicate_type/);
  assert.match(verify, /max >= 20/, 'an SBOM that lists almost nothing does not pass');
  assert.doesNotMatch(verify, /continue-on-error/);
});

test('the weekly nuclei scan runs on its own schedule, outside Verified, against the loopback address only', () => {
  const [, body] = workflows.find(([name]) => name === 'nuclei-image.yml');
  const noComments = body.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.match(noComments, /schedule:\n\s+- cron: '[^']+'/);
  assert.doesNotMatch(noComments, /pull_request|push:/, 'it never runs on a pull request or a push');
  assert.match(noComments, /TARGET: http:\/\/127\.0\.0\.1:3400/);
  assert.match(noComments, /sha256sum -c -/, 'the nuclei archive is checked against its pinned digest');
  assert.match(noComments, /NUCLEI_SHA256: [0-9a-f]{64}/);
  assert.match(noComments, /case "\$TARGET" in http:\/\/127\.0\.0\.1:\*\)/, 'the step refuses any other target');
  assert.match(noComments, /--cap-drop ALL --security-opt no-new-privileges:true/);
  assert.match(noComments, /timeout-minutes: \d+/);
  assert.doesNotMatch(noComments, /ghcr\.io\/[a-z0-9-]+\/prerender-image/, 'the image comes from the repository variable, not a hard-coded owner');
  // Nothing in the Build workflow depends on it, so it can never hold a merge.
  assert.doesNotMatch(text, /nuclei/);
  assert.ok(!needs(job('verified')).includes('nuclei-image'));
});
