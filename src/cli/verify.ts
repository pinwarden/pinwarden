import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type DiscoveredItem,
  EXIT_CODES,
  type ExitCode,
  type HarnessId,
  type ItemScope,
} from "../core/index.js";
import {
  ALL_ADAPTERS,
  type DiscoveryAdapter,
  discoverAll,
  discoverSkillAtDir,
  type SourceError,
} from "../discovery/index.js";
import {
  buildLockfileItem,
  compareCodePoints,
  type LockfileItem,
  type LockfileSnooze,
  MAX_HISTORY_ENTRIES,
  readLockfile,
  writeLockfileAtomic,
} from "../lockfile/index.js";
import { extractPermissions } from "../permissions/index.js";
import { defaultManifestPath, readQuarantineManifest } from "../quarantine/index.js";
import { renderVerifyJson, renderVerifyTerminal, verifyAgainstLockfile } from "../verify/index.js";
import type { ParsedFlags } from "./args.js";

const VALID_HARNESSES = new Set<HarnessId>(["claude-code", "codex", "cursor", "openclaw"]);

export interface VerifyCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTty?: boolean | undefined;
  now?: (() => string) | undefined;
}

function shouldUseColor(flags: ParsedFlags, io: VerifyCliIo): boolean {
  if (flags.noColor || process.env.NO_COLOR !== undefined) {
    return false;
  }
  return Boolean(io.isTty);
}

function discoverDirectPath(
  targetPath: string,
  homeDir: string,
  projectRoot: string,
): { ok: true; items: DiscoveredItem[]; errors: SourceError[] } | { ok: false; message: string } {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    return { ok: false, message: `Error: path not found: ${targetPath}` };
  }
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(resolved);
  } catch {
    return { ok: false, message: `Error: unable to inspect path: ${targetPath}` };
  }
  let skillDir: string;
  if (st.isFile()) {
    if (path.basename(resolved) !== "SKILL.md") {
      return {
        ok: false,
        message: `Error: expected a skill directory containing SKILL.md or a SKILL.md file: ${targetPath}`,
      };
    }
    skillDir = path.dirname(resolved);
  } else if (st.isDirectory()) {
    if (!existsSync(path.join(resolved, "SKILL.md"))) {
      return { ok: false, message: `Error: directory does not contain SKILL.md: ${targetPath}` };
    }
    skillDir = resolved;
  } else {
    return { ok: false, message: `Error: unsupported path type: ${targetPath}` };
  }

  const res = discoverSkillAtDir(skillDir, path.basename(skillDir), "claude-code", "project", {
    homeDir,
    projectRoot,
  });
  if (res.error) {
    return { ok: true, items: [], errors: [res.error] };
  }
  if (!res.item) {
    return { ok: false, message: `Error: no SKILL.md found at: ${targetPath}` };
  }
  return { ok: true, items: [res.item], errors: [] };
}

function sortLockItems(items: readonly LockfileItem[]): LockfileItem[] {
  return [...items].sort(
    (a, b) =>
      compareCodePoints(a.harness, b.harness) ||
      compareCodePoints(a.kind, b.kind) ||
      compareCodePoints(a.scope, b.scope) ||
      compareCodePoints(a.name, b.name) ||
      compareCodePoints(a.id, b.id),
  );
}

