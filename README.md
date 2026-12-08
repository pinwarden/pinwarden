# Pinwarden — Blueprint Pack

> **Pinwarden shows what your agent skills and MCP servers can do, pins what you approved, and quarantines anything that quietly changes.**

Local-first, no-account trust lifecycle for Agent Skills + MCP servers across
Claude Code, Codex, Cursor, and OpenClaw. Open source (Apache-2.0 recommended),
free local loop forever, paid team layer later.

**Date:** 8 December 2026. Star counts are dated snapshots from the research
reports cited in `RESOURCES.md`; they move daily. Anything unverified is
marked `TODO-VERIFY` and must be confirmed before it is relied on.

---

## Verdict in one paragraph

Build the **narrower-combined** product, only as Pinwarden, only if the
validation bars in `LAUNCH-AND-VALIDATION.md` pass. Do **not** build another
scanner (NVIDIA SkillSpector, Snyk Agent Scan, and Cisco own that), and do
**not** build another bare lockfile (OPPIF/agentlock has 0 stars; SkilLock has
8; the mechanic alone does not grow). The remaining wedge is UX-shaped and
specific: one plain-English permission report for skills **and** MCP,
approve-and-pin, plain-English permission **diff** on drift, one-command
quarantine/restore — local, no account, no token, deep scanning delegated to
existing engines. Nobody found in the 8 Dec 2026 audit does that exact loop
simply for Claude Code / Codex / Cursor / OpenClaw without enterprise runtime,
account/token, publisher signing, or scanner-first complexity. That is a
positioning gap, not a feature vacuum — Cisco DefenseClaw, Microsoft APM, and
AgentSeal each cover 3–4 of the 4 lifecycle stages with distribution behind
them. Speed and cross-harness neutrality are the defence.

The loop, in four words: **see → approve → notice → quarantine.**

---

## ⚠️ Name status — grab handles FIRST, before announcing anything

Checked 8 Dec 2026 (~17:31–17:33 UTC), verified live where noted:

| Surface | Result |
|---|---|
| GitHub repo search `pinwarden in:name` | total_count **0** |
| GitHub user/org `pinwarden` | 404 (not taken at check time; not a guarantee org creation succeeds) |
| npm `pinwarden` | 404 (no package) |
| PyPI `pinwarden` | 404 (no package) |
| `pinwarden.dev` / `pinwarden.io` | RDAP 404 — no RDAP record. **Not** a registrar availability guarantee; verify at registrar |
| `pinwarden.com` | **Registered** 2026-09-04 (Namecheap). Do not plan on it; .dev is the developer-correct TLD anyway |
| Trademark registers | **NOT searched.** `TODO-VERIFY`: search USPTO / EUIPO / India IP registers (and get advice if serious) before commercial launch. This pack does **not** claim trademark clearance |

Availability can change hourly. **Grab in this order, today, before any post:**

1. GitHub org `pinwarden` + repo `pinwarden/pinwarden`
2. npm package `pinwarden` (publish a real 0.0.1 placeholder with README, not an empty squat) + npm org/scope `@pinwarden`
3. PyPI `pinwarden` (placeholder release, same reason)
4. Domains `pinwarden.dev`, then `pinwarden.io` (verify at registrar)
5. Lockfile name is part of the brand: `pinwarden.lock`. Badge text: `pinwarden: pinned ✓`

