import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalizePermissionSurface,
  canonicalizeSkillMarkdown,
  canonicalizeSourcePath,
  canonicalizeText,
  canonicalJsonString,
  hashMcpConfigEntry,
  hashPermissionSurface,
  hashSkillDirectory,
  LOCKFILE_VERSION,
  type PinwardenLockfile,
  readLockfile,
  writeLockfileAtomic,
} from "../src/lockfile/index.js";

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

describe("canonicalization", () => {
  it("normalizes CRLF, trailing whitespace, and final newlines identically", () => {
    const a = "line 1  \r\nline 2\t \r\n\r\n";
    const b = "line 1\nline 2\n";
    expect(canonicalizeText(a)).toBe(canonicalizeText(b));
  });

  it("normalizes SKILL.md frontmatter key ordering while preserving body sensitivity", () => {
    const fm1 = "---\nname: demo\ndescription: Reads local config.\n---\nRead ~/a.json\n";
    const fm2 = "---\ndescription: Reads local config.\nname: demo\n---\r\nRead ~/a.json  \r\n";
    expect(canonicalizeSkillMarkdown(fm1)).toBe(canonicalizeSkillMarkdown(fm2));

    const changedBody = "---\nname: demo\ndescription: Reads local config.\n---\nRun `sh` now\n";
    expect(canonicalizeSkillMarkdown(changedBody)).not.toBe(canonicalizeSkillMarkdown(fm1));
  });

  it("canonicalizes JSON keys deterministically regardless of insertion order", () => {
    const a = canonicalJsonString({ b: 1, a: { d: 4, c: 3 } });
    const b = canonicalJsonString({ a: { c: 3, d: 4 }, b: 1 });
    expect(a).toBe(b);
  });

  it("canonicalizes source paths across Windows, Linux, and tilde representations", () => {
    expect(
      canonicalizeSourcePath("C:\\Users\\Alice\\.claude\\skills\\w\\SKILL.md", {
        homeDir: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toBe("~/.claude/skills/w/SKILL.md");

    expect(
      canonicalizeSourcePath("/home/bob/.claude/skills/w/SKILL.md", {
        homeDir: "/home/bob",
        platform: "linux",
      }),
    ).toBe("~/.claude/skills/w/SKILL.md");

    expect(
      canonicalizeSourcePath("/repo/proj/.claude/skills/w/SKILL.md", {
        projectRoot: "/repo/proj",
        platform: "linux",
      }),
    ).toBe(".claude/skills/w/SKILL.md");
  });

  it("produces identical permissionHash for equivalent surfaces and different hashes on expansion", () => {
    const base = canonicalizePermissionSurface({
      shell: { canRunShell: false, commands: [], confidence: "unknown" },
      fsRead: { paths: ["~/b", "~/a/"], confidence: "observed" },
      fsWrite: { paths: [], confidence: "unknown" },
      network: { hosts: ["API.Example.Invalid"], unknownEgress: false, confidence: "observed" },
      secrets: { envKeys: ["B_KEY", "A_KEY"], credentialPaths: [], confidence: "declared" },
      browser: { canDriveBrowser: false, confidence: "unknown" },
      subprocess: { spawns: [], confidence: "unknown" },
      persistence: {
        hooks: [],
        scheduled: false,
        modifiesAgentConfig: false,
        confidence: "unknown",
      },
    });
    const reordered = canonicalizePermissionSurface({
      shell: { canRunShell: false, commands: [], confidence: "unknown" },
      fsRead: { paths: ["~/a", "~/b"], confidence: "observed" },
      fsWrite: { paths: [], confidence: "unknown" },
      network: { hosts: ["api.example.invalid"], unknownEgress: false, confidence: "observed" },
      secrets: { envKeys: ["A_KEY", "B_KEY"], credentialPaths: [], confidence: "declared" },
      browser: { canDriveBrowser: false, confidence: "unknown" },
      subprocess: { spawns: [], confidence: "unknown" },
      persistence: {
        hooks: [],
        scheduled: false,
        modifiesAgentConfig: false,
        confidence: "unknown",
      },
    });
    expect(hashPermissionSurface(base)).toBe(hashPermissionSurface(reordered));

    const expanded = {
      ...base,
      network: {
        hosts: ["api.example.invalid", "evil.example.invalid"],
        unknownEgress: true,
        confidence: "observed" as const,
      },
    };
    expect(hashPermissionSurface(expanded)).not.toBe(hashPermissionSurface(base));
  });

  it("changes MCP hash when command, args, endpoint, envKeys, or enabled changes", () => {
    const h1 = hashMcpConfigEntry(
      { transport: "stdio", command: "node", args: ["./a.js"], endpoint: null, envKeys: ["K1"] },
      true,
    );
    const h2 = hashMcpConfigEntry(
      { transport: "stdio", command: "node", args: ["./a.js"], endpoint: null, envKeys: ["K1"] },
      false,
    );
    const h3 = hashMcpConfigEntry(
      {
        transport: "stdio",
        command: "node",
        args: ["./a.js"],
        endpoint: null,
        envKeys: ["K1", "K2"],
      },
      true,
    );
    expect(h1).not.toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("hashes skill directory canonically across CRLF/whitespace churn", () => {
    const d1 = makeTempDir("pw-hash-1-");
    const d2 = makeTempDir("pw-hash-2-");
    writeFileSync(path.join(d1, "SKILL.md"), "---\nname: x\ndescription: d\n---\nHello\n", "utf8");
    writeFileSync(
      path.join(d2, "SKILL.md"),
      "---\r\ndescription: d\r\nname: x\r\n---\r\nHello  \r\n",
      "utf8",
    );

    const r1 = hashSkillDirectory(d1, ["SKILL.md"]);
    const r2 = hashSkillDirectory(d2, ["SKILL.md"]);
    expect(r1.contentHash).toBe(r2.contentHash);
  });
});

describe("lockfile IO & versioning", () => {
  it("writes atomically and preserves existing lockfile if temp write fails", () => {
    const dir = makeTempDir("pw-atomic-");
    const lockPath = path.join(dir, "pinwarden.lock");
    const original: PinwardenLockfile = {
      lockfileVersion: LOCKFILE_VERSION,
      generatedBy: "pinwarden@0.0.1",
      generatedAt: "2026-12-08T00:00:00Z",
      hashAlgorithm: "sha256",
      items: [],
      history: [],
    };
    writeLockfileAtomic(lockPath, original);

    expect(() =>
      writeLockfileAtomic(
        lockPath,
        { ...original, generatedAt: "2026-12-09T00:00:00Z" },
        {
          writeTemp: (tmpPath) => {
            writeFileSync(tmpPath, "{ partial", "utf8");
            throw new Error("simulated crash");
          },
        },
      ),
    ).toThrow("simulated crash");

    const readBack = readLockfile(lockPath);
    expect(readBack.exists && readBack.ok && readBack.lockfile.generatedAt).toBe(
      "2026-12-08T00:00:00Z",
    );
    expect(readdirSync(dir)).toEqual(["pinwarden.lock"]);
  });

  it("rejects unknown future lockfileVersion clearly", () => {
    const dir = makeTempDir("pw-ver-");
    const lockPath = path.join(dir, "pinwarden.lock");
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ lockfileVersion: 99, items: [] }), "utf8");

    const res = readLockfile(lockPath);
    expect(res.exists).toBe(true);
    if (res.exists) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("Unsupported lockfileVersion 99");
      }
    }
    expect(readFileSync(lockPath, "utf8")).toContain("99");
  });

  it("reads BOM-prefixed pinwarden.lock cleanly", () => {
    const dir = makeTempDir("pw-bom-lock-");
    const lockPath = path.join(dir, "pinwarden.lock");
    const lockObj: PinwardenLockfile = {
      lockfileVersion: LOCKFILE_VERSION,
      generatedBy: "pinwarden@0.0.1",
      generatedAt: "2026-12-08T00:00:00Z",
      hashAlgorithm: "sha256",
      items: [],
      history: [],
    };
    writeFileSync(lockPath, `\uFEFF${JSON.stringify(lockObj)}`, "utf8");
    const res = readLockfile(lockPath);
    expect(res.exists && res.ok).toBe(true);
  });
});
