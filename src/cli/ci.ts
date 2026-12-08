import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type PrVerifyPayload,
  renderBadgeSvg,
  renderPrComment,
  upsertStickyPrComment,
} from "../ci/index.js";
import { EXIT_CODES, type ExitCode, type HarnessId, type ItemScope } from "../core/index.js";
import { ALL_ADAPTERS, type DiscoveryAdapter, discoverAll } from "../discovery/index.js";
import { buildLockfileItem, compareCodePoints, readLockfile } from "../lockfile/index.js";
import { extractPermissions } from "../permissions/index.js";
import { defaultManifestPath, readQuarantineManifest } from "../quarantine/index.js";
import { verifyAgainstLockfile } from "../verify/index.js";
import type { ParsedFlags } from "./args.js";

export interface CiCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  now?: (() => string) | undefined;
}

export async function runBadge(flags: ParsedFlags, io: CiCliIo): Promise<ExitCode> {
  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const homeDir = flags.home !== undefined ? path.resolve(flags.home) : os.homedir();
  const lockfilePath =
    flags.lockfile !== undefined
      ? path.resolve(flags.lockfile)
      : path.join(projectRoot, "pinwarden.lock");
  const outPath = path.resolve(flags.out ?? path.join(projectRoot, "pinwarden-badge.svg"));

  const lockRes = readLockfile(lockfilePath);
  if (!lockRes.exists) {
    io.stderr(`Error: no pinwarden.lock found at "${lockfilePath}". Run "pinwarden init" first.\n`);
    return EXIT_CODES.USAGE;
  }
  if (!lockRes.ok) {
    io.stderr(`Error: ${lockRes.error}\n`);
    return EXIT_CODES.USAGE;
  }

  if (existsSync(outPath) && !flags.force) {
    io.stderr(`Error: badge file already exists at "${outPath}" (pass --force to overwrite).\n`);
    return EXIT_CODES.USAGE;
  }

  let adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS;
  const VALID_HARNESSES = new Set<HarnessId>(["claude-code", "codex", "cursor", "openclaw"]);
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

  let scopeFilter: ItemScope | "all" | undefined;
  if (flags.scope !== undefined) {
    if (flags.scope !== "project" && flags.scope !== "user" && flags.scope !== "all") {
      io.stderr(`Error: unknown scope "${flags.scope}". Expected one of: project, user, all.\n`);
      return EXIT_CODES.USAGE;
    }
    scopeFilter = flags.scope;
  }

  const now = io.now ? io.now() : new Date().toISOString();
  const discovered = await discoverAll({ projectRoot, homeDir }, adapters);
  const currentItems = discovered.items
    .map((item) => {
      const ext = extractPermissions(item, { homeDir, projectRoot });
      return buildLockfileItem(item, ext, { now, projectRoot, homeDir });
    })
    .sort((a, b) => compareCodePoints(a.id, b.id));

  const manifestRes = readQuarantineManifest(defaultManifestPath(projectRoot));
  const quarantinedEntries = new Map(
    manifestRes.manifest.entries.map((e) => [
      e.id,
      { reason: e.reason, quarantinedAt: e.quarantinedAt },
    ]),
  );

  const verifyRes = verifyAgainstLockfile({
    lockfile: lockRes.lockfile,
    currentItems,
    now,
    allowContentChange: flags.allowContentChange,
    scopeFilter,
    quarantinedEntries,
  });

  const drifted =
    verifyRes.summary.blocking > 0 || verifyRes.summary.warning > 0 || discovered.errors.length > 0;

  const svg = renderBadgeSvg({
    pinnedCount: lockRes.lockfile.items.length,
    drifted,
  });

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, svg, "utf8");

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "badge",
          out: outPath,
          pinnedCount: lockRes.lockfile.items.length,
          drifted,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(
      `Wrote badge to ${outPath} (${lockRes.lockfile.items.length} pinned, drifted=${drifted}).\n`,
    );
  }

  return EXIT_CODES.CLEAN;
}

export async function runPrCommentFromReport(
  reportPath: string | undefined,
  io: CiCliIo,
): Promise<ExitCode> {
  if (!reportPath) {
    io.stderr("Error: missing report JSON path. Usage: pinwarden pr-comment <report.json>\n");
    return EXIT_CODES.USAGE;
  }

  const resolved = path.resolve(reportPath);
  if (!existsSync(resolved)) {
    io.stderr(`Error: report file not found: ${reportPath}\n`);
    return EXIT_CODES.USAGE;
  }

  let payload: PrVerifyPayload;
  try {
    const raw = readFileSync(resolved, "utf8").replace(/^\uFEFF/, "");
    payload = JSON.parse(raw) as PrVerifyPayload;
  } catch {
    io.stderr(`Error: invalid JSON in report file "${reportPath}".\n`);
    return EXIT_CODES.USAGE;
  }
  const body = renderPrComment(payload);

  const token = process.env.GITHUB_TOKEN;
  const repoFull = process.env.GITHUB_REPOSITORY;
  const prNumberRaw = process.env.PR_NUMBER;

  if (!token || !repoFull || !prNumberRaw) {
    io.stdout(`${body}\n`);
    return EXIT_CODES.CLEAN;
  }

  const [owner, repo] = repoFull.split("/", 2);
  const prNumber = Number.parseInt(prNumberRaw, 10);
  if (!owner || !repo || Number.isNaN(prNumber)) {
    io.stderr("Error: invalid GITHUB_REPOSITORY or PR_NUMBER environment variable.\n");
    return EXIT_CODES.USAGE;
  }

  const res = await upsertStickyPrComment({
    owner,
    repo,
    prNumber,
    token,
    body,
  });
  io.stdout(`Sticky PR comment ${res.action} (id=${res.commentId}).\n`);
  return EXIT_CODES.CLEAN;
}
