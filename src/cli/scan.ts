import os from "node:os";
import path from "node:path";
import { type DiscoveredItem, EXIT_CODES, type ExitCode, type HarnessId } from "../core/index.js";
import {
  ALL_ADAPTERS,
  type DiscoveryAdapter,
  discoverAll,
  type SourceError,
} from "../discovery/index.js";
import type { ParsedFlags } from "./args.js";

const VALID_HARNESSES = new Set<HarnessId>(["claude-code", "codex", "cursor", "openclaw"]);

// Strip ANSI escapes and C0/C1 control characters from untrusted discovered text.
const ANSI_AND_CONTROL_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional sanitization of untrusted text
  /[\u001B\u009B][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]|[\u0000-\u001F\u007F-\u009F]/g;

function sanitizeText(value: string): string {
  return value.replace(ANSI_AND_CONTROL_RE, "");
}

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
}

export async function runScanDiscoverOnly(
  flags: ParsedFlags,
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

  const result = await discoverAll({ projectRoot, homeDir }, adapters);
  const items = [...result.items].sort(compareItems);
  const errors = [...result.errors].sort(compareErrors);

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
