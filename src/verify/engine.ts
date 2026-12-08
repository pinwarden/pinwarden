import {
  type DriftClass,
  EXIT_CODES,
  type ExitCode,
  type HarnessId,
  type ItemKind,
  type ItemScope,
  type PermissionSurface,
  type Severity,
} from "../core/index.js";
import {
  compareCodePoints,
  describeSurfaceChanges,
  type LockfileItem,
  type LockfileSnooze,
  type PinwardenLockfile,
} from "../lockfile/index.js";

export interface VerifyItemResult {
  id: string;
  name: string;
  kind: ItemKind;
  harness: HarnessId;
  scope: ItemScope;
  source: string;
  driftClass: DriftClass;
  severity: Severity;
  permissionChanges: string[];
  hashChanges: Array<{ field: "contentHash" | "permissionHash"; before?: string; after?: string }>;
  remedy: string;
  snoozed?: { until: string; reason: string } | undefined;
  snoozeNote?: string | undefined;
  quarantined?: { reason: string; quarantinedAt: string } | undefined;
}

export interface VerifySummary {
  total: number;
  unchanged: number;
  drifted: number;
  snoozed: number;
  quarantined: number;
  blocking: number;
  warning: number;
  info: number;
}

export interface VerifyResult {
  items: VerifyItemResult[];
  summary: VerifySummary;
  exitCode: ExitCode;
}

function hasPermissionGain(before: PermissionSurface, after: PermissionSurface): boolean {
  const gained = (a: readonly string[], b: readonly string[]) => {
    const set = new Set(a);
    return b.some((x) => !set.has(x));
  };

  if (!before.shell.canRunShell && after.shell.canRunShell) return true;
  if (gained(before.shell.commands, after.shell.commands)) return true;
  if (gained(before.fsRead.paths, after.fsRead.paths)) return true;
  if (gained(before.fsWrite.paths, after.fsWrite.paths)) return true;
  if (gained(before.network.hosts, after.network.hosts)) return true;
  if (gained(before.secrets.credentialPaths, after.secrets.credentialPaths)) return true;
  if (gained(before.secrets.envKeys, after.secrets.envKeys)) return true;
  if (!before.browser.canDriveBrowser && after.browser.canDriveBrowser) return true;
  if (gained(before.subprocess.spawns, after.subprocess.spawns)) return true;
  if (gained(before.persistence.hooks, after.persistence.hooks)) return true;
  if (!before.persistence.scheduled && after.persistence.scheduled) return true;
  if (!before.persistence.modifiesAgentConfig && after.persistence.modifiesAgentConfig) return true;
  return false;
}

function isEndpointChanged(prev: LockfileItem, next: LockfileItem): boolean {
  if (prev.kind !== "mcp-server" || next.kind !== "mcp-server") {
    return false;
  }
  const a = prev.configEntry;
  const b = next.configEntry;
  if (!a && !b) return false;
  if (!a || !b) return true;
  if (a.transport !== b.transport) return true;
  if ((a.command ?? null) !== (b.command ?? null)) return true;
  if ((a.endpoint ?? null) !== (b.endpoint ?? null)) return true;
  const argsA = a.args ?? [];
  const argsB = b.args ?? [];
  if (argsA.length !== argsB.length) return true;
  return argsA.some((v, idx) => v !== argsB[idx]);
}

