# One Windows ARM64 runner

The default CI host is Windows 11 ARM64 with native ARM64 Node.js and GitLab
Runner. One host runs verification and can package both Windows architectures.
An x64 package built on ARM64 still needs testing on an Intel/AMD Windows PC;
building it does not prove native x64 execution. A Mac is optional and needed only
for the manual macOS packaging jobs.

This document prepares setup. Committing the pipeline does not register a runner,
install a Windows service, or start any job. Choose the host and runner account
before performing the registration steps below.

## Host preparation

Use a dedicated Windows account and a checkout separate from the interactive
development directory, for example `C:\SparkCI\builds`. Keep this account free of
the application's API keys and user profile. A shell executor runs repository
commands with the account's permissions; it is **not an OS sandbox**. Assign it
only to this trusted project. Do not run unreviewed fork pipelines on this host.

Install these prerequisites for that account:

- Native Windows ARM64 Node.js **22.13.0 or later**, including npm. The project
  requires `node:sqlite`; use a current patched Node 22 release for a repeatable
  baseline. Ensure an older x64 Node does not win on `PATH`.
- Git for Windows and Windows PowerShell 5.1 (`powershell.exe`). CI explicitly
  selects this shell, so installing PowerShell 7 is optional.
- A supported GitLab Runner release compatible with the internal GitLab server.
  Download the **Windows ARM64** executable, not the amd64 executable. GitLab
  publishes both, and documents versioned binary downloads. Choose a fixed release
  after checking the server version; don't silently select a moving latest binary.
  [Windows runner installation](https://docs.gitlab.com/runner/install/windows/),
  [versioned downloads](https://docs.gitlab.com/runner/install/bleeding-edge/#download-any-other-tagged-release).

Network access is needed to the GitLab server (`<gitlab-host>`), the locked npm registry
packages and, for packaging, Electron/electron-builder downloads. Configure any
corporate proxy and CA certificate for this account; do not disable TLS checks.
Keep adequate free disk space for dependencies, two release staging trees and
installers. This workflow does not download LLM weights or use inference APIs.

Store the runner outside the repository, for example
`C:\SparkCI\runner\gitlab-runner.exe`. Restrict write access to that folder to
the runner account and administrators. Verify the selected release's published
checksum before running the executable. Record its version and checksum in the
machine setup record; never store `config.toml` or a runner token in Git.

From the intended account and a checkout of this project, check:

```powershell
node -p 'process.version + " " + process.platform + "/" + process.arch'
git --version
node scripts/check-ci-host.mjs --expected-arch=arm64
npm.cmd ci --ignore-scripts
node scripts/check-ci-host.mjs --expected-arch=arm64 --native-modules
```

The second host check actually loads SQLite in memory, produces a PNG with
`@napi-rs/canvas` and reads it with `sharp`. It writes
`tests/.tmp/ci-host-proof.json`: hardware, Node PE architecture, native module
results and, in CI, runner executable architecture, commit and package target.
It fails for x64 Node under ARM emulation or an x64 runner executable. It never
launches the application or reads its saved configuration.

## Project registration — after choosing the host

In the `<gitlab-user>/relay-ai` project's **Settings > CI/CD > Runners**, create a project
runner named `spark-windows-arm64`. Set its tag to **`windows-arm64`**, disable
untagged jobs, and scope it to this project. For branch/MR verification, its
protected-ref setting must allow the development branches being tested. Restrict
who can push and run pipelines; tags are scheduling labels, not a security boundary.

Use the new runner's authentication token with interactive registration. GitLab
stores it in `config.toml`; the old project registration-token workflow is not
needed. Enter the token at the prompt, without pasting it into this document,
shell command history or a chat.
[GitLab registration documentation](https://docs.gitlab.com/runner/register/).

```powershell
Set-Location -LiteralPath C:\SparkCI\runner
.\gitlab-runner.exe --version
.\gitlab-runner.exe register --url https://<gitlab-host> --executor shell --description spark-windows-arm64
```

Leave the generated URL, ID and token fields intact. Edit only these settings in
the private `config.toml` (this is a fragment, **not** a replacement file):

```toml
concurrent = 1

[[runners]]
  # Keep the generated name, url, id and token here.
  executor = "shell"
  shell = "powershell"
  limit = 1
  builds_dir = "C:\\SparkCI\\builds"
  cache_dir = "C:\\SparkCI\\cache"
```

An explicit `shell = "powershell"` avoids depending on `pwsh`, the default for
new Windows shell runners. The shell executor uses the account running the runner.
[Supported runner shells](https://docs.gitlab.com/runner/shells/).

First test in the foreground under the chosen account:

```powershell
.\gitlab-runner.exe verify
.\gitlab-runner.exe run
```

Keep that console open during the pilot. Stop the foreground runner with Ctrl+C
after the jobs finish. Installing an always-on service is a separate host
administration step; this setup does not perform it. Windows services lack an
interactive desktop, so a successful service CI run does not establish visual
Electron testing. Future GUI checks need an appropriate interactive session and
must capture only the application's own window.
[GitLab Windows GUI guidance](https://docs.gitlab.com/runner/install/windows/#gui-tests-and-interactive-desktop-sessions).

## Pipeline behavior and acceptance

Until a runner is registered, `verify` is a manual job: with nothing to pick it
up, an automatic one would leave every push with a pipeline that stays pending. After
registering the runner, set the CI/CD variable `WINDOWS_RUNNER_READY` to `true`
(Settings > CI/CD > Variables); from then on `verify` runs automatically on
branch pushes, merge requests and tags. An open MR
suppresses its duplicate branch **push** pipeline, using `CI_OPEN_MERGE_REQUESTS`.
Manual or triggered branch pipelines still work.
[GitLab workflow rules](https://docs.gitlab.com/ci/yaml/workflow/).

Verify the first run against a reviewed commit:

1. `verify` selects the `windows-arm64` runner and passes both host checks, lint,
   the isolated regression suite and TypeScript. Its JSON host proof is retained
   even on failure; command output remains in GitLab's job log.
2. A push to a branch with an open MR produces only the MR pipeline; a tag gets
   its own `verify`. The GitLab CI editor's **Validate** action should also be run
   against the target server before relying on its exact supported YAML version.
3. Only when an installer is wanted, run `windows-preview: [arm64]` after verify
   passes. Its artifacts include the installer, SHA-256 sums, payload manifest,
   host proof and independent Windows architecture audit. The normal release
   script also audits private data and actual NSIS extraction.
4. `windows-preview: [x64]` uses the same ARM host. Packaging jobs serialize through
   a resource group; `concurrent = 1` also prevents this machine running a test
   job and a memory-intensive build together. Record an x64 native smoke test on
   the other computer separately. CI does not currently launch either package.

No CI job publishes a release or invokes a paid provider. Manual packaging is
optional and does not block successful verification. `MACOS_RUNNER_TAG` is only
used if someone explicitly starts a macOS job; it requires a separate Mac with
Apple build tools. Its default native architecture is ARM64.

If runner tags differ, override `WINDOWS_RUNNER_TAG` in GitLab CI/CD variables.
For an eventual Intel/AMD runner, set **both** the tag and
`WINDOWS_RUNNER_ARCH=x64` for the pipeline intended for that host. That switches
the verification host; it does not test both architectures automatically. A
second native verification job can be added later when that host is available.
