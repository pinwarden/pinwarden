import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
