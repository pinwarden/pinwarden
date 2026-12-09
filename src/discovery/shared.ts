import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  type DiscoveredItem,
  type HarnessId,
  type ItemScope,
  type McpConfigEntry,
  normalizePath,
  type SkillMeta,
  tildePath,
} from "../core/index.js";
import type { DiscoveryOptions, SourceError } from "./types.js";

const IGNORED_SKILL_DIRS = new Set([".git", "node_modules"]);

export type ReadTextResult =
  | { status: "ok"; content: string }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * Reads a UTF-8 file without throwing on missing files.
 * Missing files (`ENOENT` / `ENOTDIR`) are normal and not treated as errors.
 */
export function readTextIfExists(filePath: string): ReadTextResult {
  try {
    const content = readFileSync(filePath, "utf8");
    return { status: "ok", content };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing" };
    }
    return {
      status: "error",
      message: code ? `Unable to read file (${code})` : "Unable to read file",
    };
  }
}

export function formatSourcePath(filePath: string, options: DiscoveryOptions): string {
  return tildePath(filePath, {
    homeDir: options.homeDir,
    platform: options.platform,
  });
}

/**
 * Parses inert YAML-like frontmatter from a SKILL.md file as plain text.
 * Never executes or interpolates anything.
 */
export function parseSkillFrontmatter(content: string): SkillMeta | undefined {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return undefined;
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return undefined;
  }

  const meta: SkillMeta = {};
  for (let i = 1; i < endIdx; i++) {
    const line = lines[i] ?? "";
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const rawVal = line
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");

    if (key === "name" && rawVal !== "") {
      meta.name = rawVal;
    } else if (key === "description" && rawVal !== "") {
      meta.description = rawVal;
    } else if (key === "allowed-tools" && rawVal !== "") {
      meta.allowedTools = rawVal
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
  }

  return meta.name || meta.description || meta.allowedTools ? meta : undefined;
}

function collectRelativeFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_SKILL_DIRS.has(entry.name)) {
      continue;
    }
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectRelativeFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      out.push(normalizePath(path.relative(rootDir, full)));
    }
  }
}

/**
 * Infers harness + scope from a skill directory layout when the user passes a
 * filesystem path. Shared `.agents/skills` defaults to Codex (also used by
 * Antigravity); prefer discovery-by-id when both matter.
 */
export function inferSkillLayout(
  skillDir: string,
  options: { homeDir: string; projectRoot: string; platform?: NodeJS.Platform | undefined },
): { harness: HarnessId; scope: ItemScope } {
  const norm = normalizePath(skillDir);
  const home = normalizePath(options.homeDir);
  const caseInsensitive = (options.platform ?? process.platform) === "win32";
  const cmp = caseInsensitive ? norm.toLowerCase() : norm;
  const homeCmp = caseInsensitive ? home.toLowerCase() : home;
  const underHome = homeCmp !== "" && (cmp === homeCmp || cmp.startsWith(`${homeCmp}/`));
  const scope: ItemScope = underHome ? "user" : "project";

  if (/(?:^|\/)\.claude\/skills(?:\/|$)/.test(cmp)) {
    return { harness: "claude-code", scope };
  }
  if (/(?:^|\/)\.cursor\/skills(?:\/|$)/.test(cmp)) {
    return { harness: "cursor", scope };
  }
  if (/(?:^|\/)\.openclaw(?:\/|$)/.test(cmp)) {
    return { harness: "openclaw", scope: "user" };
  }
  if (/(?:^|\/)\.gemini\/(?:antigravity(?:-cli)?|config)\/skills(?:\/|$)/.test(cmp)) {
    return { harness: "antigravity", scope: "user" };
  }
  if (/(?:^|\/)\.agent\/skills(?:\/|$)/.test(cmp)) {
    return { harness: "antigravity", scope };
  }
  if (/(?:^|\/)\.agents\/skills(?:\/|$)/.test(cmp)) {
    return { harness: "codex", scope };
  }

  return { harness: "claude-code", scope };
}

