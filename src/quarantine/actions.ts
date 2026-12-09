import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { type DiscoveredItem, EXIT_CODES, type ExitCode } from "../core/index.js";
import { parseStrictJson, parseTomlSubset } from "../discovery/index.js";
import { buildLockfileItem, hashSkillDirectory } from "../lockfile/index.js";
import { extractPermissions } from "../permissions/index.js";
import {
  defaultManifestPath,
  defaultQuarantineDir,
  type QuarantineEntry,
  readQuarantineManifest,
  withQuarantineManifestLock,
  writeFileAtomic,
  writeQuarantineManifest,
} from "./manifest.js";

export interface QuarantineContext {
  projectRoot: string;
  homeDir: string;
  now: string;
  reason: string;
  manifestPath?: string | undefined;
  moveDir?: ((src: string, dest: string) => void) | undefined;
  writeConfig?: ((targetPath: string, content: string) => void) | undefined;
}

export interface QuarantineActionResult {
  ok: boolean;
  exitCode: ExitCode;
  message: string;
  entry?: QuarantineEntry | undefined;
  warnings?: string[] | undefined;
}

function safeDirSegment(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveAbsPath(rawPath: string, projectRoot: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/")) return path.join(homeDir, rawPath.slice(2));
  if (path.isAbsolute(rawPath)) return rawPath;
  return path.resolve(projectRoot, rawPath);
}

function moveDirAtomicOrCopy(srcDir: string, destDir: string): void {
  mkdirSync(path.dirname(destDir), { recursive: true });
  try {
    renameSync(srcDir, destDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "EXDEV") {
      throw err;
    }
    // Cross-device move: copy completely first, then remove source only after copy succeeds.
    cpSync(srcDir, destDir, { recursive: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
}

function isEnvPlaceholder(value: unknown): boolean {
  return typeof value === "string" && /^(?:[A-Za-z]+\s+)?\$\{env:[^}]+\}$/.test(value.trim());
}

function redactRecordLiterals(
  obj: unknown,
): { redacted: Record<string, unknown>; redactedKeys: string[] } | undefined {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return undefined;
  }
  const copy: Record<string, unknown> = {};
  const redactedKeys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (isEnvPlaceholder(v)) {
      copy[k] = v;
    } else {
      copy[k] = "__PINWARDEN_REDACTED__";
      redactedKeys.push(k);
    }
  }
  return { redacted: copy, redactedKeys: redactedKeys.sort() };
}

function redactMcpEntry(entry: Record<string, unknown>): {
  redacted: Record<string, unknown>;
  redactedEnvKeys: string[];
  redactedHeaderKeys: string[];
} {
  const copy: Record<string, unknown> = { ...entry };

  const envRes = redactRecordLiterals(entry.env);
  if (envRes) {
    copy.env = envRes.redacted;
  }

  const headerRes = redactRecordLiterals(entry.headers);
  if (headerRes) {
    copy.headers = headerRes.redacted;
  }

  return {
    redacted: copy,
    redactedEnvKeys: envRes?.redactedKeys ?? [],
    redactedHeaderKeys: headerRes?.redactedKeys ?? [],
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function setCodexMcpEnabled(
  tomlContent: string,
  serverName: string,
  targetEnabled: boolean | "remove",
):
  | { ok: true; content: string; previousEnabled?: boolean | undefined }
  | { ok: false; error: string } {
  const lines = tomlContent.split(/\r?\n/);
  const eol = tomlContent.includes("\r\n") ? "\r\n" : "\n";
  const escaped = escapeRegExp(serverName);
  const headerRe = new RegExp(`^\\s*\\[mcp_servers\\.(?:"${escaped}"|${escaped})\\]\\s*(?:#.*)?$`);

  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerRe.test(lines[i] ?? "")) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) {
    return {
      ok: false,
      error: `Could not locate [mcp_servers.${serverName}] in Codex config.toml`,
    };
  }

  let sectionEnd = lines.length;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i] ?? "")) {
      sectionEnd = i;
      break;
    }
  }

  let enabledIdx = -1;
  let previousEnabled: boolean | undefined;
  for (let i = headerIdx + 1; i < sectionEnd; i++) {
    const m = /^\s*enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(lines[i] ?? "");
    if (m?.[1]) {
      enabledIdx = i;
      previousEnabled = m[1] === "true";
      break;
    }
  }

  if (targetEnabled === "remove") {
    if (enabledIdx !== -1) {
      lines.splice(enabledIdx, 1);
    }
    return { ok: true, content: lines.join(eol), previousEnabled };
  }

  if (enabledIdx !== -1) {
    lines[enabledIdx] = `enabled = ${String(targetEnabled)}`;
  } else {
    lines.splice(headerIdx + 1, 0, `enabled = ${String(targetEnabled)}`);
  }

  return { ok: true, content: lines.join(eol), previousEnabled };
}

