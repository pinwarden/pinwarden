import path from "node:path";
import type { DiscoveredItem, PermissionSurface } from "../core/index.js";
import type { ExtractionResult } from "../permissions/index.js";
import {
  canonicalizePermissionSurface,
  canonicalizeSourcePath,
  compareCodePoints,
} from "./canonicalize.js";
import { hashMcpConfigEntry, hashPermissionSurface, hashSkillDirectory } from "./hash.js";
import type { LockfileItem } from "./schema.js";

export interface BuildLockItemOptions {
  now: string;
  projectRoot?: string | undefined;
  homeDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  reason?: string | undefined;
}

function resolveSkillDir(source: string, options: BuildLockItemOptions): string {
  let abs = source;
  if (source === "~" && options.homeDir) {
    abs = options.homeDir;
  } else if (source.startsWith("~/") && options.homeDir) {
    abs = path.join(options.homeDir, source.slice(2));
  } else if (!path.isAbsolute(source) && options.projectRoot) {
    abs = path.resolve(options.projectRoot, source);
  }
  return path.basename(abs) === "SKILL.md" ? path.dirname(abs) : abs;
}

export function buildLockfileItem(
  item: DiscoveredItem,
  extraction: ExtractionResult,
  options: BuildLockItemOptions,
): LockfileItem {
  const source = canonicalizeSourcePath(item.source, {
    projectRoot: options.projectRoot,
    homeDir: options.homeDir,
    platform: options.platform,
  });

  const permissions = canonicalizePermissionSurface(extraction.surface, {
    homeDir: options.homeDir,
    platform: options.platform,
  });
  const permissionHash = hashPermissionSurface(permissions);

  let contentHash: string;
  let files: LockfileItem["files"];

  if (item.kind === "skill") {
    const skillDir = resolveSkillDir(item.source, options);
    const hashed = hashSkillDirectory(skillDir, item.files ?? ["SKILL.md"]);
    contentHash = hashed.contentHash;
    files = hashed.files;
  } else if (item.configEntry) {
    contentHash = hashMcpConfigEntry(item.configEntry, item.enabled);
  } else {
    contentHash = permissionHash;
  }

  return {
    id: item.id,
    kind: item.kind,
    harness: item.harness,
    name: item.name,
    scope: item.scope,
    source,
    ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
    hashAlgorithm: "sha256",
    contentHash,
    ...(files !== undefined ? { files } : {}),
    ...(item.configEntry !== undefined ? { configEntry: item.configEntry } : {}),
    permissions,
    permissionHash,
    approvedAt: options.now,
    ...(options.reason !== undefined ? { approvalReason: options.reason } : {}),
  };
}

function diffStringList(
  label: string,
  before: readonly string[],
  after: readonly string[],
): string[] {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = after.filter((x) => !beforeSet.has(x));
  const removed = before.filter((x) => !afterSet.has(x));
  const out: string[] = [];
  if (added.length > 0) {
    out.push(`Gained ${label}: ${added.join(", ")}`);
  }
  if (removed.length > 0) {
    out.push(`Removed ${label}: ${removed.join(", ")}`);
  }
  return out;
}

export function describeSurfaceChanges(
  before: PermissionSurface,
  after: PermissionSurface,
): string[] {
  const changes: string[] = [];

  if (!before.shell.canRunShell && after.shell.canRunShell) {
    changes.push(`Gained shell access (${after.shell.commands.join(", ")})`);
  } else if (before.shell.canRunShell && !after.shell.canRunShell) {
    changes.push("Removed shell access");
  } else {
    changes.push(
      ...diffStringList("shell command(s)", before.shell.commands, after.shell.commands),
    );
  }

  changes.push(...diffStringList("read path(s)", before.fsRead.paths, after.fsRead.paths));
  changes.push(...diffStringList("write path(s)", before.fsWrite.paths, after.fsWrite.paths));
  changes.push(...diffStringList("network host(s)", before.network.hosts, after.network.hosts));
  changes.push(
    ...diffStringList(
      "credential path(s)",
      before.secrets.credentialPaths,
      after.secrets.credentialPaths,
    ),
  );
  changes.push(...diffStringList("env key(s)", before.secrets.envKeys, after.secrets.envKeys));
  changes.push(
    ...diffStringList("subprocess(es)", before.subprocess.spawns, after.subprocess.spawns),
  );
  changes.push(
    ...diffStringList("persistence hook(s)", before.persistence.hooks, after.persistence.hooks),
  );

  if (!before.browser.canDriveBrowser && after.browser.canDriveBrowser) {
    changes.push("Gained browser automation");
  } else if (before.browser.canDriveBrowser && !after.browser.canDriveBrowser) {
    changes.push("Removed browser automation");
  }

  return changes;
}

export interface LockChangeSummary {
  added: LockfileItem[];
  removed: LockfileItem[];
  modified: Array<{
    id: string;
    name: string;
    permissionChanges: string[];
    contentChanged: boolean;
    permissionChanged: boolean;
    enabledChanged: boolean;
    nextItem: LockfileItem;
  }>;
  unchangedCount: number;
}

export function compareLockfiles(
  existingItems: readonly LockfileItem[],
  nextItems: readonly LockfileItem[],
): LockChangeSummary {
  const prevMap = new Map(existingItems.map((i) => [i.id, i]));
  const nextMap = new Map(nextItems.map((i) => [i.id, i]));

  const added: LockfileItem[] = [];
  const removed: LockfileItem[] = [];
  const modified: LockChangeSummary["modified"] = [];
  let unchangedCount = 0;

  for (const next of [...nextItems].sort((a, b) => compareCodePoints(a.id, b.id))) {
    const prev = prevMap.get(next.id);
    if (!prev) {
      added.push(next);
      continue;
    }
    const contentChanged = prev.contentHash !== next.contentHash;
    const permissionChanged = prev.permissionHash !== next.permissionHash;
    const enabledChanged = prev.enabled !== next.enabled;

    if (!contentChanged && !permissionChanged && !enabledChanged) {
      unchangedCount++;
      continue;
    }

    const permissionChanges = describeSurfaceChanges(prev.permissions, next.permissions);
    if (enabledChanged) {
      permissionChanges.push(next.enabled === false ? "Marked disabled" : "Marked enabled");
    }

    modified.push({
      id: next.id,
      name: next.name,
      permissionChanges,
      contentChanged,
      permissionChanged,
      enabledChanged,
      nextItem: next,
    });
  }

  for (const prev of [...existingItems].sort((a, b) => compareCodePoints(a.id, b.id))) {
    if (!nextMap.has(prev.id)) {
      removed.push(prev);
    }
  }

  return { added, removed, modified, unchangedCount };
}
