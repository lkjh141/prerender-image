#!/usr/bin/env node
'use strict';
// The vulnerability policy for the image (hardening plan, phase P2). It reads the Grype report of the built image and decides what blocks
// the build:
//   - any finding in the known-exploited list (CISA KEV, as Grype reports it): blocks, whatever its severity;
//   - any CRITICAL finding, fixed or not: blocks;
//   - any HIGH finding that has a fixed version: blocks (the weekly rebuild and `apk upgrade` take the fix);
//   - everything else is counted and listed in the summary, never hidden.
// A finding can be accepted only through security/vulnerability-exceptions.json: an id, a reason, an owner, the date it was added and an
// expiry no more than 30 days later. An expired exception stops masking the finding the day it ends, so the build fails again by itself.
// No scanner output is ever trusted to pass: a report that cannot be read fails the policy.
const fs = require('node:fs');

const MAX_DAYS = 30;
const DAY = 86400000;
const ID = /^(CVE-\d{4}-\d{4,}|GHSA(-[23456789cfghjmpqrvwx]{4}){3})$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Negligible', 'Unknown'];

const day = text => {
  assertDate(text);
  return Date.parse(`${text}T00:00:00Z`);
};
function assertDate(text) {
  if (typeof text !== 'string' || !DATE.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) throw new Error(`not a date (YYYY-MM-DD): ${JSON.stringify(text)}`);
}

/** Validates the exceptions file content. Throws with every problem named. */
function parseExceptions(list) {
  if (!Array.isArray(list)) throw new Error('the exceptions file must hold a list');
  const problems = [];
  const seen = new Set();
  list.forEach((entry, index) => {
    const where = `exception ${index + 1}`;
    if (!entry || typeof entry !== 'object') { problems.push(`${where}: not an object`); return; }
    if (typeof entry.id !== 'string' || !ID.test(entry.id)) problems.push(`${where}: id must be a CVE or GHSA id`);
    else if (seen.has(entry.id.toUpperCase())) problems.push(`${where}: ${entry.id} is listed twice`);
    else seen.add(entry.id.toUpperCase());
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20) problems.push(`${where}: a reason of at least 20 characters is required`);
    if (typeof entry.owner !== 'string' || !entry.owner.trim()) problems.push(`${where}: an owner is required`);
    try {
      const added = day(entry.added);
      const expires = day(entry.expires);
      if (expires <= added) problems.push(`${where}: expires must be after added`);
      else if (expires - added > MAX_DAYS * DAY) problems.push(`${where}: an exception lasts at most ${MAX_DAYS} days`);
    } catch (error) { problems.push(`${where}: ${error.message}`); }
  });
  if (problems.length) throw new Error(problems.join('\n'));
  return list.map(entry => ({ ...entry, id: entry.id.toUpperCase() }));
}

const active = (entry, today) => day(entry.expires) >= day(today);

/** The ids a finding answers to: its own and its aliases (a GHSA match covers the CVE it is the same as). */
const idsOf = match => [match.vulnerability?.id, ...(match.relatedVulnerabilities || []).map(related => related.id)].filter(Boolean).map(id => id.toUpperCase());

/** Decides every finding of a Grype JSON report. */
function evaluate(report, exceptions, today) {
  if (!report || !Array.isArray(report.matches)) throw new Error('the Grype report has no list of matches; refusing to pass');
  const out = { blocking: [], excepted: [], reported: [], counts: Object.fromEntries(SEVERITIES.map(name => [name, 0])), expiredUsed: [] };
  const byId = new Map(exceptions.map(entry => [entry.id, entry]));
  for (const match of report.matches) {
    const v = match.vulnerability || {};
    const severity = SEVERITIES.find(name => name.toLowerCase() === String(v.severity || '').toLowerCase()) || 'Unknown';
    out.counts[severity] += 1;
    const fixed = v.fix?.state === 'fixed';
    const known = Array.isArray(v.knownExploited) && v.knownExploited.length > 0;
    const finding = { id: v.id, severity, fixed, fixedIn: v.fix?.versions || [], known, package: `${match.artifact?.name}@${match.artifact?.version}`, type: match.artifact?.type };
    const reasons = [];
    if (known) reasons.push('known exploited');
    if (severity === 'Critical') reasons.push(fixed ? 'critical, fixable' : 'critical, no fix yet');
    else if (severity === 'High' && fixed) reasons.push('high, fixable');
    if (!reasons.length) { out.reported.push(finding); continue; }
    finding.reasons = reasons;
    const entry = idsOf(match).map(id => byId.get(id)).find(Boolean);
    if (entry && active(entry, today)) { out.excepted.push({ ...finding, exception: entry }); continue; }
    if (entry) out.expiredUsed.push({ ...finding, exception: entry });
    out.blocking.push(finding);
  }
  return out;
}

/** Lines for Trivy's ignore file: the active exceptions, with the expiry Trivy understands. */
function trivyIgnore(exceptions, today) {
  return exceptions.filter(entry => active(entry, today)).map(entry => `${entry.id} exp:${entry.expires}`).join('\n') + (exceptions.length ? '\n' : '');
}

function summary(result, today) {
  const lines = ['### Vulnerability policy', '', `Checked ${today}. Blocks: known exploited; critical (fixed or not); high with a fixed version. Everything else is listed, never hidden.`, ''];
  lines.push('| Severity | Findings |', '| --- | --- |', ...SEVERITIES.map(name => `| ${name} | ${result.counts[name]} |`), '');
  const table = (title, rows, extra) => {
    if (!rows.length) return;
    lines.push(`**${title}**`, '', '| Id | Severity | Package | Fixed in | Why |', '| --- | --- | --- | --- | --- |');
    for (const row of rows) lines.push(`| ${row.id} | ${row.severity} | ${row.package} | ${row.fixedIn.join(', ') || 'no fix yet'} | ${extra(row)} |`);
    lines.push('');
  };
  table('Blocking', result.blocking, row => row.reasons.join(', '));
  table('Accepted by a dated exception', result.excepted, row => `until ${row.exception.expires}, ${row.exception.owner}`);
  const unfixedHigh = result.reported.filter(row => row.severity === 'High' && !row.fixed);
  table('High with no fixed version yet (reported, not blocking)', unfixedHigh, () => 'no fix exists');
  if (result.expiredUsed.length) lines.push(`**An exception has ended:** ${result.expiredUsed.map(row => `${row.exception.id} (${row.exception.expires})`).join(', ')}.`, '');
  return lines.join('\n');
}

function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const today = arg('--today') || new Date().toISOString().slice(0, 10);
  const exceptions = parseExceptions(JSON.parse(fs.readFileSync(arg('--exceptions') || 'security/vulnerability-exceptions.json', 'utf8')));
  if (arg('--trivyignore')) fs.writeFileSync(arg('--trivyignore'), trivyIgnore(exceptions, today));
  if (!arg('--grype')) return 0;
  const result = evaluate(JSON.parse(fs.readFileSync(arg('--grype'), 'utf8')), exceptions, today);
  const text = summary(result, today);
  console.log(text);
  if (arg('--summary')) fs.appendFileSync(arg('--summary'), `${text}\n`);
  if (result.blocking.length) { console.error(`::error::${result.blocking.length} finding(s) block the build: ${result.blocking.map(row => `${row.id} (${row.reasons.join(', ')})`).join('; ')}`); return 1; }
  return 0;
}

module.exports = { parseExceptions, evaluate, trivyIgnore, summary, MAX_DAYS };
if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(`::error::${error.message}`); process.exitCode = 2; }
}
