import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type DiscoveredItem,
  EXIT_CODES,
  type ExitCode,
  HARNESS_IDS,
  type HarnessId,
} from "../core/index.js";
import {
  ALL_ADAPTERS,
  type DiscoveryAdapter,
  discoverAll,
  discoverSkillAtDir,
  type SourceError,
} from "../discovery/index.js";
import { readLockfile } from "../lockfile/index.js";
import { sanitizeText } from "../permissions/index.js";
import {
  defaultManifestPath,
  quarantineItem,
  readQuarantineManifest,
  restoreItem,
} from "../quarantine/index.js";
import type { ParsedFlags } from "./args.js";

export interface QuarantineCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  now?: (() => string) | undefined;
}

function resolveProjectHome(flags: ParsedFlags): {
  projectRoot: string;
  homeDir: string;
  lockfilePath: string;
  manifestPath: string;
} {
  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const homeDir = flags.home !== undefined ? path.resolve(flags.home) : os.homedir();
  const lockfilePath =
    flags.lockfile !== undefined
      ? path.resolve(flags.lockfile)
      : path.join(projectRoot, "pinwarden.lock");
  const manifestPath = defaultManifestPath(projectRoot);
  return { projectRoot, homeDir, lockfilePath, manifestPath };
}

function findDirectSkillIfPath(
  target: string,
  homeDir: string,
  projectRoot: string,
): DiscoveredItem | undefined {
  const resolved = path.resolve(target);
  if (!existsSync(resolved)) {
    return undefined;
  }
  try {
    const st = statSync(resolved);
    const skillDir =
      st.isFile() && path.basename(resolved) === "SKILL.md" ? path.dirname(resolved) : resolved;
    if (!existsSync(path.join(skillDir, "SKILL.md"))) {
      return undefined;
    }
    const res = discoverSkillAtDir(skillDir, path.basename(skillDir), "claude-code", "project", {
      homeDir,
      projectRoot,
    });
    return res.item;
  } catch {
    return undefined;
  }
}

export async function runQuarantine(
  flags: ParsedFlags,
  target: string | undefined,
  io: QuarantineCliIo,
): Promise<ExitCode> {
  if (!target) {
    io.stderr(
      'Error: missing item name, id, or path. Usage: pinwarden quarantine <item> [--reason "..."]\n',
    );
    return EXIT_CODES.USAGE;
  }

  const { projectRoot, homeDir, manifestPath } = resolveProjectHome(flags);
  const now = io.now ? io.now() : new Date().toISOString();
  const reason = flags.reason ?? "";

  const VALID_HARNESSES = new Set<HarnessId>(HARNESS_IDS);
  let adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS;
  if (flags.harness !== undefined) {
    if (!VALID_HARNESSES.has(flags.harness as HarnessId)) {
      io.stderr(
        `Error: unknown harness "${flags.harness}". Expected one of: claude-code, codex, cursor, openclaw.\n`,
      );
      return EXIT_CODES.USAGE;
    }
    const targetHarness = flags.harness as HarnessId;
    adapters = ALL_ADAPTERS.filter((a) => a.harness === targetHarness);
  }

  let match: DiscoveredItem | undefined = findDirectSkillIfPath(target, homeDir, projectRoot);
  if (!match) {
    const discovered = await discoverAll({ projectRoot, homeDir }, adapters);
    const matches = discovered.items.filter((i) => i.id === target || i.name === target);
    if (matches.length === 0) {
      io.stderr(`Error: item "${target}" not found.\n`);
      return EXIT_CODES.USAGE;
    }
    if (matches.length > 1) {
      io.stderr(
        `Error: multiple items match "${target}". Specify full id:\n${matches.map((m) => `  ${m.id}`).join("\n")}\n`,
      );
      return EXIT_CODES.USAGE;
    }
    match = matches[0];
  }

  if (!match) {
    return EXIT_CODES.USAGE;
  }

  const res = quarantineItem(match, {
    projectRoot,
    homeDir,
    now,
    reason,
    manifestPath,
  });

  if (!res.ok) {
    io.stderr(`Error: ${sanitizeText(res.message)}\n`);
    return res.exitCode;
  }

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "quarantine",
          entry: res.entry,
          ...(res.warnings ? { warnings: res.warnings } : {}),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(`${sanitizeText(res.message)}\n`);
    for (const w of res.warnings ?? []) {
      io.stdout(`  ! ${sanitizeText(w)}\n`);
    }
    if (res.entry) {
      io.stdout(`Restore anytime with: pinwarden restore ${res.entry.id}\n`);
    }
  }

  return EXIT_CODES.CLEAN;
}

