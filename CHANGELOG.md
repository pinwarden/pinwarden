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
- `pinwarden update` no-op migration for current `lockfileVersion: 1`, with clear errors for newer/unsupported versions.
- Path-based skill flows infer harness/scope from layout (`.cursor/skills`, `.agents/skills`, OpenClaw, etc.).
- Quarantine manifest locking and `doctor` consistency checks for orphan/stale quarantine state.

### Fixed

- Quarantine applies filesystem/config changes before writing the manifest (avoids false "quarantined" after crash).
- Restore clears stale manifest entries when the item is already restored.
- Harness validation error strings include `antigravity`.
- README OpenClaw discovery marked user-only; fixtures README aligned with implemented quarantine behavior.
- Codex `enabled = false` disable key verified against official docs (removed shipped `TODO-VERIFY`).
- CI matrix: drop `macos-latest` + Node 26 combo to avoid workflow-wide failure when GitHub cannot acquire a macOS runner.