Rejected names (evidence in `RESOURCES.md`): Skillseal, Agentseal, Sealpin,
Driftseal, Skillwarden, Driftwarden, Lockveil, Rugshield — all taken in
conflicting software/security space. Backups if Pinwarden falls through:
Vouchpin (#2), Pinanchor (#3). `TODO-VERIFY` backups again before use;
checks age fast.

---

## What this pack supersedes, and why

| Pack | Status | Why superseded |
|---|---|---|
| `~/workspace/skillshield/` (scanner + firewall) | **Dead** | Clone. NVIDIA SkillSpector (29,190★, pushed 2026-12-04, verified live), Snyk Agent Scan (3,197★), Cisco skill/MCP scanners + DefenseClaw (925★) already ship scan + score + SARIF + CI. A solo scanner loses on detection quality and distribution |
| `~/workspace/agentlock/` (drift lockfile only) | **Superseded by this pack** | Two problems. (1) Name: AgentLock is taken several times over (webpro255/agentlock ~19★ + PyPI `agentlock` + agentlock.dev; OPPIF/agentlock; OpenAgentLock). (2) Scope: bare lockfile tools demonstrably do not grow — OPPIF/agentlock 0★/0 forks, no push since 2026-07-21; SkilLock 8★. Invisible value, hash noise, alert without remedy |
| `~/workspace/pinwarden/` (this pack) | **Current** | Combined lifecycle (see + approve + notice + quarantine), new checked name, scanner delegation instead of scanner competition, plain-English diff instead of hash noise, quarantine/restore as the remedy |

Do not mix instructions across packs. If a phase prompt here contradicts an
older pack, this pack wins.

---

## Files in this pack

| File | What it is | When to use it |
|---|---|---|
| `README.md` (this file) | Index, verdict, name status, order of operations | First |
| `01-BLUEPRINT.md` | The decision document: wedge, lifecycle spec, permission model, `pinwarden.lock` schema, CLI spec, tech stack, architecture, reuse table, monetization, roadmap, kill criteria | Read fully before writing code; it is the contract the prompts implement |
| `AGENTS.md` | Rules for any coding agent working in the Pinwarden repo | Copy into the new repo root on day 1, before the first prompt |
| `PROMPT.md` | Master prompt + phase prompts P0–P9, each a copy-paste block | One phase at a time, in order, test after each |
| `RESOURCES.md` | Existing repos, incidents, papers, name-check evidence, reuse vs not-clone, attribution | When verifying a claim or deciding what to reuse |
| `LAUNCH-AND-VALIDATION.md` | Handle-grab checklist, 7-day validation with numeric bars, demo script, launch sequence | Before building (validation) and before announcing (launch) |

---

## How to use the prompts, in order

1. **Grab the handles** (above). Ten minutes. Do not skip; a name you do not
   own is a name you will lose.
2. **Run validation first** (`LAUNCH-AND-VALIDATION.md`). The pre-build bar:
   20 target users, ≥12 run the demo, ≥8 say they would run it weekly,
   ≥5 would install the Action/badge. Below that, do not build the full MVP;
   pivot or narrow further. Building first and validating later is how the
   0-star lockfile tools happened.
3. Create the repo, copy `AGENTS.md` into its root, then open `PROMPT.md`.
4. Either paste the **Master Prompt** for a single-agent end-to-end build
   (faster, riskier), **or** run **P0 → P9 sequentially** (recommended):
   one phase, run its acceptance tests, read its phase report, commit, then
   the next phase. Never paste two phases at once.
5. Every `TODO-VERIFY` the agent surfaces must be resolved by a human
   checking official docs — harness config paths, scanner CLIs, pinned
   dependency versions, trademark. An unresolved `TODO-VERIFY` in shipped
   code is a bug.
6. Stop conditions are real. If a phase report says a stop condition fired
   (e.g. a harness config format cannot be verified, quarantine cannot be
   made reversible on a platform), stop and decide; do not let the agent
   improvise around it.

Phase map: P0 scaffold/fixtures/harness verification → P1 discovery →
P2 permission model + plain-English report → P3 lockfile hashing/approve →
P4 verify/diff → P5 quarantine/restore → P6 GitHub Action/badge/PR comment →
P7 scanner delegation adapters → P8 README/demo/docs/launch assets →
P9 team stubs. MVP = P0–P6 + P8 demo. P7 and P9 are post-MVP.

---

## Non-goals (write these on the wall)

- No own detection rules / prompt-injection rule engine. Delegate scanning.
- No LLM judge. No runtime gateway/proxy mediating every tool call.
- No registry, no signing service, no badge *service* (static badge only).
- No account, no telemetry, no daemon in the free local loop.
- Never claim "safe" or "malware-free." Pinwarden reports permissions and
  change; it does not certify goodness.
- Never execute a skill or MCP server to discover it. Read-only discovery;
  MCP probing is opt-in only (see blueprint §7, §13).

---

## Evidence base

Three research reports, all 8 Dec 2026, cited throughout with dates and
hedges preserved in `RESOURCES.md`:

- Combined lifecycle + name audit (competitor lifecycle table, name checks)
- Skill/MCP firewall alternatives audit (incidents, scanner landscape)
- Viral/needed AI project ideas (why repos grow; distribution patterns)

Where this pack and a report disagree, the report's dated evidence wins and
this pack should be corrected.