export async function runVerifyOrDiff(
  command: "verify" | "diff",
  flags: ParsedFlags,
  targetPath: string | undefined,
  version: string,
  io: VerifyCliIo,
): Promise<ExitCode> {
  let adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS;
  if (flags.harness !== undefined) {
    if (!VALID_HARNESSES.has(flags.harness as HarnessId)) {
      io.stderr(
        `Error: unknown harness "${flags.harness}". Expected one of: claude-code, codex, cursor, openclaw.\n`,
      );
      return EXIT_CODES.USAGE;
    }
    const target = flags.harness as HarnessId;
    adapters = ALL_ADAPTERS.filter((a) => a.harness === target);
  }

  let scopeFilter: ItemScope | "all" | undefined;
  if (flags.scope !== undefined) {
    if (flags.scope !== "project" && flags.scope !== "user" && flags.scope !== "all") {
      io.stderr(`Error: unknown scope "${flags.scope}". Expected one of: project, user, all.\n`);
      return EXIT_CODES.USAGE;
    }
    scopeFilter = flags.scope;
  }

  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const homeDir = flags.home !== undefined ? path.resolve(flags.home) : os.homedir();
  const lockfilePath =
    flags.lockfile !== undefined
      ? path.resolve(flags.lockfile)
      : path.join(projectRoot, "pinwarden.lock");

  const lockRes = readLockfile(lockfilePath);
  if (!lockRes.exists) {
    io.stderr(`Error: no pinwarden.lock found at "${lockfilePath}". Run "pinwarden init" first.\n`);
    return EXIT_CODES.USAGE;
  }
  if (!lockRes.ok) {
    io.stderr(`Error: ${lockRes.error}\n`);
    return EXIT_CODES.USAGE;
  }

  let discoveredItems: DiscoveredItem[];
  let errors: SourceError[];

  if (targetPath !== undefined) {
    const direct = discoverDirectPath(targetPath, homeDir, projectRoot);
    if (!direct.ok) {
      io.stderr(`${direct.message}\n`);
      return EXIT_CODES.USAGE;
    }
    discoveredItems = direct.items;
    errors = direct.errors;
  } else {
    const discovered = await discoverAll({ projectRoot, homeDir }, adapters);
    discoveredItems = discovered.items;
    errors = discovered.errors;
  }

  const now = io.now ? io.now() : new Date().toISOString();
  const currentItems = sortLockItems(
    discoveredItems.map((item) => {
      const extraction = extractPermissions(item, { homeDir, projectRoot });
      return buildLockfileItem(item, extraction, { now, projectRoot, homeDir });
    }),
  );

  const singleItemId =
    targetPath !== undefined && currentItems.length === 1 ? currentItems[0]?.id : undefined;

  const manifestRes = readQuarantineManifest(defaultManifestPath(projectRoot));
  const quarantinedEntries = new Map(
    manifestRes.manifest.entries.map((e) => [
      e.id,
      { reason: e.reason, quarantinedAt: e.quarantinedAt },
    ]),
  );

  const result = verifyAgainstLockfile({
    lockfile: lockRes.lockfile,
    currentItems,
    now,
    allowContentChange: flags.allowContentChange,
    singleItemId,
    scopeFilter,
    quarantinedEntries,
  });

  const ctx = {
    command,
    version,
    result,
    errors,
    color: shouldUseColor(flags, io),
  };

  if (flags.json) {
    io.stdout(renderVerifyJson(ctx));
  } else {
    io.stdout(renderVerifyTerminal(ctx));
  }

  if (errors.length > 0) {
    return EXIT_CODES.PARTIAL_FAILURE;
  }

  return result.exitCode;
}

export function parseUntilTimestamp(rawUntil: string, nowIso: string): string | undefined {
  const relMatch = /^(\d+)([mhd])$/i.exec(rawUntil.trim());
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) {
    return undefined;
  }

  if (relMatch?.[1] && relMatch[2]) {
    const amount = Number.parseInt(relMatch[1], 10);
    if (amount <= 0) return undefined;
    const unit = relMatch[2].toLowerCase();
    const mult = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
    return new Date(nowMs + amount * mult).toISOString();
  }

  const parsedMs = Date.parse(rawUntil);
  if (Number.isNaN(parsedMs)) {
    return undefined;
  }
  return new Date(parsedMs).toISOString();
}

