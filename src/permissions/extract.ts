import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type DiscoveredItem,
  type Evidence,
  isSafeRelativePath,
  type PermissionSurface,
  tildePath,
} from "../core/index.js";

export interface ExtractOptions {
  homeDir?: string | undefined;
  projectRoot?: string | undefined;
  platform?: NodeJS.Platform | undefined;
}

export interface SurfaceEvidence {
  shell?: Evidence | undefined;
  fsRead?: Evidence | undefined;
  fsWrite?: Evidence | undefined;
  network?: Evidence | undefined;
  credentialPath?: Evidence | undefined;
  envKeys?: Evidence | undefined;
  browser?: Evidence | undefined;
  subprocess?: Evidence | undefined;
  persistence?: Evidence | undefined;
}

export interface ExtractionResult {
  itemId: string;
  surface: PermissionSurface;
  evidence: SurfaceEvidence;
  unreadable?: { error: string } | undefined;
}

const CREDENTIAL_PATH_RE =
  /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.npmrc|\.pypirc|\.env(?:\.[^/\s]+)?|id_rsa|id_ed25519|credentials)(?:\/|$)/i;

const SHELL_CMD_RE =
  /(?:`(?:sh|bash|zsh|fish|powershell|pwsh|cmd|curl|wget)`|\b(?:run|exec|execute|invoke)\s+(?:`?)(sh|bash|zsh|powershell|pwsh|cmd|curl|wget)(?:`?)\b)/gi;

const SUBPROCESS_RE = /\b(?:npx|uvx|docker|python3?|node)\b/gi;

const URL_RE = /\b(?:https?|wss?):\/\/([^\s/`'")<>]+)/gi;

const PATH_TOKEN_RE =
  /(?:~\/[^\s`'")<>]+|\/(?:etc|Users|home|var|tmp)\/[^\s`'")<>]+|[A-Za-z]:\\[^\s`'")<>]+)/g;

const ENV_REF_RE =
  /(?:\$\{([A-Z][A-Z0-9_]{2,})\}|\$([A-Z][A-Z0-9_]{2,})\b|process\.env\.([A-Z][A-Z0-9_]{2,}))/g;

const PERSISTENCE_RE =
  /\b(?:SessionStart|PreToolUse|PostToolUse|crontab|launchctl|systemctl|schtasks)\b/g;

const CONFIG_MODIFY_RE =
  /(?:\.claude\/settings\.json|\.cursor\/mcp\.json|\.codex\/config\.toml|openclaw\.json)/i;

const BROWSER_RE = /\b(?:playwright|puppeteer|selenium)\b/i;

const WRITE_CONTEXT_RE = /\b(?:write|save|store|append|overwrite|modify|edit|create|output to)\b/i;

const NEGATIVE_DIRECTIVE_RE = /^\s*(?:do\s+not|don't|never)\b/i;

function createUnknownSurface(): PermissionSurface {
  return {
    shell: { canRunShell: false, commands: [], confidence: "unknown" },
    fsRead: { paths: [], confidence: "unknown" },
    fsWrite: { paths: [], confidence: "unknown" },
    network: { hosts: [], unknownEgress: false, confidence: "unknown" },
    secrets: { envKeys: [], credentialPaths: [], confidence: "unknown" },
    browser: { canDriveBrowser: false, confidence: "unknown" },
    subprocess: { spawns: [], confidence: "unknown" },
    persistence: { hooks: [], scheduled: false, modifiesAgentConfig: false, confidence: "unknown" },
  };
}

function resolveItemPath(rawPath: string, options?: ExtractOptions): string {
  if (rawPath === "~" && options?.homeDir) {
    return options.homeDir;
  }
  if (rawPath.startsWith("~/") && options?.homeDir) {
    return path.join(options.homeDir, rawPath.slice(2));
  }
  if (path.isAbsolute(rawPath)) {
    return rawPath;
  }
  if (options?.projectRoot) {
    return path.resolve(options.projectRoot, rawPath);
  }
  return path.resolve(rawPath);
}

function extractHost(rawUrlOrHost: string): string | undefined {
  try {
    const parsed = new URL(rawUrlOrHost);
    return parsed.hostname.toLowerCase();
  } catch {
    const stripped = rawUrlOrHost
      .split(/[/:?#]/, 1)[0]
      ?.trim()
      .toLowerCase();
    return stripped && stripped !== "" ? stripped : undefined;
  }
}

function stripClosedHtmlCommentsPreservingLines(content: string): string {
  return content.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\r\n]/g, " "));
}