function appendManifestEntry(manifestPath: string, entry: QuarantineEntry): void {
  const manifestRes = readQuarantineManifest(manifestPath);
  if (!manifestRes.ok) {
    throw new Error(manifestRes.error ?? "Invalid quarantine manifest");
  }
  if (manifestRes.manifest.entries.some((e) => e.id === entry.id)) {
    throw new Error(`Item "${entry.id}" is already quarantined.`);
  }
  manifestRes.manifest.entries.push(entry);
  writeQuarantineManifest(manifestPath, manifestRes.manifest);
}

function removeManifestEntry(manifestPath: string, entryId: string): void {
  const manifestRes = readQuarantineManifest(manifestPath);
  if (!manifestRes.ok) {
    throw new Error(manifestRes.error ?? "Invalid quarantine manifest");
  }
  manifestRes.manifest.entries = manifestRes.manifest.entries.filter((e) => e.id !== entryId);
  writeQuarantineManifest(manifestPath, manifestRes.manifest);
}

export function quarantineItem(
  item: DiscoveredItem,
  ctx: QuarantineContext,
): QuarantineActionResult {
  const manifestPath = ctx.manifestPath ?? defaultManifestPath(ctx.projectRoot);

  try {
    return withQuarantineManifestLock(manifestPath, () =>
      quarantineItemUnlocked(item, ctx, manifestPath),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Quarantine failed";
    return { ok: false, exitCode: EXIT_CODES.USAGE, message: msg };
  }
}

function quarantineItemUnlocked(
  item: DiscoveredItem,
  ctx: QuarantineContext,
  manifestPath: string,
): QuarantineActionResult {
  const manifestRes = readQuarantineManifest(manifestPath);
  if (!manifestRes.ok) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      message: manifestRes.error ?? "Invalid quarantine manifest",
    };
  }

  if (manifestRes.manifest.entries.some((e) => e.id === item.id)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      message: `Item "${item.id}" is already quarantined.`,
    };
  }

  const ext = extractPermissions(item, { homeDir: ctx.homeDir, projectRoot: ctx.projectRoot });
  const locked = buildLockfileItem(item, ext, {
    now: ctx.now,
    projectRoot: ctx.projectRoot,
    homeDir: ctx.homeDir,
    reason: ctx.reason,
  });

  if (item.kind === "skill") {
    const absSkillMd = resolveAbsPath(item.source, ctx.projectRoot, ctx.homeDir);
    const skillDir =
      path.basename(absSkillMd) === "SKILL.md" ? path.dirname(absSkillMd) : absSkillMd;
    if (!existsSync(skillDir)) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Skill directory not found: ${skillDir}`,
      };
    }

    const quarantineRoot = path.join(
      defaultQuarantineDir(ctx.projectRoot),
      "quarantine",
      safeDirSegment(item.id),
    );
    if (existsSync(quarantineRoot)) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Quarantine destination already exists: ${quarantineRoot}`,
      };
    }

    const entry: QuarantineEntry = {
      id: item.id,
      harness: item.harness,
      kind: item.kind,
      name: item.name,
      scope: item.scope,
      mechanism: "move-skill-dir",
      originalPath: skillDir,
      quarantinedPath: quarantineRoot,
      files: item.files ?? ["SKILL.md"],
      contentHash: locked.contentHash,
      permissionHash: locked.permissionHash,
      reason: ctx.reason,
      quarantinedAt: ctx.now,
    };

    // FS first, then manifest — crash mid-way leaves the skill disabled without a
    // false "quarantined" assurance (doctor reports orphan quarantine dirs).
    const moveFn = ctx.moveDir ?? moveDirAtomicOrCopy;
    try {
      moveFn(skillDir, quarantineRoot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to move skill directory";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    try {
      appendManifestEntry(manifestPath, entry);
    } catch (err) {
      try {
        moveFn(quarantineRoot, skillDir);
      } catch {
        const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Quarantine partially applied: moved to ${quarantineRoot} but failed to write manifest (${msg}). Restore the directory manually or run pinwarden doctor.`,
        };
      }
      const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    const warnings: string[] = [];
    if (skillDir.replace(/\\/g, "/").includes("/.agents/skills/")) {
      warnings.push(
        "Shared skill directory (.agents/skills): moving it disables this skill for both Antigravity and Codex.",
      );
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.CLEAN,
      message: `Quarantined skill ${item.id} -> ${quarantineRoot}`,
      entry,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  // MCP Server quarantine per harness
  if (item.harness === "claude-code") {
    const settingsPath =
      item.scope === "project"
        ? path.join(ctx.projectRoot, ".claude", "settings.json")
        : path.join(ctx.homeDir, ".claude.json");

    let settingsObj: Record<string, unknown> = {};
    let previousRaw: string | undefined;
    if (existsSync(settingsPath)) {
      previousRaw = readFileSync(settingsPath, "utf8");
      const parsed = parseStrictJson<Record<string, unknown>>(previousRaw, settingsPath);
      if (!parsed.ok) {
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Cannot edit malformed Claude config "${settingsPath}" (${parsed.error.message}). Disable "${item.name}" manually.`,
        };
      }
      settingsObj = parsed.value;
    }

    const existingList = Array.isArray(settingsObj.disabledMcpjsonServers)
      ? settingsObj.disabledMcpjsonServers.filter((x): x is string => typeof x === "string")
      : [];
    const wasInList = existingList.includes(item.name);
    const nextList = wasInList ? existingList : [...existingList, item.name];
    settingsObj.disabledMcpjsonServers = nextList;

    const entry: QuarantineEntry = {
      id: item.id,
      harness: item.harness,
      kind: item.kind,
      name: item.name,
      scope: item.scope,
      mechanism: "claude-disabled-list",
      originalPath: resolveAbsPath(item.source, ctx.projectRoot, ctx.homeDir),
      configPath: settingsPath,
      wasInDisabledList: wasInList,
      contentHash: locked.contentHash,
      permissionHash: locked.permissionHash,
      reason: ctx.reason,
      quarantinedAt: ctx.now,
    };

    const writeCfgFn = ctx.writeConfig ?? writeFileAtomic;
    const nextContent = `${JSON.stringify(settingsObj, null, 2)}\n`;
    try {
      writeCfgFn(settingsPath, nextContent);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to write Claude settings";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    try {
      appendManifestEntry(manifestPath, entry);
    } catch (err) {
      try {
        if (previousRaw !== undefined) {
          writeCfgFn(settingsPath, previousRaw);
        }
      } catch {
        const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Quarantine partially applied: config updated but manifest write failed (${msg}).`,
        };
      }
      const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.CLEAN,
      message: `Disabled Claude Code MCP server "${item.name}" in ${settingsPath}`,
      entry,
    };
  }

  if (item.harness === "codex") {
    const configPath = resolveAbsPath(item.source, ctx.projectRoot, ctx.homeDir);
    if (!existsSync(configPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config not found: ${configPath}` };
    }
    const rawToml = readFileSync(configPath, "utf8");
    const parsed = parseTomlSubset(rawToml, configPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot edit malformed Codex config "${configPath}" (${parsed.error.message}). Disable "${item.name}" manually.`,
      };
    }

    const edit = setCodexMcpEnabled(rawToml, item.name, false);
    if (!edit.ok) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: edit.error };
    }

    const entry: QuarantineEntry = {
      id: item.id,
      harness: item.harness,
      kind: item.kind,
      name: item.name,
      scope: item.scope,
      mechanism: "codex-enabled-false",
      originalPath: configPath,
      configPath,
      previousEnabled: edit.previousEnabled,
      contentHash: locked.contentHash,
      permissionHash: locked.permissionHash,
      reason: ctx.reason,
      quarantinedAt: ctx.now,
    };

    const writeCfgFn = ctx.writeConfig ?? writeFileAtomic;
    try {
      writeCfgFn(configPath, edit.content);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to write Codex config";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    try {
      appendManifestEntry(manifestPath, entry);
    } catch (err) {
      try {
        writeCfgFn(configPath, rawToml);
      } catch {
        const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Quarantine partially applied: config updated but manifest write failed (${msg}).`,
        };
      }
      const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.CLEAN,
      message: `Disabled Codex MCP server "${item.name}" (enabled = false) in ${configPath}`,
      entry,
    };
  }

  if (item.harness === "cursor") {
    const configPath = resolveAbsPath(item.source, ctx.projectRoot, ctx.homeDir);
    if (!existsSync(configPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config not found: ${configPath}` };
    }
    const previousRaw = readFileSync(configPath, "utf8");
    const parsed = parseStrictJson<Record<string, unknown>>(previousRaw, configPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot edit malformed Cursor config "${configPath}" (${parsed.error.message}). Remove "${item.name}" manually.`,
      };
    }

    const mcpServers = parsed.value.mcpServers as Record<string, unknown> | undefined;
    const rawServer = mcpServers?.[item.name];
    if (
      !mcpServers ||
      typeof rawServer !== "object" ||
      rawServer === null ||
      Array.isArray(rawServer)
    ) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `MCP entry "${item.name}" not found in ${configPath}`,
      };
    }

    const { redacted, redactedEnvKeys, redactedHeaderKeys } = redactMcpEntry(
      rawServer as Record<string, unknown>,
    );
    const nextServers = { ...mcpServers };
    delete nextServers[item.name];
    parsed.value.mcpServers = nextServers;

    const entry: QuarantineEntry = {
      id: item.id,
      harness: item.harness,
      kind: item.kind,
      name: item.name,
      scope: item.scope,
      mechanism: "cursor-backup-remove",
      originalPath: configPath,
      configPath,
      backedUpEntry: redacted,
      redactedEnvKeys,
      redactedHeaderKeys,
      contentHash: locked.contentHash,
      permissionHash: locked.permissionHash,
      reason: ctx.reason,
      quarantinedAt: ctx.now,
    };

    const writeCfgFn = ctx.writeConfig ?? writeFileAtomic;
    try {
      writeCfgFn(configPath, `${JSON.stringify(parsed.value, null, 2)}\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to write Cursor config";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    try {
      appendManifestEntry(manifestPath, entry);
    } catch (err) {
      try {
        writeCfgFn(configPath, previousRaw);
      } catch {
        const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Quarantine partially applied: config updated but manifest write failed (${msg}).`,
        };
      }
      const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    const warnings: string[] = [];
    if (redactedEnvKeys.length > 0) {
      warnings.push(
        `Literal env value(s) for [${redactedEnvKeys.join(", ")}] were redacted in quarantine manifest.`,
      );
    }
    if (redactedHeaderKeys.length > 0) {
      warnings.push(
        `Literal header value(s) for [${redactedHeaderKeys.join(", ")}] were redacted in quarantine manifest.`,
      );
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.CLEAN,
      message: `Quarantined Cursor MCP server "${item.name}" (backed up with env/header values redacted) from ${configPath}`,
      entry,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  if (item.harness === "antigravity") {
    const configPath = resolveAbsPath(item.source, ctx.projectRoot, ctx.homeDir);
    if (!existsSync(configPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config not found: ${configPath}` };
    }
    const previousRaw = readFileSync(configPath, "utf8");
    const parsed = parseStrictJson<Record<string, unknown>>(previousRaw, configPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot edit malformed Antigravity config "${configPath}" (${parsed.error.message}). Set "disabled": true manually.`,
      };
    }

    const mcpServers = parsed.value.mcpServers as Record<string, unknown> | undefined;
    const rawServer = mcpServers?.[item.name];
    if (
      !mcpServers ||
      typeof rawServer !== "object" ||
      rawServer === null ||
      Array.isArray(rawServer)
    ) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `MCP entry "${item.name}" not found in ${configPath}`,
      };
    }

    const serverObj = rawServer as Record<string, unknown>;
    const previousDisabled =
      typeof serverObj.disabled === "boolean" ? serverObj.disabled : undefined;
    serverObj.disabled = true;

    const entry: QuarantineEntry = {
      id: item.id,
      harness: item.harness,
      kind: item.kind,
      name: item.name,
      scope: item.scope,
      mechanism: "antigravity-disabled-flag",
      originalPath: configPath,
      configPath,
      previousEnabled: previousDisabled === undefined ? undefined : !previousDisabled,
      contentHash: locked.contentHash,
      permissionHash: locked.permissionHash,
      reason: ctx.reason,
      quarantinedAt: ctx.now,
    };

    const writeCfgFn = ctx.writeConfig ?? writeFileAtomic;
    try {
      writeCfgFn(configPath, `${JSON.stringify(parsed.value, null, 2)}\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to write Antigravity config";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    try {
      appendManifestEntry(manifestPath, entry);
    } catch (err) {
      try {
        writeCfgFn(configPath, previousRaw);
      } catch {
        const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `Quarantine partially applied: config updated but manifest write failed (${msg}).`,
        };
      }
      const msg = err instanceof Error ? err.message : "Failed to write quarantine manifest";
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Quarantine aborted: ${msg}` };
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.CLEAN,
      message: `Disabled Antigravity MCP server "${item.name}" (disabled = true) in ${configPath}`,
      entry,
    };
  }

  return {
    ok: false,
    exitCode: EXIT_CODES.USAGE,
    message: `OpenClaw MCP quarantine via JSON5 editing is not automated to preserve comments; disable "${item.name}" manually in ~/.openclaw/openclaw.json.`,
  };
}

