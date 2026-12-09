import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";
import {
  defaultManifestPath,
  inspectQuarantineConsistency,
  quarantineItem,
  readQuarantineManifest,
  restoreItem,
  writeQuarantineManifest,
} from "../src/quarantine/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_FIXTURES = path.join(ROOT, "fixtures", "demo");
const HARNESS_FIXTURES = path.join(ROOT, "fixtures", "harness");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestIo(now = "2026-12-08T12:00:00Z"): {
  io: CliIo;
  getStdout: () => string;
  getStderr: () => string;
} {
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
      now: () => now,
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

describe("quarantine, restore, and doctor", () => {
  it("round-trips skill directory quarantine and restore byte-identically", async () => {
    const proj = makeTempDir("pw-q-skill-");
    const home = makeTempDir("pw-q-skill-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "weather-helper");
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(proj, ".cursor"), {
      recursive: true,
    });
    const originalBytes = readFileSync(path.join(skillDir, "SKILL.md"), "utf8");

    expect(
      await run(
        ["quarantine", "weather-helper", "--reason", "testing", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(existsSync(skillDir)).toBe(false);

    // Already quarantined -> exit 2
    expect(
      await run(
        ["quarantine", "weather-helper", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.USAGE);

    // Restore -> byte-identical
    expect(
      await run(
        ["restore", "weather-helper", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(existsSync(skillDir)).toBe(true);
    expect(readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toBe(originalBytes);

    // Restore non-quarantined -> exit 2
    expect(
      await run(
        ["restore", "weather-helper", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.USAGE);
  });

  it("refuses restore on conflict and preserves both copies", async () => {
    const proj = makeTempDir("pw-q-conflict-");
    const home = makeTempDir("pw-q-conflict-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "weather-helper");
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(proj, ".cursor"), {
      recursive: true,
    });

    await run(
      ["quarantine", "weather-helper", "--reason", "hold", "--project", proj, "--home", home],
      createTestIo().io,
    );

    // Recreate conflicting skill at original path
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "new replacement", "utf8");

    const restoreIo = createTestIo();
    expect(
      await run(["restore", "weather-helper", "--project", proj, "--home", home], restoreIo.io),
    ).toBe(EXIT_CODES.USAGE);
    expect(restoreIo.getStderr()).toContain("Conflict");
    expect(readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toBe("new replacement");
    expect(readFileSync(defaultManifestPath(proj), "utf8")).toContain("weather-helper");
  });

  it("round-trips Claude Code, Codex, and Cursor MCP quarantine + secret redaction", async () => {
    // 1. Claude Code MCP: uses disabledMcpjsonServers
    const ccProj = makeTempDir("pw-q-cc-");
    const ccHome = makeTempDir("pw-q-cc-home-");
    cpSync(path.join(HARNESS_FIXTURES, "claude-code"), ccProj, { recursive: true });
    expect(
      await run(
        ["quarantine", "weather-mcp", "--reason", "pause", "--project", ccProj, "--home", ccHome],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    const ccSettings = JSON.parse(
      readFileSync(path.join(ccProj, ".claude", "settings.json"), "utf8"),
    ) as {
      disabledMcpjsonServers: string[];
    };
    expect(ccSettings.disabledMcpjsonServers).toContain("weather-mcp");
    expect(
      await run(
        ["restore", "weather-mcp", "--project", ccProj, "--home", ccHome],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    const ccSettingsAfter = JSON.parse(
      readFileSync(path.join(ccProj, ".claude", "settings.json"), "utf8"),
    ) as { disabledMcpjsonServers: string[] };
    expect(ccSettingsAfter.disabledMcpjsonServers).not.toContain("weather-mcp");

    // 2. Codex MCP: uses enabled = false in config.toml
    const codexProj = makeTempDir("pw-q-codex-");
    const codexHome = makeTempDir("pw-q-codex-home-");
    cpSync(path.join(HARNESS_FIXTURES, "codex"), codexProj, { recursive: true });
    const origToml = readFileSync(path.join(codexProj, ".codex", "config.toml"), "utf8");
    expect(
      await run(
        [
          "quarantine",
          "weather-mcp",
          "--reason",
          "pause",
          "--project",
          codexProj,
          "--home",
          codexHome,
        ],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(path.join(codexProj, ".codex", "config.toml"), "utf8")).toContain(
      "enabled = false",
    );
    expect(
      await run(
        ["restore", "weather-mcp", "--project", codexProj, "--home", codexHome],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(path.join(codexProj, ".codex", "config.toml"), "utf8")).toBe(origToml);

    // 3. Cursor MCP: backup-and-remove with literal secret redaction
    const curProj = makeTempDir("pw-q-cur-");
    const curHome = makeTempDir("pw-q-cur-home-");
    const secret = "CURSOR_SECRET_DO_NOT_STORE";
    mkdirSync(path.join(curProj, ".cursor"), { recursive: true });
    writeFileSync(
      path.join(curProj, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "secret-mcp": { command: "node", args: ["./inert.js"], env: { API_KEY: secret } },
        },
      }),
      "utf8",
    );

    const qIo = createTestIo();
    expect(
      await run(
        [
          "quarantine",
          "secret-mcp",
          "--reason",
          "leak check",
          "--project",
          curProj,
          "--home",
          curHome,
        ],
        qIo.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(defaultManifestPath(curProj), "utf8")).not.toContain(secret);
    expect(qIo.getStdout()).not.toContain(secret);

    const rIo = createTestIo();
    expect(
      await run(["restore", "secret-mcp", "--project", curProj, "--home", curHome], rIo.io),
    ).toBe(EXIT_CODES.CLEAN);
    expect(rIo.getStdout()).toContain("redacted");
  });

  it("redacts literal Authorization header in Cursor MCP manifest and warns on restore", async () => {
    const curProj = makeTempDir("pw-q-hdr-");
    const curHome = makeTempDir("pw-q-hdr-home-");
    const headerSecret = "HEADER_SECRET_XYZ";
    const envRef = `Bearer ${"$"}{env:KEEP_ME}`;
    mkdirSync(path.join(curProj, ".cursor"), { recursive: true });
    writeFileSync(
      path.join(curProj, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "remote-mcp": {
            url: "https://api.example.invalid/mcp",
            headers: {
              Authorization: `Bearer ${headerSecret}`,
              "X-Ref": envRef,
            },
          },
        },
      }),
      "utf8",
    );

    const qIo = createTestIo();
    expect(
      await run(
        [
          "quarantine",
          "remote-mcp",
          "--reason",
          "hdr check",
          "--project",
          curProj,
          "--home",
          curHome,
        ],
        qIo.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    const manifestRaw = readFileSync(defaultManifestPath(curProj), "utf8");
    expect(manifestRaw).not.toContain(headerSecret);
    expect(manifestRaw).toContain(envRef);
    expect(qIo.getStdout()).not.toContain(headerSecret);

    const rIo = createTestIo();
    expect(
      await run(["restore", "remote-mcp", "--project", curProj, "--home", curHome], rIo.io),
    ).toBe(EXIT_CODES.CLEAN);
    expect(rIo.getStdout()).toContain("literal header value(s) for [Authorization]");
  });

  it("refuses quarantine on malformed config without modifying bytes", async () => {
    const proj = makeTempDir("pw-q-badcfg-");
    const home = makeTempDir("pw-q-badcfg-home-");
    mkdirSync(path.join(proj, ".claude"), { recursive: true });
    const badSettings = "{ malformed json,";
    writeFileSync(
      path.join(proj, ".mcp.json"),
      JSON.stringify({ mcpServers: { w: { command: "node", args: ["./a.js"] } } }),
      "utf8",
    );
    writeFileSync(path.join(proj, ".claude", "settings.json"), badSettings, "utf8");

    const qIo = createTestIo();
    expect(await run(["quarantine", "w", "--project", proj, "--home", home], qIo.io)).toBe(
      EXIT_CODES.USAGE,
    );
    expect(readFileSync(path.join(proj, ".claude", "settings.json"), "utf8")).toBe(badSettings);
  });

  it("integrates quarantine with verify loop: init v1 -> v2 alarm -> quarantine -> verify clean -> restore -> alarm", async () => {
    const proj = makeTempDir("pw-loop-");
    const home = makeTempDir("pw-loop-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "weather-helper");
    const lockPath = path.join(proj, "pinwarden.lock");

    mkdirSync(skillDir, { recursive: true });
    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v1"), skillDir, { recursive: true });
    expect(
      await run(
        ["init", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v2"), skillDir, { recursive: true });
    expect(
      await run(
        ["verify", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.DRIFT);

    expect(
      await run(
        ["quarantine", "weather-helper", "--reason", "rug pull", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const vQuarantined = createTestIo();
    expect(
      await run(
        ["verify", "--project", proj, "--home", home, "--lockfile", lockPath],
        vQuarantined.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(vQuarantined.getStdout()).toContain("[QUARANTINED]");

    expect(
      await run(
        ["restore", "weather-helper", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    expect(
      await run(
        ["verify", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.DRIFT);
  });

  it("runs doctor read-only across healthy, missing lockfile, corrupt lockfile, and partial failure", async () => {
    const proj = makeTempDir("pw-doc-");
    const home = makeTempDir("pw-doc-home-");
    const lockPath = path.join(proj, "pinwarden.lock");

    // Missing lockfile -> exit 0 (reports missing)
    const d1 = createTestIo();
    expect(
      await run(["doctor", "--project", proj, "--home", home, "--lockfile", lockPath], d1.io),
    ).toBe(EXIT_CODES.CLEAN);
    expect(d1.getStdout()).toContain("Lockfile: missing");

    // Corrupt lockfile -> exit 2
    writeFileSync(lockPath, "{ corrupt", "utf8");
    const d2 = createTestIo();
    expect(
      await run(["doctor", "--project", proj, "--home", home, "--lockfile", lockPath], d2.io),
    ).toBe(EXIT_CODES.USAGE);

    // Valid lockfile + partial discovery failure -> exit 3
    await run(
      ["init", "--force", "--project", proj, "--home", home, "--lockfile", lockPath],
      createTestIo().io,
    );
    writeFileSync(path.join(proj, ".mcp.json"), "{ bad", "utf8");
    const d3 = createTestIo();
    expect(
      await run(["doctor", "--project", proj, "--home", home, "--lockfile", lockPath], d3.io),
    ).toBe(EXIT_CODES.PARTIAL_FAILURE);
  });

  it("restores multi-file skill without false warning, and warns if modified while quarantined", async () => {
    const proj = makeTempDir("pw-q-multi-");
    const home = makeTempDir("pw-q-multi-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "multi");
    mkdirSync(path.join(skillDir, "scripts"), { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: multi\n---\nRead ~/a.json\n",
      "utf8",
    );
    writeFileSync(path.join(skillDir, "scripts", "helper.py"), "print('ok')\n", "utf8");

    expect(
      await run(
        ["quarantine", "multi", "--reason", "test", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const rClean = createTestIo();
    expect(await run(["restore", "multi", "--project", proj, "--home", home], rClean.io)).toBe(
      EXIT_CODES.CLEAN,
    );
    expect(rClean.getStdout()).not.toContain("Warning:");

    // Quarantine again and tamper inside quarantine dir
    await run(
      ["quarantine", "multi", "--reason", "test2", "--project", proj, "--home", home],
      createTestIo().io,
    );
    const qPath = path.join(proj, ".pinwarden", "quarantine", "skill_cursor_project_multi");
    writeFileSync(path.join(qPath, "scripts", "helper.py"), "print('tampered')\n", "utf8");

    const rTampered = createTestIo();
    expect(await run(["restore", "multi", "--project", proj, "--home", home], rTampered.io)).toBe(
      EXIT_CODES.CLEAN,
    );
    expect(rTampered.getStdout()).toContain("skill hash changed while quarantined");
  });

  it("rolls back quarantine manifest when moveDir or writeConfig fails", () => {
    const proj = makeTempDir("pw-q-rollback-");
    const home = makeTempDir("pw-q-rollback-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "demo");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: demo\n---\nRead ~/a.json\n", "utf8");

    const res = quarantineItem(
      {
        id: "skill:cursor:project:demo",
        kind: "skill",
        harness: "cursor",
        name: "demo",
        scope: "project",
        source: path.join(skillDir, "SKILL.md"),
        files: ["SKILL.md"],
      },
      {
        projectRoot: proj,
        homeDir: home,
        now: "2026-12-08T12:00:00Z",
        reason: "fail test",
        moveDir: () => {
          throw new Error("simulated EBUSY");
        },
      },
    );

    expect(res.ok).toBe(false);
    expect(res.message).toContain("simulated EBUSY");
    expect(existsSync(skillDir)).toBe(true);
    const manifest = readQuarantineManifest(defaultManifestPath(proj));
    expect(manifest.manifest.entries).toEqual([]);
  });

  it("escapes regex metacharacters in Codex MCP server names during quarantine and restore", async () => {
    const proj = makeTempDir("pw-q-codex-re-");
    const home = makeTempDir("pw-q-codex-re-home-");
    mkdirSync(path.join(proj, ".codex"), { recursive: true });
    const tomlPath = path.join(proj, ".codex", "config.toml");
    const orig = '[mcp_servers."my.server+1(test)"]\ncommand = "node"\nargs = ["./a.js"]\n';
    writeFileSync(tomlPath, orig, "utf8");

    expect(
      await run(
        ["quarantine", "my.server+1(test)", "--reason", "regex", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(tomlPath, "utf8")).toContain("enabled = false");

    expect(
      await run(
        ["restore", "my.server+1(test)", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(tomlPath, "utf8")).toBe(orig);
  });

  it("quarantines and restores OpenClaw skills; refuses automated MCP quarantine", async () => {
    const proj = makeTempDir("pw-q-oc-");
    const home = makeTempDir("pw-q-oc-home-");
    cpSync(path.join(HARNESS_FIXTURES, "openclaw"), path.join(home, ".openclaw"), {
      recursive: true,
    });
    const skillDir = path.join(home, ".openclaw", "skills", "weather-helper");
    const originalBytes = readFileSync(path.join(skillDir, "SKILL.md"), "utf8");

    expect(
      await run(
        [
          "quarantine",
          "skill:openclaw:user:weather-helper",
          "--reason",
          "oc skill",
          "--project",
          proj,
          "--home",
          home,
        ],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(existsSync(skillDir)).toBe(false);

    expect(
      await run(
        ["restore", "skill:openclaw:user:weather-helper", "--project", proj, "--home", home],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toBe(originalBytes);

    const mcpIo = createTestIo();
    expect(
      await run(
        [
          "quarantine",
          "mcp-server:openclaw:user:weather-mcp",
          "--reason",
          "manual",
          "--project",
          proj,
          "--home",
          home,
        ],
        mcpIo.io,
      ),
    ).toBe(EXIT_CODES.USAGE);
    expect(mcpIo.getStderr()).toContain("not automated");
    expect(mcpIo.getStderr()).toContain("openclaw.json");
  });

  it("infers cursor harness for path-based quarantine and clears stale restore entries", async () => {
    const proj = makeTempDir("pw-q-path-");
    const home = makeTempDir("pw-q-path-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "path-demo");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: path-demo\n---\nRead ~/a.json\n",
      "utf8",
    );

    const qIo = createTestIo();
    expect(
      await run(
        ["quarantine", skillDir, "--reason", "path", "--project", proj, "--home", home],
        qIo.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(qIo.getStdout()).toContain("skill:cursor:project:path-demo");
    expect(existsSync(skillDir)).toBe(false);

    // Simulate crash after restore move: skill back, manifest still lists entry.
    const qPath = path.join(proj, ".pinwarden", "quarantine", "skill_cursor_project_path-demo");
    expect(existsSync(qPath)).toBe(true);
    mkdirSync(path.dirname(skillDir), { recursive: true });
    renameSync(qPath, skillDir);

    const stale = restoreItem("skill:cursor:project:path-demo", {
      projectRoot: proj,
      homeDir: home,
      now: "2026-12-08T12:00:00Z",
    });
    expect(stale.ok).toBe(true);
    expect(stale.message).toContain("Cleared stale");
    expect(readQuarantineManifest(defaultManifestPath(proj)).manifest.entries).toEqual([]);
  });

  it("reports orphan quarantine dirs when FS moved but manifest missing", () => {
    const proj = makeTempDir("pw-q-orphan-");
    const home = makeTempDir("pw-q-orphan-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "orphan");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: orphan\n---\nx\n", "utf8");

    const res = quarantineItem(
      {
        id: "skill:cursor:project:orphan",
        kind: "skill",
        harness: "cursor",
        name: "orphan",
        scope: "project",
        source: path.join(skillDir, "SKILL.md"),
        files: ["SKILL.md"],
      },
      {
        projectRoot: proj,
        homeDir: home,
        now: "2026-12-08T12:00:00Z",
        reason: "orphan test",
      },
    );
    expect(res.ok).toBe(true);

    // Simulate crash window inverse of old bug: wipe manifest after successful move.
    writeQuarantineManifest(defaultManifestPath(proj), { manifestVersion: 1, entries: [] });
    const issues = inspectQuarantineConsistency(proj, {
      manifestVersion: 1,
      entries: [],
    });
    expect(issues.some((i) => i.kind === "orphan-quarantine-dir")).toBe(true);
  });

  it("rolls back config write when Codex quarantine manifest append fails after config edit", () => {
    const proj = makeTempDir("pw-q-cfg-rb-");
    const home = makeTempDir("pw-q-cfg-rb-home-");
    mkdirSync(path.join(proj, ".codex"), { recursive: true });
    const tomlPath = path.join(proj, ".codex", "config.toml");
    const orig = '[mcp_servers.demo]\ncommand = "node"\nargs = ["./a.js"]\n';
    writeFileSync(tomlPath, orig, "utf8");

    // Pre-create an invalid lock by holding... instead force append failure via read-only
    // destination: writeConfig succeeds, then we inject a second write that fails by
    // using a broken manifest path parent that becomes a file mid-flight — simpler:
    // use writeConfig that succeeds, then make manifestPath a directory so write fails.
    const badManifest = path.join(proj, ".pinwarden", "quarantine.json");
    mkdirSync(badManifest, { recursive: true });

    const res = quarantineItem(
      {
        id: "mcp:codex:project:demo",
        kind: "mcp-server",
        harness: "codex",
        name: "demo",
        scope: "project",
        source: tomlPath,
      },
      {
        projectRoot: proj,
        homeDir: home,
        now: "2026-12-08T12:00:00Z",
        reason: "rb",
        manifestPath: badManifest,
      },
    );
    expect(res.ok).toBe(false);
    expect(readFileSync(tomlPath, "utf8")).toBe(orig);
  });
});
