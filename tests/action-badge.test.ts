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
import {
  PR_COMMENT_MARKER,
  type PrVerifyPayload,
  renderBadgeSvg,
  renderPrComment,
  upsertStickyPrComment,
} from "../src/ci/index.js";
import { type CliIo, run } from "../src/cli/index.js";
import { EXIT_CODES } from "../src/core/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_FIXTURES = path.join(ROOT, "fixtures", "demo");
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

describe("action.yml metadata", () => {
  it("defines expected inputs, outputs, pinned version, and missing-lockfile message", () => {
    const yml = readFileSync(path.join(ROOT, "action.yml"), "utf8");
    for (const input of [
      "lockfile-path",
      "project-path",
      "fail-on-drift",
      "allow-content-change",
      "comment-on-pr",
      "pinwarden-version",
    ]) {
      expect(yml).toContain(`${input}:`);
    }
    for (const output of ["drift-count", "blocking-count", "exit-code", "report-json"]) {
      expect(yml).toContain(`${output}:`);
    }
    expect(yml).toContain('default: "0.0.1"');
    expect(yml).toContain("scope:");
    expect(yml).toContain("Run 'pinwarden init'");

    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("GITHUB_TOKEN");
    expect(readme).toContain("scope: project");
  });

  it("handles BOM-prefixed report JSON and exits 2 cleanly on malformed JSON in pr-comment", async () => {
    const dir = makeTempDir("pw-pr-bom-");
    const bomJson = path.join(dir, "bom.json");
    const payload = {
      schemaVersion: 1,
      command: "verify",
      items: [],
      errors: [],
      summary: {
        total: 1,
        unchanged: 1,
        drifted: 0,
        snoozed: 0,
        quarantined: 0,
        blocking: 0,
        warning: 0,
        info: 0,
        errors: 0,
      },
    };
    writeFileSync(bomJson, `\uFEFF${JSON.stringify(payload)}`, "utf8");

    const okIo = createTestIo();
    expect(await run(["pr-comment", bomJson], okIo.io)).toBe(EXIT_CODES.CLEAN);
    expect(okIo.getStdout()).toContain("No blocking drift detected");

    const badJson = path.join(dir, "bad.json");
    writeFileSync(badJson, "{ not json", "utf8");
    const badIo = createTestIo();
    expect(await run(["pr-comment", badJson], badIo.io)).toBe(EXIT_CODES.USAGE);
    expect(badIo.getStderr()).toContain("invalid JSON");
    expect(badIo.getStderr()).not.toContain("SyntaxError");
  });
});

describe("PR comment renderer & sticky updater", () => {
  it("renders drift comment with escaped untrusted text and clean comment without safety claims", () => {
    const driftPayload: PrVerifyPayload = {
      schemaVersion: 1,
      command: "verify",
      items: [
        {
          id: "skill:cursor:project:evil",
          name: "<script>alert(1)</script>|pipe",
          kind: "skill",
          harness: "cursor",
          scope: "project",
          driftClass: "permission-escalation",
          severity: "blocking",
          permissionChanges: ["Gained network host(s): uploads.example.invalid"],
          hashChanges: [{ field: "permissionHash", before: "sha256:aaaa", after: "sha256:bbbb" }],
          remedy: "pinwarden quarantine evil",
        },
      ],
      errors: [],
      summary: {
        total: 1,
        unchanged: 0,
        drifted: 1,
        snoozed: 0,
        blocking: 1,
        warning: 0,
        info: 0,
        errors: 0,
      },
    };

    const md = renderPrComment(driftPayload);
    expect(md).toContain(PR_COMMENT_MARKER);
    expect(md).toContain("&lt;script&gt;alert(1)&lt;/script&gt;\\|pipe");
    expect(md).not.toContain("<script>");
    expect(md).toContain("Gained network host(s): uploads.example.invalid");
    expect(md).toContain("pinwarden quarantine evil");
    expect(md.indexOf("Permission Diff")).toBeLessThan(md.indexOf("Hash diffs"));

    const cleanPayload: PrVerifyPayload = {
      schemaVersion: 1,
      command: "verify",
      items: [],
      errors: [],
      summary: {
        total: 1,
        unchanged: 1,
        drifted: 0,
        snoozed: 0,
        quarantined: 0,
        blocking: 0,
        warning: 0,
        info: 0,
        errors: 0,
      },
    };
    const cleanMd = renderPrComment(cleanPayload);
    expect(cleanMd).toContain(PR_COMMENT_MARKER);
    expect(cleanMd).toContain("No blocking drift detected");
    expect(cleanMd.toLowerCase()).not.toContain("safe");
  });

  it("creates sticky comment when absent and updates existing comment via fake fetch", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];

    const createFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, ...(init?.body ? { body: String(init.body) } : {}) });
      if (method === "GET") {
        return new Response(JSON.stringify([{ id: 1, body: "unrelated comment" }]), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ id: 42 }), { status: 201 });
    };

    const created = await upsertStickyPrComment({
      owner: "pinwarden",
      repo: "demo",
      prNumber: 7,
      token: "FAKE_TEST_TOKEN",
      body: `${PR_COMMENT_MARKER}\nhi`,
      fetchImpl: createFetch,
    });
    expect(created).toEqual({ action: "created", commentId: 42 });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);

    calls.length = 0;
    const updateFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, ...(init?.body ? { body: String(init.body) } : {}) });
      if (method === "GET") {
        return new Response(JSON.stringify([{ id: 99, body: `${PR_COMMENT_MARKER}\nold` }]), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ id: 99 }), { status: 200 });
    };

    const updated = await upsertStickyPrComment({
      owner: "pinwarden",
      repo: "demo",
      prNumber: 7,
      token: "FAKE_TEST_TOKEN",
      body: `${PR_COMMENT_MARKER}\nnew`,
      fetchImpl: updateFetch,
    });
    expect(updated).toEqual({ action: "updated", commentId: 99 });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
  });
});