export async function runRestore(
  flags: ParsedFlags,
  target: string | undefined,
  io: QuarantineCliIo,
): Promise<ExitCode> {
  if (!target) {
    io.stderr("Error: missing item name or id. Usage: pinwarden restore <item>\n");
    return EXIT_CODES.USAGE;
  }

  const { projectRoot, homeDir, manifestPath } = resolveProjectHome(flags);
  const now = io.now ? io.now() : new Date().toISOString();

  const res = restoreItem(target, {
    projectRoot,
    homeDir,
    now,
    manifestPath,
  });

  if (!res.ok) {
    io.stderr(`Error: ${sanitizeText(res.message)}\n`);
    return res.exitCode;
  }

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "restore",
          restored: res.entry,
          ...(res.warnings ? { warnings: res.warnings } : {}),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(`${sanitizeText(res.message)}\n`);
    for (const w of res.warnings ?? []) {
      io.stdout(`  ! ${sanitizeText(w)}\n`);
    }
  }

  return EXIT_CODES.CLEAN;
}

export async function runDoctor(
  flags: ParsedFlags,
  version: string,
  io: QuarantineCliIo,
): Promise<ExitCode> {
  const { projectRoot, homeDir, lockfilePath, manifestPath } = resolveProjectHome(flags);
  const now = io.now ? io.now() : new Date().toISOString();
  const nowMs = Date.parse(now);

  const VALID_HARNESSES = new Set<HarnessId>(HARNESS_IDS);
  let adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS;
  if (flags.harness !== undefined) {
    if (!VALID_HARNESSES.has(flags.harness as HarnessId)) {
      io.stderr(
        `Error: unknown harness "${flags.harness}". Expected one of: claude-code, codex, cursor, openclaw.\n`,
      );
      return EXIT_CODES.USAGE;
    }
    const targetHarness = flags.harness as HarnessId;
    adapters = ALL_ADAPTERS.filter((a) => a.harness === targetHarness);
  }

  const lockRes = readLockfile(lockfilePath);
  const manifestRes = readQuarantineManifest(manifestPath);
  const discovered = await discoverAll({ projectRoot, homeDir }, adapters);

  const lockStatus = !lockRes.exists
    ? { status: "missing" as const, path: lockfilePath }
    : lockRes.ok
      ? {
          status: "valid" as const,
          path: lockfilePath,
          lockfileVersion: lockRes.lockfile.lockfileVersion,
          itemCount: lockRes.lockfile.items.length,
        }
      : { status: "corrupt" as const, path: lockfilePath, error: lockRes.error };

  const snoozes = (lockRes.exists && lockRes.ok ? (lockRes.lockfile.snoozes ?? []) : []).map(
    (s) => ({
      itemId: s.itemId,
      until: s.until,
      reason: s.reason,
      active: Date.parse(s.until) >= nowMs,
    }),
  );

  const harnessSummary = adapters.map((adapter) => {
    const hItems = discovered.items.filter((i) => i.harness === adapter.harness);
    const hErrors = discovered.errors.filter((e) => e.harness === adapter.harness);
    return {
      harness: adapter.harness,
      skills: hItems.filter((i) => i.kind === "skill").length,
      mcpServers: hItems.filter((i) => i.kind === "mcp-server").length,
      errors: hErrors.length,
    };
  });

  const knownCaveats = [
    "OpenClaw project-level config/mcporter.json sync is unverified and not scanned.",
    "OpenClaw MCP quarantine via JSON5 editing is manual to preserve file comments.",
  ];

  const antigravityNotes: string[] = [];
  if (existsSync(path.join(projectRoot, ".agent", "skills"))) {
    antigravityNotes.push("Legacy Antigravity workspace skills directory present (.agent/skills).");
  }
  if (existsSync(path.join(homeDir, ".gemini", "antigravity", "skills"))) {
    antigravityNotes.push(
      "Legacy Antigravity global skills directory present (~/.gemini/antigravity/skills).",
    );
  }
  if (existsSync(path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"))) {
    antigravityNotes.push(
      "Legacy Antigravity global MCP config present (~/.gemini/antigravity/mcp_config.json).",
    );
  }
  if (existsSync(path.join(projectRoot, ".agents", "hooks.json"))) {
    antigravityNotes.push("Antigravity workspace hooks.json present (.agents/hooks.json).");
  }
  if (existsSync(path.join(homeDir, ".gemini", "config", "hooks.json"))) {
    antigravityNotes.push("Antigravity global hooks.json present (~/.gemini/config/hooks.json).");
  }
  knownCaveats.push(...antigravityNotes);

  let exitCode: ExitCode = EXIT_CODES.CLEAN;
  if (lockStatus.status === "corrupt" || !manifestRes.ok) {
    exitCode = EXIT_CODES.USAGE;
  } else if (discovered.errors.length > 0) {
    exitCode = EXIT_CODES.PARTIAL_FAILURE;
  }

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "doctor",
          version,
          nodeVersion: process.version,
          lockfile: lockStatus,
          harnesses: harnessSummary,
          errors: discovered.errors,
          quarantined: manifestRes.manifest.entries.map((e) => ({
            id: e.id,
            mechanism: e.mechanism,
            reason: e.reason,
            quarantinedAt: e.quarantinedAt,
          })),
          snoozes,
          caveats: knownCaveats,
        },
        null,
        2,
      )}\n`,
    );
    return exitCode;
  }

  const lines: string[] = [
    `Pinwarden ${version} (doctor) — Node ${process.version}`,
    "",
    `Lockfile: ${lockStatus.status} (${lockfilePath})`,
  ];
  if (lockStatus.status === "valid") {
    lines.push(`  version: ${lockStatus.lockfileVersion}, pinned items: ${lockStatus.itemCount}`);
  } else if (lockStatus.status === "corrupt") {
    lines.push(`  error: ${lockStatus.error}`);
  } else {
    lines.push('  hint: run "pinwarden init" to create pinwarden.lock');
  }

  lines.push("", "Discovery:");
  for (const h of harnessSummary) {
    lines.push(
      `  ${h.harness.padEnd(12)} ${h.skills} skill(s), ${h.mcpServers} MCP server(s), ${h.errors} error(s)`,
    );
  }

  if (discovered.errors.length > 0) {
    lines.push("", `Source errors (${discovered.errors.length}):`);
    for (const err of discovered.errors as SourceError[]) {
      lines.push(`  ! ${err.harness} · ${sanitizeText(err.file)}: ${sanitizeText(err.message)}`);
    }
  }

  lines.push("", `Quarantined items (${manifestRes.manifest.entries.length}):`);
  for (const q of manifestRes.manifest.entries) {
    lines.push(`  - ${sanitizeText(q.id)} (${q.mechanism}) — restore: pinwarden restore ${q.id}`);
  }

  lines.push("", `Snoozes (${snoozes.length}):`);
  for (const s of snoozes) {
    lines.push(
      `  - ${sanitizeText(s.itemId)} [${s.active ? "active" : "expired"}] until ${s.until} (${sanitizeText(s.reason)})`,
    );
  }

  lines.push("", "Known caveats:");
  for (const c of knownCaveats) {
    lines.push(`  - ${c}`);
  }
  lines.push("");

  io.stdout(`${lines.join("\n")}\n`);
  return exitCode;
}
