# Instructions for LLM agents

This repository builds, scans and publishes a hardened container image for the Prerender service. Read `README.md` and
`docs/automerge-and-verification.md` before you change a workflow. This file is short on purpose: it holds the rules that apply to every
change. The owner's longer rules live in the StageRage repository's `AGENTS.md`; where the two differ, this file wins here.

## Hard rules

1. **Work only on the branch you were given.** Never commit or push to `main`. A push to `main` builds and publishes the image to
   `ghcr.io`, which is a release.
2. **Never write a secret value anywhere**: not in code, tests, logs, commit messages, pull request text or comments. Name a secret by
   its variable name only. The secret scan (`Secret scan (gitleaks)`) runs on every change.
3. **Do not weaken a control.** Do not remove or relax: the `Verified` check and the jobs it needs, the pinned action SHAs (every
   `uses:` is a full 40-character SHA with a version comment), the scanners (Trivy, Grype and their dated exceptions in
   `security/vulnerability-exceptions.json`), the checksum check of the archive that is published, the attestation checks, zizmor,
   hadolint, gitleaks, or the read-only, no-capability way the image is started in the tests. A required check name must not change.
4. **Do not skip or disable a test to get green.** A failing test means the change is wrong or the test is out of date.
5. **Every workflow job has `timeout-minutes` and the narrowest `permissions`.** Checkout uses `persist-credentials: false` unless a later
   step needs the token, and a comment says why.
6. **No scanner, fuzzer or load test runs against any host that is not this runner's loopback address.**
7. **Name no AI model anywhere in repository content.**

## Merge process (owner decision, 2026-12-04)

Applies to every pull request. `main` allows no admin bypass.

1. **Local checks first**, on the branch, with the real output: `actionlint` and `shellcheck` (the versions the workflows pin),
   `zizmor`, a YAML parse of every workflow, and the repository's own tests (`npm ci --ignore-scripts && npm test`). If one fails, no pull
   request is opened.
2. **Open the pull request** with every section filled in. Then cancel the runs that your own push started, and only those, and only
   while they are `queued` or `in_progress`. Report the link, the head SHA, the local results and the cancelled run IDs.
3. **Wait.** The owner says "run the required jobs"; only the required checks of that pull request are re-run.
4. **The owner approves and merges** with a merge commit and the tested head SHA. If the head changed, stop and report. An approval of the
   current head by a person with write access also lets the auto-merge workflow merge once `Verified` has passed, so approve only when you
   mean to merge.
5. **After the merge** a run on `main` publishes the image. It is not cancelled by an agent.
6. **Never:** an admin bypass, a branch-protection change, a direct push to `main`, a force push, a disabled test, or a run on `main`
   cancelled by an agent.

## Commands

```sh
npm ci --ignore-scripts      # install the locked dependencies
npm test                     # every suite; the browser suites need CHROME_BIN, the rest run without it
node --test --test-concurrency=1 test/workflow-gates.test.js   # after editing any workflow
```
