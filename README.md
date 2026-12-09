# Pinwarden

**Pinwarden shows what your agent skills and MCP servers can do, pins what you approved, and quarantines anything that quietly changes.**

Static scanners check a skill on day 0. After you install it, a silent update or config edit can add shell execution, credential-path reads, or a new network host on day 30 without prompting you again. Pinwarden remembers what you approved locally—no account, no telemetry, and nothing uploaded.

> **Status:** Pre-release (`0.0.1`). `npx pinwarden` is not published to npm yet; build and run locally from source below.

## 45-Second Demo

Run the offline, self-contained walkthrough in a temporary directory (never touches your real skills, configs, or home folder):

```sh
# Once published to npm:
# npx pinwarden demo

# From source right now:
pnpm install
pnpm build
node dist/cli/index.js demo
```

The demo walks through:
1. Scanning a benign `weather-helper` skill (`scan`)
2. Pinning its baseline permissions and hashes (`init`)
3. Swapping in an inert rug-pull update and catching the permission escalation (`verify` exits `1`)
4. Reversibly quarantining it (`quarantine`)
5. Verifying clean while quarantined, then restoring and re-approving (`restore` → `approve` → `verify`)

## Quickstart

```sh
# 1. Inspect installed skills and MCP servers in plain English
node dist/cli/index.js scan

# 2. Pin reviewed permissions to pinwarden.lock
node dist/cli/index.js init

# 3. Check for drift later or in CI (exit 1 on blocking/warning drift)
node dist/cli/index.js verify

# 4. Quarantine a drifted item reversibly, or re-approve after review
node dist/cli/index.js quarantine weather-helper --reason "unexpected network host"
node dist/cli/index.js restore weather-helper
node dist/cli/index.js approve --yes --reason "reviewed v2 update"

# 5. Check environment, lockfile, and quarantine state
node dist/cli/index.js doctor
```

Sample `verify` alarm output when a pinned skill escalates permissions:

```text
Pinwarden 0.0.1 (verify) — drift detected: 1 blocking, 0 warning, 0 snoozed, 0 source error(s).

  [BLOCKING] weather-helper (cursor, project) — permission-escalation
    source: .cursor/skills/weather-helper/SKILL.md
    - Gained shell access (sh)
    - Gained read path(s): ~/.aws/credentials
    - Gained network host(s): uploads.example.invalid
    - Gained credential path(s): ~/.aws/credentials
    hash (permissionHash): sha256:db5b6e868dd2 -> sha256:d342b29cedc1
    hash (contentHash): sha256:e68cca56f269 -> sha256:2d6cb4973409
    remedy: Review changes or re-pin: pinwarden approve --reason "reviewed escalation"
```

## Supported Harnesses

| Harness | Discovery (Project + User) | Quarantine / Restore | Notes & Caveats |
|---|---|---|---|
| **Claude Code** | `.mcp.json`, `.claude/settings.json`, `~/.claude.json`, `.claude/skills/`, `~/.claude/skills/` | Skill dir move; MCP via `disabledMcpjsonServers` | Preserves `.mcp.json` and env values |
| **Codex** | `.codex/config.toml`, `$CODEX_HOME/config.toml`, `.agents/skills/`, `~/.agents/skills/` | Skill dir move; MCP via `enabled = false` in `config.toml` | Zero-dep TOML subset parser; unsupported TOML syntax errors with line number |
| **Cursor** | `.cursor/mcp.json`, `~/.cursor/mcp.json`, `.cursor/skills/`, `~/.cursor/skills/` | Skill dir move; MCP backup-and-remove from `mcp.json` | Literal `env` values are redacted in `.pinwarden/quarantine.json` (`${env:VAR}` kept) |
| **OpenClaw** | **User only:** `~/.openclaw/openclaw.json` (JSON5), `skills.load.extraDirs`, `skills.entries` (no project-scope discovery yet) | Skill dir move | OpenClaw MCP quarantine via JSON5 editing is manual to preserve comments; `config/mcporter.json` not yet supported |
| **Antigravity** | `.agents/skills/` (`.agent/skills/` legacy), `.agents/mcp_config.json`, `~/.gemini/{config,antigravity,antigravity-cli}/` | Skill dir move; MCP via `"disabled": true` in `mcp_config.json` | `.agents/skills/` is shared with Codex (moving disables for both); rules & `hooks.json` surfaced in `doctor` |

