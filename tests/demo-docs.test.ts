import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type CliIo, formatHelpText, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");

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

describe("pinwarden demo", () => {
  it("runs full offline walkthrough and cleans up temp dir by default", async () => {
    const { io, getStdout, getStderr } = createTestIo();
    const code = await run(["demo"], io);
    expect(code).toBe(EXIT_CODES.CLEAN);
    expect(getStderr()).toBe("");

    const out = getStdout();
    expect(out).toContain("Step 1: Scan benign skill");
    expect(out).toContain("Step 2: Pin baseline with init");
    expect(out).toContain("Step 3: Silent rug-pull update");
    expect(out).toContain("permission-escalation");
    expect(out).toContain("Step 4: Quarantine drifted skill");
    expect(out).toContain("[QUARANTINED]");
    expect(out).toContain("Step 6: Restore, approve update, and verify clean");
    expect(out).not.toContain("Demo workspace kept at:");
  });

  it("keeps temp dir when --keep is passed", async () => {
    const { io, getStdout } = createTestIo();
    const code = await run(["demo", "--keep"], io);
    expect(code).toBe(EXIT_CODES.CLEAN);

    const match = /Demo workspace kept at:\s*(.+)/.exec(getStdout());
    expect(match?.[1]).toBeTruthy();
    const keptDir = match?.[1]?.trim() ?? "";
    expect(existsSync(keptDir)).toBe(true);
    // Clean up our own test temp dir
    const { rmSync } = await import("node:fs");
    rmSync(keptDir, { recursive: true, force: true });
  });
});

describe("public docs consistency", () => {
  it("documents every command from --help in COMMANDS.md", () => {
    const help = formatHelpText();
    const commandsDoc = readFileSync(path.join(ROOT, "COMMANDS.md"), "utf8");

    const commandLines = help
      .split("\n")
      .filter((line) => /^ {2}[a-z]+(?:\s+\[?<?[a-z]+>?\]?)?\s{2,}/.test(line));
    expect(commandLines.length).toBeGreaterThanOrEqual(10);

    for (const line of commandLines) {
      const cmdName = line.trim().split(/\s+/, 1)[0];
      if (cmdName) {
        expect(commandsDoc).toContain(`\`${cmdName}`);
      }
    }
  });

  it("contains no affirmative safety-guarantee claims in README.md", () => {
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    const lines = readme.split(/\r?\n/);

    for (const line of lines) {
      const lower = line.toLowerCase();
      if (/\b(?:safe|secure|certified|guaranteed)\b/.test(lower)) {
        const isNegated =
          lower.includes("never") ||
          lower.includes("not ") ||
          lower.includes("no ") ||
          lower.includes("does not");
        expect(isNegated, `Unexpected safety claim in README line: ${line}`).toBe(true);
      }
    }
  });
});
