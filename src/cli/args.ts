export type ParsedArgsResult =
  | { kind: "ok"; help: boolean; version: boolean; positionals: string[] }
  | { kind: "unknown-flag"; flag: string };

/**
 * Parses CLI arguments with zero external dependencies.
 * Stops flag parsing after `--` and reports the first unknown flag.
 */
export function parseArgs(argv: readonly string[]): ParsedArgsResult {
  let help = false;
  let version = false;
  const positionals: string[] = [];
  let afterDoubleDash = false;

  for (const arg of argv) {
    if (afterDoubleDash) {
      positionals.push(arg);
      continue;
    }

    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }

    if (arg === "--version" || arg === "-v") {
      version = true;
      continue;
    }

    if (arg.startsWith("-") && arg !== "-") {
      const flagName = arg.includes("=") ? (arg.split("=", 1)[0] ?? arg) : arg;
      return { kind: "unknown-flag", flag: flagName };
    }

    positionals.push(arg);
  }

  return { kind: "ok", help, version, positionals };
}
