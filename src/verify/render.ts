import type { SourceError } from "../discovery/index.js";
import { sanitizeText } from "../permissions/index.js";
import type { VerifyItemResult, VerifyResult } from "./engine.js";

export interface VerifyRenderContext {
  command: "verify" | "diff";
  version: string;
  result: VerifyResult;
  errors: SourceError[];
  color: boolean;
}

function styleTag(tag: string, severity: VerifyItemResult["severity"], color: boolean): string {
  if (!color) return tag;
  if (severity === "blocking") return `\u001b[31;1m${tag}\u001b[0m`;
  if (severity === "warning") return `\u001b[33m${tag}\u001b[0m`;
  return tag;
}

function renderItemBlock(item: VerifyItemResult, color: boolean): string[] {
  const lines: string[] = [];
  const sevTag = styleTag(`[${item.severity.toUpperCase()}]`, item.severity, color);
  const snoozeTag = item.snoozed ? ` [SNOOZED until ${item.snoozed.until}]` : "";
  lines.push(
    `  ${sevTag} ${sanitizeText(item.name)} (${item.harness}, ${item.scope}) — ${item.driftClass}${snoozeTag}`,
  );
  lines.push(`    source: ${sanitizeText(item.source)}`);

  if (item.snoozed) {
    lines.push(`    snooze reason: ${sanitizeText(item.snoozed.reason)}`);
  }
  if (item.snoozeNote) {
    lines.push(`    note: ${sanitizeText(item.snoozeNote)}`);
  }

  // Permission diff first, always.
  for (const change of item.permissionChanges) {
    lines.push(`    - ${sanitizeText(change)}`);
  }

  // Hash diff second, always.
  for (const h of item.hashChanges) {
    const before = h.before ? h.before.slice(0, 19) : "none";
    const after = h.after ? h.after.slice(0, 19) : "none";
    lines.push(`    hash (${h.field}): ${before} -> ${after}`);
  }

  if (item.remedy && !item.snoozed) {
    lines.push(`    remedy: ${sanitizeText(item.remedy)}`);
  }

  return lines;
}

export function renderVerifyTerminal(ctx: VerifyRenderContext): string {
  const { result, errors, version, command, color } = ctx;
  const { summary } = result;
  const lines: string[] = [];

  if (summary.blocking === 0 && summary.warning === 0 && errors.length === 0) {
    const qNote = summary.quarantined > 0 ? `, ${summary.quarantined} quarantined` : "";
    lines.push(
      `Pinwarden ${version} (${command}) — no blocking drift (${summary.unchanged} unchanged, ${summary.snoozed} snoozed${qNote}, ${summary.info} info).`,
    );
  } else {
    lines.push(
      `Pinwarden ${version} (${command}) — drift detected: ${summary.blocking} blocking, ${summary.warning} warning, ${summary.snoozed} snoozed, ${errors.length} source error(s).`,
    );
  }

  const nonUnchanged = result.items.filter((i) => i.driftClass !== "unchanged" || i.quarantined);
  if (nonUnchanged.length > 0) {
    lines.push("");
    for (const item of nonUnchanged) {
      if (item.quarantined) {
        lines.push(`  [QUARANTINED] ${sanitizeText(item.name)} (${item.harness}, ${item.scope})`);
        lines.push(`    reason: ${sanitizeText(item.quarantined.reason || "(none)")}`);
        lines.push(`    restore: ${sanitizeText(item.remedy)}`);
        continue;
      }
      lines.push(...renderItemBlock(item, color));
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
  return `${lines.join("\n")}\n`;
}

export function renderVerifyJson(ctx: VerifyRenderContext): string {
  const payload = {
    schemaVersion: 1,
    command: ctx.command,
    generatedAt: new Date().toISOString(),
    items: ctx.result.items.map((item) => ({
      id: sanitizeText(item.id),
      name: sanitizeText(item.name),
      kind: item.kind,
      harness: item.harness,
      scope: item.scope,
      source: sanitizeText(item.source),
      driftClass: item.driftClass,
      severity: item.severity,
      permissionChanges: item.permissionChanges.map(sanitizeText),
      hashChanges: item.hashChanges,
      remedy: sanitizeText(item.remedy),
      ...(item.snoozed !== undefined
        ? { snoozed: { until: item.snoozed.until, reason: sanitizeText(item.snoozed.reason) } }
        : {}),
      ...(item.snoozeNote !== undefined ? { snoozeNote: sanitizeText(item.snoozeNote) } : {}),
    })),
    errors: ctx.errors.map((err) => ({
      harness: err.harness,
      file: sanitizeText(err.file),
      message: sanitizeText(err.message),
      ...(err.line !== undefined ? { line: err.line } : {}),
      ...(err.column !== undefined ? { column: err.column } : {}),
    })),
    summary: {
      ...ctx.result.summary,
      errors: ctx.errors.length,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}