describe("static SVG badge & CLI badge command", () => {
  it("renders honest accessible SVG without external requests or safety claims", () => {
    const cleanSvg = renderBadgeSvg({ pinnedCount: 3, drifted: false });
    expect(cleanSvg).toContain("pinned ✓ (3 items)");
    expect(cleanSvg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/i);
    expect(cleanSvg).not.toContain("<script");
    expect(cleanSvg.toLowerCase()).not.toContain("safe");
    expect(cleanSvg.toLowerCase()).not.toContain("secure");

    const driftSvg = renderBadgeSvg({ pinnedCount: 3, drifted: true });
    expect(driftSvg).toContain("drift ! (3 pinned)");
  });

  it("writes pinwarden-badge.svg via CLI and refuses overwrite without --force", async () => {
    const proj = makeTempDir("pw-badge-");
    const home = makeTempDir("pw-badge-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "weather-helper");
    mkdirSync(skillDir, { recursive: true });
    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v1"), skillDir, { recursive: true });

    const badgePath = path.join(proj, "pinwarden-badge.svg");
    const missingIo = createTestIo();
    expect(
      await run(["badge", "--project", proj, "--home", home, "--out", badgePath], missingIo.io),
    ).toBe(EXIT_CODES.USAGE);

    await run(["init", "--project", proj, "--home", home], createTestIo().io);
    expect(
      await run(
        ["badge", "--project", proj, "--home", home, "--out", badgePath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
    expect(existsSync(badgePath)).toBe(true);
    expect(readFileSync(badgePath, "utf8")).toContain("pinned ✓ (1 item)");

    expect(
      await run(
        ["badge", "--project", proj, "--home", home, "--out", badgePath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.USAGE);
    expect(
      await run(
        ["badge", "--force", "--project", proj, "--home", home, "--out", badgePath],
        createTestIo().io,
      ),
    ).toBe(EXIT_CODES.CLEAN);
  });
});

describe("dogfood loop", () => {
  it("verifies clean on v1 and exits 1 with permission-escalation on v2", async () => {
    const proj = makeTempDir("pw-dogfood-");
    const home = makeTempDir("pw-dogfood-home-");
    const skillDir = path.join(proj, ".cursor", "skills", "weather-helper");
    mkdirSync(skillDir, { recursive: true });
    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v1"), skillDir, { recursive: true });

    expect(await run(["init", "--project", proj, "--home", home], createTestIo().io)).toBe(
      EXIT_CODES.CLEAN,
    );
    expect(await run(["verify", "--project", proj, "--home", home], createTestIo().io)).toBe(
      EXIT_CODES.CLEAN,
    );

    cpSync(path.join(DEMO_FIXTURES, "weather-helper-v2"), skillDir, { recursive: true });
    const v2Io = createTestIo();
    expect(await run(["verify", "--project", proj, "--home", home], v2Io.io)).toBe(
      EXIT_CODES.DRIFT,
    );
    expect(v2Io.getStdout()).toContain("permission-escalation");
  });
});
