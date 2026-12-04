# Security checks and usage limits

This page lists every check that runs on this repository, whether it can block a merge, what usage limit it has, and the owner settings
that the files cannot make. The rules for what a usage limit may do are in the last two sections.

## The checks

| Check | Where | Blocks a merge? | Usage limit | Notes |
| --- | --- | --- | --- | --- |
| Unit tests, production audit, browser suites | `build.yml` (`test`, `adversarial`) | Yes, through **Verified** | None | Existing. |
| Image build, smoke test, attack suites, Trivy | `build.yml` (`image`) | Yes, through **Verified** | None | Existing. The job has no write permission. |
| Vulnerability policy (Trivy fixable HIGH and CRITICAL, Trivy secrets and misconfiguration, Grype, known-exploited) | `build.yml` (`image`), `scripts/vuln-policy.js` | Yes, through **Verified**, and it stops the publish | None | Blocks: a known-exploited finding, a CRITICAL finding (fixed or not), a HIGH finding with a fixed version, a secret in the image, a HIGH or CRITICAL misconfiguration. An unfixed HIGH is reported in the job summary, not blocked. The only way to accept a finding is a dated entry (owner, reason, at most 30 days) in `security/vulnerability-exceptions.json`; it stops masking on its expiry day and the build fails again. Tests: `test/vuln-policy.test.js`. |
| Attestations and SBOM | `build.yml` (`image`), `scripts/check-attestations.sh` | Yes | None | The archive must carry a provenance statement and an SBOM that lists packages; the SPDX SBOM is kept as the `sbom-spdx` artifact for 30 days. Tests: `test/check-attestations.test.js`. |
| Publish and attest | `build.yml` (`publish`) | Runs on pushes only, and only after every gate has passed; a failure fails **Verified** | None | Holds the only write permissions in the build. Copies the scanned archive; never builds. |
| Verify the published image | `build.yml` (`verify-published`) | Yes, on pushes | None | Existing. |
| SBOM attestation (plan P4) | `build.yml` (`publish`, `verify-published`) | Yes, on pushes, through **Verified** | None | The SPDX SBOM that the `image` job read out of the scanned archive is attested for the published digest with `actions/attest-sbom`; `verify-published` then runs `gh attestation verify` with the predicate type that was attested and requires at least 20 listed packages. Test: `test/workflow-gates.test.js`. |
| Network watch (harden-runner, audit mode, plan H) | The first step of every job in every workflow | No | StepSecurity's free community tier | Records each job's outbound connections to a report that is public for a public repository. It blocks nothing. After two weeks of reports the owner may decide on per-job allow-lists; block mode is only ever turned on by the owner's word. Reviewed first: the AgentAvow scan of the action gives `review` (trust 56), with three high findings for `execSync` and spawn in `src/install-agent.ts`, which downloads and starts the monitoring agent; the action is pinned by full SHA to an immutable release. Test: `test/workflow-gates.test.js`. |
| Weekly nuclei scan (plan P6) | `nuclei-image.yml` | No: it is its own workflow, not part of **Verified** | None | Wednesdays, and on request: starts the published `latest` image read-only with no capabilities, scans the loopback address with nuclei (version and SHA-256 pinned; templates fetched that day), and fails the run at High or Critical. It never scans another host. Test: `test/workflow-gates.test.js`. |
| Secret scan (gitleaks 8.30.1) | `build.yml` (`secrets`) | Yes, through **Verified** | None | A generated canary must be flagged; otherwise the job fails. |
| Workflow lint (zizmor 1.31.1) | `build.yml` (`workflow-lint`) | Yes at medium and high, through **Verified** | GitHub API budget for the online audits | Runs through `ci/quota-gate.sh`. Low-severity hints do not block. |
| Dockerfile lint (hadolint 2.14.0) | `build.yml` (`dockerfile-lint`) | Yes, through **Verified** | None | The binary is checked against its SHA-256 first. DL3018 (unpinned `apk add`) is ignored on purpose, in `.hadolint.yaml`: the weekly rebuild exists to take Alpine's security fixes. |
| CodeQL (JavaScript) | `codeql.yml` (advanced setup) | No, unless you make it a required check | None for public repositories | Needs the default setup turned off (owner, see below). |
| CodeQL (Actions, second copy) | `security.yml` (`codeql`) | Only through the code-scanning rule below | None for public repositories | Repeats the Actions analysis of `codeql.yml`. Keep it: code scanning on `main` holds its configuration (`security.yml:codeql/language:actions`), and the `Merge` ruleset holds back any pull request that does not report every configuration `main` has ("Code scanning is still expecting 1 result from CodeQL"). Removing the job would block every later pull request until that configuration is deleted by an admin under Security → Code scanning. |
| OpenSSF Scorecard | `scorecard.yml` | No; informational | GitHub API budget | Runs through a usage-limit decision (last section). |
| Dependency review | `dependency-review.yml` | No, unless you make it a required check | None for public repositories | Fails at high severity. |
| VICE audit (3.5.0) | `security.yml` (`vice`) | No, unless you make it a required check | None | Fails below a score of 70. Read-only: its badge commit and pull-request comment are off. Its depth-1 history module is skipped (gitleaks reads the full history). Uploads its SARIF report to Code Scanning on pushes and the schedule, not on pull requests (a Dependabot or fork token is read-only). |
| Grype (dependency vulnerabilities) | `security.yml` (`grype`) | No, unless you make it a required check | None | Fails on a critical finding. It downloads grype from GitHub releases; if that download fails, the scan is tried once more (a finding fails both attempts). SARIF is uploaded on pushes and the schedule only. |
| govulncheck | `security.yml` (`govulncheck`) | No, unless you make it a required check | None | Reads Go modules only. This repository has none, so it reports "nothing to scan" and starts by itself if a `go.mod` is added. |
| Socket Security (GitHub App) | Installed by the owner | No, unless you make it required | Free plan limits (check the Socket plan page) | Flags malicious npm releases in pull requests. |
| Mend Bolt, Aikido, PR Insights Tagger, DepChecker Bot (GitHub Apps) | Installed by the owner, optional | No, unless you make them required | Mend Bolt: 5 scans per repository per day. Aikido: 2 repositories on the free plan. | Optional. Read each app's data terms before installing. |

