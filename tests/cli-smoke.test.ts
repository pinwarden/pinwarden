import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli/args.js";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";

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

describe("parseArgs", () => {
  it("parses help, version, scan flags, and positionals", () => {
    expect(parseArgs(["--help"])).toEqual({
      kind: "ok",
      flags: {
        help: true,
        version: false,
        discoverOnly: false,
        json: false,
        noColor: false,
        force: false,
        yes: false,
        allowContentChange: false,
        keep: false,
      },
      positionals: [],
    });
    expect(parseArgs(["-v"])).toEqual({
      kind: "ok",
      flags: {
        help: false,
        version: true,
        discoverOnly: false,
        json: false,
        noColor: false,
        force: false,
        yes: false,
        allowContentChange: false,
        keep: false,
      },
      positionals: [],
    });
    expect(parseArgs(["scan", "--discover-only", "--json", "--harness", "codex"])).toEqual({
      kind: "ok",
      flags: {
        help: false,
        version: false,
        discoverOnly: true,
        json: true,
        noColor: false,
        force: false,
        yes: false,
        allowContentChange: false,
        keep: false,
        harness: "codex",
      },
      positionals: ["scan"],
    });
    expect(parseArgs(["scan", "--", "--not-a-flag"])).toEqual({
      kind: "ok",
      flags: {
        help: false,
        version: false,
        discoverOnly: false,
        json: false,
        noColor: false,
        force: false,
        yes: false,
        allowContentChange: false,
        keep: false,
      },
      positionals: ["scan", "--not-a-flag"],
    });
  });

  it("reports unknown flags and missing flag values", () => {
    expect(parseArgs(["--bogus"])).toEqual({ kind: "unknown-flag", flag: "--bogus" });
    expect(parseArgs(["--bogus=1"])).toEqual({ kind: "unknown-flag", flag: "--bogus" });
    expect(parseArgs(["-z"])).toEqual({ kind: "unknown-flag", flag: "-z" });
    expect(parseArgs(["scan", "--harness"])).toEqual({ kind: "missing-value", flag: "--harness" });
    expect(parseArgs(["scan", "--project="])).toEqual({ kind: "missing-value", flag: "--project" });
  });
});

describe("CLI run()", () => {
  it("prints help to stdout and exits 0 on --help and -h", async () => {
    for (const flag of ["--help", "-h"]) {
      const { io, getStdout, getStderr } = createTestIo();
      const code = await run([flag], io);
      expect(code).toBe(EXIT_CODES.CLEAN);
      expect(getStderr()).toBe("");
      const out = getStdout();
      expect(out).toContain("Usage:");
      for (const cmd of [
        "init",
        "scan",
        "approve",
        "verify",
        "diff",
        "quarantine",
        "restore",
        "doctor",
        "update",
      ]) {
        expect(out).toContain(cmd);
      }
      expect(out).toContain("no-op when already current");
    }
  });

  it("prints version matching package.json to stdout and exits 0 on --version and -v", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };

    for (const flag of ["--version", "-v"]) {
      const { io, getStdout, getStderr } = createTestIo();
      const code = await run([flag], io);
      expect(code).toBe(EXIT_CODES.CLEAN);
      expect(getStderr()).toBe("");
      expect(getStdout().trim()).toBe(`pinwarden ${pkg.version}`);
    }
  });

  it("prints help to stdout and exits 0 when invoked with no args", async () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = await run([], io);
    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");
    expect(getStdout()).toContain("Usage:");
  });

  it("exits 2 with short error on stderr and empty stdout for unknown flag", async () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = await run(["--wat"], io);
    expect(code).toBe(EXIT_CODES.USAGE);
    expect(getStdout()).toBe("");
    expect(getStderr()).toContain("--wat");
    expect(getStderr()).toContain("--help");
  });

  it("exits 2 with short error on stderr and empty stdout for unknown command", async () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = await run(["frobnicate"], io);
    expect(code).toBe(EXIT_CODES.USAGE);
    expect(getStdout()).toBe("");
    expect(getStderr()).toContain("frobnicate");
    expect(getStderr()).toContain("--help");
  });

  it("runs update as a successful no-op when lockfile is current, or usage when missing", async () => {
    const missing = createTestIo();
    expect(await run(["update", "--project", makeTempDir("pw-upd-missing-")], missing.io)).toBe(
      EXIT_CODES.USAGE,
    );
    expect(missing.getStderr()).toContain("no lockfile");

    const proj = makeTempDir("pw-upd-ok-");
    const home = makeTempDir("pw-upd-ok-home-");
    mkdirSync(path.join(proj, ".cursor", "skills", "demo"), { recursive: true });
    writeFileSync(
      path.join(proj, ".cursor", "skills", "demo", "SKILL.md"),
      "---\nname: demo\n---\nRead local notes.\n",
      "utf8",
    );
    expect(await run(["init", "--yes", "--project", proj, "--home", home], createTestIo().io)).toBe(
      EXIT_CODES.CLEAN,
    );

    const { io, getStdout, getStderr } = createTestIo();
    const code = await run(["update", "--project", proj], io);
    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");
    expect(getStdout()).toContain("already at lockfileVersion");
  });

  it("handles -- separator sensibly", async () => {
    const bareDash = createTestIo();
    expect(await run(["--"], bareDash.io)).toBe(EXIT_CODES.CLEAN);
    expect(bareDash.getStdout()).toContain("Usage:");
    expect(bareDash.getStderr()).toBe("");

    const positionalFlag = createTestIo();
    expect(await run(["--", "--wat"], positionalFlag.io)).toBe(EXIT_CODES.USAGE);
    expect(positionalFlag.getStdout()).toBe("");
    expect(positionalFlag.getStderr()).toContain("--wat");
  });

  it("rejects unsupported flags per command with exit 2 instead of ignoring them", async () => {
    const restoreHarness = createTestIo();
    expect(await run(["restore", "x", "--harness", "cursor"], restoreHarness.io)).toBe(
      EXIT_CODES.USAGE,
    );
    expect(restoreHarness.getStderr()).toContain("--harness");

    const scanScope = createTestIo();
    expect(await run(["scan", "--scope", "project"], scanScope.io)).toBe(EXIT_CODES.USAGE);
    expect(scanScope.getStderr()).toContain("--scope");

    const verifyForce = createTestIo();
    expect(await run(["verify", "--force"], verifyForce.io)).toBe(EXIT_CODES.USAGE);
    expect(verifyForce.getStderr()).toContain("--force");
  });
});
