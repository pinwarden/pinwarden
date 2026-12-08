import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type DiscoveredItem, EXIT_CODES, type ExitCode, type HarnessId } from "../core/index.js";
import {
  ALL_ADAPTERS,
  type DiscoveryAdapter,
  discoverAll,
  discoverSkillAtDir,
  type SourceError,
} from "../discovery/index.js";
import {
  type AnalyzedItem,
  evaluateRiskFlags,
  extractPermissions,
  renderHtmlReport,
  renderJsonReport,
  renderTerminalReport,
  sanitizeText,
} from "../permissions/index.js";
import type { ParsedFlags } from "./args.js";

const VALID_HARNESSES = new Set<HarnessId>(["claude-code", "codex", "cursor", "openclaw"]);

function compareItems(a: DiscoveredItem, b: DiscoveredItem): number {
  return (
    a.harness.localeCompare(b.harness) ||
    a.kind.localeCompare(b.kind) ||
    a.scope.localeCompare(b.scope) ||
    a.name.localeCompare(b.name) ||
    a.id.localeCompare(b.id)
  );
}

function compareErrors(a: SourceError, b: SourceError): number {
  return (
    a.harness.localeCompare(b.harness) ||
    a.file.localeCompare(b.file) ||
    (a.line ?? 0) - (b.line ?? 0) ||
    a.message.localeCompare(b.message)
  );
}

export interface ScanCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTty?: boolean | undefined;
}

function shouldUseColor(flags: ParsedFlags, io: ScanCliIo): boolean {
  if (flags.noColor || process.env.NO_COLOR !== undefined) {
    return false;
  }
  return Boolean(io.isTty);
}

function discoverDirectSkillPath(
  targetPath: string,
  homeDir: string,
  projectRoot: string,
): { ok: true; items: DiscoveredItem[]; errors: SourceError[] } | { ok: false; message: string } {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    return { ok: false, message: `Error: path not found: ${targetPath}` };
  }

  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(resolved);
  } catch {
    return { ok: false, message: `Error: unable to inspect path: ${targetPath}` };
  }

  let skillDir: string;
  if (st.isFile()) {
    if (path.basename(resolved) !== "SKILL.md") {
      return {
        ok: false,
        message: `Error: expected a skill directory containing SKILL.md or a SKILL.md file: ${targetPath}`,
      };
    }
    skillDir = path.dirname(resolved);
  } else if (st.isDirectory()) {
    if (!existsSync(path.join(resolved, "SKILL.md"))) {
      return {
        ok: false,
        message: `Error: directory does not contain SKILL.md: ${targetPath}`,
      };
    }
    skillDir = resolved;
  } else {
    return {
      ok: false,
      message: `Error: unsupported path type: ${targetPath}`,
    };
  }

  const res = discoverSkillAtDir(skillDir, path.basename(skillDir), "claude-code", "project", {
    homeDir,
    projectRoot,
  });

  if (res.error) {
    return { ok: true, items: [], errors: [res.error] };
  }
  if (!res.item) {
    return { ok: false, message: `Error: no SKILL.md found at: ${targetPath}` };
  }
  return { ok: true, items: [res.item], errors: [] };
}

export async function runScan(
  flags: ParsedFlags,
  targetPath: string | undefined,
  version: string,
  io: ScanCliIo,
): Promise<ExitCode> {
  let adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS;

  if (flags.harness !== undefined) {
    if (!VALID_HARNESSES.has(flags.harness as HarnessId)) {
      io.stderr(
        `Error: unknown harness "${flags.harness}". Expected one of: claude-code, codex, cursor, openclaw.\n`,
      );
      return EXIT_CODES.USAGE;
    }
    const target = flags.harness as HarnessId;
    adapters = ALL_ADAPTERS.filter((a) => a.harness === target);
  }

  const projectRoot = flags.project !== undefined ? path.resolve(flags.project) : process.cwd();
  const homeDir = flags.home !== undefined ? path.resolve(flags.home) : os.homedir();

  let rawItems: DiscoveredItem[];
  let rawErrors: SourceError[];

  if (targetPath !== undefined) {
    const direct = discoverDirectSkillPath(targetPath, homeDir, projectRoot);
    if (!direct.ok) {
      io.stderr(`${direct.message}\n`);
      return EXIT_CODES.USAGE;
    }
    rawItems = direct.items;
    rawErrors = direct.errors;
  } else {
    const discovered = await discoverAll({ projectRoot, homeDir }, adapters);
    rawItems = discovered.items;
    rawErrors = discovered.errors;
  }

  const items = [...rawItems].sort(compareItems);
  const errors = [...rawErrors].sort(compareErrors);

  if (flags.discoverOnly) {
    return renderDiscoverOnly(items, errors, adapters, flags, version, io);
  }

  const analyzed: AnalyzedItem[] = items.map((item) => {
    const extraction = extractPermissions(item, { homeDir, projectRoot });
    const flagsForItem = evaluateRiskFlags(item, extraction);
    return { item, extraction, flags: flagsForItem };
  });

  const ctx = {
    version,
    items: analyzed,
    errors,
    color: shouldUseColor(flags, io),
  };

  if (flags.html !== undefined) {
    const htmlPath = path.resolve(flags.html);
    if (existsSync(htmlPath) && !flags.force) {
      io.stderr(
        `Error: HTML report already exists at "${flags.html}" (pass --force to overwrite).\n`,
      );
      return EXIT_CODES.USAGE;
    }
    mkdirSync(path.dirname(htmlPath), { recursive: true });
    writeFileSync(htmlPath, renderHtmlReport(ctx), "utf8");
  }

  if (flags.json) {
    io.stdout(renderJsonReport(ctx));
  } else {
    io.stdout(renderTerminalReport(ctx));
  }

  if (errors.length > 0) {
    return EXIT_CODES.PARTIAL_FAILURE;
  }

  const hasHighFlag = analyzed.some((entry) => entry.flags.some((f) => f.severity === "high"));
  return hasHighFlag ? EXIT_CODES.DRIFT : EXIT_CODES.CLEAN;
}

