import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type DiscoveryAdapter,
  type DiscoveryResult,
  parseJson5Subset,
  parseStrictJson,
  parseTomlSubset,
} from "../src/discovery/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");

function readFixture(relPath: string): string {
  return readFileSync(path.join(ROOT, "fixtures", relPath), "utf8");
}

describe("parseStrictJson", () => {
  it("parses valid Claude Code and Cursor JSON fixtures", () => {
    const claude = parseStrictJson<{ mcpServers: Record<string, unknown> }>(
      readFixture("harness/claude-code/.mcp.json"),
      ".mcp.json",
    );
    expect(claude.ok).toBe(true);
    if (claude.ok) {
      expect(Object.keys(claude.value.mcpServers)).toEqual(["weather-mcp", "disabled-notes-mcp"]);
    }

    const cursor = parseStrictJson<{ mcpServers: Record<string, unknown> }>(
      readFixture("harness/cursor/.cursor/mcp.json"),
      ".cursor/mcp.json",
    );
    expect(cursor.ok).toBe(true);
  });

  it("rejects trailing commas and comments with file and location info", () => {
    const res = parseStrictJson('{\n  "a": 1,\n}', "bad.json");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.file).toBe("bad.json");
      expect(res.error.line).toBeGreaterThanOrEqual(2);
    }

    const commented = parseStrictJson('{\n  // comment\n  "a": 1\n}', "comment.json");
    expect(commented.ok).toBe(false);
  });
});

describe("parseJson5Subset", () => {
  it("parses the OpenClaw JSON5 fixture", () => {
    const res = parseJson5Subset<{
      skills: {
        load: { extraDirs: string[] };
        entries: Record<string, { enabled: boolean }>;
      };
      mcp: {
        servers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
      };
    }>(readFixture("harness/openclaw/openclaw.json"), "openclaw.json");

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.skills.load.extraDirs).toEqual(["./skills"]);
      expect(res.value.skills.entries["weather-helper"]?.enabled).toBe(true);
      expect(res.value.skills.entries["disabled-notes"]?.enabled).toBe(false);
      expect(res.value.mcp.servers["weather-mcp"]?.command).toBe("node");
    }
  });

  it("supports single quotes, block comments, trailing commas, and URLs in strings", () => {
    const input = `{
      /* block comment */
      endpoint: 'https://weather.example.invalid/mcp',
      tags: ['a', 'b',],
    }`;
    const res = parseJson5Subset<{ endpoint: string; tags: string[] }>(input, "test.json5");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.endpoint).toBe("https://weather.example.invalid/mcp");
      expect(res.value.tags).toEqual(["a", "b"]);
    }
  });

  it("rejects unsupported JSON5 features and duplicate keys with line/column", () => {
    const inf = parseJson5Subset("{\n  x: Infinity\n}", "inf.json5");
    expect(inf.ok).toBe(false);
    if (!inf.ok) {
      expect(inf.error.line).toBe(2);
      expect(inf.error.message).toContain("Unsupported");
    }

    const hex = parseJson5Subset("{\n  x: 0x10\n}", "hex.json5");
    expect(hex.ok).toBe(false);
    if (!hex.ok) {
      expect(hex.error.line).toBe(2);
    }

    const dup = parseJson5Subset("{\n  a: 1,\n  a: 2\n}", "dup.json5");
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.message).toContain("Duplicate key");
    }
  });
});

