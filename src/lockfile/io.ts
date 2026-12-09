import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LOCKFILE_VERSION, type PinwardenLockfile } from "./schema.js";

export type ReadLockfileResult =
  | { exists: false }
  | { exists: true; ok: true; lockfile: PinwardenLockfile }
  | { exists: true; ok: false; error: string };

/**
 * Reads and validates pinwarden.lock. Rejects unknown lockfileVersion values
 * with a clear upgrade message rather than silently misreading them.
 */
export function readLockfile(lockfilePath: string): ReadLockfileResult {
  let raw: string;
  try {
    raw = readFileSync(lockfilePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { exists: false };
    }
    return {
      exists: true,
      ok: false,
      error: code ? `Unable to read lockfile (${code})` : "Unable to read lockfile",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return { exists: true, ok: false, error: "Invalid JSON in lockfile" };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { exists: true, ok: false, error: "Lockfile root must be a JSON object" };
  }

  const record = parsed as Record<string, unknown>;
  const version = record.lockfileVersion ?? record.schemaVersion;
  if (typeof version !== "number") {
    return { exists: true, ok: false, error: "Missing lockfileVersion in lockfile" };
  }
  if (version !== LOCKFILE_VERSION) {
    return {
      exists: true,
      ok: false,
      error: `Unsupported lockfileVersion ${version} (supported: ${LOCKFILE_VERSION}). Upgrade pinwarden, or run pinwarden update if a migration is available.`,
    };
  }

  if (!Array.isArray(record.items)) {
    return { exists: true, ok: false, error: "Lockfile items must be an array" };
  }

  return { exists: true, ok: true, lockfile: parsed as PinwardenLockfile };
}

export interface AtomicWriteOptions {
  writeTemp?: ((tmpPath: string, content: string) => void) | undefined;
}

/**
 * Writes pinwarden.lock atomically: writes to a temporary file in the same
 * directory and renames over the target. A crash mid-write leaves any existing
 * lockfile intact.
 */
export function writeLockfileAtomic(
  lockfilePath: string,
  lockfile: PinwardenLockfile,
  options?: AtomicWriteOptions,
): void {
  const dir = path.dirname(lockfilePath);
  mkdirSync(dir, { recursive: true });

  const tmpPath = path.join(dir, `.pinwarden.lock.tmp.${process.pid}.${Date.now()}`);
  const content = `${JSON.stringify(lockfile, null, 2)}\n`;
  const writer = options?.writeTemp ?? ((p: string, c: string) => writeFileSync(p, c, "utf8"));

  try {
    writer(tmpPath, content);
    renameSync(tmpPath, lockfilePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure if temp file was never created.
    }
    throw err;
  }
}
