import path from "node:path";
import type { DiscoveredItem, ItemScope } from "../../core/index.js";
import { parseStrictJson } from "../parsers/index.js";
import {
  discoverSkillsInDir,
  extractMcpItemsFromRecord,
  formatSourcePath,
  readTextIfExists,
} from "../shared.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";

function scanCursorScope(
  baseDir: string,
  scope: ItemScope,
  options: DiscoveryOptions,
  items: DiscoveredItem[],
  errors: SourceError[],
): void {
  const mcpPath = path.join(baseDir, ".cursor", "mcp.json");
  const mcpRead = readTextIfExists(mcpPath);
  if (mcpRead.status === "error") {
    errors.push({
      harness: "cursor",
      file: formatSourcePath(mcpPath, options),
      message: mcpRead.message,
    });
  } else if (mcpRead.status === "ok") {
    const parsed = parseStrictJson<{ mcpServers?: unknown }>(
      mcpRead.content,
      formatSourcePath(mcpPath, options),
    );
    if (!parsed.ok) {
      errors.push({ harness: "cursor", ...parsed.error });
    } else {
      items.push(
        ...extractMcpItemsFromRecord(parsed.value.mcpServers, "cursor", scope, mcpPath, options),
      );
    }
  }

  const skills = discoverSkillsInDir(
    path.join(baseDir, ".cursor", "skills"),
    "cursor",
    scope,
    options,
  );
  items.push(...skills.items);
  errors.push(...skills.errors);
}

export const cursorAdapter: DiscoveryAdapter = {
  harness: "cursor",

  discover(options: DiscoveryOptions): DiscoveryResult {
    const items: DiscoveredItem[] = [];
    const errors: SourceError[] = [];

    if (options.projectRoot) {
      scanCursorScope(options.projectRoot, "project", options, items, errors);
    }
    if (options.homeDir) {
      scanCursorScope(options.homeDir, "user", options, items, errors);
    }

    return { items, errors };
  },
};