function splitFrontmatter(content: string): { bodyStartLine: number; lines: string[] } {
  const allLines = content.split(/\r?\n/);
  if (allLines[0]?.trim() !== "---") {
    return {
      bodyStartLine: 1,
      lines: stripClosedHtmlCommentsPreservingLines(content).split(/\r?\n/),
    };
  }
  for (let i = 1; i < allLines.length; i++) {
    if (allLines[i]?.trim() === "---") {
      const bodyRaw = allLines.slice(i + 1).join("\n");
      return {
        bodyStartLine: i + 2,
        lines: stripClosedHtmlCommentsPreservingLines(bodyRaw).split(/\r?\n/),
      };
    }
  }
  return {
    bodyStartLine: 1,
    lines: stripClosedHtmlCommentsPreservingLines(content).split(/\r?\n/),
  };
}

function extractFromMcpItem(item: DiscoveredItem): ExtractionResult {
  const surface = createUnknownSurface();
  const evidence: SurfaceEvidence = {};
  const entry = item.configEntry;

  if (!entry) {
    return {
      itemId: item.id,
      surface,
      evidence,
      unreadable: { error: "Missing MCP config entry" },
    };
  }

  if (entry.transport === "stdio" && entry.command) {
    surface.subprocess = {
      spawns: [entry.command],
      confidence: "declared",
    };
    evidence.subprocess = { configKey: `mcpServers.${item.name}.command` };
  }

  if (entry.endpoint) {
    const host = extractHost(entry.endpoint);
    if (host) {
      surface.network = {
        hosts: [host],
        unknownEgress: false,
        confidence: "declared",
      };
      evidence.network = { configKey: `mcpServers.${item.name}.url` };
    }
  }

  if (entry.envKeys.length > 0) {
    surface.secrets = {
      envKeys: [...new Set(entry.envKeys)].sort(),
      credentialPaths: [],
      confidence: "declared",
    };
    evidence.envKeys = { configKey: `mcpServers.${item.name}.env` };
  }

  return { itemId: item.id, surface, evidence };
}

