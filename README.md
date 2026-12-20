# NightGuard

NightGuard turns a failed TypeScript CI run into a reproducible diagnosis, a bounded repair and a draft pull request with commit-specific evidence. A maintainer decides whether to merge.

## Live repairs

The public sample repository has three deliberately introduced regressions. GitHub ran its normal test workflow on each seed branch. NightGuard reproduced each failure, asked Tirion for a patch, ran the preserved tests in Docker and checked the candidate commit with SonarQube Cloud before opening a draft.

| Controlled failure | Failed GitHub run | Verified repair |
| --- | --- | --- |
| Missing account lookup | [Actions log](https://github.com/Shukla011/NightGuard/actions/runs/50468324242) | [Draft #1](https://github.com/Shukla011/NightGuard/pull/1) |
| Pagination boundary | [Actions log](https://github.com/Shukla011/NightGuard/actions/runs/50603686351) | [Draft #2](https://github.com/Shukla011/NightGuard/pull/2) |
| Account label normalization | [Actions log](https://github.com/Shukla011/NightGuard/actions/runs/50603924795) | [Draft #3](https://github.com/Shukla011/NightGuard/pull/3) |

The lookup worker received SIGKILL after GitHub accepted draft #1. On restart, Omega resumed the checkpoint, found the existing draft and acknowledged it. The baseline digest and draft number matched across both observations. [Before restart](evidence/live/crash-before-restart.json) · [After restart](evidence/live/crash-after-restart.json)

The first two repairs ran during commissioning. The account label repair ran during the separate six-hour shift. Each receipt records the candidate SHA, gate, analysis ID and pull request. [Repair receipts](evidence/live/verified-repairs.json) · [Main analysis](https://sonarcloud.io/dashboard?id=Shukla011_NightGuard)

SonarQube recorded two vulnerabilities, three bugs and two code smells on the December 19 main revision. After the defensive fixes, its December 20 scan of `7a75376` recorded zero in all three categories. Both revisions passed the configured gate. [Comparison by revision](evidence/live/main-scan-comparison.json)

## Start here

Node 24.12+ and Git are sufficient for the local rehearsal. From this directory:

```sh
npm ci --ignore-scripts
npm run demo
npm start
```

Open [the dashboard](http://127.0.0.1:4173). Select a repair to compare the failing baseline, candidate tests, patch and SHA-256 artifact digests. **Morning report** exports the observed shift as Markdown. Repeating the rehearsal reuses its evidence. Set a fresh `STATE_DIR` and `RUNS_DIR` to rehearse from scratch.

The rehearsal runs real Git operations, TypeScript tests, Omega checkpoints and SQLite writes. Four explicitly seeded jobs exercise missing-account and pagination repairs, an unavailable scan and a forbidden assertion edit. The patch provider, cloud gate and draft receipts are fixture implementations. Rehearsal time, receipts and checkpoints belong to `runs/fixture`. Live evidence belongs to `runs/live`.

## Participant setup

1. Register for Night Shift and complete the organizer's Omega star requirement. Review the [event checklist](https://www.wemakedevs.org/hackathons/nightshift) and [rules](https://www.wemakedevs.org/hackathons/nightshift/rules).
2. **Configure Tirion first.** On the original Mac the signed CLI is installed at `.tools/bin/tirion`. Run `.tools/bin/tirion auth login --setup`, choose your provider and model, then run `.tools/bin/tirion --prompt 'Reply with tirion-ok'`. On another machine, install the CLI using the [official installer](https://www.tirioncode.com/reference/getting-started/install/). The worker accepts `TIRION_BIN` or a `tirion` on PATH. A stored provider profile works without a key in this repository. For environment-based OpenAI credentials, select `TIRION_OPENAI_KEY` as the profile's credential source.
3. NightGuard's initial scaffold was authored with Codex. Tirion generated the independent publication validator that checks regression evidence, candidate identity, project identity and gate status immediately before publication. Its prompt, actual session receipt and source digest are in [the build evidence](evidence/build/publication.json). Tirion also drafted the artifact-path validator and credential-redaction changes. Codex integrated the validator and revised the field parser. [Hardening session](evidence/build/hardening.json)
4. Create an **empty public GitHub repository** under an account you control. Push this project to `main`. Enable Actions. Protect `main` with required reviews and the quality check. Make a fine-grained token restricted to this repo with Actions read, Contents read/write and Pull requests read/write. The worker writes repair branches and drafts.
5. Import the repo into [SonarQube Cloud](https://sonarcloud.io/), select the event's required quality gate, and select CI-based scanning. Set GitHub Actions repository variables `SONAR_ORGANIZATION` and `SONAR_PROJECT_KEY`, and the Actions secret `SONAR_TOKEN`. Run the **NightGuard quality** workflow on a push to main and check its analysis link and gate. This implementation targets sonarcloud.io. If your plan supports candidate branch analysis, use the linked project. Otherwise provision a separate, authorized candidate project under the same organization and gate, with its own main analysis enabled. Specify its key locally. Confirm support by completing an actual candidate scan.
6. Copy `.env.example` to `.env` and fill in the repository slug, GitHub token, Sonar organization, project keys and local Sonar analysis token. Keep these values on your machine or in the intended secret store. On macOS start Docker Desktop. Pull the test image once.

```sh
cp -n .env.example .env
docker pull node:24.12.0-bookworm-slim
npm run doctor
```

Doctor checks the executables, Docker image and presence of required settings. A successful live repair confirms provider auth, GitHub grants and candidate analysis access. Versions used for this build are Omega core **1.5.0**, Sonar's Tirion CLI **0.5.0.983** and SonarScanner for NPM **5.1.0**. Omega orchestrates the roles as workflow tool steps. Tirion owns model selection, so Omega needs no separate model key for this graph.

## Generate a real failed CI run

Start on a committed, passing `main` with the workflows installed. Choose one of `lookup`, `pages` or `label`. This creates a local fixture branch using a separate Git worktree. Review the seeded change before pushing.

```sh
npm run seed -- lookup
git push origin nightguard-seed/lookup
```

Wait for the **sample-contracts** job on that branch to fail. The worker accepts push failures for `sample-ci.yml` on `main` or `nightguard-seed/<name>` in the configured public repository. It preserves the actual CI log and independently runs the original contract tests. The sample contains three pure functions and six assertions-based test cases. Keep main passing while demonstrating failures on seed branches.

```sh
npm run shift -- --once
npm start -- --live
```

Stop any rehearsal dashboard on the same port first, or use `PORT=4174 npm start -- --live`. Live mode requires its external services throughout. When a job reaches a terminal outcome it remains in its audit history. Push a corrected setup or a fresh controlled change and use the resulting CI run for another attempt.

## Architecture

| Omega role | Inputs and work | Evidence |
| --- | --- | --- |
| Sentinel | Observe failed workflow runs, deduplicate by repository/run/SHA, pin Git objects and match the failed job | CI log and discovery event |
| Detective | Confirm the supported test manifest, reproduce the suite failure and run the focused regression at the baseline SHA | Before logs and diagnosis |
| Engineer | Send bounded, redacted evidence to headless Tirion with tools denied. Request one replacement module in a structured response | Proposal and available provider usage |
| Guardian | Validate path, positive TypeScript syntax policy, tree parent and line count. Execute the focused test and suite, record coverage and analyze the candidate | Diff, test logs, LCOV and quality-gate receipt |
| Reporter | Recheck evidence integrity and branch heads, reconcile a deterministic repair branch and draft, generate handover | Certificate, review URL and morning report |

Omega awaits each checkpoint write. Its persistent tool journal and the SQLite job/effect journal survive worker death. The worker holds an OS-backed SQLite exclusive lock in a separate database. Each attempt reserves its model call before invoking Tirion. A crash during an unacknowledged model call consumes that attempt. A crash during publication triggers reconciliation against the remote branch and PR history. A closed, divergent or ambiguous PR requires human review.

The job's artifacts and candidate commit outlive its process. Keep both the state directory and the runs directory when restarting. Use a local disk with SQLite locking and give a single host ownership of a live state directory.

## Verification policy

Only the diagnosed module in `sample-app/src` may change. The narrow syntax policy supports the sample's pure functions and rejects unknown calls, imports and ambient capabilities. Each test uses the operator's preserved manifest, after matching it to files at the failed commit. Live candidates execute as an unprivileged user in a resource-limited, read-only, network-disabled Docker container. Six files are streamed into temporary memory. The container receives no host directories or tokens. The credentialless rehearsal executes the bundled controlled sources using local Node.

The model receives data from selected source and redacted logs in a clean directory. The Tirion request denies tools and subagents, limits model requests and output, and enforces a timeout. The host constructs the Git diff. Two attempts, 150 changed lines and a 20-minute job deadline are the defaults.

The scanner materializes the configured project source and test roots from the exact candidate tree. It records the compute task, analysis ID, revision, project, gate conditions and dashboard link. Candidate coverage comes from the full sample suite. Global issue counts and model cost are reported only when attributable. A missing or mismatched revision, unfinished task, missing gate or failing verdict blocks a draft. A base branch that has moved also blocks publication. Main has its own CI scan. Protected gate settings are owned by the Sonar project administrator.

## Recovery, six-hour run and evidence

```sh
npm run check
npm test
npm run sample:test
npm run drill
```

The drill kills a separate worker with SIGKILL at two points. The first interruption occurs after reproduction, at the start of repair. The second occurs after a local draft is written and before its journal acknowledgement. A fresh process reopens the same state. The drill checks a single baseline execution, its original digest, one draft and a confirmed effect. Its timestamps and checkpoint IDs are saved under `runs/drills`.

To demonstrate a genuine live crash separately, prepare a fresh eligible CI failure and use **one** of the following deliberate fault points in one-shot mode. Then restart without the fault setting. The after-draft drill creates a real draft and requires the same GitHub and Sonar permissions as a normal repair.

```sh
NIGHTGUARD_DRILL=before-repair npm run shift -- --once
npm run shift -- --once
# On a separate fresh failed CI run:
NIGHTGUARD_DRILL=after-draft npm run shift -- --once
npm run shift -- --once
```

For qualification, run a fresh uninterrupted shift on a machine that will stay awake and online for at least six consecutive hours. On this Mac:

```sh
caffeinate -i npm run shift
```

The worker polls every five minutes and continues monitoring between repairs. It logs poll outcomes and one-minute heartbeats with genuine UTC timestamps. A terminated shift ends at its last recorded heartbeat. Resumption starts a separate shift interval. Inspect elapsed time, longest heartbeat gap, errors, poll count, and actual repairs before claiming continuous operation. Keep the machine plugged in and awake throughout. The dashboard can run in a separate terminal. Never combine rehearsal time or interrupted intervals into qualification evidence.

| Location | Contents |
| --- | --- |
| `.nightguard/<mode>/` | SQLite metadata, Omega journal/checkpoints, Git objects and worktrees |
| `runs/<mode>/<job-id>/` | Redacted evidence, certificates and digests |
| `runs/<mode>/shifts/<start-id>/` | JSONL events, measured summary and Markdown handover |
| `runs/drills/<point-id>/` | Separate crash and resume logs and checked results |

Use `npm run report -- --live` to print the latest live report. Review all evidence before publishing a selected copy. Raw state and local credentials are excluded from Git.

Use `node scripts/verify-shift.ts <exported-shift-folder>` to independently check an exported `summary.json` and `events.jsonl`. The reader reconciles the clocks, poll counts, heartbeat intervals and verified repairs. Its two-minute heartbeat threshold is a local diagnostic. A short commissioning run reports its actual duration and exits with status 1. Tirion authored the reader, and its development receipt records the generated and integrated source digests. [Tirion session](evidence/build/shift-verifier.json)

## Dashboard API

| Read-only route | Contents |
| --- | --- |
| `GET /api/jobs?status=verified` | Jobs filtered by outcome or stage |
| `GET /api/jobs/:id` | Job, timeline and artifact manifest |
| `GET /api/jobs/:id/certificate` | JSON proof-of-fix or disposition record |
| `GET /api/jobs/:id/artifacts/:name` | Integrity-checked artifact |
| `GET /api/events` | Server-sent events with resume IDs |
| `GET /api/reports/latest` | Shift counts, drafts and actions |
| `GET /api/reports/latest.md` | Downloadable morning handover |

## Submission

Capture the genuine Tirion build session, a failed Actions run and a before/after repair. Show the Omega checkpoint and live restart, the real candidate gate and draft, then the uninterrupted shift report. Keep the video to three minutes. The submitter supplies the public repository, passing main analysis, selected redacted logs, video and sponsor feedback. Verify the event requirements on the [official rules page](https://www.wemakedevs.org/hackathons/nightshift/rules). The participant deadline is December 23, 2026 at 11:59 PM IST.

Integration references are the [Omega workflow execution guide](https://docs.futureagi.com/docs/omega/orchestration/workflows-execution), [Tirion headless reference](https://www.tirioncode.com/reference/automate/headless/), and [SonarQube Cloud analysis parameters](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/analysis-parameters/parameters-not-settable-in-ui).