function classifyModified(
  prev: LockfileItem,
  next: LockfileItem,
  allowContentChange: boolean,
): {
  driftClass: DriftClass;
  severity: Severity;
  permissionChanges: string[];
  hashChanges: VerifyItemResult["hashChanges"];
  remedy: string;
} {
  const permissionChanges = describeSurfaceChanges(prev.permissions, next.permissions);
  const hashChanges: VerifyItemResult["hashChanges"] = [];
  if (prev.permissionHash !== next.permissionHash) {
    hashChanges.push({
      field: "permissionHash",
      before: prev.permissionHash,
      after: next.permissionHash,
    });
  }
  if (prev.contentHash !== next.contentHash) {
    hashChanges.push({
      field: "contentHash",
      before: prev.contentHash,
      after: next.contentHash,
    });
  }

  const endpointChanged = isEndpointChanged(prev, next);
  const enabledChanged = prev.enabled !== next.enabled;
  if (enabledChanged) {
    permissionChanges.push(next.enabled === false ? "Marked disabled" : "Marked enabled");
  }

  if (endpointChanged) {
    return {
      driftClass: "endpoint-changed",
      severity: "blocking",
      permissionChanges:
        permissionChanges.length > 0
          ? permissionChanges
          : ["MCP server command, arguments, or endpoint changed"],
      hashChanges,
      remedy: `Review MCP config and run: pinwarden approve --reason "reviewed endpoint change"`,
    };
  }

  if (hasPermissionGain(prev.permissions, next.permissions)) {
    return {
      driftClass: "permission-escalation",
      severity: "blocking",
      permissionChanges,
      hashChanges,
      remedy: `Review changes or re-pin: pinwarden approve --reason "reviewed escalation"`,
    };
  }

  if (enabledChanged) {
    return {
      driftClass: "enabled-changed",
      severity: "warning",
      permissionChanges,
      hashChanges,
      remedy: `Confirm state change and run: pinwarden approve --reason "updated enabled state"`,
    };
  }

  if (permissionChanges.length > 0) {
    return {
      driftClass: "permission-reduction",
      severity: "info",
      permissionChanges,
      hashChanges,
      remedy: `Permissions narrowed; run: pinwarden approve --reason "permissions reduced"`,
    };
  }

  if (prev.contentHash !== next.contentHash) {
    return {
      driftClass: "content-changed",
      severity: allowContentChange ? "info" : "warning",
      permissionChanges,
      hashChanges,
      remedy: `Inspect file diff and run: pinwarden approve --reason "reviewed content update"`,
    };
  }

  return {
    driftClass: "unchanged",
    severity: "info",
    permissionChanges: [],
    hashChanges: [],
    remedy: "",
  };
}

function applySnooze(
  result: VerifyItemResult,
  currentItem: LockfileItem | undefined,
  snooze: LockfileSnooze | undefined,
  nowMs: number,
): VerifyItemResult {
  if (!snooze || result.driftClass === "unchanged") {
    return result;
  }

  const untilMs = Date.parse(snooze.until);
  if (Number.isNaN(untilMs) || nowMs > untilMs) {
    return {
      ...result,
      snoozeNote: `Previous snooze expired (${snooze.until})`,
    };
  }

  // Snooze never covers further permission escalation beyond what was snoozed.
  if (currentItem && currentItem.permissionHash !== snooze.snoozedPermissionHash) {
    return {
      ...result,
      snoozeNote: "Snooze bypassed: permissions changed further since snooze",
    };
  }

  return {
    ...result,
    snoozed: { until: snooze.until, reason: snooze.reason },
  };
}

export interface VerifyOptions {
  lockfile: PinwardenLockfile;
  currentItems: readonly LockfileItem[];
  now: string;
  allowContentChange?: boolean | undefined;
  singleItemId?: string | undefined;
  scopeFilter?: ItemScope | "all" | undefined;
  quarantinedEntries?: ReadonlyMap<string, { reason: string; quarantinedAt: string }> | undefined;
}

