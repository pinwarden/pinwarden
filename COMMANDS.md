# Command Reference

All commands support `-h` / `--help`, `-v` / `--version`, and `--no-color` (also respects `NO_COLOR`).

## Commands

### `scan [path]`

Discover installed skills and MCP servers (or inspect an uninstalled skill directory / `SKILL.md` file) and print a plain-English permission report.

- `--discover-only` — list discovered items without permission analysis
- `--json` — output `schemaVersion: 1` JSON to stdout
- `--html <path>` — write a self-contained HTML report (refuses overwrite without `--force`)
- `--force` — allow overwriting an existing `--html` file
- `--harness <id>` — filter to `claude-code`, `codex`, `cursor`, `openclaw`, or `antigravity`
- `--project <path>` — override project root directory
- `--home <path>` — override home directory

### `init [path]`

Scan and write an initial `pinwarden.lock`. Refuses to overwrite an existing lockfile without `--force` (exit `2`).

- `--lockfile <path>` — lockfile path (default: `./pinwarden.lock`)
- `--scope <project|user|all>` — pin only project, user, or all items (default: `all`)
- `--reason <text>` — record initial approval reason in history
- `--yes`, `-y` — confirm pinning non-interactively if high-severity flags are present
- `--force` — overwrite an existing `pinwarden.lock`
- `--json` — output `schemaVersion: 1` JSON

### `approve [path]`

Re-discover items, show plain-English permission diffs and hash changes against `pinwarden.lock`, and update pins after confirmation.

- `--lockfile <path>` — lockfile path
- `--scope <project|user|all>` — merge updates within the selected scope only
- `--reason <text>` — record approval reason in history
- `--yes`, `-y` — confirm updates non-interactively (required in non-TTY)
- `--json` — output `schemaVersion: 1` JSON

### `verify [path]`

Compare current skills and MCP servers against `pinwarden.lock`. Reports permission changes first, hash changes second.

- `--lockfile <path>` — lockfile path
- `--allow-content-change` — downgrade `content-changed` from exit `1` to `info` (exit `0`)
- `--scope <project|user|all>` — verify only project, user, or all items (CI Action defaults to `project`)
- `--json` — output `schemaVersion: 1` JSON
- `--harness <id>`, `--project <path>`, `--home <path>`

### `diff [path]`

Runs the same comparison engine as `verify` with identical classification and exit codes.

### `snooze <item>`

Temporarily silence drift alarms for one item. Snoozed items remain visible in `verify` output, expire automatically, and re-alarm immediately if permissions escalate further.

- `--until <duration|date>` — required expiry (e.g. `7d`, `24h`, `30m`, or ISO date)
- `--reason <text>` — required reason
- `--lockfile <path>` — lockfile path

### `quarantine <item>`

Reversibly disable a skill (moves directory to `.pinwarden/quarantine/` with manifest) or MCP server (harness disable flag or redacted backup-and-remove). Never deletes user files.

- `--reason <text>` — optional reason recorded in `.pinwarden/quarantine.json`
- `--json` — output `schemaVersion: 1` JSON

### `restore <item>`

Reverse a quarantine entry, refusing to overwrite if a new file exists at the original path, and verify restored skill hashes against the manifest.

### `doctor`

Read-only diagnostic report: Node version, lockfile validity, per-harness discovery counts, source errors, quarantined items, active/expired snoozes, and known caveats.

### `badge`

Write a self-contained static SVG status badge (`pinwarden-badge.svg` by default) from `pinwarden.lock` and current verification state.

- `--out <path>` — output SVG path
- `--force` — allow overwriting an existing badge file
- `--lockfile <path>` — lockfile path

### `pr-comment <report.json>`

CI helper used by the GitHub Action to render and create/update a sticky PR comment from `verify --json` output. Prints the rendered markdown to stdout when `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, or `PR_NUMBER` are not set.

### `demo`

Run an offline, self-contained rug-pull walkthrough (`scan` → `init` → `verify` alarm → `quarantine` → `verify` → `restore` → `approve` → `verify`) inside a temporary directory.

- `--keep` — keep the temporary directory after completion and print its path

### `update`

Migrate `pinwarden.lock` format versions. `lockfileVersion: 1` is current; when the lockfile is already at the supported version this command is a successful no-op. Newer lockfiles require upgrading pinwarden; older versions with no migration path error with exit `2`.

- `--lockfile <path>` — lockfile path (default: `./pinwarden.lock`)
- `--project <path>` — project root used to resolve the default lockfile path
- `--json` — machine-readable status

## Exit Codes

- `0` — Clean / no blocking drift
- `1` — Drift detected (`verify`/`diff`), high-severity flags (`scan`), or aborted confirmation (`init`/`approve`)
- `2` — Usage error, missing/corrupt lockfile, overwrite refusal, or non-TTY confirmation required
- `3` — Partial discovery failure (takes precedence over exit `1`)
