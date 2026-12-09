import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_ADAPTERS,
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
  discoverAll,
  openclawAdapter,
} from "../src/discovery/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const HARNESS_FIXTURES = path.join(ROOT, "fixtures", "harness");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("harness discovery adapters", () => {
  it("discovers Claude Code skill, enabled MCP, and disabled MCP from fixture", () => {
    const res = claudeCodeAdapter.discover({
      projectRoot: path.join(HARNESS_FIXTURES, "claude-code"),
    });
    expect(res.errors).toEqual([]);
    expect(res.items).toHaveLength(3);

    const skill = res.items.find((i) => i.kind === "skill");
    expect(skill?.name).toBe("weather-helper");
    expect(skill?.scope).toBe("project");
    expect(skill?.skillMeta?.description).toBe("Reads local project weather preferences.");

    const weatherMcp = res.items.find((i) => i.name === "weather-mcp");
    expect(weatherMcp?.enabled).toBe(true);
    expect(weatherMcp?.configEntry?.envKeys).toEqual(["WEATHER_API_KEY"]);

    const disabledMcp = res.items.find((i) => i.name === "disabled-notes-mcp");
    expect(disabledMcp?.enabled).toBe(false);
    expect(JSON.stringify(res)).not.toContain("REPLACE_ME");
  });

  it("discovers Codex skill, MCP server, and disabled (enabled=false) entry from fixture", () => {
    const res = codexAdapter.discover({
      projectRoot: path.join(HARNESS_FIXTURES, "codex"),
    });
    expect(res.errors).toEqual([]);
    expect(res.items).toHaveLength(3);

    const skill = res.items.find((i) => i.kind === "skill");
    expect(skill?.name).toBe("weather-helper");
    expect(skill?.scope).toBe("project");

    const weatherMcp = res.items.find((i) => i.name === "weather-mcp");
    expect(weatherMcp?.configEntry?.command).toBe("node");
    expect(weatherMcp?.configEntry?.envKeys).toEqual(["WEATHER_API_KEY"]);

    const disabledMcp = res.items.find((i) => i.name === "disabled-notes-mcp");
    expect(disabledMcp?.enabled).toBe(false);
    expect(JSON.stringify(res)).not.toContain("REPLACE_ME");
  });

  it("discovers Cursor skill and MCP server from fixture", () => {
    const res = cursorAdapter.discover({
      projectRoot: path.join(HARNESS_FIXTURES, "cursor"),
    });
    expect(res.errors).toEqual([]);
    expect(res.items).toHaveLength(2);

    const skill = res.items.find((i) => i.kind === "skill");
    expect(skill?.name).toBe("weather-helper");
    expect(skill?.scope).toBe("project");

    const weatherMcp = res.items.find((i) => i.name === "weather-mcp");
    expect(weatherMcp?.configEntry?.envKeys).toEqual(["WEATHER_API_KEY"]);
  });

  it("discovers OpenClaw skill and MCP server from JSON5 fixture", () => {
    const home = makeTempDir("pw-openclaw-");
    const openclawHome = path.join(home, ".openclaw");
    cpSync(path.join(HARNESS_FIXTURES, "openclaw"), openclawHome, { recursive: true });

    const res = openclawAdapter.discover({ homeDir: home });
    expect(res.errors).toEqual([]);
    expect(res.items).toHaveLength(2);

    const skill = res.items.find((i) => i.kind === "skill");
    expect(skill?.name).toBe("weather-helper");
    expect(skill?.scope).toBe("user");
    expect(skill?.enabled).toBe(true);

    const weatherMcp = res.items.find((i) => i.name === "weather-mcp");
    expect(weatherMcp?.configEntry?.envKeys).toEqual(["WEATHER_API_KEY"]);
    expect(JSON.stringify(res)).not.toContain("REPLACE_ME");
  });

  it("returns empty results without throwing when folders are missing", async () => {
    const emptyDir = makeTempDir("pw-empty-");
    const res = await discoverAll({ projectRoot: emptyDir, homeDir: emptyDir });
    expect(res.items).toEqual([]);
    expect(res.errors).toEqual([]);
  });

  it("isolates malformed config errors without aborting other harnesses", async () => {
    const projectRoot = makeTempDir("pw-bad-");
    writeFileSync(path.join(projectRoot, ".mcp.json"), "{ invalid json,", "utf8");
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(projectRoot, ".cursor"), {
      recursive: true,
    });

    const res = await discoverAll({ projectRoot }, ALL_ADAPTERS);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.harness).toBe("claude-code");
    expect(res.errors[0]?.file).toContain(".mcp.json");
    expect(res.items.some((i) => i.harness === "cursor" && i.name === "weather-helper")).toBe(true);
  });

  it("keeps duplicate names across project and user scopes with scope tags", () => {
    const projectRoot = makeTempDir("pw-dup-proj-");
    const homeDir = makeTempDir("pw-dup-home-");

    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(projectRoot, ".cursor"), {
      recursive: true,
    });
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(homeDir, ".cursor"), {
      recursive: true,
    });

    const res = cursorAdapter.discover({ projectRoot, homeDir });
    expect(res.errors).toEqual([]);
    const skills = res.items.filter((i) => i.kind === "skill" && i.name === "weather-helper");
    expect(skills).toHaveLength(2);
    expect(skills.map((s) => s.scope).sort()).toEqual(["project", "user"]);
  });

  it("never emits secret values in items or errors", () => {
    const projectRoot = makeTempDir("pw-secret-");
    const secret = "TOP_SECRET_DO_NOT_LEAK";
    mkdirSync(path.join(projectRoot, ".cursor"), { recursive: true });
    writeFileSync(
      path.join(projectRoot, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          demo: {
            command: "node",
            args: ["./inert.js"],
            env: { DEMO_TOKEN: secret },
          },
        },
      }),
      "utf8",
    );

    const res = cursorAdapter.discover({ projectRoot });
    expect(res.items[0]?.configEntry?.envKeys).toEqual(["DEMO_TOKEN"]);
    expect(JSON.stringify(res)).not.toContain(secret);
  });
});
