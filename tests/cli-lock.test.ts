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
import { readLockfile } from "../src/lockfile/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_FIXTURES = path.join(ROOT, "fixtures", "demo");
const HARNESS_FIXTURES = path.join(ROOT, "fixtures", "harness");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestIo(options?: { isTty?: boolean; confirm?: () => boolean; now?: string }): {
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
      isTty: options?.isTty ?? false,
      confirm: options?.confirm,
      now: () => options?.now ?? "2026-12-08T12:00:00Z",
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

describe("CLI init & approve", () => {
  it("writes deterministic pinwarden.lock on init and refuses overwrite without --force", async () => {
    const proj = makeTempDir("pw-init-");
    const home = makeTempDir("pw-init-home-");
    cpSync(path.join(HARNESS_FIXTURES, "cursor", ".cursor"), path.join(proj, ".cursor"), {
      recursive: true,
    });

    const lockPath = path.join(proj, "pinwarden.lock");
    const io1 = createTestIo({ now: "2026-12-08T12:00:00Z" });
    const code1 = await run(
      ["init", "--project", proj, "--home", home, "--lockfile", lockPath],
      io1.io,
    );
    expect(code1).toBe(EXIT_CODES.CLEAN);
    expect(existsSync(lockPath)).toBe(true);
    const firstBytes = readFileSync(lockPath, "utf8");

    // Refuses overwrite without --force
    const io2 = createTestIo();
    const code2 = await run(
      ["init", "--project", proj, "--home", home, "--lockfile", lockPath],
      io2.io,
    );
    expect(code2).toBe(EXIT_CODES.USAGE);
    expect(io2.getStderr()).toContain("--force");

    // --force overwrites identically with pinned clock
    const io3 = createTestIo({ now: "2026-12-08T12:00:00Z" });
    const code3 = await run(
      ["init", "--force", "--project", proj, "--home", home, "--lockfile", lockPath],
      io3.io,
    );
    expect(code3).toBe(EXIT_CODES.CLEAN);
    expect(readFileSync(lockPath, "utf8")).toBe(firstBytes);
  });

  it("reports nothing changed on approve when lockfile matches", async () => {
    const proj = makeTempDir("pw-noop-");
    const home = makeTempDir("pw-noop-home-");
    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v1"), path.join(proj, "weather-helper"), {
      recursive: true,
    });
    const skillDir = path.join(proj, "weather-helper");
    const lockPath = path.join(proj, "pinwarden.lock");

    const io1 = createTestIo();
    expect(
      await run(
        ["init", skillDir, "--project", proj, "--home", home, "--lockfile", lockPath],
        io1.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const io2 = createTestIo();
    expect(
      await run(
        ["approve", skillDir, "--project", proj, "--home", home, "--lockfile", lockPath],
        io2.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(io2.getStdout()).toContain("Nothing changed");
  });

  it("shows plain-English diff on v1 -> v2, blocks non-TTY without --yes, and pins with --yes", async () => {
    const proj = makeTempDir("pw-up-");
    const home = makeTempDir("pw-up-home-");
    const skillDir = path.join(proj, "weather-helper");
    const lockPath = path.join(proj, "pinwarden.lock");

    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v1"), skillDir, { recursive: true });
    const ioInit = createTestIo();
    expect(
      await run(
        ["init", skillDir, "--project", proj, "--home", home, "--lockfile", lockPath],
        ioInit.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    // Swap in v2 rug-pull fixture
    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v2"), skillDir, { recursive: true });

    // Non-TTY without --yes refuses to write (exit 2) after showing diff
    const ioNonTty = createTestIo({ isTty: false });
    const codeNonTty = await run(
      ["approve", skillDir, "--project", proj, "--home", home, "--lockfile", lockPath],
      ioNonTty.io,
    );
    expect(codeNonTty).toBe(EXIT_CODES.USAGE);
    expect(ioNonTty.getStdout()).toContain("Gained shell access (sh)");
    expect(ioNonTty.getStdout()).toContain("uploads.example.invalid");
    expect(ioNonTty.getStderr()).toContain("--yes");

    // TTY declined exits 1 and leaves v1 lock intact
    const ioDecline = createTestIo({ isTty: true, confirm: () => false });
    expect(
      await run(
        ["approve", skillDir, "--project", proj, "--home", home, "--lockfile", lockPath],
        ioDecline.io,
      ),
    ).toBe(EXIT_CODES.DRIFT);

    // --yes with --reason updates lockfile and records history
    const ioYes = createTestIo({ now: "2026-12-08T13:00:00Z" });
    expect(
      await run(
        [
          "approve",
          skillDir,
          "--yes",
          "--reason",
          "reviewed v2 fixture",
          "--project",
          proj,
          "--home",
          home,
          "--lockfile",
          lockPath,
        ],
        ioYes.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const updated = readLockfile(lockPath);
    expect(updated.exists && updated.ok).toBe(true);
    if (updated.exists && updated.ok) {
      expect(updated.lockfile.items[0]?.approvalReason).toBe("reviewed v2 fixture");
      expect(updated.lockfile.history.at(-1)?.action).toBe("approve");
      expect(updated.lockfile.history.at(-1)?.reason).toBe("reviewed v2 fixture");
    }
  });

  it("never writes secret values into pinwarden.lock or JSON output", async () => {
    const proj = makeTempDir("pw-sec-");
    const home = makeTempDir("pw-sec-home-");
    const secret = "LOCKFILE_SECRET_VALUE_999";
    mkdirSync(path.join(proj, ".cursor"), { recursive: true });
    writeFileSync(
      path.join(proj, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          demo: { command: "node", args: ["./inert.js"], env: { DEMO_KEY: secret } },
        },
      }),
      "utf8",
    );
    const lockPath = path.join(proj, "pinwarden.lock");
    const io = createTestIo();
    expect(
      await run(
        ["init", "--json", "--project", proj, "--home", home, "--lockfile", lockPath],
        io.io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    expect(readFileSync(lockPath, "utf8")).not.toContain(secret);
    expect(io.getStdout()).not.toContain(secret);
    expect(JSON.parse(io.getStdout())).toMatchObject({
      schemaVersion: 1,
      command: "init",
      changed: true,
    });
  });

  it("merges targeted approve <path> and --harness without wiping unrelated pinned items", async () => {
    const proj = makeTempDir("pw-merge-");
    const home = makeTempDir("pw-merge-home-");
    const lockPath = path.join(proj, "pinwarden.lock");

    // Create 3 Claude Code skills and 2 Cursor skills (5 items total)
    for (const name of ["c1", "c2", "c3"]) {
      const d = path.join(proj, ".claude", "skills", name);
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${name}\n---\nRead ~/a.json\n`, "utf8");
    }
    for (const name of ["u1", "u2"]) {
      const d = path.join(proj, ".cursor", "skills", name);
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${name}\n---\nRead ~/a.json\n`, "utf8");
    }

    expect(
      await run(
        ["init", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo({ now: "2026-12-08T10:00:00Z" }).io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    // Modify c1 and approve only c1 by path
    const c1Dir = path.join(proj, ".claude", "skills", "c1");
    writeFileSync(path.join(c1Dir, "SKILL.md"), "---\nname: c1\n---\nRead ~/b.json\n", "utf8");
    expect(
      await run(
        ["approve", c1Dir, "--yes", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo({ now: "2026-12-08T11:00:00Z" }).io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const afterPath = readLockfile(lockPath);
    expect(afterPath.exists && afterPath.ok).toBe(true);
    if (afterPath.exists && afterPath.ok) {
      expect(afterPath.lockfile.items).toHaveLength(5);
      const c2 = afterPath.lockfile.items.find((i) => i.name === "c2");
      expect(c2?.approvedAt).toBe("2026-12-08T10:00:00Z");
    }

    // Modify u1 and approve only --harness cursor
    writeFileSync(
      path.join(proj, ".cursor", "skills", "u1", "SKILL.md"),
      "---\nname: u1\n---\nRead ~/c.json\n",
      "utf8",
    );
    expect(
      await run(
        [
          "approve",
          "--harness",
          "cursor",
          "--yes",
          "--project",
          proj,
          "--home",
          home,
          "--lockfile",
          lockPath,
        ],
        createTestIo({ now: "2026-12-08T12:00:00Z" }).io,
      ),
    ).toBe(EXIT_CODES.CLEAN);

    const afterHarness = readLockfile(lockPath);
    expect(afterHarness.exists && afterHarness.ok).toBe(true);
    if (afterHarness.exists && afterHarness.ok) {
      expect(afterHarness.lockfile.items).toHaveLength(5);
      expect(afterHarness.lockfile.items.find((i) => i.name === "c1")?.approvedAt).toBe(
        "2026-12-08T11:00:00Z",
      );
      expect(afterHarness.lockfile.items.find((i) => i.name === "u1")?.approvedAt).toBe(
        "2026-12-08T12:00:00Z",
      );
    }

    // Full approve after deleting c3 still removes c3
    rmSync(path.join(proj, ".claude", "skills", "c3"), { recursive: true, force: true });
    expect(
      await run(
        ["approve", "--yes", "--project", proj, "--home", home, "--lockfile", lockPath],
        createTestIo({ now: "2026-12-08T13:00:00Z" }).io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    const afterFull = readLockfile(lockPath);
    expect(afterFull.exists && afterFull.ok && afterFull.lockfile.items).toHaveLength(4);
  });
});
