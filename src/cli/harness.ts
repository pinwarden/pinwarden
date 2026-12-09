import { HARNESS_IDS, type HarnessId } from "../core/index.js";
import type { DiscoveryAdapter } from "../discovery/index.js";
import { ALL_ADAPTERS } from "../discovery/index.js";

export const VALID_HARNESSES = new Set<HarnessId>(HARNESS_IDS);

export const HARNESS_LIST = HARNESS_IDS.join(", ");

export function unknownHarnessMessage(value: string): string {
  return `Error: unknown harness "${value}". Expected one of: ${HARNESS_LIST}.\n`;
}

export function resolveHarnessAdapters(
  harnessFlag: string | undefined,
): { ok: true; adapters: readonly DiscoveryAdapter[] } | { ok: false; message: string } {
  if (harnessFlag === undefined) {
    return { ok: true, adapters: ALL_ADAPTERS };
  }
  if (!VALID_HARNESSES.has(harnessFlag as HarnessId)) {
    return { ok: false, message: unknownHarnessMessage(harnessFlag) };
  }
  const target = harnessFlag as HarnessId;
  return { ok: true, adapters: ALL_ADAPTERS.filter((a) => a.harness === target) };
}
