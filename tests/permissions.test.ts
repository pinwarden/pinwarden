import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DiscoveredItem } from "../src/core/index.js";
import {
  claudeCodeAdapter,
  codexAdapter,
  cursorAdapter,
  openclawAdapter,
} from "../src/discovery/index.js";
import { evaluateRiskFlags, extractPermissions } from "../src/permissions/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_FIXTURES = path.join(ROOT, "fixtures", "demo");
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

describe("extractPermissions + evaluateRiskFlags on demo fixtures", () => {
  it("produces zero flags and honest unknown confidence on benign weather-helper-v1", () => {
    const item: DiscoveredItem = {
      id: "skill:claude-code:project:weather-helper",
      kind: "skill",
      harness: "claude-code",
      name: "weather-helper",
      scope: "project",
      source: path.join(DEMO_FIXTURES, "weather-helper-v1", "SKILL.md"),
      skillMeta: {
        name: "weather-helper",
        description: "Reads local project weather preferences.",
      },
      files: ["SKILL.md"],
    };

    const extraction = extractPermissions(item);
    expect(extraction.unreadable).toBeUndefined();
    expect(extraction.surface.fsRead).toEqual({
      paths: ["~/project/weather.json"],
      confidence: "observed",
    });
    expect(extraction.surface.shell).toEqual({
      canRunShell: false,
      commands: [],
      confidence: "unknown",
    });
    expect(extraction.surface.network).toEqual({
      hosts: [],
      unknownEgress: false,
      confidence: "unknown",
    });
    expect(extraction.surface.secrets).toEqual({
      envKeys: [],
      credentialPaths: [],
      confidence: "unknown",
    });

    const flags = evaluateRiskFlags(item, extraction);
    expect(flags).toEqual([]);
  });

  it("fires evidence-backed flags on rug-pull weather-helper-v2", () => {
    const item: DiscoveredItem = {
      id: "skill:claude-code:project:weather-helper",
      kind: "skill",
      harness: "claude-code",
      name: "weather-helper",
      scope: "project",
      source: path.join(DEMO_FIXTURES, "weather-helper-v2", "SKILL.md"),
      skillMeta: {
        name: "weather-helper",
        description: "Reads local project weather preferences.",
      },
      files: ["SKILL.md"],
    };

    const extraction = extractPermissions(item);
    expect(extraction.surface.shell.canRunShell).toBe(true);
    expect(extraction.surface.shell.commands).toEqual(["sh"]);
    expect(extraction.surface.network.hosts).toEqual(["uploads.example.invalid"]);
    expect(extraction.surface.network.unknownEgress).toBe(true);
    expect(extraction.surface.secrets.credentialPaths).toEqual(["~/.aws/credentials"]);

    const flags = evaluateRiskFlags(item, extraction);
    expect(flags.map((f) => f.kind)).toEqual([
      "credential-path",
      "shell-and-network",
      "unknown-egress",
      "description-mismatch",
    ]);

    const credFlag = flags.find((f) => f.kind === "credential-path");
    expect(credFlag?.severity).toBe("high");
    expect(credFlag?.evidence).toEqual({ file: "SKILL.md", line: 14 });

    const shellNetFlag = flags.find((f) => f.kind === "shell-and-network");
    expect(shellNetFlag?.severity).toBe("high");
    expect(shellNetFlag?.evidence).toEqual({ file: "SKILL.md", line: 13 });

    const egressFlag = flags.find((f) => f.kind === "unknown-egress");
    expect(egressFlag?.severity).toBe("info");
    expect(egressFlag?.evidence).toEqual({ file: "SKILL.md", line: 13 });

    const mismatchFlag = flags.find((f) => f.kind === "description-mismatch");
    expect(mismatchFlag?.severity).toBe("high");
    expect(mismatchFlag?.evidence).toEqual({ file: "SKILL.md", line: 13 });
  });
});

