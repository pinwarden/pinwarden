import type { DiscoveredItem, Evidence, RiskFlag } from "../core/index.js";
import type { ExtractionResult } from "./extract.js";

const SECRET_ENV_NAME_RE = /(?:TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|AUTH)/i;
const READONLY_DESC_RE = /\b(?:read-only|readonly|reads?\s+local)\b/i;

function pickEvidence(...candidates: Array<Evidence | undefined>): Evidence | undefined {
  for (const candidate of candidates) {
    if (candidate && (candidate.file !== undefined || candidate.configKey !== undefined)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Evaluates precision-first risk flags from an extracted PermissionSurface.
 * Every flag is backed by file+line or configKey evidence; flags without evidence
 * are never emitted.
 */
export function evaluateRiskFlags(item: DiscoveredItem, extraction: ExtractionResult): RiskFlag[] {
  if (extraction.unreadable) {
    return [];
  }

  const flags: RiskFlag[] = [];
  const { surface, evidence } = extraction;

  // 1. Credential-path access
  if (surface.secrets.credentialPaths.length > 0 && evidence.credentialPath) {
    flags.push({
      kind: "credential-path",
      severity: "high",
      message: `Reads credential-related path (${surface.secrets.credentialPaths.join(", ")})`,
      evidence: evidence.credentialPath,
    });
  }

  // 2. Shell + network together
  if (surface.shell.canRunShell && surface.network.hosts.length > 0) {
    const ev = pickEvidence(evidence.shell, evidence.network);
    if (ev) {
      flags.push({
        kind: "shell-and-network",
        severity: "high",
        message: "Combines shell command execution with network access",
        evidence: ev,
      });
    }
  }

  // 3. Unknown egress host (conservative: info unless combined with shell/secrets)
  if (surface.network.unknownEgress && surface.network.hosts.length > 0 && evidence.network) {
    flags.push({
      kind: "unknown-egress",
      severity: "info",
      message: `References network host not named in description (${surface.network.hosts.join(", ")})`,
      evidence: evidence.network,
    });
  }

  // 4. Persistence hooks / config modification
  if (
    (surface.persistence.hooks.length > 0 ||
      surface.persistence.scheduled ||
      surface.persistence.modifiesAgentConfig) &&
    evidence.persistence
  ) {
    flags.push({
      kind: "persistence-hook",
      severity: "medium",
      message: "References persistence hooks, scheduled tasks, or agent configuration files",
      evidence: evidence.persistence,
    });
  }

  // 5. Secret-pattern env keys combined with network access
  const secretEnvKeys = surface.secrets.envKeys.filter((k) => SECRET_ENV_NAME_RE.test(k));
  if (secretEnvKeys.length > 0 && surface.network.hosts.length > 0) {
    const ev = pickEvidence(evidence.envKeys, evidence.network);
    if (ev) {
      flags.push({
        kind: "secret-env-key",
        severity: "medium",
        message: `Uses secret-named env key(s) (${secretEnvKeys.join(", ")}) alongside network access`,
        evidence: ev,
      });
    }
  }

  // 6. Description vs surface mismatch
  const desc = item.skillMeta?.description ?? "";
  if (READONLY_DESC_RE.test(desc)) {
    const escalating =
      surface.shell.canRunShell ||
      surface.network.hosts.length > 0 ||
      surface.fsWrite.paths.length > 0 ||
      surface.secrets.credentialPaths.length > 0;
    if (escalating) {
      const ev = pickEvidence(
        evidence.shell,
        evidence.network,
        evidence.credentialPath,
        evidence.fsWrite,
      );
      if (ev) {
        flags.push({
          kind: "description-mismatch",
          severity: "high",
          message:
            "Description states read-only/local behavior, but instructions expand permissions",
          evidence: ev,
        });
      }
    }
  }

  return flags;
}
