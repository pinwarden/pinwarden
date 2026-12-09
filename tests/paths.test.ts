import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type Confidence,
  EXIT_CODES,
  isSafeRelativePath,
  normalizePath,
  type PermissionSurface,
  PinwardenError,
  resolveConfigDir,
  tildePath,
} from "../src/core/index.js";
import { inferSkillLayout } from "../src/discovery/index.js";

describe("EXIT_CODES & PinwardenError", () => {
  it("defines frozen contract exit codes", () => {
    expect(Object.isFrozen(EXIT_CODES)).toBe(true);
    expect(EXIT_CODES).toEqual({
      CLEAN: 0,
      DRIFT: 1,
      USAGE: 2,
      PARTIAL_FAILURE: 3,
    });
  });

  it("constructs PinwardenError with default USAGE exit code and preserved cause", () => {
    const cause = new Error("bad json");
    const err = new PinwardenError("config invalid", { cause });
    expect(err.name).toBe("PinwardenError");
    expect(err.exitCode).toBe(EXIT_CODES.USAGE);
    expect(err.cause).toBe(cause);

    const driftErr = new PinwardenError("drift", { exitCode: EXIT_CODES.DRIFT });
    expect(driftErr.exitCode).toBe(1);
  });

  it("requires confidence on browser, subprocess, and persistence permission fields", () => {
    expectTypeOf<PermissionSurface["browser"]["confidence"]>().toEqualTypeOf<Confidence>();
    expectTypeOf<PermissionSurface["subprocess"]["confidence"]>().toEqualTypeOf<Confidence>();
    expectTypeOf<PermissionSurface["persistence"]["confidence"]>().toEqualTypeOf<Confidence>();
  });
});

describe("inferSkillLayout", () => {
  it("maps common skill directory layouts to harness and scope", () => {
    const home = "/home/dev";
    const project = "/work/app";
    expect(
      inferSkillLayout(`${project}/.cursor/skills/demo`, {
        homeDir: home,
        projectRoot: project,
        platform: "linux",
      }),
    ).toEqual({ harness: "cursor", scope: "project" });
    expect(
      inferSkillLayout(`${home}/.openclaw/skills/demo`, {
        homeDir: home,
        projectRoot: project,
        platform: "linux",
      }),
    ).toEqual({ harness: "openclaw", scope: "user" });
    expect(
      inferSkillLayout(`${project}/.agents/skills/demo`, {
        homeDir: home,
        projectRoot: project,
        platform: "linux",
      }),
    ).toEqual({ harness: "codex", scope: "project" });
    expect(
      inferSkillLayout(`${home}/.claude/skills/demo`, {
        homeDir: home,
        projectRoot: project,
        platform: "linux",
      }),
    ).toEqual({ harness: "claude-code", scope: "user" });
  });
});

describe("normalizePath", () => {
  it("normalizes Windows backslashes, drive letters, and mixed separators", () => {
    expect(normalizePath("C:\\Users\\dev\\.claude\\skills\\")).toBe("C:/Users/dev/.claude/skills");
    expect(normalizePath("D:\\Work/pinwarden\\src//core\\")).toBe("D:/Work/pinwarden/src/core");
    expect(normalizePath("C:\\")).toBe("C:/");
  });

  it("normalizes POSIX paths and preserves root", () => {
    expect(normalizePath("/Users/dev//projects/app/")).toBe("/Users/dev/projects/app");
    expect(normalizePath("/")).toBe("/");
  });

  it("preserves UNC leading double-slash while normalizing separators", () => {
    expect(normalizePath("\\\\server\\share\\folder\\")).toBe("//server/share/folder");
    expect(normalizePath("//server/share/")).toBe("//server/share");
  });

  it("handles empty strings and tilde roots", () => {
    expect(normalizePath("")).toBe("");
    expect(normalizePath("   ")).toBe("");
    expect(normalizePath("~")).toBe("~");
    expect(normalizePath("~/")).toBe("~");
  });
});

