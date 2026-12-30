# Releasing Wolfpack for macOS

A release is a signed `Wolfpack.app` in two wrappers, a zip for the installer and a disk image for people who download from a browser, published as assets on a GitHub release. `https://wolfpck.app` serves them:

| URL | Serves |
| --- | --- |
| `https://wolfpck.app/install` | The installer script (`curl -fsSL https://wolfpck.app/install \| sh`) |
| `https://wolfpck.app/download/` | The download page |
| `https://wolfpck.app/download/mac` | Redirect to the latest disk image |
| `https://wolfpck.app/releases/latest.json` | The latest release manifest |
| `https://wolfpck.app/releases/<version>/<file>` | Redirect to that GitHub release asset |

The site lives in its own repository (`wolfpck-site`): a Cloudflare Worker whose `RELEASE_REPO` variable names the GitHub repository that holds the releases.

## What a release contains

- `Wolfpack.app` for Apple silicon, macOS 13 or later, bundle ID `app.wolfpck.wolfpack`. It includes Electron, the built renderer, the runtime and server sources, production `node_modules`, a portable Node (`Contents/Resources/wolfpack-node`), the native helpers built for macOS 13, and the `wolfpack` command (`Contents/Resources/bin/wolfpack`).
- `Wolfpack-<version>-arm64.zip` and `Wolfpack-<version>-arm64.dmg`.
- `SHA256SUMS` and `latest.json` (version, commit, signing and notarization state, file names, sizes and SHA-256).

The `wolfpack` command runs `server/ctl.ts` with the bundled Node against the app's profile (`~/Library/Application Support/wolfpack-desktop`, or `WOLFPACK_ROOT`, or `--root`). The installer links it into `/usr/local/bin` when that is writable, otherwise `~/.local/bin`.

## Build

```sh
npm ci
npm run release:mac
```

Output goes to `.build/release/<version>/`. The version comes from `package.json`, or `WOLFPACK_VERSION`. The build sets `MACOSX_DEPLOYMENT_TARGET=13.0` for every native helper.

### Signing and notarization

Without signing credentials the app is signed ad hoc. That works with the installer, because files downloaded with `curl` carry no quarantine flag. A disk image downloaded in a browser then needs **System Settings → Privacy & Security → Open Anyway** on first launch, and the download page says so.

With an Apple Developer ID the build signs every binary with the hardened runtime and `desktop/entitlements.mac.plist`, and notarizes and staples the app and the disk image:

```sh
xcrun notarytool store-credentials wolfpack-notary --apple-id <apple id> --team-id <team id> --password <app-specific password>
WOLFPACK_MAC_SIGN_IDENTITY="Developer ID Application: <name> (<team id>)" WOLFPACK_NOTARY_PROFILE=wolfpack-notary npm run release:mac
```

## Publish

```sh
npm run release:publish -- --repo <owner>/<repo>
```

This creates the `v<version>` GitHub release if it doesn't exist and uploads the zip, the disk image, `SHA256SUMS` and `latest.json`. The installer and the download page pick up the release GitHub marks as latest.

## Versioning