export function restoreItem(
  targetIdOrName: string,
  ctx: Omit<QuarantineContext, "reason">,
): QuarantineActionResult {
  const manifestPath = ctx.manifestPath ?? defaultManifestPath(ctx.projectRoot);

  try {
    return withQuarantineManifestLock(manifestPath, () =>
      restoreItemUnlocked(targetIdOrName, ctx, manifestPath),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Restore failed";
    return { ok: false, exitCode: EXIT_CODES.USAGE, message: msg };
  }
}

function restoreItemUnlocked(
  targetIdOrName: string,
  _ctx: Omit<QuarantineContext, "reason">,
  manifestPath: string,
): QuarantineActionResult {
  const manifestRes = readQuarantineManifest(manifestPath);
  if (!manifestRes.ok) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      message: manifestRes.error ?? "Invalid quarantine manifest",
    };
  }

  const matches = manifestRes.manifest.entries.filter(
    (e) => e.id === targetIdOrName || e.name === targetIdOrName,
  );
  if (matches.length === 0) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      message: `Item "${targetIdOrName}" is not quarantined.`,
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      message: `Multiple quarantined items match "${targetIdOrName}". Specify full id: ${matches.map((m) => m.id).join(", ")}`,
    };
  }

  const entry = matches[0];
  if (!entry) {
    return { ok: false, exitCode: EXIT_CODES.USAGE, message: "Quarantine entry missing" };
  }

  const warnings: string[] = [];
  let alreadyRestored = false;

  if (entry.mechanism === "move-skill-dir") {
    const qExists = Boolean(entry.quarantinedPath && existsSync(entry.quarantinedPath));
    const origExists = existsSync(entry.originalPath);

    if (!qExists && origExists) {
      // Crash after restore move (or external restore): clear stale manifest.
      alreadyRestored = true;
      warnings.push(
        `Quarantine directory missing; treating "${entry.id}" as already restored and clearing the manifest entry.`,
      );
    } else if (!qExists) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Quarantined directory missing: ${entry.quarantinedPath ?? "unknown"}`,
      };
    } else if (origExists) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Conflict: "${entry.originalPath}" already exists. Refusing to overwrite; both copies preserved.`,
      };
    } else {
      moveDirAtomicOrCopy(entry.quarantinedPath as string, entry.originalPath);

      const hashed = hashSkillDirectory(entry.originalPath, entry.files ?? ["SKILL.md"]);
      if (hashed.contentHash !== entry.contentHash) {
        warnings.push(
          `Warning: skill hash changed while quarantined (expected ${entry.contentHash.slice(0, 19)}, got ${hashed.contentHash.slice(0, 19)}).`,
        );
      }
    }
  } else if (entry.mechanism === "claude-disabled-list") {
    const cfgPath = entry.configPath;
    if (!cfgPath || !existsSync(cfgPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config missing: ${cfgPath ?? ""}` };
    }
    const parsed = parseStrictJson<Record<string, unknown>>(readFileSync(cfgPath, "utf8"), cfgPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot restore into malformed config "${cfgPath}" (${parsed.error.message}).`,
      };
    }
    const list = Array.isArray(parsed.value.disabledMcpjsonServers)
      ? parsed.value.disabledMcpjsonServers.filter((x): x is string => typeof x === "string")
      : [];
    const stillDisabled = list.includes(entry.name);
    if (!entry.wasInDisabledList && stillDisabled) {
      parsed.value.disabledMcpjsonServers = list.filter((x) => x !== entry.name);
      writeFileAtomic(cfgPath, `${JSON.stringify(parsed.value, null, 2)}\n`);
    } else if (!entry.wasInDisabledList && !stillDisabled) {
      alreadyRestored = true;
      warnings.push(
        `Config already restored for "${entry.name}"; clearing stale quarantine manifest entry.`,
      );
    }
  } else if (entry.mechanism === "codex-enabled-false") {
    const cfgPath = entry.configPath;
    if (!cfgPath || !existsSync(cfgPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config missing: ${cfgPath ?? ""}` };
    }
    const rawToml = readFileSync(cfgPath, "utf8");
    const parsed = parseTomlSubset(rawToml, cfgPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot restore into malformed Codex config "${cfgPath}" (${parsed.error.message}).`,
      };
    }
    const target = entry.previousEnabled === undefined ? "remove" : entry.previousEnabled;
    const probe = setCodexMcpEnabled(rawToml, entry.name, target);
    if (!probe.ok) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: probe.error };
    }
    if (probe.content === rawToml) {
      alreadyRestored = true;
      warnings.push(
        `Codex config already restored for "${entry.name}"; clearing stale quarantine manifest entry.`,
      );
    } else {
      writeFileAtomic(cfgPath, probe.content);
    }
  } else if (entry.mechanism === "cursor-backup-remove") {
    const cfgPath = entry.configPath;
    if (!cfgPath || !existsSync(cfgPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config missing: ${cfgPath ?? ""}` };
    }
    const parsed = parseStrictJson<Record<string, unknown>>(readFileSync(cfgPath, "utf8"), cfgPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot restore into malformed Cursor config "${cfgPath}" (${parsed.error.message}).`,
      };
    }
    const mcpServers = (parsed.value.mcpServers as Record<string, unknown> | undefined) ?? {};
    if (Object.hasOwn(mcpServers, entry.name)) {
      alreadyRestored = true;
      warnings.push(
        `Cursor MCP "${entry.name}" already present in config; clearing stale quarantine manifest entry.`,
      );
    } else {
      if (!entry.backedUpEntry) {
        return {
          ok: false,
          exitCode: EXIT_CODES.USAGE,
          message: `No backed-up entry found in manifest for "${entry.id}".`,
        };
      }
      parsed.value.mcpServers = { ...mcpServers, [entry.name]: entry.backedUpEntry };
      writeFileAtomic(cfgPath, `${JSON.stringify(parsed.value, null, 2)}\n`);

      if (entry.redactedEnvKeys && entry.redactedEnvKeys.length > 0) {
        warnings.push(
          `Restored "${entry.name}"; literal env value(s) for [${entry.redactedEnvKeys.join(", ")}] were redacted during quarantine and must be re-entered (or use \${env:KEY}).`,
        );
      }
      if (entry.redactedHeaderKeys && entry.redactedHeaderKeys.length > 0) {
        warnings.push(
          `Restored "${entry.name}"; literal header value(s) for [${entry.redactedHeaderKeys.join(", ")}] were redacted during quarantine and must be re-entered (or use \${env:KEY}).`,
        );
      }
    }
  } else if (entry.mechanism === "antigravity-disabled-flag") {
    const cfgPath = entry.configPath;
    if (!cfgPath || !existsSync(cfgPath)) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, message: `Config missing: ${cfgPath ?? ""}` };
    }
    const parsed = parseStrictJson<Record<string, unknown>>(readFileSync(cfgPath, "utf8"), cfgPath);
    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `Cannot restore into malformed Antigravity config "${cfgPath}" (${parsed.error.message}).`,
      };
    }
    const mcpServers = parsed.value.mcpServers as Record<string, unknown> | undefined;
    const rawServer = mcpServers?.[entry.name];
    if (
      !mcpServers ||
      typeof rawServer !== "object" ||
      rawServer === null ||
      Array.isArray(rawServer)
    ) {
      return {
        ok: false,
        exitCode: EXIT_CODES.USAGE,
        message: `MCP entry "${entry.name}" not found in ${cfgPath}`,
      };
    }
    const serverObj = rawServer as Record<string, unknown>;
    const desiredDisabled =
      entry.previousEnabled === undefined ? undefined : !entry.previousEnabled;
    const matchesDesired =
      desiredDisabled === undefined
        ? !Object.hasOwn(serverObj, "disabled")
        : serverObj.disabled === desiredDisabled;
    if (matchesDesired) {
      alreadyRestored = true;
      warnings.push(
        `Antigravity MCP "${entry.name}" already restored; clearing stale quarantine manifest entry.`,
      );
    } else if (entry.previousEnabled === undefined) {
      delete serverObj.disabled;
      writeFileAtomic(cfgPath, `${JSON.stringify(parsed.value, null, 2)}\n`);
    } else {
      serverObj.disabled = !entry.previousEnabled;
      writeFileAtomic(cfgPath, `${JSON.stringify(parsed.value, null, 2)}\n`);
    }
  }

  removeManifestEntry(manifestPath, entry.id);

  return {
    ok: true,
    exitCode: EXIT_CODES.CLEAN,
    message: alreadyRestored
      ? `Cleared stale quarantine entry ${entry.id}`
      : `Restored ${entry.id}`,
    entry,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