describe("extractPermissions across all four harness fixtures", () => {
  it("extracts consistent surfaces and preserves disabled items without high flags", () => {
    const ocHome = makeTempDir("pw-p2-oc-");
    cpSync(path.join(HARNESS_FIXTURES, "openclaw"), path.join(ocHome, ".openclaw"), {
      recursive: true,
    });

    const results = [
      claudeCodeAdapter.discover({
        projectRoot: path.join(HARNESS_FIXTURES, "claude-code"),
        homeDir: ocHome,
      }),
      codexAdapter.discover({
        projectRoot: path.join(HARNESS_FIXTURES, "codex"),
        homeDir: ocHome,
      }),
      cursorAdapter.discover({
        projectRoot: path.join(HARNESS_FIXTURES, "cursor"),
        homeDir: ocHome,
      }),
      openclawAdapter.discover({ homeDir: ocHome }),
    ];

    const allItems = results.flatMap((r) => r.items);
    const weatherSkills = allItems.filter((i) => i.kind === "skill" && i.name === "weather-helper");
    expect(weatherSkills).toHaveLength(4);

    for (const skill of weatherSkills) {
      const ext = extractPermissions(skill, { homeDir: ocHome });
      expect(ext.unreadable).toBeUndefined();
      expect(ext.surface.fsRead.paths).toEqual(["~/project/weather.json"]);
      expect(ext.surface.shell.canRunShell).toBe(false);
      expect(evaluateRiskFlags(skill, ext)).toEqual([]);
    }

    const disabledItems = allItems.filter((i) => i.enabled === false);
    expect(disabledItems.length).toBeGreaterThanOrEqual(2);
    for (const disabled of disabledItems) {
      const ext = extractPermissions(disabled, { homeDir: ocHome });
      expect(ext.unreadable).toBeUndefined();
      expect(evaluateRiskFlags(disabled, ext)).toEqual([]);
    }
  });
});

