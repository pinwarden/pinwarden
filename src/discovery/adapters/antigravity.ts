import { createHash } from "node:crypto";
import path from "node:path";
import type { DiscoveredItem, ItemScope } from "../../core/index.js";
import { parseStrictJson } from "../parsers/index.js";
import {
  discoverSkillsInDir,
  extractMcpConfigEntry,
  formatSourcePath,
  readTextIfExists,
} from "../shared.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function scanAntigravityMcpFile(
  configPath: string,
  scope: ItemScope,
  options: DiscoveryOptions,
  items: DiscoveredItem[],
  errors: SourceError[],
  seenIds: Set<string>,
): void {
  const formattedSource = formatSourcePath(configPath, options);
  const readRes = readTextIfExists(configPath);
  if (readRes.status === "missing") {
    return;
  }
  if (readRes.status === "error") {
    errors.push({ harness: "antigravity", file: formattedSource, message: readRes.message });
    return;
  }

  const parsed = parseStrictJson<{ mcpServers?: unknown }>(readRes.content, formattedSource);
  if (!parsed.ok) {
    errors.push({ harness: "antigravity", ...parsed.error });
    return;
  }

  if (!isPlainRecord(parsed.value.mcpServers)) {
    return;
  }

  for (const [name, rawEntry] of Object.entries(parsed.value.mcpServers)) {
    if (!isPlainRecord(rawEntry)) {
      continue;
    }

    const baseId = `mcp-server:antigravity:${scope}:${name}`;
    const id = seenIds.has(baseId)
      ? `${baseId}:${createHash("sha256").update(formattedSource).digest("hex").slice(0, 6)}`
      : baseId;
    seenIds.add(id);

    const enabled = typeof rawEntry.disabled === "boolean" ? !rawEntry.disabled : undefined;

    items.push({
      id,
      kind: "mcp-server",
      harness: "antigravity",
      name,
      scope,
      source: formattedSource,
      ...(enabled !== undefined ? { enabled } : {}),
      configEntry: extractMcpConfigEntry(rawEntry),
    });
  }
}

function addSkillsFromRoot(
  skillsRoot: string,
  scope: ItemScope,
  options: DiscoveryOptions,
  items: DiscoveredItem[],
  errors: SourceError[],
  seenIds: Set<string>,
): void {
  const res = discoverSkillsInDir(skillsRoot, "antigravity", scope, options);
  errors.push(...res.errors);
  for (const item of res.items) {
    const id = seenIds.has(item.id)
      ? `${item.id}:${createHash("sha256").update(item.source).digest("hex").slice(0, 6)}`
      : item.id;
    seenIds.add(id);
    items.push({ ...item, id });
  }
}

export const antigravityAdapter: DiscoveryAdapter = {
  harness: "antigravity",

  discover(options: DiscoveryOptions): DiscoveryResult {
    const items: DiscoveredItem[] = [];
    const errors: SourceError[] = [];
    const seenIds = new Set<string>();

    if (options.projectRoot) {
      addSkillsFromRoot(
        path.join(options.projectRoot, ".agents", "skills"),
        "project",
        options,
        items,
        errors,
        seenIds,
      );
      // Backward compatibility for legacy .agent/skills/
      addSkillsFromRoot(
        path.join(options.projectRoot, ".agent", "skills"),
        "project",
        options,
        items,
        errors,
        seenIds,
      );
      scanAntigravityMcpFile(
        path.join(options.projectRoot, ".agents", "mcp_config.json"),
        "project",
        options,
        items,
        errors,
        seenIds,
      );
    }

    if (options.homeDir) {
      addSkillsFromRoot(
        path.join(options.homeDir, ".gemini", "config", "skills"),
        "user",
        options,
        items,
        errors,
        seenIds,
      );
      addSkillsFromRoot(
        path.join(options.homeDir, ".gemini", "antigravity", "skills"),
        "user",
        options,
        items,
        errors,
        seenIds,
      );
      addSkillsFromRoot(
        path.join(options.homeDir, ".gemini", "antigravity-cli", "skills"),
        "user",
        options,
        items,
        errors,
        seenIds,
      );
      scanAntigravityMcpFile(
        path.join(options.homeDir, ".gemini", "config", "mcp_config.json"),
        "user",
        options,
        items,
        errors,
        seenIds,
      );
      // Legacy global MCP config on upgraded installs
      scanAntigravityMcpFile(
        path.join(options.homeDir, ".gemini", "antigravity", "mcp_config.json"),
        "user",
        options,
        items,
        errors,
        seenIds,
      );
    }

    return { items, errors };
  },
};
