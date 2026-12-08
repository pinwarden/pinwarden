import type { DiscoveredItem, Evidence, PermissionSurface, RiskFlag } from "../core/index.js";
import type { SourceError } from "../discovery/index.js";
import type { ExtractionResult } from "./extract.js";

// Strip ANSI escapes and C0/C1 control characters from untrusted discovered text.
const ANSI_AND_CONTROL_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional sanitization of untrusted text
  /[\u001B\u009B][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]|[\u0000-\u001F\u007F-\u009F]/g;

export function sanitizeText(value: string): string {
  return value.replace(ANSI_AND_CONTROL_RE, "");
}

export function escapeHtml(value: string): string {
  return sanitizeText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface AnalyzedItem {
  item: DiscoveredItem;
  extraction: ExtractionResult;
  flags: RiskFlag[];
}

export interface ReportContext {
  version: string;
  items: AnalyzedItem[];
  errors: SourceError[];
  color: boolean;
}

function formatEvidence(ev: Evidence): string {
  if (ev.file !== undefined) {
    return ev.line !== undefined ? `${sanitizeText(ev.file)}:${ev.line}` : sanitizeText(ev.file);
  }
  if (ev.configKey !== undefined) {
    return sanitizeText(ev.configKey);
  }
  return "unspecified";
}

function describeSurfaceLines(
  surface: PermissionSurface,
  unreadable?: { error: string },
): string[] {
  if (unreadable) {
    return [`Unreadable: ${sanitizeText(unreadable.error)}`];
  }

  const lines: string[] = [];

  if (surface.shell.canRunShell) {
    const cmds = surface.shell.commands.map(sanitizeText).join(", ");
    lines.push(`Can run shell commands (${cmds})`);
  } else {
    lines.push("Shell: no evidence found (not a guarantee)");
  }

  if (surface.fsRead.paths.length > 0) {
    lines.push(`Reads: ${surface.fsRead.paths.map(sanitizeText).join(", ")}`);
  }
  if (surface.fsWrite.paths.length > 0) {
    lines.push(`Writes: ${surface.fsWrite.paths.map(sanitizeText).join(", ")}`);
  }
  if (surface.fsRead.paths.length === 0 && surface.fsWrite.paths.length === 0) {
    lines.push("Filesystem: no evidence found (not a guarantee)");
  }

  if (surface.network.hosts.length > 0) {
    lines.push(`Can reach: ${surface.network.hosts.map(sanitizeText).join(", ")}`);
  } else {
    lines.push("Network: no evidence found (not a guarantee)");
  }

  if (surface.secrets.envKeys.length > 0) {
    lines.push(`Env keys: ${surface.secrets.envKeys.map(sanitizeText).join(", ")} (names only)`);
  }
  if (surface.secrets.credentialPaths.length > 0) {
    lines.push(`Credential paths: ${surface.secrets.credentialPaths.map(sanitizeText).join(", ")}`);
  }

  if (surface.browser.canDriveBrowser) {
    lines.push("Can drive a browser session");
  }
  if (surface.subprocess.spawns.length > 0) {
    lines.push(`Starts process: ${surface.subprocess.spawns.map(sanitizeText).join(", ")}`);
  }
  if (
    surface.persistence.hooks.length > 0 ||
    surface.persistence.scheduled ||
    surface.persistence.modifiesAgentConfig
  ) {
    lines.push("Persistence: references hooks, scheduled tasks, or agent config");
  }

  return lines;
}

function countFlagsBySeverity(items: readonly AnalyzedItem[]): {
  high: number;
  medium: number;
  info: number;
} {
  let high = 0;
  let medium = 0;
  let info = 0;
  for (const entry of items) {
    for (const flag of entry.flags) {
      if (flag.severity === "high") high++;
      else if (flag.severity === "medium") medium++;
      else info++;
    }
  }
  return { high, medium, info };
}

function styleHigh(text: string, color: boolean): string {
  return color ? `\u001b[31;1m${text}\u001b[0m` : text;
}

function styleMed(text: string, color: boolean): string {
  return color ? `\u001b[33m${text}\u001b[0m` : text;
}

export function renderTerminalReport(ctx: ReportContext): string {
  const flagCounts = countFlagsBySeverity(ctx.items);
  const lines: string[] = [
    `Pinwarden ${ctx.version} — permission report (local only, nothing executed, nothing uploaded)`,
    `Scanned ${ctx.items.length} item(s): ${flagCounts.high} high, ${flagCounts.medium} medium, ${flagCounts.info} info flag(s), ${ctx.errors.length} source error(s).`,
    "",
  ];

  if (ctx.items.length === 0) {
    lines.push("No skills or MCP servers found.");
  } else {
    const sourceHarnesses = new Map<string, Set<string>>();
    for (const entry of ctx.items) {
      const set = sourceHarnesses.get(entry.item.source) ?? new Set<string>();
      set.add(entry.item.harness);
      sourceHarnesses.set(entry.item.source, set);
    }

    for (const entry of ctx.items) {
      const { item, extraction, flags } = entry;
      const kindLabel = item.kind === "skill" ? "skill" : "mcp";
      const disabledTag = item.enabled === false ? " [disabled]" : "";
      const sharedOthers = [...(sourceHarnesses.get(item.source) ?? [])].filter(
        (h) => h !== item.harness,
      );
      const sharedTag =
        sharedOthers.length > 0 ? ` (shared source with: ${sharedOthers.join(", ")})` : "";
      lines.push(
        `  ${sanitizeText(item.name)}  [${kindLabel}]  ${item.harness} (${item.scope})${disabledTag}${sharedTag}`,
      );
      lines.push(`    source: ${sanitizeText(item.source)}`);

      for (const permLine of describeSurfaceLines(extraction.surface, extraction.unreadable)) {
        lines.push(`    - ${permLine}`);
      }

      if (flags.length === 0) {
        lines.push("    Flags: none");
      } else {
        lines.push("    Flags:");
        for (const flag of flags) {
          const sevTag =
            flag.severity === "high"
              ? styleHigh("[HIGH]", ctx.color)
              : flag.severity === "medium"
                ? styleMed("[MED]", ctx.color)
                : "[INFO]";
          lines.push(
            `      ! ${sevTag} ${sanitizeText(flag.message)} (${formatEvidence(flag.evidence)})`,
          );
        }
      }
      lines.push("");
    }
  }

  if (ctx.errors.length > 0) {
    lines.push(`Source errors (${ctx.errors.length}):`);
    for (const err of ctx.errors) {
      const loc = err.line !== undefined ? `:${err.line}` : "";
      lines.push(
        `  ! ${err.harness} · ${sanitizeText(err.file)}${loc}: ${sanitizeText(err.message)}`,
      );
    }
    lines.push("");
  }

  lines.push("Next: run `pinwarden init` to pin, or `pinwarden approve` to update pins.");
  return `${lines.join("\n")}\n`;
}

export function renderJsonReport(ctx: ReportContext): string {
  const flagCounts = countFlagsBySeverity(ctx.items);
  const payload = {
    schemaVersion: 1,
    command: "scan",
    mode: "report",
    generatedAt: new Date().toISOString(),
    items: ctx.items.map(({ item, extraction, flags }) => ({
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
      ...(extraction.unreadable
        ? { unreadable: { error: sanitizeText(extraction.unreadable.error) } }
        : {}),
      permissions: extraction.surface,
      flags: flags.map((f) => ({
        kind: f.kind,
        severity: f.severity,
        message: sanitizeText(f.message),
        evidence: {
          ...(f.evidence.file !== undefined ? { file: sanitizeText(f.evidence.file) } : {}),
          ...(f.evidence.line !== undefined ? { line: f.evidence.line } : {}),
          ...(f.evidence.configKey !== undefined
            ? { configKey: sanitizeText(f.evidence.configKey) }
            : {}),
        },
      })),
    })),
    errors: ctx.errors.map((err) => ({
      harness: err.harness,
      file: sanitizeText(err.file),
      message: sanitizeText(err.message),
      ...(err.line !== undefined ? { line: err.line } : {}),
      ...(err.column !== undefined ? { column: err.column } : {}),
    })),
    summary: {
      total: ctx.items.length,
      errors: ctx.errors.length,
      flags: flagCounts,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function renderHtmlReport(ctx: ReportContext): string {
  const flagCounts = countFlagsBySeverity(ctx.items);
  const itemCards = ctx.items
    .map(({ item, extraction, flags }) => {
      const permItems = describeSurfaceLines(extraction.surface, extraction.unreadable)
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join("\n          ");

      const flagItems =
        flags.length === 0
          ? `<p class="muted">Flags: none</p>`
          : `<ul class="flags">${flags
              .map(
                (f) =>
                  `<li class="flag-${escapeHtml(f.severity)}"><strong>[${escapeHtml(
                    f.severity.toUpperCase(),
                  )}]</strong> ${escapeHtml(f.message)} <code>(${escapeHtml(
                    formatEvidence(f.evidence),
                  )})</code></li>`,
              )
              .join("\n          ")}</ul>`;

      const disabledBadge = item.enabled === false ? ` <span class="badge">disabled</span>` : "";

      return `      <section class="card">
        <h2>${escapeHtml(item.name)} <span class="meta">${escapeHtml(item.kind)} · ${escapeHtml(
          item.harness,
        )} (${escapeHtml(item.scope)})</span>${disabledBadge}</h2>
        <p class="source"><code>${escapeHtml(item.source)}</code></p>
        <ul>
          ${permItems}
        </ul>
        ${flagItems}
      </section>`;
    })
    .join("\n");

  const errorBlock =
    ctx.errors.length === 0
      ? ""
      : `    <section class="errors">
      <h2>Source errors (${ctx.errors.length})</h2>
      <ul>
        ${ctx.errors
          .map((err) => {
            const loc = err.line !== undefined ? `:${err.line}` : "";
            return `<li>${escapeHtml(err.harness)} · <code>${escapeHtml(
              err.file,
            )}${loc}</code>: ${escapeHtml(err.message)}</li>`;
          })
          .join("\n        ")}
      </ul>
    </section>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Pinwarden Permission Report</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 860px; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; background: #fafafa; }
    header { margin-bottom: 1.5rem; border-bottom: 1px solid #ddd; padding-bottom: 1rem; }
    .meta, .muted, .source { color: #555; font-size: 0.9rem; }
    .card { background: #fff; border: 1px solid #ddd; border-radius: 6px; padding: 1rem 1.25rem; margin-bottom: 1rem; }
    .badge { background: #eee; padding: 0.1rem 0.4rem; border-radius: 4px; font-size: 0.8rem; }
    .flag-high { color: #9b1c1c; }
    .flag-medium { color: #92400e; }
    .flag-info { color: #1e40af; }
    .errors { background: #fff5f5; border: 1px solid #f5c2c7; border-radius: 6px; padding: 1rem; margin-top: 1rem; }
    code { background: #f3f4f6; padding: 0.1rem 0.3rem; border-radius: 3px; }
  </style>
</head>
<body>
  <header>
    <h1>Pinwarden ${escapeHtml(ctx.version)} — Permission Report</h1>
    <p class="meta">Local only, nothing executed, nothing uploaded. Scanned ${ctx.items.length} item(s): ${flagCounts.high} high, ${flagCounts.medium} medium, ${flagCounts.info} info flag(s), ${ctx.errors.length} source error(s).</p>
  </header>
  <main>
${itemCards || '    <p class="muted">No skills or MCP servers found.</p>'}
${errorBlock}
  </main>
  <footer>
    <p class="muted">Next: run <code>pinwarden init</code> to pin, or <code>pinwarden approve</code> to update pins.</p>
  </footer>
</body>
</html>
`;
}
