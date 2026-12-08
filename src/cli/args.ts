export interface ParsedFlags {
  help: boolean;
  version: boolean;
  discoverOnly: boolean;
  json: boolean;
  noColor: boolean;
  force: boolean;
  yes: boolean;
  allowContentChange: boolean;
  keep: boolean;
  html?: string | undefined;
  lockfile?: string | undefined;
  out?: string | undefined;
  reason?: string | undefined;
  until?: string | undefined;
  scope?: string | undefined;
  project?: string | undefined;
  home?: string | undefined;
  harness?: string | undefined;
}

export type ParsedArgsResult =
  | { kind: "ok"; flags: ParsedFlags; positionals: string[] }
  | { kind: "unknown-flag"; flag: string }
  | { kind: "missing-value"; flag: string };

const VALUE_FLAGS = new Set([
  "--project",
  "--home",
  "--harness",
  "--html",
  "--lockfile",
  "--out",
  "--reason",
  "--until",
  "--scope",
]);

/**
 * Parses CLI arguments with zero external dependencies.
 * Stops flag parsing after `--` and reports unknown flags or missing values.
 */
export function parseArgs(argv: readonly string[]): ParsedArgsResult {
  const flags: ParsedFlags = {
    help: false,
    version: false,
    discoverOnly: false,
    json: false,
    noColor: false,
    force: false,
    yes: false,
    allowContentChange: false,
    keep: false,
  };
  const positionals: string[] = [];
  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (afterDoubleDash) {
      positionals.push(arg);
      continue;
    }

    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }

    if (arg === "--version" || arg === "-v") {
      flags.version = true;
      continue;
    }

    if (arg === "--discover-only") {
      flags.discoverOnly = true;
      continue;
    }

    if (arg === "--json") {
      flags.json = true;
      continue;
    }

    if (arg === "--no-color") {
      flags.noColor = true;
      continue;
    }

    if (arg === "--force") {
      flags.force = true;
      continue;
    }

    if (arg === "--yes" || arg === "-y") {
      flags.yes = true;
      continue;
    }

    if (arg === "--allow-content-change") {
      flags.allowContentChange = true;
      continue;
    }

    if (arg === "--keep") {
      flags.keep = true;
      continue;
    }

    if (arg.startsWith("-") && arg !== "-") {
      const eqIdx = arg.indexOf("=");
      const flagName = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;

      if (VALUE_FLAGS.has(flagName)) {
        let val: string | undefined;
        if (eqIdx >= 0) {
          val = arg.slice(eqIdx + 1);
        } else {
          const next = argv[i + 1];
          if (next !== undefined && !next.startsWith("-")) {
            val = next;
            i++;
          }
        }
        if (val === undefined || val === "") {
          return { kind: "missing-value", flag: flagName };
        }
        if (flagName === "--project") flags.project = val;
        if (flagName === "--home") flags.home = val;
        if (flagName === "--harness") flags.harness = val;
        if (flagName === "--html") flags.html = val;
        if (flagName === "--lockfile") flags.lockfile = val;
        if (flagName === "--out") flags.out = val;
        if (flagName === "--reason") flags.reason = val;
        if (flagName === "--until") flags.until = val;
        if (flagName === "--scope") flags.scope = val;
        continue;
      }

      return { kind: "unknown-flag", flag: flagName };
    }

    positionals.push(arg);
  }

  return { kind: "ok", flags, positionals };
}

export type FlagName =
  | "discoverOnly"
  | "json"
  | "noColor"
  | "force"
  | "yes"
  | "allowContentChange"
  | "keep"
  | "html"
  | "lockfile"
  | "out"
  | "reason"
  | "until"
  | "scope"
  | "project"
  | "home"
  | "harness";

const FLAG_CLI_NAMES: Record<FlagName, string> = {
  discoverOnly: "--discover-only",
  json: "--json",
  noColor: "--no-color",
  force: "--force",
  yes: "--yes",
  allowContentChange: "--allow-content-change",
  keep: "--keep",
  html: "--html",
  lockfile: "--lockfile",
  out: "--out",
  reason: "--reason",
  until: "--until",
  scope: "--scope",
  project: "--project",
  home: "--home",
  harness: "--harness",
};

export function findUnsupportedFlag(
  flags: ParsedFlags,
  allowed: ReadonlySet<FlagName>,
): string | undefined {
  for (const key of Object.keys(FLAG_CLI_NAMES) as FlagName[]) {
    if (allowed.has(key)) continue;
    const val = flags[key];
    if (val !== undefined && val !== false) {
      return FLAG_CLI_NAMES[key];
    }
  }
  return undefined;
}
