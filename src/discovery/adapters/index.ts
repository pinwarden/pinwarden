import type { DiscoveredItem } from "../../core/index.js";
import type { DiscoveryAdapter, DiscoveryOptions, DiscoveryResult, SourceError } from "../types.js";
import { antigravityAdapter } from "./antigravity.js";
import { claudeCodeAdapter } from "./claude-code.js";
import { codexAdapter } from "./codex.js";
import { cursorAdapter } from "./cursor.js";
import { openclawAdapter } from "./openclaw.js";

export const ALL_ADAPTERS: readonly DiscoveryAdapter[] = [
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
  openclawAdapter,
  antigravityAdapter,
];

export async function discoverAll(
  options: DiscoveryOptions,
  adapters: readonly DiscoveryAdapter[] = ALL_ADAPTERS,
): Promise<DiscoveryResult> {
  const items: DiscoveredItem[] = [];
  const errors: SourceError[] = [];

  for (const adapter of adapters) {
    const res = await adapter.discover(options);
    items.push(...res.items);
    errors.push(...res.errors);
  }

  return { items, errors };
}

export { antigravityAdapter, claudeCodeAdapter, codexAdapter, cursorAdapter, openclawAdapter };
