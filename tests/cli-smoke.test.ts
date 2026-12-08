import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli/args.js";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";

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
  it("parses help, version, and positionals", () => {
    expect(parseArgs(["--help"])).toEqual({
      kind: "ok",
      help: true,
      version: false,
      positionals: [],
    });
    expect(parseArgs(["-v"])).toEqual({
      kind: "ok",
      help: false,
      version: true,
      positionals: [],
    });
    expect(parseArgs(["scan", "--", "--not-a-flag"])).toEqual({
      kind: "ok",
      help: false,
      version: false,
      positionals: ["scan", "--not-a-flag"],
    });
  });

  it("reports unknown flags including --flag=value", () => {
    expect(parseArgs(["--bogus"])).toEqual({ kind: "unknown-flag", flag: "--bogus" });
    expect(parseArgs(["--bogus=1"])).toEqual({ kind: "unknown-flag", flag: "--bogus" });
    expect(parseArgs(["-z"])).toEqual({ kind: "unknown-flag", flag: "-z" });
  });
});

describe("CLI run()", () => {
  it("prints help to stdout and exits 0 on --help and -h", () => {
    for (const flag of ["--help", "-h"]) {
      const { io, getStdout, getStderr } = createTestIo();
      const code = run([flag], io);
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
      expect(out).toContain("not yet implemented");
    }
  });

  it("prints version matching package.json to stdout and exits 0 on --version and -v", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };

    for (const flag of ["--version", "-v"]) {
      const { io, getStdout, getStderr } = createTestIo();
      const code = run([flag], io);
      expect(code).toBe(EXIT_CODES.CLEAN);
      expect(getStderr()).toBe("");
      expect(getStdout().trim()).toBe(`pinwarden ${pkg.version}`);
    }
  });

  it("prints help to stdout and exits 0 when invoked with no args", () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = run([], io);
    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");
    expect(getStdout()).toContain("Usage:");
  });

  it("exits 2 with short error on stderr and empty stdout for unknown flag", () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = run(["--wat"], io);
    expect(code).toBe(EXIT_CODES.USAGE);
    expect(getStdout()).toBe("");
    expect(getStderr()).toContain("--wat");
    expect(getStderr()).toContain("--help");
  });

  it("exits 2 with short error on stderr and empty stdout for unknown command", () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = run(["frobnicate"], io);
    expect(code).toBe(EXIT_CODES.USAGE);
    expect(getStdout()).toBe("");
    expect(getStderr()).toContain("frobnicate");
    expect(getStderr()).toContain("--help");
  });

  it("exits 2 with clear message for known-but-unimplemented command", () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = run(["scan"], io);
    expect(code).toBe(EXIT_CODES.USAGE);
    expect(getStdout()).toBe("");
    expect(getStderr()).toContain("scan");
    expect(getStderr()).toContain("not implemented yet");
  });

  it("handles -- separator sensibly", () => {
    const bareDash = createTestIo();
    expect(run(["--"], bareDash.io)).toBe(EXIT_CODES.CLEAN);
    expect(bareDash.getStdout()).toContain("Usage:");
    expect(bareDash.getStderr()).toBe("");

    const positionalFlag = createTestIo();
    expect(run(["--", "--wat"], positionalFlag.io)).toBe(EXIT_CODES.USAGE);
    expect(positionalFlag.getStdout()).toBe("");
    expect(positionalFlag.getStderr()).toContain("--wat");
  });
});
