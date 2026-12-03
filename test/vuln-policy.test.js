'use strict';
// The vulnerability policy (scripts/vuln-policy.js): what blocks a build, what is only reported, and how a dated exception behaves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseExceptions, evaluate, trivyIgnore, summary } = require('../scripts/vuln-policy.js');

const TODAY = '2026-12-02';
const match = (id, severity, { fixed = false, known = false, related = [], name = 'libexample', version = '1.0' } = {}) => ({
  vulnerability: { id, severity, fix: { state: fixed ? 'fixed' : 'not-fixed', versions: fixed ? ['1.1'] : [] }, knownExploited: known ? [{ cve: id }] : [] },
  relatedVulnerabilities: related.map(item => ({ id: item })),
  artifact: { name, version, type: 'apk' },
});
const report = (...matches) => ({ matches });
const exception = (over = {}) => ({ id: 'CVE-2026-0001', reason: 'No fixed version exists and the code path is not reachable.', owner: 'owner', added: '2026-12-01', expires: '2026-12-20', ...over });

test('a clean report passes and lists nothing as blocking', () => {
  const result = evaluate(report(), [], TODAY);
  assert.deepEqual(result.blocking, []);
});

test('a known-exploited finding blocks whatever its severity', () => {
  for (const severity of ['Low', 'Medium', 'High', 'Critical']) {
    const result = evaluate(report(match('CVE-2026-1111', severity, { known: true })), [], TODAY);
    assert.equal(result.blocking.length, 1, severity);
    assert.ok(result.blocking[0].reasons.includes('known exploited'));
  }
});

test('a critical finding blocks, fixed or not', () => {
  assert.equal(evaluate(report(match('CVE-2026-2222', 'Critical')), [], TODAY).blocking.length, 1);
  assert.equal(evaluate(report(match('CVE-2026-2223', 'Critical', { fixed: true })), [], TODAY).blocking.length, 1);
});

test('a high finding blocks only when a fixed version exists', () => {
  assert.equal(evaluate(report(match('CVE-2026-3333', 'High', { fixed: true })), [], TODAY).blocking.length, 1);
  const unfixed = evaluate(report(match('CVE-2026-3334', 'High')), [], TODAY);
  assert.equal(unfixed.blocking.length, 0);
  assert.equal(unfixed.reported.length, 1, 'it is reported, not hidden');
});

test('medium, low and negligible findings are counted and never block', () => {
  const result = evaluate(report(match('CVE-2026-4441', 'Medium', { fixed: true }), match('CVE-2026-4442', 'Low', { fixed: true }), match('CVE-2026-4443', 'Negligible')), [], TODAY);
  assert.equal(result.blocking.length, 0);
  assert.deepEqual([result.counts.Medium, result.counts.Low, result.counts.Negligible], [1, 1, 1]);
});

test('an active exception masks the finding it names, and the summary says so', () => {
  const result = evaluate(report(match('CVE-2026-0001', 'Critical')), parseExceptions([exception()]), TODAY);
  assert.equal(result.blocking.length, 0);
  assert.equal(result.excepted.length, 1);
  assert.match(summary(result, TODAY), /Accepted by a dated exception/);
});

test('an exception also covers a finding reported under an alias of its id', () => {
  const result = evaluate(report(match('GHSA-abcd-efgh-jklm', 'High', { fixed: true, related: ['CVE-2026-0001'] })), parseExceptions([exception()]), TODAY);
  assert.equal(result.blocking.length, 0);
});

test('an expired exception stops masking: the build fails again by itself', () => {
  const result = evaluate(report(match('CVE-2026-0001', 'Critical')), parseExceptions([exception({ expires: '2026-12-01', added: '2026-11-20' })]), TODAY);
  assert.equal(result.blocking.length, 1);
  assert.equal(result.expiredUsed.length, 1);
  assert.match(summary(result, TODAY), /An exception has ended/);
});

test('an exception for one id never masks another', () => {
  assert.equal(evaluate(report(match('CVE-2026-9999', 'Critical')), parseExceptions([exception()]), TODAY).blocking.length, 1);
});

test('a report that cannot be read fails; it is never taken as a pass', () => {
  for (const bad of [null, {}, { matches: 'none' }, []]) assert.throws(() => evaluate(bad, [], TODAY), /refusing to pass/);
});

test('exceptions are validated: id, reason, owner, dates and the 30-day limit', () => {
  assert.doesNotThrow(() => parseExceptions([exception()]));
  const cases = [
    [{ id: 'not-an-id' }, /id must be/],
    [{ reason: 'too short' }, /reason of at least 20/],
    [{ owner: '' }, /owner is required/],
    [{ added: '01/12/2026' }, /not a date/],
    [{ expires: '2026-11-30' }, /expires must be after added/],
    [{ expires: '2027-02-01' }, /at most 30 days/],
  ];
  for (const [over, message] of cases) assert.throws(() => parseExceptions([exception(over)]), message);
  assert.throws(() => parseExceptions([exception(), exception()]), /listed twice/);
  assert.throws(() => parseExceptions({}), /must hold a list/);
});

test('Trivy gets the active exceptions with their expiry, and nothing else', () => {
  const list = parseExceptions([exception(), exception({ id: 'CVE-2026-0002', added: '2026-11-01', expires: '2026-11-15' })]);
  assert.equal(trivyIgnore(list, TODAY), 'CVE-2026-0001 exp:2026-12-20\n');
  assert.equal(trivyIgnore([], TODAY), '');
});

test('the committed exceptions file is valid, and every entry in it is still active', () => {
  const list = parseExceptions(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'security', 'vulnerability-exceptions.json'), 'utf8')));
  const today = new Date().toISOString().slice(0, 10);
  for (const entry of list) assert.ok(entry.expires >= today, `${entry.id} expired on ${entry.expires}: remove it or fix the finding`);
});

test('the command line exits 1 on a blocking finding, 0 when clean, 2 when the report is unreadable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vuln-policy-'));
  const write = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)); return file; };
  const exceptions = write('exceptions.json', []);
  const run = grype => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'vuln-policy.js'), '--grype', grype, '--exceptions', exceptions, '--today', TODAY], { encoding: 'utf8' });
  assert.equal(run(write('clean.json', report())).status, 0);
  assert.equal(run(write('bad.json', report(match('CVE-2026-5555', 'Critical')))).status, 1);
  assert.equal(run(write('broken.json', 'not json')).status, 2);
  assert.equal(run(path.join(dir, 'missing.json')).status, 2);
  const ignore = path.join(dir, 'trivyignore');
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'vuln-policy.js'), '--exceptions', exceptions, '--trivyignore', ignore, '--today', TODAY], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.equal(fs.readFileSync(ignore, 'utf8'), '');
});
