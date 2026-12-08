# Threat Model & Limitations

## Assets Protected

- Developer credentials on disk (`~/.ssh`, `~/.aws`, `.env`, tokens)
- Agent harness configurations (`.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `~/.openclaw/openclaw.json`, `.agents/mcp_config.json`, `~/.gemini/config/mcp_config.json`)
- Integrity of approved skill and MCP permission baselines (`pinwarden.lock`)

## What Pinwarden Catches

- **Post-approval permission escalation:** Silent edits to `SKILL.md` or scripts that introduce shell commands, network hosts, write paths, or credential-path references.
- **MCP endpoint and command drift:** Changes to MCP server commands, arguments, transport, remote URLs, or required environment variable names.
- **High-signal static patterns:** Credential path references, shell + network combinations, persistence hooks, and read-only description mismatches, each backed by file and line evidence.
- **Terminal & HTML injection:** Untrusted skill names, paths, and descriptions are stripped of ANSI/control sequences in terminal output and escaped in HTML/SVG/Markdown output.

## What Pinwarden Does Not Do

- **Not a malware detector or sandbox:** Pinwarden does not execute skills or MCP servers, does not inspect runtime network traffic, and does not claim any item is "safe" or "certified".
- **Static extraction limits:** Obfuscated code, dynamically constructed URLs, or natural-language social engineering without concrete command/path/host patterns may not appear in static `PermissionSurface` extraction (`unknown` confidence is reported honestly rather than guessing).
- **MCP runtime tool probing:** Live MCP `tools/list` probing is not enabled in the static core; static MCP analysis inspects declared config entries only.
- **Deep scanning:** Specialized rule-based or AST malware scanning is out of scope for the core tool and intended for future opt-in scanner delegation.