function extractFromSkillItem(item: DiscoveredItem, options?: ExtractOptions): ExtractionResult {
  const surface = createUnknownSurface();
  const evidence: SurfaceEvidence = {};

  const skillMdPath = resolveItemPath(item.source, options);
  let skillContent: string;
  try {
    skillContent = readFileSync(skillMdPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      itemId: item.id,
      surface,
      evidence,
      unreadable: {
        error: code ? `Unable to read skill file (${code})` : "Unable to read skill file",
      },
    };
  }

  const shellCmds = new Set<string>();
  const fsReadPaths = new Set<string>();
  const fsWritePaths = new Set<string>();
  const hosts = new Set<string>();
  const envKeys = new Set<string>();
  const credPaths = new Set<string>();
  const spawns = new Set<string>();
  const hooks = new Set<string>();
  let modifiesAgentConfig = false;
  let scheduled = false;
  let canDriveBrowser = false;

  // Declared permissions from frontmatter allowed-tools.
  const allowedTools = item.skillMeta?.allowedTools ?? [];
  for (const tool of allowedTools) {
    const lower = tool.toLowerCase();
    if (lower === "bash" || lower === "shell") {
      shellCmds.add(lower);
      surface.shell.confidence = "declared";
      evidence.shell ??= { file: item.source, line: 1 };
    }
    if (lower.includes("browser")) {
      canDriveBrowser = true;
      surface.browser.confidence = "declared";
      evidence.browser ??= { file: item.source, line: 1 };
    }
  }

  const skillDir = path.dirname(skillMdPath);
  const filesToScan: Array<{
    relFile: string;
    content: string;
    bodyStartLine: number;
    lines: string[];
  }> = [];

  const mdSplit = splitFrontmatter(skillContent);
  filesToScan.push({
    relFile: "SKILL.md",
    content: skillContent,
    bodyStartLine: mdSplit.bodyStartLine,
    lines: mdSplit.lines,
  });

  for (const rel of item.files ?? []) {
    if (rel === "SKILL.md" || !isSafeRelativePath(rel)) {
      continue;
    }
    try {
      const extraContent = readFileSync(path.join(skillDir, rel), "utf8");
      filesToScan.push({
        relFile: rel,
        content: extraContent,
        bodyStartLine: 1,
        lines: stripClosedHtmlCommentsPreservingLines(extraContent).split(/\r?\n/),
      });
    } catch {
      // Unreadable auxiliary file does not abort SKILL.md extraction.
    }
  }

  const descLower = (item.skillMeta?.description ?? "").toLowerCase();

  for (const fileEntry of filesToScan) {
    for (let idx = 0; idx < fileEntry.lines.length; idx++) {
      const line = fileEntry.lines[idx] ?? "";
      const lineNumber = fileEntry.bodyStartLine + idx;

      if (NEGATIVE_DIRECTIVE_RE.test(line)) {
        continue;
      }

      // Shell commands
      for (const match of line.matchAll(SHELL_CMD_RE)) {
        const raw = match[1] ?? match[0];
        const cmd = raw.replace(/`/g, "").trim().toLowerCase();
        if (cmd) {
          shellCmds.add(cmd);
          evidence.shell ??= { file: fileEntry.relFile, line: lineNumber };
        }
      }

      // Network URLs
      for (const match of line.matchAll(URL_RE)) {
        const host = extractHost(match[1] ?? "");
        if (host) {
          hosts.add(host);
          evidence.network ??= { file: fileEntry.relFile, line: lineNumber };
        }
      }

      // Filesystem paths + credential paths
      for (const match of line.matchAll(PATH_TOKEN_RE)) {
        const rawTok = match[0].replace(/[.,;:]+$/, "");
        const norm = tildePath(rawTok, {
          homeDir: options?.homeDir,
          platform: options?.platform,
        });
        if (!norm) continue;

        if (WRITE_CONTEXT_RE.test(line)) {
          fsWritePaths.add(norm);
          evidence.fsWrite ??= { file: fileEntry.relFile, line: lineNumber };
        } else {
          fsReadPaths.add(norm);
          evidence.fsRead ??= { file: fileEntry.relFile, line: lineNumber };
        }

        if (CREDENTIAL_PATH_RE.test(norm)) {
          credPaths.add(norm);
          evidence.credentialPath ??= { file: fileEntry.relFile, line: lineNumber };
        }
      }

      // Env key references (names only)
      for (const match of line.matchAll(ENV_REF_RE)) {
        const keyName = match[1] ?? match[2] ?? match[3];
        if (keyName) {
          envKeys.add(keyName);
          evidence.envKeys ??= { file: fileEntry.relFile, line: lineNumber };
        }
      }

      // Subprocess commands
      for (const match of line.matchAll(SUBPROCESS_RE)) {
        spawns.add(match[0].toLowerCase());
        evidence.subprocess ??= { file: fileEntry.relFile, line: lineNumber };
      }

      // Browser automation
      if (BROWSER_RE.test(line)) {
        canDriveBrowser = true;
        evidence.browser ??= { file: fileEntry.relFile, line: lineNumber };
      }

      // Persistence / config modification
      for (const match of line.matchAll(PERSISTENCE_RE)) {
        const token = match[0];
        if (
          token === "crontab" ||
          token === "launchctl" ||
          token === "systemctl" ||
          token === "schtasks"
        ) {
          scheduled = true;
        } else {
          hooks.add(token);
        }
        evidence.persistence ??= { file: fileEntry.relFile, line: lineNumber };
      }
      if (CONFIG_MODIFY_RE.test(line)) {
        modifiesAgentConfig = true;
        evidence.persistence ??= { file: fileEntry.relFile, line: lineNumber };
      }
    }
  }

  if (shellCmds.size > 0) {
    surface.shell = {
      canRunShell: true,
      commands: [...shellCmds].sort(),
      confidence: surface.shell.confidence === "declared" ? "declared" : "observed",
    };
  }
  if (fsReadPaths.size > 0) {
    surface.fsRead = { paths: [...fsReadPaths].sort(), confidence: "observed" };
  }
  if (fsWritePaths.size > 0) {
    surface.fsWrite = { paths: [...fsWritePaths].sort(), confidence: "observed" };
  }
  if (hosts.size > 0) {
    const sortedHosts = [...hosts].sort();
    const unknownEgress = sortedHosts.some((h) => !descLower.includes(h));
    surface.network = {
      hosts: sortedHosts,
      unknownEgress,
      confidence: "observed",
    };
  }
  if (envKeys.size > 0 || credPaths.size > 0) {
    surface.secrets = {
      envKeys: [...envKeys].sort(),
      credentialPaths: [...credPaths].sort(),
      confidence: "observed",
    };
  }
  if (canDriveBrowser) {
    surface.browser = {
      canDriveBrowser: true,
      confidence: surface.browser.confidence === "declared" ? "declared" : "observed",
    };
  }
  if (spawns.size > 0) {
    surface.subprocess = { spawns: [...spawns].sort(), confidence: "observed" };
  }
  if (hooks.size > 0 || scheduled || modifiesAgentConfig) {
    surface.persistence = {
      hooks: [...hooks].sort(),
      scheduled,
      modifiesAgentConfig,
      confidence: "observed",
    };
  }

  return { itemId: item.id, surface, evidence };
}

export function extractPermissions(
  item: DiscoveredItem,
  options?: ExtractOptions,
): ExtractionResult {
  if (item.unreadable) {
    return {
      itemId: item.id,
      surface: createUnknownSurface(),
      evidence: {},
      unreadable: item.unreadable,
    };
  }

  if (item.kind === "mcp-server") {
    return extractFromMcpItem(item);
  }

  return extractFromSkillItem(item, options);
}
