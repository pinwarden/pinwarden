import type {
  HarnessId,
  ItemKind,
  ItemScope,
  McpConfigEntry,
  PermissionSurface,
} from "../core/index.js";

export const LOCKFILE_VERSION = 1 as const;
export const MAX_HISTORY_ENTRIES = 200;

export type LockfileAction = "init" | "approve" | "quarantine" | "restore" | "snooze";

export interface LockfileSnooze {
  itemId: string;
  until: string;
  reason: string;
  snoozedAt: string;
  snoozedPermissionHash: string;
  snoozedContentHash: string;
}

export interface LockfileFileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface LockfileHistoryEntry {
  at: string;
  action: LockfileAction;
  itemId: string;
  reason?: string | undefined;
}

export interface LockfileItem {
  id: string;
  kind: ItemKind;
  harness: HarnessId;
  name: string;
  scope: ItemScope;
  source: string;
  enabled?: boolean | undefined;
  hashAlgorithm: "sha256";
  contentHash: string;
  files?: LockfileFileEntry[] | undefined;
  configEntry?: McpConfigEntry | undefined;
  permissions: PermissionSurface;
  permissionHash: string;
  approvedAt: string;
  approvalReason?: string | undefined;
}

export interface PinwardenLockfile {
  lockfileVersion: typeof LOCKFILE_VERSION;
  generatedBy: string;
  generatedAt: string;
  hashAlgorithm: "sha256";
  items: LockfileItem[];
  history: LockfileHistoryEntry[];
  snoozes?: LockfileSnooze[] | undefined;
}
