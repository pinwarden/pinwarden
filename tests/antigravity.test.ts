import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";
import { antigravityAdapter, discoverAll } from "../src/discovery/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const AGY_FIXTURE = path.join(ROOT, "fixtures", "harness", "antigravity");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestIo(): { io: CliIo; getStdout: () => string; getStderr: () => string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (text) => {
        out += text;
      },
      stderr: (text) => {
        err += text;
      },
      isTty: false,
      now: () => "2026-12-08T12:00:00Z",
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("antigravity harness adapter", () => {
  it("discovers workspace skills and mcp_config.json without leaking env/header values", () => {
    const res = antigravityAdapter.discover({ projectRoot: AGY_FIXTURE });
    expect(res.errors).toEqual([]);
    expect(res.items).toHaveLength(4);

    const skill = res.items.find((i) => i.kind === "skill");
    expect(skill?.name).toBe("weather-helper");
    expect(skill?.scope).toBe("project");

    const remote = res.items.find((i) => i.name === "remote-docs-mcp");
    expect(remote?.configEntry?.endpoint).toBe("https://docs.example.invalid/mcp");
    expect(remote?.enabled).toBe(true);

    const disabled = res.items.find((i) => i.name === "disabled-notes-mcp");
    expect(disabled?.enabled).toBe(false);

    expect(JSON.stringify(res)).not.toContain("REPLACE_ME");
  });

  it("discovers legacy .agent/skills and global ~/.gemini/{config,antigravity,antigravity-cli} scopes", () => {
    const proj = makeTempDir("pw-agy-legacy-proj-");
    const home = makeTempDir("pw-agy-legacy-home-");

    const legacyWsSkill = path.join(proj, ".agent", "skills", "ws-legacy");
    mkdirSync(legacyWsSkill, { recursive: true });
    writeFileSync(
      path.join(legacyWsSkill, "SKILL.md"),
      "---\nname: ws-legacy\n---\nRead ~/a.json\n",
      "utf8",
    );

    const curGlobal = path.join(home, ".gemini", "config", "skills", "g-skill");
    const legGlobal = path.join(home, ".gemini", "antigravity", "skills", "g-skill");
    const cliGlobal = path.join(home, ".gemini", "antigravity-cli", "skills", "cli-skill");
    for (const d of [curGlobal, legGlobal, cliGlobal]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(
        path.join(d, "SKILL.md"),
        `---\nname: ${path.basename(d)}\n---\nRead ~/a.json\n`,
        "utf8",
      );
    }

    mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
    writeFileSync(
      path.join(home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({
        mcpServers: { g_mcp: { command: "node", args: ["./inert.js"], env: { K: "SECRET_VAL" } } },
      }),
      "utf8",
    );

    const res = antigravityAdapter.discover({ projectRoot: proj, homeDir: home });
    expect(res.errors).toEqual([]);
    // 1 legacy ws + 3 global skills (including both g-skill copies) + 1 global mcp
    expect(res.items).toHaveLength(5);
    expect(res.items.filter((i) => i.name === "g-skill")).toHaveLength(2);
    expect(JSON.stringify(res)).not.toContain("SECRET_VAL");
  });

  it("keeps shared .agents/skills items for both antigravity and codex and warns in scan/quarantine", async () => {
    const proj = makeTempDir("pw-agy-shared-");
    const home = makeTempDir("pw-agy-shared-home-");
    cpSync(AGY_FIXTURE, proj, { recursive: true });

    const all = await discoverAll({ projectRoot: proj, homeDir: home });
    const sharedSkills = all.items.filter((i) => i.kind === "skill" && i.name === "weather-helper");
    expect(sharedSkills.map((s) => s.harness).sort()).toEqual(["antigravity", "codex"]);

    const scanIo = createTestIo();
    expect(await run(["scan", "--project", proj, "--home", home], scanIo.io)).toBe(
      EXIT_CODES.CLEAN,
    );
    expect(scanIo.getStdout()).toContain("shared source with:");

    // Quarantining the antigravity entry moves the shared dir and warns about Codex
    const qIo = createTestIo();
    expect(
      await run(
        [
          "quarantine",
          "skill:antigravity:project:weather-helper",
          "--reason",
          "shared check",
          "--project",
          proj,
          "--home",
          home,
        ],
        qIo.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(qIo.getStdout()).toContain("Shared skill directory (.agents/skills)");
  });

  it("isolates malformed mcp_config.json without aborting other harnesses", async () => {
    const proj = makeTempDir("pw-agy-bad-");
    const home = makeTempDir("pw-agy-bad-home-");
    mkdirSync(path.join(proj, ".agents"), { recursive: true });
    writeFileSync(path.join(proj, ".agents", "mcp_config.json"), "{ bad json,", "utf8");

    const all = await discoverAll({ projectRoot: proj, homeDir: home });
    expect(all.errors).toHaveLength(1);
    expect(all.errors[0]?.harness).toBe("antigravity");
  });

  it("round-trips Antigravity MCP quarantine/restore via native disabled flag and preserves secrets", async () => {
    const proj = makeTempDir("pw-agy-q-");
    const home = makeTempDir("pw-agy-q-home-");
    cpSync(AGY_FIXTURE, proj, { recursive: true });
    const mcpPath = path.join(proj, ".agents", "mcp_config.json");

    expect(
      await run(
        [
          "quarantine",
          "remote-docs-mcp",
          "--harness",
          "antigravity",
          "--reason",
          "pause",
          "--project",
          proj,
          "--home",
          home,
        ],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const disabledCfg = JSON.parse(readFileSync(mcpPath, "utf8")) as {
      mcpServers: { "remote-docs-mcp": { disabled?: boolean; headers?: Record<string, string> } };
    };
    expect(disabledCfg.mcpServers["remote-docs-mcp"].disabled).toBe(true);
    expect(disabledCfg.mcpServers["remote-docs-mcp"].headers?.Authorization).toBe(
      "Bearer REPLACE_ME",
    );

    expect(
      await run(
        ["restore", "remote-docs-mcp", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const restoredCfg = JSON.parse(readFileSync(mcpPath, "utf8")) as {
      mcpServers: { "remote-docs-mcp": { disabled?: boolean } };
    };
    expect(restoredCfg.mcpServers["remote-docs-mcp"].disabled).toBe(false);
    expect(existsSync(mcpPath)).toBe(true);
  });

  it("reports Antigravity in doctor (including hooks/legacy notes) and supports init/verify/approve", async () => {
    const proj = makeTempDir("pw-agy-doc-");
    const home = makeTempDir("pw-agy-doc-home-");
    cpSync(AGY_FIXTURE, proj, { recursive: true });

    expect(
      await run(
        ["init", "--harness", "antigravity", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    expect(
      await run(
        ["verify", "--harness", "antigravity", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const docIo = createTestIo();
    expect(
      await run(
        ["doctor", "--harness", "antigravity", "--project", proj, "--home", home],
        docIo.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(docIo.getStdout()).toContain("antigravity  1 skill(s), 3 MCP server(s)");
    expect(docIo.getStdout()).toContain("hooks.json present");
  });
});
