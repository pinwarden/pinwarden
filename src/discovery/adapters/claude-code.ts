import path from "node:path";
import type { DiscoveredItem } from "../../core/index.js";
import { parseStrictJson } from "../parsers/index.js";
import {
  discoverSkillsInDir,
  extractMcpItemsFromRecord,
  formatSourcePath,
  readTextIfExists,
} from "../shared.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";

function readDisabledMcpSet(
  filePath: string,
  options: DiscoveryOptions,
  errors: SourceError[],
): Set<string> | undefined {
  const res = readTextIfExists(filePath);
  if (res.status === "missing") {
    return undefined;
  }
  if (res.status === "error") {
    errors.push({
      harness: "claude-code",
      file: formatSourcePath(filePath, options),
      message: res.message,
    });
    return undefined;
  }

  const parsed = parseStrictJson<{ disabledMcpjsonServers?: unknown }>(
    res.content,
    formatSourcePath(filePath, options),
  );
  if (!parsed.ok) {
    errors.push({ harness: "claude-code", ...parsed.error });
    return undefined;
  }

  if (!Array.isArray(parsed.value.disabledMcpjsonServers)) {
    return undefined;
  }

  return new Set(
    parsed.value.disabledMcpjsonServers.filter((s): s is string => typeof s === "string"),
  );
}

export const claudeCodeAdapter: DiscoveryAdapter = {
  harness: "claude-code",

  discover(options: DiscoveryOptions): DiscoveryResult {
    const items: DiscoveredItem[] = [];
    const errors: SourceError[] = [];

    if (options.projectRoot) {
      const settingsDisabled = readDisabledMcpSet(
        path.join(options.projectRoot, ".claude", "settings.json"),
        options,
        errors,
      );

      const mcpPath = path.join(options.projectRoot, ".mcp.json");
      const mcpRead = readTextIfExists(mcpPath);
      if (mcpRead.status === "error") {
        errors.push({
          harness: "claude-code",
          file: formatSourcePath(mcpPath, options),
          message: mcpRead.message,
        });
      } else if (mcpRead.status === "ok") {
        const parsed = parseStrictJson<{ mcpServers?: unknown }>(
          mcpRead.content,
          formatSourcePath(mcpPath, options),
        );
        if (!parsed.ok) {
          errors.push({ harness: "claude-code", ...parsed.error });
        } else {
          items.push(
            ...extractMcpItemsFromRecord(
              parsed.value.mcpServers,
              "claude-code",
              "project",
              mcpPath,
              options,
              settingsDisabled,
            ),
          );
        }
      }

      const projectSkills = discoverSkillsInDir(
        path.join(options.projectRoot, ".claude", "skills"),
        "claude-code",
        "project",
        options,
      );
      items.push(...projectSkills.items);
      errors.push(...projectSkills.errors);
    }

    if (options.homeDir) {
      const userSettingsDisabled = readDisabledMcpSet(
        path.join(options.homeDir, ".claude", "settings.json"),
        options,
        errors,
      );

      const userConfigPath = path.join(options.homeDir, ".claude.json");
      const userRead = readTextIfExists(userConfigPath);
      if (userRead.status === "error") {
        errors.push({
          harness: "claude-code",
          file: formatSourcePath(userConfigPath, options),
          message: userRead.message,
        });
      } else if (userRead.status === "ok") {
        const parsed = parseStrictJson<{
          mcpServers?: unknown;
          disabledMcpjsonServers?: unknown;
        }>(userRead.content, formatSourcePath(userConfigPath, options));
        if (!parsed.ok) {
          errors.push({ harness: "claude-code", ...parsed.error });
        } else {
          const disabled = new Set<string>(userSettingsDisabled ?? []);
          if (Array.isArray(parsed.value.disabledMcpjsonServers)) {
            for (const entry of parsed.value.disabledMcpjsonServers) {
              if (typeof entry === "string") {
                disabled.add(entry);
              }
            }
          }
          items.push(
            ...extractMcpItemsFromRecord(
              parsed.value.mcpServers,
              "claude-code",
              "user",
              userConfigPath,
              options,
              disabled.size > 0 || userSettingsDisabled !== undefined ? disabled : undefined,
            ),
          );
        }
      }

      const userSkills = discoverSkillsInDir(
        path.join(options.homeDir, ".claude", "skills"),
        "claude-code",
        "user",
        options,
      );
      items.push(...userSkills.items);
      errors.push(...userSkills.errors);
    }

    return { items, errors };
  },
};