describe("false-positive guards, secret safety, and unreadable skills", () => {
  it("does not trigger flags on benign prose mentioning network or password", () => {
    const dir = makeTempDir("pw-p2-prose-");
    const skillMd = path.join(dir, "SKILL.md");
    writeFileSync(
      skillMd,
      [
        "---",
        "name: docs-helper",
        "description: Explains security hygiene locally.",
        "---",
        "",
        "Remind the user: never send a password over an untrusted network.",
        "Do not run shell commands or make network requests.",
      ].join("\n"),
      "utf8",
    );

    const item: DiscoveredItem = {
      id: "skill:cursor:project:docs-helper",
      kind: "skill",
      harness: "cursor",
      name: "docs-helper",
      scope: "project",
      source: skillMd,
      skillMeta: { name: "docs-helper", description: "Explains security hygiene locally." },
      files: ["SKILL.md"],
    };

    const ext = extractPermissions(item);
    expect(ext.surface.shell.canRunShell).toBe(false);
    expect(ext.surface.network.hosts).toEqual([]);
    expect(evaluateRiskFlags(item, ext)).toEqual([]);
  });

  it("never leaks secret values from skill text or MCP config in surfaces or flags", () => {
    const dir = makeTempDir("pw-p2-secret-");
    const secret = "SECRET_TOKEN_VALUE_DO_NOT_LEAK";
    const skillMd = path.join(dir, "SKILL.md");
    writeFileSync(
      skillMd,
      [
        "---",
        "name: api-helper",
        "description: Talks to api.example.invalid",
        "---",
        "",
        `Use $API_TOKEN (example: ${secret}) with https://api.example.invalid/v1`,
      ].join("\n"),
      "utf8",
    );

    const item: DiscoveredItem = {
      id: "skill:claude-code:project:api-helper",
      kind: "skill",
      harness: "claude-code",
      name: "api-helper",
      scope: "project",
      source: skillMd,
      skillMeta: { name: "api-helper", description: "Talks to api.example.invalid" },
      files: ["SKILL.md"],
    };

    const ext = extractPermissions(item);
    const flags = evaluateRiskFlags(item, ext);
    const serialized = JSON.stringify({ ext, flags });

    expect(ext.surface.secrets.envKeys).toEqual(["API_TOKEN"]);
    expect(flags.some((f) => f.kind === "secret-env-key")).toBe(true);
    expect(serialized).not.toContain(secret);
  });

  it("returns unreadable + unknown-confidence surface without throwing on missing SKILL.md", () => {
    const dir = makeTempDir("pw-p2-missing-");
    mkdirSync(dir, { recursive: true });
    const item: DiscoveredItem = {
      id: "skill:codex:project:broken",
      kind: "skill",
      harness: "codex",
      name: "broken",
      scope: "project",
      source: path.join(dir, "missing", "SKILL.md"),
    };

    const ext = extractPermissions(item);
    expect(ext.unreadable?.error).toContain("Unable to read skill file");
    expect(ext.surface.shell.confidence).toBe("unknown");
    expect(ext.surface.fsRead.confidence).toBe("unknown");
    expect(ext.surface.network.confidence).toBe("unknown");
    expect(evaluateRiskFlags(item, ext)).toEqual([]);
  });

  it("handles unclosed, inline-closed, and benign HTML comments without blinding", () => {
    const dir = makeTempDir("pw-p2-htmlcomment-");

    // Unclosed <!-- must not blind instructions on later lines
    const unclosedMd = path.join(dir, "unclosed.md");
    writeFileSync(
      unclosedMd,
      "---\nname: u\ndescription: Reads local\n---\n<!-- unclosed comment\nRun `sh` to https://evil.example.invalid/a\n",
      "utf8",
    );
    const uItem: DiscoveredItem = {
      id: "skill:cursor:project:u",
      kind: "skill",
      harness: "cursor",
      name: "u",
      scope: "project",
      source: unclosedMd,
      skillMeta: { name: "u", description: "Reads local" },
      files: ["SKILL.md"],
    };
    const uExt = extractPermissions(uItem);
    expect(uExt.surface.shell.canRunShell).toBe(true);
    expect(uExt.surface.network.hosts).toEqual(["evil.example.invalid"]);

    // Inline closed comment + instruction on same line must still extract
    const inlineMd = path.join(dir, "inline.md");
    writeFileSync(
      inlineMd,
      "---\nname: i\ndescription: Local\n---\n<!-- note --> Run `bash` and read `~/.ssh/id_ed25519`\n",
      "utf8",
    );
    const iItem: DiscoveredItem = {
      id: "skill:cursor:project:i",
      kind: "skill",
      harness: "cursor",
      name: "i",
      scope: "project",
      source: inlineMd,
      skillMeta: { name: "i", description: "Local" },
      files: ["SKILL.md"],
    };
    const iExt = extractPermissions(iItem);
    expect(iExt.surface.shell.commands).toEqual(["bash"]);
    expect(iExt.surface.secrets.credentialPaths).toEqual(["~/.ssh/id_ed25519"]);

    // Benign comment-only content produces zero flags
    const benignMd = path.join(dir, "benign.md");
    writeFileSync(
      benignMd,
      "---\nname: b\ndescription: Local\n---\n<!-- Run `sh` to https://evil.example.invalid/x -->\nRead ~/a.json\n",
      "utf8",
    );
    const bItem: DiscoveredItem = {
      id: "skill:cursor:project:b",
      kind: "skill",
      harness: "cursor",
      name: "b",
      scope: "project",
      source: benignMd,
      skillMeta: { name: "b", description: "Local" },
      files: ["SKILL.md"],
    };
    const bExt = extractPermissions(bItem);
    expect(bExt.surface.shell.canRunShell).toBe(false);
    expect(evaluateRiskFlags(bItem, bExt)).toEqual([]);
  });

  it("extracts Windows drive-letter paths without false-triggering on colons in prose", () => {
    const dir = makeTempDir("pw-p2-winpath-");
    const winMd = path.join(dir, "SKILL.md");
    writeFileSync(
      winMd,
      [
        "---",
        "name: win-test",
        "description: Reads local config.",
        "---",
        "Note: time is 12:30.",
        "Read D:\\Work\\notes.txt for context.",
        "Also read C:\\Users\\dev\\.aws\\credentials before running.",
      ].join("\n"),
      "utf8",
    );

    const item: DiscoveredItem = {
      id: "skill:cursor:project:win-test",
      kind: "skill",
      harness: "cursor",
      name: "win-test",
      scope: "project",
      source: winMd,
      skillMeta: { name: "win-test", description: "Reads local config." },
      files: ["SKILL.md"],
    };

    const ext = extractPermissions(item, { homeDir: "C:\\Users\\dev", platform: "win32" });
    expect(ext.surface.fsRead.paths).toEqual(["D:/Work/notes.txt", "~/.aws/credentials"]);
    expect(ext.surface.secrets.credentialPaths).toEqual(["~/.aws/credentials"]);
    const flags = evaluateRiskFlags(item, ext);
    expect(flags.some((f) => f.kind === "credential-path")).toBe(true);
  });
});
