import { escapeHtml, sanitizeText } from "../permissions/index.js";

export const PR_COMMENT_MARKER = "<!-- pinwarden:pr-comment -->";

export interface PrVerifyItem {
  id: string;
  name: string;
  kind: string;
  harness: string;
  scope: string;
  driftClass: string;
  severity: string;
  permissionChanges: string[];
  hashChanges: Array<{ field: string; before?: string | undefined; after?: string | undefined }>;
  remedy: string;
  snoozed?: { until: string; reason: string } | undefined;
  quarantined?: { reason: string; quarantinedAt: string } | undefined;
}

export interface PrVerifyPayload {
  schemaVersion: number;
  command: string;
  items: PrVerifyItem[];
  errors: Array<{ harness: string; file: string; message: string; line?: number | undefined }>;
  summary: {
    total: number;
    unchanged: number;
    drifted: number;
    snoozed: number;
    quarantined?: number | undefined;
    blocking: number;
    warning: number;
    info: number;
    errors: number;
  };
}

function escapeCell(text: string): string {
  return escapeHtml(sanitizeText(text)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Renders a self-contained, link-free sticky PR comment from verify --json output.
 * Permission diffs appear first, followed by remedy commands and short hash diffs.
 */
export function renderPrComment(payload: PrVerifyPayload): string {
  const { summary } = payload;
  const driftedItems = payload.items.filter(
    (i) => i.driftClass !== "unchanged" && !i.snoozed && !i.quarantined,
  );

  if (summary.blocking === 0 && summary.warning === 0 && summary.errors === 0) {
    const qCount = summary.quarantined ?? 0;
    return [
      PR_COMMENT_MARKER,
      "### Pinwarden Verification",
      "",
      `No blocking drift detected (${summary.unchanged} unchanged, ${summary.snoozed} snoozed, ${qCount} quarantined, ${summary.info} info).`,
      "",
    ].join("\n");
  }

  const lines: string[] = [
    PR_COMMENT_MARKER,
    "### Pinwarden Drift Detected",
    "",
    `Found **${summary.blocking} blocking** and **${summary.warning} warning** change(s) (${summary.errors} source error(s)).`,
    "",
  ];

  if (driftedItems.length > 0) {
    lines.push("| Item | Harness | Drift Class | Permission Diff |", "|---|---|---|---|");
    for (const item of driftedItems) {
      const diffText =
        item.permissionChanges.length > 0
          ? item.permissionChanges.map(escapeCell).join("; ")
          : "Content changed";
      lines.push(
        `| \`${escapeCell(item.name)}\` | ${escapeCell(item.harness)} (${escapeCell(item.scope)}) | \`${escapeCell(item.driftClass)}\` | ${diffText} |`,
      );
    }
    lines.push("");

    lines.push("**Remedies:**");
    for (const item of driftedItems) {
      if (item.remedy) {
        lines.push(`- \`${escapeCell(item.name)}\`: \`${escapeCell(item.remedy)}\``);
      }
    }
    lines.push("");

    const withHashes = driftedItems.filter((i) => i.hashChanges.length > 0);
    if (withHashes.length > 0) {
      lines.push("<details><summary>Hash diffs</summary>", "");
      for (const item of withHashes) {
        for (const h of item.hashChanges) {
          const before = h.before ? h.before.slice(0, 19) : "none";
          const after = h.after ? h.after.slice(0, 19) : "none";
          lines.push(
            `- \`${escapeCell(item.name)}\` (${escapeCell(h.field)}): \`${escapeCell(before)}\` -> \`${escapeCell(after)}\``,
          );
        }
      }
      lines.push("", "</details>", "");
    }
  }

  if (payload.errors.length > 0) {
    lines.push("**Source errors:**");
    for (const err of payload.errors) {
      const loc = err.line !== undefined ? `:${err.line}` : "";
      lines.push(
        `- ${escapeCell(err.harness)} (\`${escapeCell(err.file)}${loc}\`): ${escapeCell(err.message)}`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

export interface UpsertCommentOptions {
  apiBaseUrl?: string | undefined;
  owner: string;
  repo: string;
  prNumber: number;
  token: string;
  body: string;
  fetchImpl?: typeof fetch | undefined;
}

export interface UpsertCommentResult {
  action: "created" | "updated";
  commentId: number;
}

/**
 * Creates or updates the single sticky Pinwarden PR comment identified by
 * `PR_COMMENT_MARKER`. Accepts an injectable `fetchImpl` for offline testing.
 */
export async function upsertStickyPrComment(
  options: UpsertCommentOptions,
): Promise<UpsertCommentResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${options.token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "pinwarden-action",
  };

  const listUrl = `${baseUrl}/repos/${options.owner}/${options.repo}/issues/${options.prNumber}/comments?per_page=100`;
  const listRes = await fetchFn(listUrl, { method: "GET", headers });
  if (!listRes.ok) {
    throw new Error(`GitHub list comments failed with HTTP ${listRes.status}`);
  }

  const comments = (await listRes.json()) as Array<{ id: number; body?: string }>;
  const existing = comments.find(
    (c) => typeof c.body === "string" && c.body.includes(PR_COMMENT_MARKER),
  );

  if (existing) {
    const patchUrl = `${baseUrl}/repos/${options.owner}/${options.repo}/issues/comments/${existing.id}`;
    const patchRes = await fetchFn(patchUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ body: options.body }),
    });
    if (!patchRes.ok) {
      throw new Error(`GitHub update comment failed with HTTP ${patchRes.status}`);
    }
    return { action: "updated", commentId: existing.id };
  }

  const createUrl = `${baseUrl}/repos/${options.owner}/${options.repo}/issues/${options.prNumber}/comments`;
  const createRes = await fetchFn(createUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ body: options.body }),
  });
  if (!createRes.ok) {
    throw new Error(`GitHub create comment failed with HTTP ${createRes.status}`);
  }
  const created = (await createRes.json()) as { id: number };
  return { action: "created", commentId: created.id };
}
