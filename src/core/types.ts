export type HarnessId = "claude-code" | "codex" | "cursor" | "openclaw";

export type ItemKind = "skill" | "mcp-server";

export type Confidence = "declared" | "observed" | "probed";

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
    // TODO-VERIFY: confirm whether confidence is required or omitted on boolean/hook categories in lockfile serialization (blueprint §5 vs §6).
    confidence?: Confidence | undefined;
  };
  subprocess: {
    spawns: string[];
    confidence?: Confidence | undefined;
  };
  persistence: {
    hooks: string[];
    scheduled: boolean;
    modifiesAgentConfig: boolean;
    confidence?: Confidence | undefined;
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

export interface DiscoveredItem {
  id: string;
  kind: ItemKind;
  harness: HarnessId;
  name: string;
  source: string;
  declaredPermissions?: Partial<PermissionSurface> | undefined;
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

export interface RiskFlag {
  kind: RiskFlagKind;
  message: string;
  evidence: Evidence;
}

export type DriftClass =
  | "permission-expanded"
  | "permission-reduced"
  | "content-changed"
  | "new-item"
  | "missing-item"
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
