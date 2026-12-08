# AGENTS.md

Rules for coding agents working in the Pinwarden repository.

## Commands

- Install dependencies: `pnpm install`
- Run full check suite: `pnpm verify` (format check, lint, typecheck, build, tests)
- Format code: `pnpm format`
- Run tests only: `pnpm test`

## Code Style & Architecture

- Strict TypeScript (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`).
- Zero or minimal runtime dependencies. Justify any new runtime dependency before adding it.
- Keep module boundaries clean: shared interfaces and path helpers live in `src/core/`; adapters never import CLI; CLI never parses harness configs directly.
- Handle Windows, macOS, and Linux paths through `src/core/paths.ts`. Never assume POSIX-only paths or hardcode home directories.
- Do not let Biome auto-format `fixtures/`; fixture whitespace and comments are test data.
- Keep code, comments, and documentation concise and direct.

## Security Rules

- **Never emit secret values.** Env key *names* only. Never read, store, log, hash, or print secret values, tokens, or credential file contents.
- **Never execute to discover.** Discovery is read-only file/config parsing. Never run skills, scripts, package managers, or MCP servers during discovery.
- **Treat all skill and MCP text as hostile.** No `eval`, no shell interpolation of discovered strings, strip ANSI/control characters from terminal output, and escape HTML output.
- **Quarantine is always reversible.** Back up and write a manifest before moving or editing configs; restore must verify hashes. Never delete user files.
- **No telemetry, no account, no phone-home.**
- **Never claim "safe", "malware-free", or "certified".** Pinwarden reports permissions and change.
- **Inert fixtures only.** Use `example.invalid` hosts and placeholder env key names only.

## Workflow Rules

- **Verify before coding.** Check harness config paths/formats and dependency versions against official docs before writing code. Mark anything unverified with `TODO-VERIFY` and never ship unresolved `TODO-VERIFY` on executed paths.
- **Plan first, build in slices.** Lay out files, interfaces, risks, and tests before editing; build test-first in small commits.
- **Exit codes are a contract:** `0` clean, `1` drift/blocking, `2` usage/config error, `3` partial failure.
- **Docs move with code.** Keep `README.md`, CLI help, and `CHANGELOG.md` accurate to what is actually implemented.
