import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { HarnessId, ItemKind, ItemScope } from "../core/index.js";

export const QUARANTINE_MANIFEST_VERSION = 1 as const;

export type QuarantineMechanism =
  | "move-skill-dir"
  | "claude-disabled-list"
  | "codex-enabled-false"
  | "cursor-backup-remove"
  | "antigravity-disabled-flag";

export interface QuarantineEntry {
  id: string;
  harness: HarnessId;
  kind: ItemKind;
  name: string;
  scope: ItemScope;
  mechanism: QuarantineMechanism;
  originalPath: string;
  quarantinedPath?: string | undefined;
  files?: string[] | undefined;
  configPath?: string | undefined;
  previousEnabled?: boolean | undefined;
  wasInDisabledList?: boolean | undefined;
  backedUpEntry?: Record<string, unknown> | undefined;
  redactedEnvKeys?: string[] | undefined;
  redactedHeaderKeys?: string[] | undefined;
  contentHash: string;
  permissionHash: string;
  reason: string;
  quarantinedAt: string;
}

export interface QuarantineManifest {
  manifestVersion: typeof QUARANTINE_MANIFEST_VERSION;
  entries: QuarantineEntry[];
}

export function defaultQuarantineDir(projectRoot: string): string {
  return path.join(projectRoot, ".pinwarden");
}

export function defaultManifestPath(projectRoot: string): string {
  return path.join(defaultQuarantineDir(projectRoot), "quarantine.json");
}

export function readQuarantineManifest(manifestPath: string): {
  exists: boolean;
  ok: boolean;
  manifest: QuarantineManifest;
  error?: string;
} {
  let raw: string;
  try {
    raw = readFileSync(manifestPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return {
        exists: false,
        ok: true,
        manifest: { manifestVersion: QUARANTINE_MANIFEST_VERSION, entries: [] },
      };
    }
    return {
      exists: true,
      ok: false,
      manifest: { manifestVersion: QUARANTINE_MANIFEST_VERSION, entries: [] },
      error: code
        ? `Unable to read quarantine manifest (${code})`
        : "Unable to read quarantine manifest",
    };
  }

  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<QuarantineManifest>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      parsed.manifestVersion !== QUARANTINE_MANIFEST_VERSION ||
      !Array.isArray(parsed.entries)
    ) {
      return {
        exists: true,
        ok: false,
        manifest: { manifestVersion: QUARANTINE_MANIFEST_VERSION, entries: [] },
        error: "Invalid or unsupported quarantine manifest format",
      };
    }
    return {
      exists: true,
      ok: true,
      manifest: parsed as QuarantineManifest,
    };
  } catch {
    return {
      exists: true,
      ok: false,
      manifest: { manifestVersion: QUARANTINE_MANIFEST_VERSION, entries: [] },
      error: "Invalid JSON in quarantine manifest",
    };
  }
}

export function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

export function writeQuarantineManifest(manifestPath: string, manifest: QuarantineManifest): void {
  writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

/**
 * Exclusive lock around quarantine.json read-modify-write. Best-effort across
 * processes; stale locks older than 30s are broken so a crashed holder cannot
 * permanently block quarantine/restore.
 */
export function withQuarantineManifestLock<T>(manifestPath: string, fn: () => T): T {
  const dir = path.dirname(manifestPath);
  mkdirSync(dir, { recursive: true });
  const lockPath = `${manifestPath}.lock`;
  const maxAttempts = 50;
  const staleMs = 30_000;
  let fd: number | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fd = openSync(lockPath, "wx");
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") {
        throw err;
      }
      try {
        const raw = readFileSync(lockPath, "utf8").trim();
        const createdAt = Number(raw);
        if (Number.isFinite(createdAt) && Date.now() - createdAt > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock disappeared or unreadable; retry create.
      }
      sleepSync(20);
    }
  }

  if (fd === undefined) {
    throw new Error(`Could not acquire quarantine manifest lock: ${lockPath}`);
  }

  try {
    writeFileSync(fd, `${String(Date.now())}\n`, "utf8");
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close failure.
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore unlock failure.
    }
  }
}

export interface QuarantineConsistencyIssue {
  kind: "stale-manifest" | "missing-both" | "conflict" | "orphan-quarantine-dir";
  message: string;
  entryId?: string | undefined;
  path?: string | undefined;
}

/**
 * Detects manifest ↔ filesystem mismatches after crash windows (FS/config first,
 * then manifest; restore may leave a stale entry when already restored).
 */
export function inspectQuarantineConsistency(
  projectRoot: string,
  manifest: QuarantineManifest,
): QuarantineConsistencyIssue[] {
  const issues: QuarantineConsistencyIssue[] = [];
  const quarantineRoot = path.join(defaultQuarantineDir(projectRoot), "quarantine");
  const claimedPaths = new Set<string>();

  for (const entry of manifest.entries) {
    if (entry.mechanism !== "move-skill-dir") {
      continue;
    }
    const qPath = entry.quarantinedPath;
    if (qPath) {
      claimedPaths.add(path.resolve(qPath));
    }
    const qExists = Boolean(qPath && existsSync(qPath));
    const origExists = existsSync(entry.originalPath);

    if (qExists && origExists) {
      issues.push({
        kind: "conflict",
        entryId: entry.id,
        path: entry.originalPath,
        message: `Conflict: "${entry.id}" exists both at original path and quarantine path.`,
      });
    } else if (!qExists && origExists) {
      issues.push({
        kind: "stale-manifest",
        entryId: entry.id,
        path: entry.originalPath,
        message: `Stale manifest: "${entry.id}" is listed as quarantined but is present at the original path (run restore to clear).`,
      });
    } else if (!qExists && !origExists) {
      issues.push({
        kind: "missing-both",
        entryId: entry.id,
        message: `Missing: "${entry.id}" has neither quarantined nor original directory.`,
      });
    }
  }

  if (existsSync(quarantineRoot)) {
    let entries: string[];
    try {
      entries = readdirSync(quarantineRoot);
    } catch {
      entries = [];
    }
    for (const name of entries) {
      const full = path.resolve(quarantineRoot, name);
      if (!claimedPaths.has(full) && existsSync(full)) {
        issues.push({
          kind: "orphan-quarantine-dir",
          path: full,
          message: `Orphan quarantine directory (not in manifest): ${full}`,
        });
      }
    }
  }

  return issues;
}