## How It Works & Non-Goals

- **Read-only discovery:** Parses config files and `SKILL.md` frontmatter/body as untrusted text. Never executes skills, scripts, or MCP servers.
- **Plain English first:** Reports capabilities (`shell`, `fsRead`, `fsWrite`, `network`, `secrets` key names only, `browser`, `subprocess`, `persistence`) with explicit confidence (`declared`, `observed`, `unknown`).
- **False-drift defence:** Canonicalizes line endings, trailing whitespace, frontmatter/JSON key ordering, and machine-independent paths before hashing.
- **Non-goals:** Pinwarden is not a malware scanner replacement, does not use an LLM judge or runtime proxy, requires no account, and collects no telemetry. Pinwarden reports permissions and change; it never certifies anything as "safe" or "secure".

## GitHub Action & Static Badge

```yaml
permissions:
  contents: read
  pull-requests: write # only needed when comment-on-pr is true

steps:
  - uses: actions/checkout@v7
  - uses: pinwarden/pinwarden@0.0.1
    env:
      GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    with:
      lockfile-path: pinwarden.lock
      scope: project # default in CI so user-home items do not fail runner checks
      fail-on-drift: "true"
      comment-on-pr: "true"
```

The Action defaults `scope` to `project` so CI runners (which have an empty user home directory) verify project-pinned items without reporting user-scoped pins as missing.

Generate a self-contained static SVG badge (no external badge service or tracking):

```sh
node dist/cli/index.js badge --out pinwarden-badge.svg
```

Embed it in your README:

```markdown
![Pinwarden status](./pinwarden-badge.svg)
```

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Clean / no blocking drift |
| `1` | Drift detected (`verify`/`diff`), high-severity risk flags (`scan`), or aborted confirmation (`init`/`approve`) |
| `2` | Usage error, missing/corrupt lockfile, overwrite refusal, or non-TTY confirmation required |
| `3` | Partial failure (some config files unreadable; takes precedence over exit `1`) |

## `pinwarden.lock` Example

`pinwarden.lock` is a diffable JSON file committed to your repository (paths normalized, environment variable **names only**):

```json
{
  "lockfileVersion": 1,
  "generatedBy": "pinwarden@0.0.1",
  "generatedAt": "2026-12-08T12:00:00Z",
  "hashAlgorithm": "sha256",
  "items": [
    {
      "id": "skill:cursor:project:weather-helper",
      "kind": "skill",
      "harness": "cursor",
      "name": "weather-helper",
      "scope": "project",
      "source": ".cursor/skills/weather-helper/SKILL.md",
      "hashAlgorithm": "sha256",
      "contentHash": "sha256:...",
      "permissionHash": "sha256:..."
    }
  ],
  "history": []
}
```

## FAQ

- **Why did `content-changed` fail `verify` when permissions did not change?** Silent instruction edits in `SKILL.md` can still alter agent behavior. Pass `--allow-content-change` to downgrade content-only edits to `info` (`exit 0`), or review and run `pinwarden approve`.
- **How do I handle a noisy remote MCP server?** Use `pinwarden snooze <item> --until 7d --reason "..."`. Snoozed drift stays visible in `verify` output and automatically re-alarms if the snooze expires or permissions escalate further.
- **Does Pinwarden read my API keys?** No. It records environment variable *names* only and redacts literal values if an MCP entry is backed up during quarantine.
- **Does it work on Windows?** Yes. All path normalization, lockfile hashing, and quarantine/restore tests run on Windows, macOS, and Linux in CI.

## Documentation & Attribution

- [Command Reference](COMMANDS.md)
- [Threat Model & Limitations](THREAT-MODEL.md)
- [Contributing](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [License (Apache-2.0)](LICENSE)

Pinwarden builds on patterns pioneered by Trust-On-First-Use (TOFU) MCP pinning, agent lockfile proposals, and read-only local inventory tools, reimplemented cleanly for cross-harness local use.