export function verifyAgainstLockfile(options: VerifyOptions): VerifyResult {
  const allowContentChange = Boolean(options.allowContentChange);
  const nowMs = Date.parse(options.now);
  const scopeFilter =
    options.scopeFilter && options.scopeFilter !== "all" ? options.scopeFilter : undefined;

  const lockItemsBase = options.singleItemId
    ? options.lockfile.items.filter((i) => i.id === options.singleItemId)
    : options.lockfile.items;
  const lockItems = scopeFilter
    ? lockItemsBase.filter((i) => i.scope === scopeFilter)
    : lockItemsBase;
  const currentFiltered = scopeFilter
    ? options.currentItems.filter((i) => i.scope === scopeFilter)
    : options.currentItems;

  const prevMap = new Map(lockItems.map((i) => [i.id, i]));
  const nextMap = new Map(currentFiltered.map((i) => [i.id, i]));
  const snoozeMap = new Map((options.lockfile.snoozes ?? []).map((s) => [s.itemId, s]));
  const qMap = options.quarantinedEntries;

  const results: VerifyItemResult[] = [];

  for (const next of [...currentFiltered].sort((a, b) => compareCodePoints(a.id, b.id))) {
    const qInfo = qMap?.get(next.id);
    if (qInfo) {
      results.push({
        id: next.id,
        name: next.name,
        kind: next.kind,
        harness: next.harness,
        scope: next.scope,
        source: next.source,
        driftClass: "unchanged",
        severity: "info",
        permissionChanges: [],
        hashChanges: [],
        remedy: `Restore when ready: pinwarden restore ${next.id}`,
        quarantined: qInfo,
      });
      continue;
    }

    const prev = prevMap.get(next.id);
    if (!prev) {
      const added: VerifyItemResult = {
        id: next.id,
        name: next.name,
        kind: next.kind,
        harness: next.harness,
        scope: next.scope,
        source: next.source,
        driftClass: "added-item",
        severity: "blocking",
        permissionChanges: ["New item not pinned in pinwarden.lock"],
        hashChanges: [{ field: "contentHash", after: next.contentHash }],
        remedy: "Review permissions with `pinwarden scan`, then run `pinwarden approve`",
      };
      results.push(applySnooze(added, next, snoozeMap.get(next.id), nowMs));
      continue;
    }

    const classified = classifyModified(prev, next, allowContentChange);
    const base: VerifyItemResult = {
      id: next.id,
      name: next.name,
      kind: next.kind,
      harness: next.harness,
      scope: next.scope,
      source: next.source,
      ...classified,
    };
    results.push(applySnooze(base, next, snoozeMap.get(next.id), nowMs));
  }

  for (const prev of [...lockItems].sort((a, b) => compareCodePoints(a.id, b.id))) {
    if (!nextMap.has(prev.id)) {
      const qInfo = qMap?.get(prev.id);
      if (qInfo) {
        results.push({
          id: prev.id,
          name: prev.name,
          kind: prev.kind,
          harness: prev.harness,
          scope: prev.scope,
          source: prev.source,
          driftClass: "unchanged",
          severity: "info",
          permissionChanges: [],
          hashChanges: [],
          remedy: `Restore when ready: pinwarden restore ${prev.id}`,
          quarantined: qInfo,
        });
        continue;
      }

      const removed: VerifyItemResult = {
        id: prev.id,
        name: prev.name,
        kind: prev.kind,
        harness: prev.harness,
        scope: prev.scope,
        source: prev.source,
        driftClass: "removed-item",
        severity: "warning",
        permissionChanges: ["Pinned item is missing from current discovery"],
        hashChanges: [{ field: "contentHash", before: prev.contentHash }],
        remedy: "Restore the item or run `pinwarden approve` to update the lockfile",
      };
      results.push(applySnooze(removed, undefined, snoozeMap.get(prev.id), nowMs));
    }
  }

  let unchanged = 0;
  let drifted = 0;
  let snoozed = 0;
  let quarantined = 0;
  let blocking = 0;
  let warning = 0;
  let info = 0;

  for (const r of results) {
    if (r.quarantined) {
      quarantined++;
      info++;
      continue;
    }
    if (r.driftClass === "unchanged") {
      unchanged++;
      continue;
    }
    drifted++;
    if (r.snoozed) {
      snoozed++;
      continue;
    }
    if (r.severity === "blocking") blocking++;
    else if (r.severity === "warning") warning++;
    else info++;
  }

  const exitCode = blocking > 0 || warning > 0 ? EXIT_CODES.DRIFT : EXIT_CODES.CLEAN;

  return {
    items: results,
    summary: {
      total: results.length,
      unchanged,
      drifted,
      snoozed,
      quarantined,
      blocking,
      warning,
      info,
    },
    exitCode,
  };
}