describe("tildePath", () => {
  it("preserves existing tilde paths and normalizes separators", () => {
    expect(tildePath("~/.ssh/id_ed25519")).toBe("~/.ssh/id_ed25519");
    expect(tildePath("~\\.claude\\skills\\")).toBe("~/.claude/skills");
    expect(tildePath("~")).toBe("~");
  });

  it("replaces Windows home directory case-insensitively", () => {
    const opts = { homeDir: "C:\\Users\\Priya", platform: "win32" as const };
    expect(tildePath("c:\\users\\priya\\.codex\\config.toml", opts)).toBe("~/.codex/config.toml");
    expect(tildePath("C:\\Users\\Priya", opts)).toBe("~");
    expect(tildePath("D:\\Other\\file.txt", opts)).toBe("D:/Other/file.txt");
  });

  it("replaces POSIX home directory case-sensitively", () => {
    const opts = { homeDir: "/home/priya", platform: "linux" as const };
    expect(tildePath("/home/priya/.cursor/mcp.json", opts)).toBe("~/.cursor/mcp.json");
    expect(tildePath("/home/Priya/.cursor/mcp.json", opts)).toBe("/home/Priya/.cursor/mcp.json");
  });
});

describe("resolveConfigDir", () => {
  it("resolves Windows APPDATA or fallback", () => {
    expect(
      resolveConfigDir({
        platform: "win32",
        env: { APPDATA: "C:\\Users\\Priya\\AppData\\Roaming" },
        homeDir: "C:\\Users\\Priya",
      }),
    ).toBe("C:/Users/Priya/AppData/Roaming/pinwarden");

    expect(
      resolveConfigDir({
        platform: "win32",
        env: {},
        homeDir: "C:\\Users\\Priya",
      }),
    ).toBe("C:/Users/Priya/AppData/Roaming/pinwarden");
  });

  it("resolves macOS Application Support and XDG override", () => {
    expect(
      resolveConfigDir({
        platform: "darwin",
        env: {},
        homeDir: "/Users/priya",
      }),
    ).toBe("/Users/priya/Library/Application Support/pinwarden");

    expect(
      resolveConfigDir({
        platform: "darwin",
        env: { XDG_CONFIG_HOME: "/Users/priya/.xdg" },
        homeDir: "/Users/priya",
      }),
    ).toBe("/Users/priya/.xdg/pinwarden");
  });

  it("resolves Linux XDG_CONFIG_HOME or ~/.config", () => {
    expect(
      resolveConfigDir({
        platform: "linux",
        env: {},
        homeDir: "/home/priya",
      }),
    ).toBe("/home/priya/.config/pinwarden");

    expect(
      resolveConfigDir({
        platform: "linux",
        env: { XDG_CONFIG_HOME: "/custom/config/" },
        homeDir: "/home/priya",
      }),
    ).toBe("/custom/config/pinwarden");
  });
});

describe("isSafeRelativePath", () => {
  it("accepts clean relative paths", () => {
    expect(isSafeRelativePath("SKILL.md")).toBe(true);
    expect(isSafeRelativePath("scripts/extract.py")).toBe(true);
    expect(isSafeRelativePath("scripts\\extract.py")).toBe(true);
    expect(isSafeRelativePath("./SKILL.md")).toBe(true);
  });

  it("rejects traversal, absolute paths, drive letters, UNC, tilde, and empty inputs", () => {
    expect(isSafeRelativePath("..")).toBe(false);
    expect(isSafeRelativePath("../secret")).toBe(false);
    expect(isSafeRelativePath("a/../../b")).toBe(false);
    expect(isSafeRelativePath("a\\..\\b")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeRelativePath("C:\\Windows\\win.ini")).toBe(false);
    expect(isSafeRelativePath("C:relative.txt")).toBe(false);
    expect(isSafeRelativePath("\\\\server\\share\\file")).toBe(false);
    expect(isSafeRelativePath("//server/share/file")).toBe(false);
    expect(isSafeRelativePath("~/.ssh/id_rsa")).toBe(false);
    expect(isSafeRelativePath("")).toBe(false);
    expect(isSafeRelativePath("   ")).toBe(false);
    expect(isSafeRelativePath(".")).toBe(false);
    expect(isSafeRelativePath("foo\0bar")).toBe(false);
  });
});
