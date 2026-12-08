# Pinwarden

**Pinwarden shows what your agent skills and MCP servers can do, pins what you approved, and quarantines anything that quietly changes.**

> **Status:** Pre-release. Core types, cross-platform path helpers, CLI skeleton (`--help`, `--version`), and test fixtures are in place. Discovery, permission reports, lockfile pinning, diffing, and quarantine are not yet implemented.

## What it will do

- **See:** Read-only discovery of installed skills and MCP servers across Claude Code, Codex, Cursor, and OpenClaw, rendered as a plain-English permission report.
- **Approve:** Pin reviewed permissions, file hashes, and MCP tool surfaces to `pinwarden.lock`.
- **Notice:** Verify current state against `pinwarden.lock` and show permission changes in plain English before hashes.
- **Quarantine:** Reversibly disable or move changed items with a manifest and hash-verified restore.

## Non-goals

- Not a malware scanner replacement (reports permissions and change; does not claim anything is "safe" or "certified").
- No account, no telemetry, no background daemon, and no runtime proxy.
- Never executes skills, scripts, or MCP servers during discovery.

## Install

Coming soon (`npx pinwarden` is not published yet).

For local development right now:

```sh
pnpm install
pnpm verify
node dist/cli/index.js --help
```

## License

[Apache-2.0](LICENSE)