function renderDiscoverOnly(
  items: readonly DiscoveredItem[],
  errors: readonly SourceError[],
  adapters: readonly DiscoveryAdapter[],
  flags: ParsedFlags,
  version: string,
  io: ScanCliIo,
): ExitCode {
  if (flags.json) {
    const payload = {
      schemaVersion: 1,
      command: "scan",
      mode: "discover-only",
      generatedAt: new Date().toISOString(),
      items: items.map((item) => ({
        id: sanitizeText(item.id),
        harness: item.harness,
        kind: item.kind,
        name: sanitizeText(item.name),
        scope: item.scope,
        ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
        source: sanitizeText(item.source),
        ...(item.configEntry?.envKeys && item.configEntry.envKeys.length > 0
          ? { envKeys: item.configEntry.envKeys.map(sanitizeText) }
          : {}),
      })),
      errors: errors.map((err) => ({
        harness: err.harness,
        file: sanitizeText(err.file),
        message: sanitizeText(err.message),
        ...(err.line !== undefined ? { line: err.line } : {}),
        ...(err.column !== undefined ? { column: err.column } : {}),
      })),
      summary: {
        total: items.length,
        errors: errors.length,
      },
    };
    io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    return errors.length > 0 ? EXIT_CODES.PARTIAL_FAILURE : EXIT_CODES.CLEAN;
  }

  const lines: string[] = [
    `Pinwarden ${version} — discovery only (local, nothing executed, nothing uploaded)`,
    "",
  ];

  for (const adapter of adapters) {
    const hItems = items.filter((i) => i.harness === adapter.harness);
    const skills = hItems.filter((i) => i.kind === "skill").length;
    const mcps = hItems.filter((i) => i.kind === "mcp-server").length;
    const disabled = hItems.filter((i) => i.enabled === false).length;
    const disabledNote = disabled > 0 ? `, ${disabled} disabled` : "";
    lines.push(
      `  ${adapter.harness.padEnd(12)} ${skills} skill(s), ${mcps} MCP server(s)${disabledNote}`,
    );
  }

  if (items.length === 0) {
    lines.push("", "No skills or MCP servers found.");
  } else {
    lines.push("", "Discovered items:");
    for (const item of items) {
      const kindLabel = item.kind === "skill" ? "skill" : "mcp";
      const disabledTag = item.enabled === false ? " [disabled]" : "";
      const envTag =
        item.configEntry?.envKeys && item.configEntry.envKeys.length > 0
          ? ` (env keys: ${item.configEntry.envKeys.map(sanitizeText).join(", ")})`
          : "";
      lines.push(
        `  [${kindLabel}] ${sanitizeText(item.name)} (${item.harness}, ${item.scope})${disabledTag} — ${sanitizeText(item.source)}${envTag}`,
      );
    }
  }

  if (errors.length > 0) {
    lines.push("", `Source errors (${errors.length}):`);
    for (const err of errors) {
      const loc = err.line !== undefined ? `:${err.line}` : "";
      lines.push(
        `  ! ${err.harness} · ${sanitizeText(err.file)}${loc}: ${sanitizeText(err.message)}`,
      );
    }
  }

  lines.push("");
  io.stdout(`${lines.join("\n")}\n`);

  return errors.length > 0 ? EXIT_CODES.PARTIAL_FAILURE : EXIT_CODES.CLEAN;
}
