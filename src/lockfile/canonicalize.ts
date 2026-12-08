import { normalizePath, type PermissionSurface, tildePath } from "../core/index.js";

/**
 * Deterministic code-point string comparison (locale-independent across OSes).
 */
export function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodePoints);
}

/**
 * Canonicalizes text for hashing:
 * - Converts CRLF / CR line endings to LF.
 * - Trims trailing horizontal whitespace (spaces/tabs) on each line.
 * - Removes trailing blank lines and ensures a single trailing LF if non-empty.
 */
export function canonicalizeText(raw: string): string {
  const lf = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = lf.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/**
 * Canonicalizes SKILL.md frontmatter key ordering while preserving body text
 * semantics. Frontmatter keys are sorted alphabetically; `allowed-tools` list
 * items are sorted. Body text is normalized via `canonicalizeText`.
 */
export function canonicalizeSkillMarkdown(raw: string): string {
  const text = canonicalizeText(raw);
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    return text;
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return text;
  }

  const fmLines = lines.slice(1, endIdx);
  const keyed: Array<{ key: string; line: string }> = [];
  const otherLines: string[] = [];

  for (const line of fmLines) {
    const colon = line.indexOf(":");
    if (colon <= 0) {
      if (line.trim() !== "") {
        otherLines.push(line);
      }
      continue;
    }
    const key = line.slice(0, colon).trim();
    let val = line.slice(colon + 1).trim();
    if (key === "allowed-tools" && val !== "") {
      const tools = sortUniqueStrings(
        val
          .split(/[,\s]+/)
          .map((t) => t.trim())
          .filter((t) => t !== ""),
      );
      val = tools.join(" ");
    }
    keyed.push({ key, line: `${key}: ${val}` });
  }

  keyed.sort((a, b) => compareCodePoints(a.key, b.key));
  const sortedFm = [...keyed.map((k) => k.line), ...otherLines];
  const body = lines.slice(endIdx + 1).join("\n");
  const reconstructed = ["---", ...sortedFm, "---", body].join("\n");
  return canonicalizeText(reconstructed);
}

/**
 * Recursively sorts object keys in code-point order and drops `undefined`
 * values so JSON serialization is deterministic across machines.
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareCodePoints)) {
      const v = record[key];
      if (v !== undefined) {
        out[key] = canonicalizeJsonValue(v);
      }
    }
    return out;
  }
  return value;
}

export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value));
}

/**
 * Normalizes a PermissionSurface: sorts & dedupes arrays, normalizes paths,
 * lowercases hostnames. Never drops confidence or boolean flags.
 */
export function canonicalizePermissionSurface(
  surface: PermissionSurface,
  options?: { homeDir?: string | undefined; platform?: NodeJS.Platform | undefined },
): PermissionSurface {
  const normPaths = (paths: readonly string[]) =>
    sortUniqueStrings(
      paths.map((p) => tildePath(p, { homeDir: options?.homeDir, platform: options?.platform })),
    );

  return {
    shell: {
      canRunShell: surface.shell.canRunShell,
      commands: sortUniqueStrings(surface.shell.commands.map((c) => c.toLowerCase())),
      confidence: surface.shell.confidence,
    },
    fsRead: {
      paths: normPaths(surface.fsRead.paths),
      confidence: surface.fsRead.confidence,
    },
    fsWrite: {
      paths: normPaths(surface.fsWrite.paths),
      confidence: surface.fsWrite.confidence,
    },
    network: {
      hosts: sortUniqueStrings(surface.network.hosts.map((h) => h.toLowerCase())),
      unknownEgress: surface.network.unknownEgress,
      confidence: surface.network.confidence,
    },
    secrets: {
      envKeys: sortUniqueStrings(surface.secrets.envKeys),
      credentialPaths: normPaths(surface.secrets.credentialPaths),
      confidence: surface.secrets.confidence,
    },
    browser: {
      canDriveBrowser: surface.browser.canDriveBrowser,
      confidence: surface.browser.confidence,
    },
    subprocess: {
      spawns: sortUniqueStrings(surface.subprocess.spawns),
      confidence: surface.subprocess.confidence,
    },
    persistence: {
      hooks: sortUniqueStrings(surface.persistence.hooks),
      scheduled: surface.persistence.scheduled,
      modifiesAgentConfig: surface.persistence.modifiesAgentConfig,
      confidence: surface.persistence.confidence,
    },
    ...(surface.tools !== undefined
      ? {
          tools: [...surface.tools].sort((a, b) => compareCodePoints(a.name, b.name)),
        }
      : {}),
  };
}

/**
 * Converts a discovered source path into a machine-independent lockfile path:
 * project-relative when inside `projectRoot`, `~`-prefixed when inside `homeDir`,
 * and forward-slash normalized.
 */
export function canonicalizeSourcePath(
  sourcePath: string,
  options?: {
    projectRoot?: string | undefined;
    homeDir?: string | undefined;
    platform?: NodeJS.Platform | undefined;
  },
): string {
  const normSource = normalizePath(sourcePath);
  if (normSource.startsWith("~/") || normSource === "~") {
    return normSource;
  }

  if (options?.projectRoot) {
    const normProj = normalizePath(options.projectRoot);
    const caseInsensitive = (options.platform ?? process.platform) === "win32";
    const srcCmp = caseInsensitive ? normSource.toLowerCase() : normSource;
    const projCmp = caseInsensitive ? normProj.toLowerCase() : normProj;

    if (srcCmp === projCmp) {
      return ".";
    }
    if (srcCmp.startsWith(`${projCmp}/`)) {
      return normSource.slice(normProj.length + 1);
    }
  }

  return tildePath(normSource, {
    homeDir: options?.homeDir,
    platform: options?.platform,
  });
}
