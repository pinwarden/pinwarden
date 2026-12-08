import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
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
  compareLockfiles,
  LOCKFILE_VERSION,
  type LockfileHistoryEntry,
  type LockfileItem,
  MAX_HISTORY_ENTRIES,
  type PinwardenLockfile,
  readLockfile,
  writeLockfileAtomic,
} from "../lockfile/index.js";
import {
  type AnalyzedItem,
  evaluateRiskFlags,
  extractPermissions,
  sanitizeText,
} from "../permissions/index.js";
import type { ParsedFlags } from "./args.js";

const VALID_HARNESSES = new Set<HarnessId>(["claude-code", "codex", "cursor", "openclaw"]);

export interface LockCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTty?: boolean | undefined;
  confirm?: ((prompt: string) => Promise<boolean> | boolean) | undefined;
  now?: (() => string) | undefined;
}

async function askTtyConfirmation(prompt: string, io: LockCliIo): Promise<boolean> {
  if (io.confirm) {
    return io.confirm(prompt);
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(prompt);
    const trimmed = answer.trim().toLowerCase();
    return trimmed === "y" || trimmed === "yes";
  } finally {
    rl.close();
  }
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

function appendHistory(
  existing: readonly LockfileHistoryEntry[],
  entries: readonly LockfileHistoryEntry[],
): LockfileHistoryEntry[] {
  const combined = [...existing, ...entries];
  if (combined.length > MAX_HISTORY_ENTRIES) {
    return combined.slice(combined.length - MAX_HISTORY_ENTRIES);
  }
  return combined;
}

export async function runInitOrApprove(
  mode: "init" | "approve",
  flags: ParsedFlags,
  targetPath: string | undefined,
  version: string,
  io: LockCliIo,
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

  let scopeFilter: ItemScope | undefined;
  if (flags.scope !== undefined && flags.scope !== "all") {
    if (flags.scope !== "project" && flags.scope !== "user") {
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

  if (mode === "init" && existsSync(lockfilePath) && !flags.force) {
    io.stderr(
      `Error: lockfile already exists at "${lockfilePath}" (pass --force to overwrite, or use "pinwarden approve").\n`,
    );
    return EXIT_CODES.USAGE;
  }

  let existingLock: PinwardenLockfile | undefined;
  if (mode === "approve") {
    const readRes = readLockfile(lockfilePath);
    if (readRes.exists && !readRes.ok) {
      io.stderr(`Error: ${readRes.error}\n`);
      return EXIT_CODES.USAGE;
    }
    if (readRes.exists && readRes.ok) {
      existingLock = readRes.lockfile;
    }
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

  if (errors.length > 0) {
    for (const err of errors) {
      const loc = err.line !== undefined ? `:${err.line}` : "";
      io.stderr(
        `Error (${err.harness}): ${sanitizeText(err.file)}${loc}: ${sanitizeText(err.message)}\n`,
      );
    }
    return EXIT_CODES.PARTIAL_FAILURE;
  }

  const now = io.now ? io.now() : new Date().toISOString();
  const analyzed: AnalyzedItem[] = discoveredItems
    .filter((item) => (scopeFilter ? item.scope === scopeFilter : true))
    .map((item) => {
      const extraction = extractPermissions(item, { homeDir, projectRoot });
      const itemFlags = evaluateRiskFlags(item, extraction);
      return { item, extraction, flags: itemFlags };
    });

  const nextItems = sortLockItems(
    analyzed.map(({ item, extraction }) =>
      buildLockfileItem(item, extraction, {
        now,
        projectRoot,
        homeDir,
        ...(flags.reason !== undefined ? { reason: flags.reason } : {}),
      }),
    ),
  );

  const highFlags = analyzed.flatMap((a) =>
    a.flags.filter((f) => f.severity === "high").map((f) => ({ item: a.item, flag: f })),
  );

  const isTargetedApprove =
    mode === "approve" &&
    existingLock !== undefined &&
    (targetPath !== undefined || flags.harness !== undefined || scopeFilter !== undefined);

  const isTargetedItem = (item: LockfileItem): boolean => {
    if (targetPath !== undefined && !nextItems.some((n) => n.id === item.id)) {
      return false;
    }
    if (flags.harness !== undefined && item.harness !== flags.harness) {
      return false;
    }
    if (scopeFilter !== undefined && item.scope !== scopeFilter) {
      return false;
    }
    return true;
  };

  const existingItems = existingLock?.items ?? [];
  const existingForDiff = isTargetedApprove ? existingItems.filter(isTargetedItem) : existingItems;
  const untouchedItems = isTargetedApprove
    ? existingItems.filter((item) => !isTargetedItem(item))
    : [];

  const diff = compareLockfiles(existingForDiff, nextItems);

  if (
    mode === "approve" &&
    existingLock !== undefined &&
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.modified.length === 0
  ) {
    if (flags.json) {
      io.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "approve",
            changed: false,
            lockfile: lockfilePath,
            summary: { added: 0, removed: 0, modified: 0, unchanged: diff.unchangedCount },
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout(`Nothing changed. ${diff.unchangedCount} item(s) match pinwarden.lock.\n`);
    }
    return EXIT_CODES.CLEAN;
  }

  // Show plain-English diff/flags before prompting or writing.
  if (!flags.json) {
    if (mode === "approve") {
      io.stdout(`Pinwarden ${version} — changes to pinwarden.lock:\n`);
      for (const item of diff.added) {
        io.stdout(`  + [added] ${sanitizeText(item.name)} (${item.harness}, ${item.scope})\n`);
      }
      for (const mod of diff.modified) {
        io.stdout(`  ~ [changed] ${sanitizeText(mod.name)}:\n`);
        for (const msg of mod.permissionChanges) {
          io.stdout(`      - ${sanitizeText(msg)}\n`);
        }
        if (mod.contentChanged && mod.permissionChanges.length === 0) {
          io.stdout("      - Content hash changed\n");
        }
      }
      for (const rem of diff.removed) {
        io.stdout(`  - [removed] ${sanitizeText(rem.name)} (${rem.harness}, ${rem.scope})\n`);
      }
    }

    if (highFlags.length > 0) {
      io.stdout(`\nHigh-severity risk flags (${highFlags.length}):\n`);
      for (const { item, flag } of highFlags) {
        io.stdout(`  ! [HIGH] ${sanitizeText(item.name)}: ${sanitizeText(flag.message)}\n`);
      }
    }
  }

  const needsConfirm = mode === "approve" || highFlags.length > 0;
  if (needsConfirm && !flags.yes) {
    if (!io.isTty) {
      io.stderr(
        `Error: confirmation required (${highFlags.length > 0 ? "high-severity flags present" : "lockfile changes pending"}). Re-run with --yes in non-interactive environments.\n`,
      );
      return EXIT_CODES.USAGE;
    }

    const promptText =
      highFlags.length > 0
        ? "High-severity flags detected. Pin these items anyway? [y/N] "
        : "Write updated pinwarden.lock? [y/N] ";
    const accepted = await askTtyConfirmation(promptText, io);
    if (!accepted) {
      io.stderr("Aborted. Lockfile was not modified.\n");
      return EXIT_CODES.DRIFT;
    }
  }

  const newHistory: LockfileHistoryEntry[] = [
    ...diff.added.map((i) => ({
      at: now,
      action: mode,
      itemId: i.id,
      ...(flags.reason !== undefined ? { reason: flags.reason } : {}),
    })),
    ...diff.modified.map((m) => ({
      at: now,
      action: mode,
      itemId: m.id,
      ...(flags.reason !== undefined ? { reason: flags.reason } : {}),
    })),
  ];

  const mergedItems = sortLockItems([...untouchedItems, ...nextItems]);

  const lockfile: PinwardenLockfile = {
    lockfileVersion: LOCKFILE_VERSION,
    generatedBy: `pinwarden@${version}`,
    generatedAt: now,
    hashAlgorithm: "sha256",
    items: mergedItems,
    history: appendHistory(existingLock?.history ?? [], newHistory),
  };

  writeLockfileAtomic(lockfilePath, lockfile);

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: mode,
          changed: true,
          lockfile: lockfilePath,
          summary: {
            total: mergedItems.length,
            added: diff.added.length,
            removed: diff.removed.length,
            modified: diff.modified.length,
            unchanged: diff.unchangedCount,
            highFlags: highFlags.length,
          },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(`Pinned ${mergedItems.length} item(s) to ${lockfilePath}\n`);
  }

  return EXIT_CODES.CLEAN;
}