## What a usage limit may and may not do

1. **A usage limit may skip a scan. It may never pass a finding.** `ci/quota-gate.sh` passes a step only when the tool's own output says
   the limit was reached (for example `API rate limit exceeded`, `secondary rate limit`, `monthly quota exceeded`, `HTTP 429`). A finding, a
   crash, a bad configuration, an authorisation error or a network error keeps the tool's exit status. The wording it recognises is tested in
   `test/ci-quota-gate.test.js`. A finding is never a usage limit: when the output contains a tool diagnostic (for zizmor, a line starting
   `error[`, `warning[`, `info[`, `help[` or `note[`), the step keeps the tool's exit status, even if the text also quotes limit wording.
   zizmor reports a refused REST call only as its status and URL, so a 403 from `api.github.com` counts as a usage limit only when the
   job's GitHub API budget is at zero. Any other 403, and any 401, fails the step.
2. **A skipped scan is visible.** The step prints a `::warning` annotation and writes a note to the job summary saying that the scan did not
   run. The next run of the same check covers it again.
3. **Scorecard decides differently.** Scorecard reports errors, not findings, so a failed run has no output to read. The job instead checks
   its own GitHub API budget: if it is used up (`remaining` is 0), the failure is a usage limit and the job passes with a warning. Any other
   failure fails the job.
4. **GitHub Apps cannot be wrapped from this repository.** Their usage limits are enforced by the app. The only protection this repository
   can give is that none of them is a required check, so their limit failures cannot block a merge.

## Owner settings (cannot be set from files)

- **Secret protection and Dependabot security updates:** Settings → Code security. Both are free for a public repository. Turn on push
  protection for secret scanning.
- **CodeQL:** the advanced workflow `codeql.yml` is the CodeQL setup. The owner must turn off the repository's default setup under Settings →
  Code security. While the default setup is on, GitHub refuses the advanced workflow, and its run fails. Turn the default setup off first.
- **Branch protection on `main`:** require **Verified**. Do not add CodeQL, Scorecard, dependency review or any GitHub App to the required
  checks unless you accept that their usage-limit failures would then block merges.
- **Code owners (optional):** `.github/CODEOWNERS` takes effect only when "Require review from Code Owners" is on. With it on, a Dependabot
  update that touches `.github/workflows/`, `Dockerfile` or the auto-merge scripts waits for your review, because the auto-approval step is
  not a code-owner approval. Decide before turning it on.
- **GitHub Apps:** install the optional apps from the Marketplace as the owner. Each app's free plan has the limit in the table above.

## Known limits of this setup

- The image is built once, as an OCI archive, in the `image` job. The tests and the scan run on the image loaded from that archive, and the
  `publish` job copies **that archive** (checked against its recorded SHA-256) to the registry with `skopeo copy --all`, so the digest that is
  published is the digest that was scanned, with its provenance and SBOM attestations. `publish` starts only after the image job, the secret
  scan, the workflow lint and the Dockerfile lint have passed. `test/workflow-gates.test.js` fails if a change rebuilds in `publish` or
  drops a gate. Loading the archive into Docker for the tests uses the same layers and the same image configuration; Docker records its own
  manifest, so the registry digest is the archive's, not the local daemon's.
- zizmor's online audits, Scorecard and CodeQL can only run on GitHub. Their first result after these changes is the check.
