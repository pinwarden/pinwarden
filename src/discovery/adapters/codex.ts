import path from "node:path";
import type { DiscoveredItem, ItemScope } from "../../core/index.js";
import { parseTomlSubset } from "../parsers/index.js";
import {
  discoverSkillAtDir,
  discoverSkillsInDir,
  extractMcpItemsFromRecord,
  formatSourcePath,
  readTextIfExists,
} from "../shared.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";

function scanCodexConfig(
  configPath: string,
  baseDir: string,
  scope: ItemScope,
  options: DiscoveryOptions,
  items: DiscoveredItem[],
  errors: SourceError[],
  seenSkillSources: Set<string>,
): void {
  const readRes = readTextIfExists(configPath);
  if (readRes.status === "missing") {
    return;
  }
  if (readRes.status === "error") {
    errors.push({
      harness: "codex",
      file: formatSourcePath(configPath, options),
      message: readRes.message,
    });
    return;
  }

  const parsed = parseTomlSubset(readRes.content, formatSourcePath(configPath, options));
  if (!parsed.ok) {
    errors.push({ harness: "codex", ...parsed.error });
    return;
  }

  // Verified: `enabled = false` in [mcp_servers.<name>] disables the server
  // without removing it (openai/codex docs/config.md; ChatGPT Learn config reference).
  items.push(
    ...extractMcpItemsFromRecord(
      parsed.value.mcp_servers,
      "codex",
      scope,
      configPath,
      options,
      undefined,
      true,
    ),
  );

  const skillsSection = parsed.value.skills;
  if (
    typeof skillsSection === "object" &&
    skillsSection !== null &&
    !Array.isArray(skillsSection)
  ) {
    const configList = (skillsSection as Record<string, unknown>).config;
    if (Array.isArray(configList)) {
      for (const entry of configList) {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          continue;
        }
        const rawPath = (entry as Record<string, unknown>).path;
        if (typeof rawPath !== "string" || rawPath.trim() === "") {
          continue;
        }
        const resolved = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
        const skillDir = path.basename(resolved) === "SKILL.md" ? path.dirname(resolved) : resolved;
        const skillName = path.basename(skillDir);
        const res = discoverSkillAtDir(skillDir, skillName, "codex", scope, options);
        if (res.item && !seenSkillSources.has(res.item.source)) {
          seenSkillSources.add(res.item.source);
          items.push(res.item);
        }
        if (res.error) {
          errors.push(res.error);
        }
      }
    }
  }
}

export const codexAdapter: DiscoveryAdapter = {
  harness: "codex",

  discover(options: DiscoveryOptions): DiscoveryResult {
    const items: DiscoveredItem[] = [];
    const errors: SourceError[] = [];
    const seenSkillSources = new Set<string>();

    if (options.projectRoot) {
      const projectSkills = discoverSkillsInDir(
        path.join(options.projectRoot, ".agents", "skills"),
        "codex",
        "project",
        options,
      );
      for (const item of projectSkills.items) {
        seenSkillSources.add(item.source);
        items.push(item);
      }
      errors.push(...projectSkills.errors);

      scanCodexConfig(
        path.join(options.projectRoot, ".codex", "config.toml"),
        options.projectRoot,
        "project",
        options,
        items,
        errors,
        seenSkillSources,
      );
    }

    if (options.homeDir) {
      const userSkills = discoverSkillsInDir(
        path.join(options.homeDir, ".agents", "skills"),
        "codex",
        "user",
        options,
      );
      for (const item of userSkills.items) {
        seenSkillSources.add(item.source);
        items.push(item);
      }
      errors.push(...userSkills.errors);

      const codexHome = options.env?.CODEX_HOME?.trim() || path.join(options.homeDir, ".codex");
      scanCodexConfig(
        path.join(codexHome, "config.toml"),
        options.homeDir,
        "user",
        options,
        items,
        errors,
        seenSkillSources,
      );
    }

    return { items, errors };
  },
};
