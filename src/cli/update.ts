import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES, type ExitCode } from "../core/index.js";
import { LOCKFILE_VERSION, readLockfile } from "../lockfile/index.js";
import type { ParsedFlags } from "./args.js";

export interface UpdateCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/**
 * Migrates pinwarden.lock format versions. Version 1 is current; this command
 * reports status and is a no-op when already up to date.
 */
export async function runUpdate(flags: ParsedFlags, io: UpdateCliIo): Promise<ExitCode> {
  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const lockfilePath =
    flags.lockfile !== undefined
      ? path.resolve(flags.lockfile)
      : path.join(projectRoot, "pinwarden.lock");

  if (!existsSync(lockfilePath)) {
    io.stderr(
      `Error: no lockfile at "${lockfilePath}". Run "pinwarden init" to create pinwarden.lock.\n`,
    );
    return EXIT_CODES.USAGE;
  }

  const res = readLockfile(lockfilePath);
  if (res.exists && res.ok) {
    const msg = `pinwarden.lock is already at lockfileVersion ${LOCKFILE_VERSION} (no migration needed).`;
    if (flags.json) {
      io.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "update",
            path: lockfilePath,
            lockfileVersion: LOCKFILE_VERSION,
            migrated: false,
            message: msg,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout(`${msg}\n`);
    }
    return EXIT_CODES.CLEAN;
  }

  // Unsupported or corrupt: peek at raw version for a clearer message.
  let rawVersion: unknown;
  try {
    const parsed = JSON.parse(readFileSync(lockfilePath, "utf8").replace(/^\uFEFF/, "")) as Record<
      string,
      unknown
    >;
    rawVersion = parsed.lockfileVersion ?? parsed.schemaVersion;
  } catch {
    io.stderr(`Error: invalid JSON in lockfile "${lockfilePath}".\n`);
    return EXIT_CODES.USAGE;
  }

  if (typeof rawVersion === "number" && rawVersion > LOCKFILE_VERSION) {
    io.stderr(
      `Error: lockfileVersion ${rawVersion} is newer than this pinwarden build (supports ${LOCKFILE_VERSION}). Upgrade pinwarden.\n`,
    );
    return EXIT_CODES.USAGE;
  }

  if (typeof rawVersion === "number" && rawVersion < LOCKFILE_VERSION) {
    io.stderr(
      `Error: lockfileVersion ${rawVersion} has no automated migration in this build (target ${LOCKFILE_VERSION}). Re-init or upgrade pinwarden.\n`,
    );
    return EXIT_CODES.USAGE;
  }

  io.stderr(
    `Error: ${res.exists && !res.ok ? res.error : "Unable to read lockfile"}. Fix or re-init the lockfile.\n`,
  );
  return EXIT_CODES.USAGE;
}
