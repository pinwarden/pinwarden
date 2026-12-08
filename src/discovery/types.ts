import type { DiscoveredItem, HarnessId } from "../core/index.js";

export interface DiscoveryOptions {
  projectRoot?: string | undefined;
  homeDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  env?: Record<string, string | undefined> | undefined;
}

export interface SourceError {
  harness: HarnessId;
  file: string;
  message: string;
  line?: number | undefined;
  column?: number | undefined;
}

export interface DiscoveryResult {
  items: DiscoveredItem[];
  errors: SourceError[];
}

/**
 * Contract for harness discovery adapters.
 *
 * Hard rules for every implementation:
 * - Read-only: never write, modify, or delete any file.
 * - Never execute a skill, script, package manager, or MCP server.
 * - Never open network connections.
 * - Never store, log, or emit secret values (environment variable names only).
 * - Malformed user configs must be returned as `SourceError` entries so other
 *   sources and harnesses continue scanning.
 */
export interface DiscoveryAdapter {
  readonly harness: HarnessId;
  discover(options: DiscoveryOptions): Promise<DiscoveryResult> | DiscoveryResult;
}
