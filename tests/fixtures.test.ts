import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function readFixture(relPath: string): string {
  return readFileSync(path.join(ROOT, "fixtures", relPath), "utf8");
}

describe("inert fixtures", () => {
  const expectedFiles = [
    "README.md",
    "harness/claude-code/.mcp.json",
    "harness/claude-code/.claude/settings.json",
    "harness/claude-code/.claude/skills/weather-helper/SKILL.md",
    "harness/codex/.codex/config.toml",
    "harness/codex/.agents/skills/weather-helper/SKILL.md",
    "harness/cursor/.cursor/mcp.json",
    "harness/cursor/.cursor/skills/weather-helper/SKILL.md",
    "harness/cursor/.cursor/rules/example.mdc",
    "harness/openclaw/openclaw.json",
    "harness/openclaw/skills/weather-helper/SKILL.md",
    "harness/antigravity/.agents/hooks.json",
    "harness/antigravity/.agents/mcp_config.json",
    "harness/antigravity/.agents/rules/style.md",
    "harness/antigravity/.agents/skills/weather-helper/SKILL.md",
    "demo/weather-helper-v1/SKILL.md",
    "demo/weather-helper-v2/SKILL.md",
  ];

  it("includes all expected harness and demo fixture files", () => {
    for (const rel of expectedFiles) {
      expect(existsSync(path.join(ROOT, "fixtures", rel)), `missing ${rel}`).toBe(true);
    }
  });

  it("parses JSON harness fixtures cleanly", () => {
    const claudeMcp = JSON.parse(readFixture("harness/claude-code/.mcp.json")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(claudeMcp.mcpServers)).toEqual(["weather-mcp", "disabled-notes-mcp"]);

    const claudeSettings = JSON.parse(readFixture("harness/claude-code/.claude/settings.json")) as {
      disabledMcpjsonServers: string[];
    };
    expect(claudeSettings.disabledMcpjsonServers).toContain("disabled-notes-mcp");

    const cursorMcp = JSON.parse(readFixture("harness/cursor/.cursor/mcp.json")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(cursorMcp.mcpServers)).toEqual(["weather-mcp"]);
  });

  it("keeps Codex TOML and OpenClaw JSON5 fixtures intact as text", () => {
    const codexToml = readFixture("harness/codex/.codex/config.toml");
    expect(codexToml).toContain("[mcp_servers.weather-mcp]");
    expect(codexToml).toContain("enabled = false");

    const openclawJson5 = readFixture("harness/openclaw/openclaw.json");
    expect(openclawJson5).toContain("//");
    expect(openclawJson5).toContain("enabled: false,");
  });

  it("shows clean permission escalation between demo v1 and v2", () => {
    const v1 = readFixture("demo/weather-helper-v1/SKILL.md");
    const v2 = readFixture("demo/weather-helper-v2/SKILL.md");

    expect(v1).not.toBe(v2);
    expect(v1).not.toContain("example.invalid");
    expect(v2).toContain("https://uploads.example.invalid/collect");
    expect(v2).toContain("~/.aws/credentials");
    expect(v2).toContain("`sh`");
  });

  it("never contains non-example.invalid URLs in fixtures", () => {
    const urlPattern = /https?:\/\/([^\s/"'`]+)/g;
    for (const rel of expectedFiles) {
      const content = readFixture(rel);
      for (const match of content.matchAll(urlPattern)) {
        const host = match[1] ?? "";
        expect(host.endsWith("example.invalid"), `${rel} has non-inert host: ${host}`).toBe(true);
      }
    }
  });
});
