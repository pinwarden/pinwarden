import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const HARNESS_FIXTURES = path.join(ROOT, "fixtures", "harness");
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

describe("CLI scan --discover-only", () => {
  it("prints human summary with counts and no safety claims", async () => {
    const homeDir = makeTempDir("pw-cli-empty-home-");
    const projectRoot = path.join(HARNESS_FIXTURES, "claude-code");
    const { io, getStdout, getStderr } = createTestIo();

    const code = await run(
      ["scan", "--discover-only", "--project", projectRoot, "--home", homeDir],
      io,
    );

    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");
    const out = getStdout();
    expect(out).toContain("discovery only");
    expect(out).toContain("claude-code  1 skill(s), 2 MCP server(s), 1 disabled");
    expect(out).toContain("weather-helper");
    expect(out).toContain("weather-mcp");
    expect(out).toContain("WEATHER_API_KEY");
    expect(out).not.toContain("REPLACE_ME");
    expect(out.toLowerCase()).not.toContain("malware-free");
  });

  it("outputs deterministic schemaVersion 1 JSON on --json", async () => {
    const homeDir = makeTempDir("pw-cli-json-home-");
    const projectRoot = path.join(HARNESS_FIXTURES, "codex");
    const { io, getStdout, getStderr } = createTestIo();

    const code = await run(
      [
        "scan",
        "--discover-only",
        "--json",
        "--harness",
        "codex",
        "--project",
        projectRoot,
        "--home",
        homeDir,
      ],
      io,
    );

    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");
    const parsed = JSON.parse(getStdout()) as {
      schemaVersion: number;
      command: string;
      mode: string;
      items: Array<{ id: string; harness: string; kind: string; name: string; envKeys?: string[] }>;
      errors: unknown[];
      summary: { total: number; errors: number };
    };

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.command).toBe("scan");
    expect(parsed.mode).toBe("discover-only");
    expect(parsed.errors).toEqual([]);
    expect(parsed.summary).toEqual({ total: 3, errors: 0 });
    expect(parsed.items.map((i) => i.name)).toEqual([
      "disabled-notes-mcp",
      "weather-mcp",
      "weather-helper",
    ]);
    expect(getStdout()).not.toContain("REPLACE_ME");
  });

  it("returns exit 3 on malformed config while reporting other harnesses", async () => {
    const homeDir = makeTempDir("pw-cli-pfail-home-");
    const projectRoot = makeTempDir("pw-cli-pfail-proj-");
    writeFileSync(path.join(projectRoot, ".mcp.json"), "{ bad json,", "utf8");
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(projectRoot, ".cursor"), {
      recursive: true,
    });

    const jsonIo = createTestIo();
    const jsonCode = await run(
      ["scan", "--discover-only", "--json", "--project", projectRoot, "--home", homeDir],
      jsonIo.io,
    );
    expect(jsonCode).toBe(EXIT_CODES.PARTIAL_FAILURE);
    const parsed = JSON.parse(jsonIo.getStdout()) as {
      items: Array<{ harness: string; name: string }>;
      errors: Array<{ harness: string; file: string; message: string }>;
    };
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]?.harness).toBe("claude-code");
    expect(parsed.items.some((i) => i.harness === "cursor")).toBe(true);

    const humanIo = createTestIo();
    const humanCode = await run(
      ["scan", "--discover-only", "--project", projectRoot, "--home", homeDir],
      humanIo.io,
    );
    expect(humanCode).toBe(EXIT_CODES.PARTIAL_FAILURE);
    expect(humanIo.getStdout()).toContain("Source errors (1):");
    expect(humanIo.getStdout()).toContain("claude-code");
  });

  it("returns exit 0 with empty message and empty JSON arrays when nothing is found", async () => {
    const emptyDir = makeTempDir("pw-cli-empty-");
    const humanIo = createTestIo();
    expect(await run(["scan", "--project", emptyDir, "--home", emptyDir], humanIo.io)).toBe(
      EXIT_CODES.CLEAN,
    );
    expect(humanIo.getStdout()).toContain("No skills or MCP servers found.");

    const jsonIo = createTestIo();
    expect(
      await run(["scan", "--json", "--project", emptyDir, "--home", emptyDir], jsonIo.io),
    ).toBe(EXIT_CODES.CLEAN);
    const parsed = JSON.parse(jsonIo.getStdout()) as { items: unknown[]; errors: unknown[] };
    expect(parsed.items).toEqual([]);
    expect(parsed.errors).toEqual([]);
  });

  it("exits 2 on invalid --harness or missing flag value", async () => {
    const badHarness = createTestIo();
    expect(await run(["scan", "--harness", "unknown-tool"], badHarness.io)).toBe(EXIT_CODES.USAGE);
    expect(badHarness.getStdout()).toBe("");
    expect(badHarness.getStderr()).toContain("unknown-tool");

    const missingVal = createTestIo();
    expect(await run(["scan", "--project"], missingVal.io)).toBe(EXIT_CODES.USAGE);
    expect(missingVal.getStdout()).toBe("");
    expect(missingVal.getStderr()).toContain("--project");
  });
});
