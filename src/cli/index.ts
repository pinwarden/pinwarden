#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, type ExitCode } from "../core/index.js";
import { parseArgs } from "./args.js";
import { runScan } from "./scan.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTty?: boolean | undefined;
}

const COMMANDS: readonly { name: string; summary: string }[] = [
  { name: "init", summary: "Scan and create initial pinwarden.lock (not yet implemented)" },
  {
    name: "scan [path]",
    summary: "Discover skills and MCP servers and report permissions",
  },
  { name: "approve", summary: "Pin reviewed items in pinwarden.lock (not yet implemented)" },
  { name: "verify", summary: "Check installed items against pinwarden.lock (not yet implemented)" },
  { name: "diff", summary: "Show permission and content changes (not yet implemented)" },
  { name: "quarantine", summary: "Reversibly disable a skill or MCP server (not yet implemented)" },
  { name: "restore", summary: "Restore a quarantined item (not yet implemented)" },
  {
    name: "doctor",
    summary: "Check environment, adapters, and quarantine state (not yet implemented)",
  },
  { name: "update", summary: "Migrate pinwarden.lock format version (not yet implemented)" },
];

const UNIMPLEMENTED_COMMANDS = new Set(
  COMMANDS.filter((c) => !c.name.startsWith("scan")).map((cmd) => cmd.name),
);

function readPackageVersion(): string {
  const pkgUrl = new URL("../../package.json", import.meta.url);
  const raw = readFileSync(pkgUrl, "utf8");
  const parsed = JSON.parse(raw) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.trim() === "") {
    return "0.0.0";
  }
  return parsed.version;
}

export function formatHelpText(): string {
  const commandLines = COMMANDS.map((cmd) => `  ${cmd.name.padEnd(13)} ${cmd.summary}`).join("\n");

  return [
    "pinwarden — local-first permission pinning for Agent Skills and MCP servers (pre-release)",
    "",
    "Usage:",
    "  pinwarden [command] [options]",
    "",
    "Commands:",
    commandLines,
    "",
    "Scan options:",
    "  --discover-only   List discovered items without permission analysis",
    "  --json            Output machine-readable JSON (schemaVersion 1)",
    "  --html <path>     Write a self-contained HTML report (refuses overwrite without --force)",
    "  --force           Allow overwriting an existing --html report file",
    "  --harness <id>    Filter to one harness (claude-code, codex, cursor, openclaw)",
    "  --project <path>  Override project root directory",
    "  --home <path>     Override home directory",
    "",
    "Global options:",
    "  --no-color        Disable ANSI color output",
    "  -h, --help        Show this help message",
    "  -v, --version     Show version number",
    "",
    "Exit codes:",
    "  0  Clean (no high-severity flags, no source errors)",
    "  1  High-severity risk flags found",
    "  2  Usage, config, or path error",
    "  3  Partial failure (source errors occurred; takes precedence over exit 1)",
    "",
  ].join("\n");
}

const DEFAULT_IO: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  isTty: Boolean(process.stdout.isTTY),
};

export async function run(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<ExitCode> {
  if (argv.length === 0) {
    io.stdout(formatHelpText());
    return EXIT_CODES.CLEAN;
  }

  const parsed = parseArgs(argv);
  if (parsed.kind === "unknown-flag") {
    io.stderr(`Error: unknown flag "${parsed.flag}"\nRun "pinwarden --help" for usage.\n`);
    return EXIT_CODES.USAGE;
  }
  if (parsed.kind === "missing-value") {
    io.stderr(`Error: flag "${parsed.flag}" requires a value\nRun "pinwarden --help" for usage.\n`);
    return EXIT_CODES.USAGE;
  }

  if (parsed.flags.help) {
    io.stdout(formatHelpText());
    return EXIT_CODES.CLEAN;
  }

  const version = readPackageVersion();
  if (parsed.flags.version) {
    io.stdout(`pinwarden ${version}\n`);
    return EXIT_CODES.CLEAN;
  }

  const command = parsed.positionals[0];
  if (command === undefined) {
    io.stdout(formatHelpText());
    return EXIT_CODES.CLEAN;
  }

  if (command === "scan") {
    return runScan(parsed.flags, parsed.positionals[1], version, io);
  }

  if (UNIMPLEMENTED_COMMANDS.has(command)) {
    io.stderr(`pinwarden ${command}: not implemented yet (pre-release)\n`);
    return EXIT_CODES.USAGE;
  }

  io.stderr(`Error: unknown command "${command}"\nRun "pinwarden --help" for usage.\n`);
  return EXIT_CODES.USAGE;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = await run(process.argv.slice(2));
}
