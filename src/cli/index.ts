#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, type ExitCode } from "../core/index.js";
import { parseArgs } from "./args.js";
import { runScanDiscoverOnly } from "./scan.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const COMMANDS: readonly { name: string; summary: string }[] = [
  { name: "init", summary: "Scan and create initial pinwarden.lock (not yet implemented)" },
  {
    name: "scan",
    summary: "Discover skills and MCP servers (--discover-only, --json, --harness)",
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
  COMMANDS.filter((c) => c.name !== "scan").map((cmd) => cmd.name),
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
    "  --discover-only   Discover items without permission analysis (default in pre-release)",
    "  --json            Output machine-readable JSON (schemaVersion 1)",
    "  --harness <id>    Filter to one harness (claude-code, codex, cursor, openclaw)",
    "  --project <path>  Override project root directory",
    "  --home <path>     Override home directory",
    "",
    "Global options:",
    "  -h, --help      Show this help message",
    "  -v, --version   Show version number",
    "",
  ].join("\n");
}

const DEFAULT_IO: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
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
    return runScanDiscoverOnly(parsed.flags, version, io);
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
