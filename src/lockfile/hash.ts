import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isSafeRelativePath, type McpConfigEntry, type PermissionSurface } from "../core/index.js";
import {
  canonicalizePermissionSurface,
  canonicalizeSkillMarkdown,
  canonicalizeText,
  canonicalJsonString,
  compareCodePoints,
} from "./canonicalize.js";
import type { LockfileFileEntry } from "./schema.js";

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".json",
  ".json5",
  ".toml",
  ".yaml",
  ".yml",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".py",
  ".sh",
  ".ps1",
  ".mdc",
]);

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function formatSha256(hex: string): string {
  return `sha256:${hex}`;
}

export function hashPermissionSurface(surface: PermissionSurface): string {
  const canonical = canonicalizePermissionSurface(surface);
  return formatSha256(sha256Hex(canonicalJsonString(canonical)));
}

/**
 * Hashes an MCP config entry canonically (transport, command, args, endpoint,
 * sorted env key NAMES only, and enabled state). Never hashes env values.
 */
export function hashMcpConfigEntry(entry: McpConfigEntry, enabled?: boolean): string {
  const canonical = {
    transport: entry.transport,
    command: entry.command ?? null,
    args: entry.args ?? [],
    endpoint: entry.endpoint ?? null,
    envKeys: [...new Set(entry.envKeys)].sort(compareCodePoints),
    ...(enabled !== undefined ? { enabled } : {}),
  };
  return formatSha256(sha256Hex(canonicalJsonString(canonical)));
}

/**
 * Hashes all files in a skill directory canonically:
 * - `SKILL.md`: frontmatter keys sorted + text normalized (LF, trimmed line ends)
 * - Other text files: text normalized (LF, trimmed line ends)
 * - Binary files: raw bytes
 */
export function hashSkillDirectory(
  skillDir: string,
  relativeFiles: readonly string[],
): { contentHash: string; files: LockfileFileEntry[] } {
  const sorted = [...relativeFiles].filter(isSafeRelativePath).sort(compareCodePoints);
  const files: LockfileFileEntry[] = [];

  for (const rel of sorted) {
    const abs = path.join(skillDir, rel);
    const ext = path.extname(rel).toLowerCase();
    if (TEXT_EXTENSIONS.has(ext)) {
      const raw = readFileSync(abs, "utf8");
      const canonical =
        path.basename(rel) === "SKILL.md" ? canonicalizeSkillMarkdown(raw) : canonicalizeText(raw);
      const buf = Buffer.from(canonical, "utf8");
      files.push({
        path: rel,
        sha256: sha256Hex(buf),
        bytes: buf.byteLength,
      });
    } else {
      const buf = readFileSync(abs);
      files.push({
        path: rel,
        sha256: sha256Hex(buf),
        bytes: buf.byteLength,
      });
    }
  }

  const contentHash = formatSha256(
    sha256Hex(canonicalJsonString(files.map((f) => ({ path: f.path, sha256: f.sha256 })))),
  );

  return { contentHash, files };
}
