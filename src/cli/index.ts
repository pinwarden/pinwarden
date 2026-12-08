#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, type ExitCode } from "../core/index.js";
import { type FlagName, findUnsupportedFlag, parseArgs } from "./args.js";
import { runBadge, runPrCommentFromReport } from "./ci.js";
import { runDemo } from "./demo.js";
import { runInitOrApprove } from "./lock.js";
import { runDoctor, runQuarantine, runRestore } from "./quarantine.js";
import { runScan } from "./scan.js";
import { runSnooze, runVerifyOrDiff } from "./verify.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTty?: boolean | undefined;
  confirm?: ((prompt: string) => Promise<boolean> | boolean) | undefined;
  now?: (() => string) | undefined;
}

const COMMANDS: readonly { name: string; summary: string }[] = [
  { name: "init [path]", summary: "Scan and write initial pinwarden.lock" },
  {
    name: "scan [path]",
    summary: "Discover skills and MCP servers and report permissions",
  },
  { name: "approve [path]", summary: "Review changes and update pinwarden.lock" },
  { name: "verify [path]", summary: "Check installed items against pinwarden.lock" },
  { name: "diff [path]", summary: "Show permission and content diff against pinwarden.lock" },
  { name: "snooze <item>", summary: "Temporarily snooze drift for an item (--until, --reason)" },
  { name: "quarantine <item>", summary: "Reversibly disable a skill or MCP server" },
  { name: "restore <item>", summary: "Restore a quarantined item" },
  {
    name: "doctor",
    summary: "Check environment, lockfile, adapters, and quarantine state",
  },
  { name: "badge", summary: "Generate a static SVG status badge from pinwarden.lock" },
  { name: "pr-comment", summary: "CI helper: render/update sticky PR comment from verify JSON" },
  { name: "demo", summary: "Run an offline, self-contained rug-pull walkthrough in a temp dir" },
  { name: "update", summary: "Migrate pinwarden.lock format version (not yet implemented)" },
];

const COMMAND_ALLOWED_FLAGS: Record<string, ReadonlySet<FlagName>> = {
  scan: new Set(["discoverOnly", "json", "html", "force", "harness", "project", "home", "noColor"]),
  init: new Set([
    "lockfile",
    "reason",
    "yes",
    "force",
    "harness",
    "scope",
    "project",
    "home",
    "json",
    "noColor",
  ]),
  approve: new Set([
    "lockfile",
    "reason",
    "yes",
    "harness",
    "scope",
    "project",
    "home",
    "json",
    "noColor",
  ]),
  verify: new Set([
    "lockfile",
    "allowContentChange",
    "harness",
    "scope",
    "project",
    "home",
    "json",
    "noColor",
  ]),
  diff: new Set([
    "lockfile",
    "allowContentChange",
    "harness",
    "scope",
    "project",
    "home",
    "json",
    "noColor",
  ]),
  snooze: new Set(["lockfile", "until", "reason", "project", "home", "json", "noColor"]),
  quarantine: new Set(["reason", "harness", "project", "home", "json", "noColor"]),
  restore: new Set(["project", "home", "json", "noColor"]),
  doctor: new Set(["lockfile", "harness", "project", "home", "json", "noColor"]),
  badge: new Set([
    "lockfile",
    "out",
    "force",
    "allowContentChange",
    "harness",
    "scope",
    "project",
    "home",
    "json",
    "noColor",
  ]),
  "pr-comment": new Set(["noColor"]),
  demo: new Set(["keep", "noColor"]),
};

const UNIMPLEMENTED_COMMANDS = new Set(["update"]);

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
  const commandLines = COMMANDS.map((cmd) => `  ${cmd.name.padEnd(15)} ${cmd.summary}`).join("\n");

  return [
    "pinwarden — local-first permission pinning for Agent Skills and MCP servers (pre-release)",
    "",
    "Usage:",
    "  pinwarden [command] [options]",
    "",
    "Commands:",
    commandLines,
    "",
    "Options:",
    "  --discover-only         List discovered items without permission analysis (scan)",
    "  --json                  Output machine-readable JSON (schemaVersion 1)",
    "  --html <path>           Write self-contained HTML report (scan)",
    "  --lockfile <path>       Path to pinwarden.lock (default: ./pinwarden.lock)",
    "  --reason <text>         Record reason in lockfile history (init, approve, snooze)",
    "  --until <dur|date>      Snooze expiry, e.g. 7d, 24h, or ISO date (snooze)",
    "  --allow-content-change  Downgrade content-only changes from exit 1 to info (verify, diff)",
    "  --yes, -y               Confirm changes non-interactively (init, approve)",
    "  --force                 Allow overwriting existing --html, badge, or pinwarden.lock on init",
    "  --out <path>            Output path for badge SVG (default: ./pinwarden-badge.svg)",
    "  --keep                  Keep temporary directory after pinwarden demo",
    "  --scope <scope>         Filter scope: project, user, or all (init, approve, verify, diff, badge)",
    "  --harness <id>          Filter to one harness (claude-code, codex, cursor, openclaw, antigravity)",
    "  --project <path>        Override project root directory",
    "  --home <path>           Override home directory",
    "  --no-color              Disable ANSI color output",
    "  -h, --help              Show this help message",
    "  -v, --version           Show version number",
    "",
    "Exit codes:",
    "  0  Clean / no blocking drift",
    "  1  Drift detected (verify/diff), high-severity flags (scan), or aborted (init/approve)",
    "  2  Usage, config, missing/corrupt lockfile, or non-TTY confirmation error",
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

  const allowedFlags = COMMAND_ALLOWED_FLAGS[command];
  if (allowedFlags) {
    const badFlag = findUnsupportedFlag(parsed.flags, allowedFlags);
    if (badFlag) {
      io.stderr(
        `Error: flag "${badFlag}" is not supported by "${command}". Run "pinwarden --help" for usage.\n`,
      );
      return EXIT_CODES.USAGE;
    }
  }

  if (command === "scan") {
    return runScan(parsed.flags, parsed.positionals[1], version, io);
  }

  if (command === "init" || command === "approve") {
    return runInitOrApprove(command, parsed.flags, parsed.positionals[1], version, io);
  }

  if (command === "verify" || command === "diff") {
    return runVerifyOrDiff(command, parsed.flags, parsed.positionals[1], version, io);
  }

  if (command === "snooze") {
    return runSnooze(parsed.flags, parsed.positionals[1], io);
  }

  if (command === "quarantine") {
    return runQuarantine(parsed.flags, parsed.positionals[1], io);
  }

  if (command === "restore") {
    return runRestore(parsed.flags, parsed.positionals[1], io);
  }

  if (command === "doctor") {
    return runDoctor(parsed.flags, version, io);
  }

  if (command === "badge") {
    return runBadge(parsed.flags, io);
  }

  if (command === "pr-comment") {
    return runPrCommentFromReport(parsed.positionals[1], io);
  }

  if (command === "demo") {
    return runDemo(parsed.flags, io);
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