export async function runSnooze(
  flags: ParsedFlags,
  targetItem: string | undefined,
  io: VerifyCliIo,
): Promise<ExitCode> {
  if (!targetItem) {
    io.stderr(
      'Error: missing item name or id. Usage: pinwarden snooze <item> --until <7d|ISO-date> --reason "..."\n',
    );
    return EXIT_CODES.USAGE;
  }
  if (!flags.until) {
    io.stderr("Error: --until is required (e.g. --until 7d or --until 2026-12-15)\n");
    return EXIT_CODES.USAGE;
  }
  if (!flags.reason) {
    io.stderr('Error: --reason is required (e.g. --reason "known remote MCP tool churn")\n');
    return EXIT_CODES.USAGE;
  }

  const now = io.now ? io.now() : new Date().toISOString();
  const untilIso = parseUntilTimestamp(flags.until, now);
  if (!untilIso) {
    io.stderr(
      `Error: invalid --until value "${flags.until}". Use <N>m, <N>h, <N>d, or an ISO date.\n`,
    );
    return EXIT_CODES.USAGE;
  }

  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const homeDir = flags.home !== undefined ? path.resolve(flags.home) : os.homedir();
  const lockfilePath =
    flags.lockfile !== undefined
      ? path.resolve(flags.lockfile)
      : path.join(projectRoot, "pinwarden.lock");

  const lockRes = readLockfile(lockfilePath);
  if (!lockRes.exists) {
    io.stderr(`Error: no pinwarden.lock found at "${lockfilePath}". Run "pinwarden init" first.\n`);
    return EXIT_CODES.USAGE;
  }
  if (!lockRes.ok) {
    io.stderr(`Error: ${lockRes.error}\n`);
    return EXIT_CODES.USAGE;
  }

  const matches = lockRes.lockfile.items.filter(
    (i) => i.id === targetItem || i.name === targetItem,
  );
  if (matches.length === 0) {
    io.stderr(`Error: item "${targetItem}" not found in pinwarden.lock.\n`);
    return EXIT_CODES.USAGE;
  }
  if (matches.length > 1) {
    io.stderr(
      `Error: multiple items match "${targetItem}". Specify full id:\n${matches.map((m) => `  ${m.id}`).join("\n")}\n`,
    );
    return EXIT_CODES.USAGE;
  }

  const locked = matches[0];
  if (!locked) {
    return EXIT_CODES.USAGE;
  }

  // Capture current permission/content hashes if discoverable, else use locked hashes.
  const discovered = await discoverAll({ projectRoot, homeDir }, ALL_ADAPTERS);
  const currentDiscovered = discovered.items.find((d) => d.id === locked.id);
  let snoozedPermissionHash = locked.permissionHash;
  let snoozedContentHash = locked.contentHash;
  if (currentDiscovered) {
    const ext = extractPermissions(currentDiscovered, { homeDir, projectRoot });
    const built = buildLockfileItem(currentDiscovered, ext, { now, projectRoot, homeDir });
    snoozedPermissionHash = built.permissionHash;
    snoozedContentHash = built.contentHash;
  }

  const snoozeEntry: LockfileSnooze = {
    itemId: locked.id,
    until: untilIso,
    reason: flags.reason,
    snoozedAt: now,
    snoozedPermissionHash,
    snoozedContentHash,
  };

  const nextSnoozes = [
    ...(lockRes.lockfile.snoozes ?? []).filter((s) => s.itemId !== locked.id),
    snoozeEntry,
  ];
  const nextHistory = [
    ...lockRes.lockfile.history,
    { at: now, action: "snooze" as const, itemId: locked.id, reason: flags.reason },
  ].slice(-MAX_HISTORY_ENTRIES);

  writeLockfileAtomic(lockfilePath, {
    ...lockRes.lockfile,
    snoozes: nextSnoozes,
    history: nextHistory,
  });

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "snooze",
          snooze: snoozeEntry,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(`Snoozed ${locked.id} until ${untilIso} (reason: ${flags.reason}).\n`);
  }

  return EXIT_CODES.CLEAN;
}
