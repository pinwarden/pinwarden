# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Repository tooling with strict TypeScript, Biome formatting/linting, Vitest, and cross-platform CI matrix (Ubuntu, macOS, Windows on Node 24.x and 26.x).
- Core types (`PermissionSurface`, `DiscoveredItem`, `RiskFlag`, `DriftClass`, `Finding`), frozen `EXIT_CODES`, `PinwardenError`, and cross-platform path helpers (`normalizePath`, `tildePath`, `resolveConfigDir`, `isSafeRelativePath`).
- Minimal CLI skeleton supporting `--help`, `--version`, bare invocation, and exit code `2` for unknown flags/commands and unimplemented commands.
- Inert harness fixtures (Claude Code, Codex, Cursor, OpenClaw, Antigravity) and demo v1/v2 fixtures.
- Antigravity harness adapter (`.agents/skills/`, `.agent/skills/`, `~/.gemini/{config,antigravity,antigravity-cli}/`, `mcp_config.json` with native `disabled: true` quarantine, and `doctor` hooks/legacy notes).
