export const HARNESS_IDS = ["claude-code", "codex", "cursor", "openclaw", "antigravity"] as const;

export type HarnessId = (typeof HARNESS_IDS)[number];

export type ItemKind = "skill" | "mcp-server";

export type ItemScope = "project" | "user";

export type Confidence = "declared" | "observed" | "probed" | "unknown";

export interface McpToolSurface {
  name: string;
  descriptionHash: string;
  schemaHash: string;
}

export interface PermissionSurface {
  shell: {
    canRunShell: boolean;
    commands: string[];
    confidence: Confidence;
  };
  fsRead: {
    paths: string[];
    confidence: Confidence;
  };
  fsWrite: {
    paths: string[];
    confidence: Confidence;
  };
  network: {
    hosts: string[];
    unknownEgress: boolean;
    confidence: Confidence;
  };
  secrets: {
    // Env key names only; never store or emit secret values.
    envKeys: string[];
    credentialPaths: string[];
    confidence: Confidence;
  };
  browser: {
    canDriveBrowser: boolean;
    confidence: Confidence;
  };
  subprocess: {
    spawns: string[];
    confidence: Confidence;
  };
  persistence: {
    hooks: string[];
    scheduled: boolean;
    modifiesAgentConfig: boolean;
    confidence: Confidence;
  };
  tools?: McpToolSurface[] | undefined;
}

export interface McpConfigEntry {
  transport: "stdio" | "http" | "sse" | "ws";
  command?: string | undefined;
  args?: string[] | undefined;
  endpoint?: string | null | undefined;
  // Env key names only; never store values.
  envKeys: string[];
}

export interface SkillMeta {
  name?: string | undefined;
  description?: string | undefined;
  allowedTools?: string[] | undefined;
}

export interface DiscoveredItem {
  id: string;
  kind: ItemKind;
  harness: HarnessId;
  name: string;
  scope: ItemScope;
  source: string;
  enabled?: boolean | undefined;
  declaredPermissions?: Partial<PermissionSurface> | undefined;
  skillMeta?: SkillMeta | undefined;
  files?: string[] | undefined;
  configEntry?: McpConfigEntry | undefined;
  unreadable?: { error: string } | undefined;
}

export type RiskFlagKind =
  | "credential-path"
  | "shell-and-network"
  | "unknown-egress"
  | "persistence-hook"
  | "config-modifying"
  | "secret-env-key"
  | "description-mismatch";

export interface Evidence {
  file?: string | undefined;
  line?: number | undefined;
  configKey?: string | undefined;
}

export type FlagSeverity = "high" | "medium" | "info";

export interface RiskFlag {
  kind: RiskFlagKind;
  severity: FlagSeverity;
  message: string;
  evidence: Evidence;
}

export type DriftClass =
  | "unchanged"
  | "cosmetic"
  | "permission-escalation"
  | "permission-reduction"
  | "content-changed"
  | "added-item"
  | "removed-item"
  | "enabled-changed"
  | "endpoint-changed";

export type Severity = "blocking" | "warning" | "info";

export interface Finding {
  itemId: string;
  class: DriftClass;
  severity: Severity;
  message: string;
  evidence: Evidence;
  remedy: string;
}
