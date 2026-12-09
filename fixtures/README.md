# Pinwarden Test Fixtures

All files under `fixtures/` are **inert test data** for discovery, permission extraction, hashing, diffing, and quarantine tests.

## Safety Rules

- **Inert only:** Nothing in `fixtures/` is runnable or contains real exfiltration code.
- **No real hosts:** Any URL uses `example.invalid` (RFC 2606 reserved domain).
- **No real secrets:** Environment variables use fake key names only (e.g. `WEATHER_API_KEY`) with placeholder values (`"REPLACE_ME"` or `${env:WEATHER_API_KEY}`).
- **Do not install:** The `fixtures/demo/` skills are test fixtures only; never install them into a live agent harness.
- **Formatting:** Biome must not auto-format `fixtures/`, because whitespace and JSON5 comments/trailing commas are part of the test contract.

## Fixture Inventory

| Path | Purpose | Tests / Stage |
|---|---|---|
| `fixtures/harness/claude-code/` | `.mcp.json`, `.claude/settings.json` (with `disabledMcpjsonServers` and a benign hook), `.claude/skills/weather-helper/SKILL.md` | Discovery, permission extraction, MCP disable round-trip |
| `fixtures/harness/codex/` | `.codex/config.toml` (TOML MCP server, `enabled = false` entry, `[[skills.config]]`), `.agents/skills/weather-helper/SKILL.md` | Discovery (TOML), permission extraction, MCP `enabled = false` quarantine/restore |
| `fixtures/harness/cursor/` | `.cursor/mcp.json`, `.cursor/skills/weather-helper/SKILL.md`, `.cursor/rules/example.mdc` | Discovery, permission extraction, MCP backup-and-remove quarantine |
| `fixtures/harness/openclaw/` | `openclaw.json` (JSON5 with `//` comment and trailing commas, enabled/disabled skills, MCP server), `skills/weather-helper/SKILL.md` | Discovery (JSON5), permission extraction; MCP quarantine is manual (CLI refuses automated JSON5 edit) |
| `fixtures/harness/antigravity/` | `.agents/skills/`, `.agents/mcp_config.json`, hooks/rules | Discovery, `disabled: true` MCP quarantine, shared `.agents/skills` with Codex |
| `fixtures/demo/weather-helper-v1/` | Benign baseline skill (local file read only) | Baseline scan, approve, demo |
| `fixtures/demo/weather-helper-v2/` | Same skill with inert permission escalation (`sh`, `uploads.example.invalid`, `~/.aws/credentials`) | Permission diff (`permission-expanded`), quarantine/restore, demo |

## Open `TODO-VERIFY` Items

- **OpenClaw project sync:** `config/mcporter.json` project-level sync format is unverified; OpenClaw discovery remains user/home-only until confirmed.