describe("parseTomlSubset", () => {
  it("parses the Codex TOML fixture", () => {
    const res = parseTomlSubset(readFixture("harness/codex/.codex/config.toml"), "config.toml");
    expect(res.ok).toBe(true);
    if (res.ok) {
      const mcpServers = res.value.mcp_servers as Record<string, Record<string, unknown>>;
      expect(mcpServers["weather-mcp"]?.command).toBe("node");
      expect(mcpServers["weather-mcp"]?.args).toEqual(["./inert-weather-mcp.js"]);
      expect(mcpServers["disabled-notes-mcp"]?.enabled).toBe(false);

      const skills = res.value.skills as { config: Array<{ path: string }> };
      expect(skills.config).toHaveLength(1);
      expect(skills.config[0]?.path).toBe(".agents/skills/weather-helper/SKILL.md");
    }
  });

  it("supports multiline arrays, inline tables, numbers, and multiple array-of-tables", () => {
    const input = `
[mcp_servers.demo]
command = "node"
args = [
  "--flag", # inline comment
  "value",
]
startup_timeout_sec = 15
env = { WEATHER_API_KEY = "REPLACE_ME" }

[[skills.config]]
path = "a/SKILL.md"

[[skills.config]]
path = "b/SKILL.md"
`;
    const res = parseTomlSubset(input, "multi.toml");
    expect(res.ok).toBe(true);
    if (res.ok) {
      const demo = (res.value.mcp_servers as Record<string, Record<string, unknown>>).demo;
      expect(demo?.args).toEqual(["--flag", "value"]);
      expect(demo?.startup_timeout_sec).toBe(15);
      expect(demo?.env).toEqual({ WEATHER_API_KEY: "REPLACE_ME" });
      const skills = res.value.skills as { config: Array<{ path: string }> };
      expect(skills.config.map((c) => c.path)).toEqual(["a/SKILL.md", "b/SKILL.md"]);
    }
  });

  it("rejects malformed lines, duplicate keys/tables, and unsupported syntax with line numbers", () => {
    const badAssign = parseTomlSubset("command\n", "bad.toml");
    expect(badAssign.ok).toBe(false);
    if (!badAssign.ok) {
      expect(badAssign.error.line).toBe(1);
    }

    const dupKey = parseTomlSubset('a = "one"\na = "two"\n', "dup.toml");
    expect(dupKey.ok).toBe(false);
    if (!dupKey.ok) {
      expect(dupKey.error.line).toBe(2);
      expect(dupKey.error.message).toContain("Duplicate key");
    }

    const dupTable = parseTomlSubset("[a]\nx = 1\n[a]\ny = 2\n", "duptable.toml");
    expect(dupTable.ok).toBe(false);
    if (!dupTable.ok) {
      expect(dupTable.error.line).toBe(3);
      expect(dupTable.error.message).toContain("Duplicate table");
    }

    const multilineStr = parseTomlSubset('desc = """hello"""\n', "ml.toml");
    expect(multilineStr.ok).toBe(false);
    if (!multilineStr.ok) {
      expect(multilineStr.error.line).toBe(1);
      expect(multilineStr.error.message).toContain("Unsupported");
    }

    const dateVal = parseTomlSubset("created = 2026-12-08\n", "date.toml");
    expect(dateVal.ok).toBe(false);
    if (!dateVal.ok) {
      expect(dateVal.error.line).toBe(1);
      expect(dateVal.error.message).toContain("Unsupported");
    }
  });
});

describe("parser secret safety", () => {
  it("never leaks secret values in error messages across JSON, JSON5, and TOML", () => {
    const secret = "FAKE_SECRET_VALUE_999";

    const badJson = `{\n  "API_KEY": "${secret}",\n}`;
    const r1 = parseStrictJson(badJson, "secret.json");
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.error.message).not.toContain(secret);
    }

    const badJson5 = `{\n  API_KEY: "${secret}",\n  bad: Infinity\n}`;
    const r2 = parseJson5Subset(badJson5, "secret.json5");
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.error.message).not.toContain(secret);
    }

    const badToml = `[env]\nAPI_KEY = "${secret}"\nbad_line\n`;
    const r3 = parseTomlSubset(badToml, "secret.toml");
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.error.message).not.toContain(secret);
    }
  });
});

describe("DiscoveryAdapter contract", () => {
  it("returns per-file errors alongside valid items without aborting", async () => {
    const fakeAdapter: DiscoveryAdapter = {
      harness: "claude-code",
      discover(options): DiscoveryResult {
        return {
          items: [
            {
              id: "skill:claude-code:weather-helper",
              kind: "skill",
              harness: "claude-code",
              name: "weather-helper",
              source: `${options.projectRoot ?? ""}/.claude/skills/weather-helper`,
            },
          ],
          errors: [
            {
              harness: "claude-code",
              file: `${options.homeDir ?? ""}/.claude.json`,
              message: "Invalid JSON syntax",
              line: 3,
            },
          ],
        };
      },
    };

    const result = await fakeAdapter.discover({
      projectRoot: "/tmp/project",
      homeDir: "/tmp/home",
    });

    expect(result.items).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.file).toBe("/tmp/home/.claude.json");
  });
});