Versions come from [Changesets](https://github.com/changesets/changesets). A pull request that changes what people get adds a changeset with `npx changeset`: `patch` for fixes, `minor` for features, `major` for changes that break existing Packs, profiles or extensions, plus one line for the changelog ([.changeset/README.md](../.changeset/README.md)).

In a repository whose `WOLFPACK_VERSION_PRS` variable is `true`, the **Version** workflow keeps a **Version Wolfpack** pull request open on every push to `main`. It applies the pending changesets with `npm run version:apply`, which bumps `package.json`, writes `CHANGELOG.md` and refreshes `package-lock.json`. Merging that pull request changes `package.json`, which starts the release below. The workflow checks out with the `VERSION_DEPLOY_KEY` deploy key (write access to this repository) and pushes `changeset-release/main` over SSH. GitHub does not start workflows for pushes made with the workflow token, so without the key the required CI checks would never run on the version pull request.

### Approve a held Version CI run

After Version regenerates the pull request, GitHub can hold the deploy-key-triggered CI run with conclusion `action_required`. From the source repository checkout, find the current pull request head and its CI run:

```sh
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
gh pr view changeset-release/main -R "$repo" --json headRefOid,url
gh run list -R "$repo" --workflow CI --branch changeset-release/main --event pull_request --limit 5 --json databaseId,headSha,status,conclusion,url
```

If the run for that exact head has conclusion `action_required`, approve it in the Actions UI or by substituting its database ID below. Do not approve a stale run. If it is already queued, running, or complete, no approval is needed.

```sh
gh api -X POST "repos/$repo/actions/runs/<run-id>/approve"
```

Wait for all required checks to pass on the current pull request head before merging. Repeat the check if Version regenerates the branch again.

## Automatic releases

`.github/workflows/release.yml` runs when `package.json` changes on `main`. It creates the `v<version>` release. In a repository whose `WOLFPACK_MAC_RELEASES` variable is `true`, it also builds on a `macos-15` runner and publishes the app. To sign and notarize in CI, add these repository secrets:

| Secret | Value |
| --- | --- |
| `MAC_CERT_P12` | Base64 of the Developer ID Application certificate and key (`.p12`) |
| `MAC_CERT_PASSWORD` | The `.p12` password |
| `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD` | Notarization credentials |

Without them, CI publishes an ad hoc signed build.

## Check a release

```sh
curl -fsSL https://wolfpck.app/releases/latest.json
WOLFPACK_NO_OPEN=1 sh -c "$(curl -fsSL https://wolfpck.app/install)"
wolfpack --help
```

## Merge every open PR now

When the owner asks to merge everything now, without waiting for CI, run:

```sh
node scripts/merge-open-prs.ts --dry-run   # list what would merge
node scripts/merge-open-prs.ts
```

The script turns off the active branch rulesets (today, "Main requires Wolfpack CI"), merges every open non-draft PR into `main` with a merge commit, oldest first and the `changeset-release/main` Version PR last, then turns the rulesets back on, even if a merge fails or the run is interrupted. A PR that can't merge, such as one with conflicts, is reported and skipped. `--include-drafts` also merges drafts, and `--keep-off` leaves the rulesets off. It uses the `gh` login on the machine, which needs admin access to the repository.

Use it only on the owner's explicit request. Afterwards, run the full suite on the new `main` (`node --test tests/*.test.ts`) and fix what the merges broke before deploying.

## Running workflows on a self-hosted runner

Every workflow job (except the signed Mac release) runs on `${{ vars.CI_RUNNER || <GitHub-hosted default> }}`. Set the repository variable `CI_RUNNER` to a self-hosted runner label to run CI, versioning, the public sync and releases on your own machine without using Actions minutes. Delete the variable to go back to GitHub-hosted runners. Nothing else changes: the `test` check the `main` ruleset requires still comes from GitHub Actions.

Register a runner on macOS:

```sh
mkdir ~/actions-runner-wolfpack && cd ~/actions-runner-wolfpack
curl -fsSL -o runner.tgz https://github.com/actions/runner/releases/download/v<version>/actions-runner-osx-arm64-<version>.tar.gz
tar xzf runner.tgz && rm runner.tgz
./config.sh --url https://github.com/<owner>/<repo> --token "$(gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token -q .token)" --labels wolfpack-local --unattended
./svc.sh install && ./svc.sh start
gh variable set CI_RUNNER --body wolfpack-local
```

### A light runner for short jobs

With one runner, the public sync, versioning and release wait behind every PR's full test run. The short jobs (CI's `scope` and `test` summary, versioning, the release job, the public sync and the Dependabot merge) run on `${{ vars.CI_LIGHT_RUNNER || vars.CI_RUNNER || <GitHub-hosted default> }}`, so a second runner can take them while the test suite keeps the first. Register it in its own folder with only the light label, and keep the full suite on one runner unless Fly runs most of it (see below): concurrent full suites on one Mac fail on timing and shared state.

```sh
./config.sh --url https://github.com/<owner>/<repo> --token "$(gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token -q .token)" --labels wolfpack-light --no-default-labels --unattended
./svc.sh install && ./svc.sh start
gh variable set CI_LIGHT_RUNNER --body wolfpack-light
```

### Tests beside harness comparisons

A paired harness comparison can take over half an hour, and with one main runner every PR's tests wait behind it. CI's `checks` job runs on `${{ vars.CI_TEST_RUNNER || vars.CI_RUNNER || 'macos-15' }}`, so give the main runner and a second one an extra label for tests:

```sh
gh api -X POST repos/<owner>/<repo>/actions/runners/<id>/labels -f 'labels[]=wolfpack-tests'
gh variable set CI_TEST_RUNNER --body wolfpack-tests
```

Never give the second runner the `CI_RUNNER` label. The harness jobs use it, and two comparisons would then overlap on the same model accounts. Two test jobs can now overlap, which works while Fly runs most of the files. If Fly is unavailable for long, delete `CI_TEST_RUNNER`: two full suites on one Mac fail on timing and shared state.

### Test scheduling

The CI workflow runs the selected files through `scripts/ci-tests.mjs`, starting long tests early. Set the repository variable `CI_TEST_WORKERS` to a positive integer to bound simultaneous test files. The default on a self-hosted runner is three. To reproduce a full run with five slots after building the native guard, run `node scripts/ci-tests.mjs 5 tests/*.test.ts`. Use `node scripts/ci-tests.mjs 5 --server` for the file list registered by `test:server`. Keep that script's literal file list in sync with CI when changing its invocation.

The runner can use optional local timing samples from `~/.wolfpack/ci-test-times.json` for up to seven days. The CI log shows the public revision and how many selected files had measurements, or reports built-in priorities. Timings only change the order of the files. A failed test fails the build.

### Pacing agent pull requests

Agents can open pull requests faster than CI can test them. Set the repository variable `WOLFPACK_CI_QUEUE_LIMIT` to a number of queued workflow runs, and `github.pull_request` refuses an agent's `open` or `update` with outcome `limited` while that many runs are queued. Nothing is pushed, and the agent is told to tell the requester and try again once fewer runs are queued. The owner's own requests, `check` and `inspect` are never paced. Without the variable, or when the queue can't be read, there is no limit. `gh variable set WOLFPACK_CI_QUEUE_LIMIT --body 6` allows about 25 minutes of queue at 4 minutes a run.

Jobs run as your user, with PR code from the owner, agents and Dependabot. While `CI_RUNNER` is set, `setup-node` skips the Actions npm cache: the runner keeps its own `~/.npm`, and uploading it can mean many gigabytes. The version and public sync jobs point `HOME` at the job's temporary folder, so deploy keys and git identity never touch your own `~/.ssh` or `~/.gitconfig`. Stop with `./svc.sh stop`, and remove with `./svc.sh uninstall` and `./config.sh remove --token <removal token>`.
