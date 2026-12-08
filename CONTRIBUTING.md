# Contributing

Pinwarden is in early pre-release development. Contributions that keep the codebase small, cross-platform, and well-tested are welcome.

## Setup

Requirements:

- Node.js `>=24.0.0`
- `pnpm`

Install dependencies and run all checks:

```sh
pnpm install
pnpm verify
```

`pnpm verify` runs formatting, linting, typechecking, build, and tests (`vitest`).

## Development Workflow

- Work in small, reviewable slices with tests written alongside or before implementation.
- Run `pnpm verify` before committing.
- Use conventional commit messages (for example: `feat(core): ...`, `fix(cli): ...`, `test(fixtures): ...`, `ci: ...`).

## Non-Negotiable Rules

- **Read-only discovery:** Never execute skills, scripts, or MCP servers to discover them.
- **No secret values:** Read and emit environment variable *names* only; never store, log, hash, or print secret values.
- **Reversible quarantine:** Never delete user files; always back up and write a manifest first.
- **Inert fixtures:** Use `example.invalid` for any URLs and placeholder env key names only. Never commit real credentials, tokens, or runnable exfiltration code.
- **Cross-platform paths:** Handle Windows, macOS, and Linux paths through `src/core/paths.ts` helpers, with tests for all three.
- **Minimal dependencies:** Avoid adding runtime dependencies unless built-ins cannot do the job cleanly.
