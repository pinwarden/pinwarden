import path from "node:path";
import type { DiscoveredItem } from "../../core/index.js";
import { parseJson5Subset } from "../parsers/index.js";
import {
  discoverSkillsInDir,
  extractMcpItemsFromRecord,
  formatSourcePath,
  readTextIfExists,
} from "../shared.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function resolveExtraDir(rawDir: string, configDir: string, homeDir: string): string {
  if (rawDir === "~") {
    return homeDir;
  }
  if (rawDir.startsWith("~/") || rawDir.startsWith("~\\")) {
    return path.join(homeDir, rawDir.slice(2));
  }
  return path.isAbsolute(rawDir) ? rawDir : path.resolve(configDir, rawDir);
}

export const openclawAdapter: DiscoveryAdapter = {
  harness: "openclaw",

  discover(options: DiscoveryOptions): DiscoveryResult {
    const items: DiscoveredItem[] = [];
    const errors: SourceError[] = [];

    if (!options.homeDir) {
      return { items, errors };
    }

    const openclawDir = path.join(options.homeDir, ".openclaw");
    const configPath = path.join(openclawDir, "openclaw.json");
    const readRes = readTextIfExists(configPath);
    if (readRes.status === "missing") {
      return { items, errors };
    }
    if (readRes.status === "error") {
      errors.push({
        harness: "openclaw",
        file: formatSourcePath(configPath, options),
        message: readRes.message,
      });
      return { items, errors };
    }

    const parsed = parseJson5Subset<Record<string, unknown>>(
      readRes.content,
      formatSourcePath(configPath, options),
    );
    if (!parsed.ok) {
      errors.push({ harness: "openclaw", ...parsed.error });
      return { items, errors };
    }

    // TODO-VERIFY: confirm config/mcporter.json project-level sync format before adding project-scope discovery.
    const mcpSection = parsed.value.mcp;
    if (isRecord(mcpSection)) {
      items.push(
        ...extractMcpItemsFromRecord(
          mcpSection.servers,
          "openclaw",
          "user",
          configPath,
          options,
          undefined,
          true,
        ),
      );
    }

    const skillsSection = parsed.value.skills;
    if (isRecord(skillsSection)) {
      const enabledMap = new Map<string, boolean>();
      if (isRecord(skillsSection.entries)) {
        for (const [skillName, entry] of Object.entries(skillsSection.entries)) {
          if (isRecord(entry) && typeof entry.enabled === "boolean") {
            enabledMap.set(skillName, entry.enabled);
          }
        }
      }

      const dirsToScan = new Set<string>([path.join(openclawDir, "skills")]);
      if (isRecord(skillsSection.load) && Array.isArray(skillsSection.load.extraDirs)) {
        for (const extra of skillsSection.load.extraDirs) {
          if (typeof extra === "string" && extra.trim() !== "") {
            dirsToScan.add(resolveExtraDir(extra.trim(), openclawDir, options.homeDir));
          }
        }
      }

      for (const dir of dirsToScan) {
        const res = discoverSkillsInDir(dir, "openclaw", "user", options, enabledMap);
        items.push(...res.items);
        errors.push(...res.errors);
      }
    }

    return { items, errors };
  },
};
