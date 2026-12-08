# AGENTS.md — Rules for coding agents in the Pinwarden repo

Pinwarden is a local-first trust lifecycle tool for Agent Skills + MCP
servers: see permissions in plain English → approve/pin → notice drift →
quarantine/restore. Blueprint: `01-BLUEPRINT.md` in the blueprint pack; once
the repo exists, the in-repo copy of the spec wins. These rules outrank
convenience. If a rule blocks you, stop and ask (see Stop-and-ask).

## Anti-hallucination (non-negotiable)

1. **Verify before code.** Harness config paths/formats (Claude Code, Codex
   incl. TOML, Cursor, OpenClaw, later Windsurf/Gemini/Copilot/VS Code),
   scanner CLIs/output schemas (NVIDIA SkillSpector, Snyk Agent Scan, Cisco
   scanners, Bumblebee), SARIF version details, and every dependency version
   must be checked against **official docs/repos** at build time. Cite the
   source in the phase report. Memory is not a source.
2. **No invented APIs, endpoints, flags, config keys, prices, or limits.**
   If you cannot verify it, write `TODO-VERIFY: <what, where to check>` in
   code/docs and list it in the phase report. Shipping code containing an
   unresolved `TODO-VERIFY` on a path users execute is a bug.
3. **Pin versions.** Exact dependency/tool versions in lockfiles and CI.
   Never floating `latest` in examples, Action inputs, or docs. Propose
   version bumps explicitly with changelog links.
4. **Honest phase reports.** Every phase ends with: built / tested (exact
   commands + results) / unverified / TODO-VERIFY list / stop conditions
   checked. Never claim a test passed that you did not run. Never claim
   hands-on competitor behaviour from README reading.
5. **Numbers need dates.** Stars, pricing, incident figures in docs/README
   carry source + date or are removed. Secondary figures are labelled
   secondary.

## Security rules (the product is trust; do not break it)

6. **Never emit secret values.** Env key *names* only. Never read, store,
   log, hash, or print secret/env values, credential file contents, or
   tokens. Fixtures use fake names and `example.invalid` hosts only.
7. **Never execute to discover.** Discovery is read-only parsing. Do not run
   skills, scripts, package managers, installers, or MCP servers during
   scan/approve/verify. The only exception is the opt-in probe module
   (`--probe-mcp`), isolated in `src/probe/`, scrubbed environment, timeout,
   explicit user flag, warning printed. No other module may spawn processes
   or open network connections.
8. **Treat all skill/MCP text as hostile.** No eval, no shell interpolation
   of discovered strings, strip ANSI/control characters from terminal
   output, escape HTML report content. A malicious SKILL.md must not be able
   to attack the terminal, the report, or the lockfile.
9. **Quarantine is reversible, always.** Backup/manifest first, atomic moves
   where possible, restore verified by hash, dry-run supported. **No code
   path deletes user files.** Never edit a config format the adapter cannot
   round-trip in tests.
10. **No telemetry, no account, no phone-home** in the free loop. No
    analytics beacons in docs. Delegated scanners that upload (e.g. Snyk)
    require explicit user action + printed warning; never invoke silently,
    never auto-install a scanner.
11. **Never claim safe/malware-free/certified** in output, docs, or marketing
    copy. Pinwarden reports permissions and change.

## Product rules

12. **Plain English first.** Every finding/diff leads with a sentence a
    non-security developer understands, remedy command included. Hashes are
    supporting evidence, never the headline. Color is never the only signal.
13. **Precision over recall.** Light risk flags ship only with evidence
    (file+line or config key) and a fixture. False drift is a product-killing
    bug class: normalization before new features; every false-drift report
    becomes a fixture test.
14. **Exit codes and `--json` schema are contracts** (blueprint §9). Changing
    them requires a schemaVersion/major bump and changelog entry.
15. **Non-goals stay non-goals:** no own detection-rule engine, no LLM judge,
    no runtime gateway, no registry/signing service, no badge service, no
    daemon. If a task seems to need one, stop and ask.

## Engineering rules

16. **TypeScript strict, zero/low runtime dependencies.** Each new runtime
    dependency needs written justification (size, maintenance, audit surface,
    why built-ins fail) in the PR/phase report. Dev dependencies pinned.
17. **Cross-platform always.** Windows/macOS/Linux path handling via core
    helpers; path/quarantine tests run on all three in CI. No POSIX-only
    assumptions, no hardcoded home paths.
18. **Fixtures are first-class.** Every harness adapter, parser, diff class,
    and quarantine path ships sanitized inert fixtures + tests. Demo fixture
    is labelled, inert, `example.invalid` only — never real exfiltration
    code, never real hosts/keys.
19. **Module boundaries:** adapters never import CLI; CLI never parses harness
    config directly; only `src/probe/` spawns/networks. Interfaces live in
    `src/core/`.
20. **Docs move with code.** README, CLI help, and docs updated in the same
    change as behaviour. Prior-work attribution list stays current; no
    competitor code or text copied — patterns reimplemented and credited.

## Stop-and-ask triggers

Stop, report, and wait for a human decision if:

- A harness config location/format cannot be verified from official docs.
- Quarantine cannot be made reversible on a platform/harness.
- A scanner adapter would require uploading user data or a token.
- A dependency is needed that is large, unmaintained, or unauditable.
- A test reveals false drift you cannot normalize without hiding real change.
- The task requires claiming trademark/name clearance, pricing, or competitor
  behaviour you cannot source.
- Scope is drifting toward scanner/gateway/registry/team-backend in MVP.