export function discoverSkillAtDir(
  skillDir: string,
  fallbackName: string,
  harness: HarnessId,
  scope: ItemScope,
  options: DiscoveryOptions,
  enabledMap?: ReadonlyMap<string, boolean>,
): { item?: DiscoveredItem; error?: SourceError } {
  const skillMdPath = path.join(skillDir, "SKILL.md");
  const readRes = readTextIfExists(skillMdPath);
  if (readRes.status === "missing") {
    return {};
  }
  if (readRes.status === "error") {
    return {
      error: {
        harness,
        file: formatSourcePath(skillMdPath, options),
        message: readRes.message,
      },
    };
  }

  const skillMeta = parseSkillFrontmatter(readRes.content);
  const name = skillMeta?.name ?? fallbackName;
  const files: string[] = [];
  collectRelativeFiles(skillDir, skillDir, files);
  files.sort();

  const enabled = enabledMap?.get(name) ?? enabledMap?.get(fallbackName);

  const item: DiscoveredItem = {
    id: `skill:${harness}:${scope}:${name}`,
    kind: "skill",
    harness,
    name,
    scope,
    source: formatSourcePath(skillMdPath, options),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(skillMeta !== undefined ? { skillMeta } : {}),
    files,
  };

  return { item };
}

export function discoverSkillsInDir(
  skillsRoot: string,
  harness: HarnessId,
  scope: ItemScope,
  options: DiscoveryOptions,
  enabledMap?: ReadonlyMap<string, boolean>,
): { items: DiscoveredItem[]; errors: SourceError[] } {
  const items: DiscoveredItem[] = [];
  const errors: SourceError[] = [];

  let dirEntries: Dirent[];
  try {
    dirEntries = readdirSync(skillsRoot, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { items, errors };
    }
    errors.push({
      harness,
      file: formatSourcePath(skillsRoot, options),
      message: code
        ? `Unable to read skills directory (${code})`
        : "Unable to read skills directory",
    });
    return { items, errors };
  }

  for (const entry of dirEntries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const skillDir = path.join(skillsRoot, entry.name);
    const res = discoverSkillAtDir(skillDir, entry.name, harness, scope, options, enabledMap);
    if (res.item) {
      items.push(res.item);
    }
    if (res.error) {
      errors.push(res.error);
    }
  }

  return { items, errors };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Extracts raw MCP server metadata while strictly discarding env values.
 */
export function extractMcpConfigEntry(raw: Record<string, unknown>): McpConfigEntry {
  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : typeof raw.endpoint === "string"
          ? raw.endpoint
          : null;

  let transport: McpConfigEntry["transport"] = "stdio";
  if (raw.type === "http" || raw.type === "sse" || raw.type === "ws" || raw.type === "stdio") {
    transport = raw.type;
  } else if (url !== null) {
    transport = "http";
  }

  const command = typeof raw.command === "string" ? raw.command : undefined;
  const args = Array.isArray(raw.args)
    ? raw.args.filter((a): a is string => typeof a === "string")
    : undefined;

  const envKeySet = new Set<string>();
  if (isPlainRecord(raw.env)) {
    for (const key of Object.keys(raw.env)) {
      envKeySet.add(key);
    }
  }
  if (typeof raw.bearer_token_env_var === "string" && raw.bearer_token_env_var.trim() !== "") {
    envKeySet.add(raw.bearer_token_env_var.trim());
  }

  return {
    transport,
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    endpoint: url,
    envKeys: [...envKeySet].sort(),
  };
}

export function extractMcpItemsFromRecord(
  serversObj: unknown,
  harness: HarnessId,
  scope: ItemScope,
  sourcePath: string,
  options: DiscoveryOptions,
  disabledSet?: ReadonlySet<string>,
  readEnabledField = false,
): DiscoveredItem[] {
  if (!isPlainRecord(serversObj)) {
    return [];
  }

  const items: DiscoveredItem[] = [];
  const formattedSource = formatSourcePath(sourcePath, options);

  for (const [name, rawEntry] of Object.entries(serversObj)) {
    if (!isPlainRecord(rawEntry)) {
      continue;
    }

    let enabled: boolean | undefined;
    if (disabledSet !== undefined) {
      enabled = !disabledSet.has(name);
    } else if (readEnabledField && typeof rawEntry.enabled === "boolean") {
      enabled = rawEntry.enabled;
    }

    items.push({
      id: `mcp-server:${harness}:${scope}:${name}`,
      kind: "mcp-server",
      harness,
      name,
      scope,
      source: formattedSource,
      ...(enabled !== undefined ? { enabled } : {}),
      configEntry: extractMcpConfigEntry(rawEntry),
    });
  }

  return items;
}

export function isExistingDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}
