// The scheduled nightly gate decides whether to build the extension. A wrong
// skip is silent, so the shell script is exercised against a stub `gh` that
// returns the run and compare payloads this test controls.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scriptPath = fileURLToPath(new URL("../scripts/ci-change-gate.sh", import.meta.url));
const headSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ignorePaths = [
  "AGENTS.md",
  "CODE_OF_CONDUCT.md",
  "CONTRIBUTING.md",
  "LICENSING.md",
  "README.md",
  "SECURITY.md",
  "TRADEMARK.md",
  "docs/**",
  ".github/ISSUE_TEMPLATE/**",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/pull_request_template.md",
].join("\n") + "\n";

let dir: string;

function stubGh(): string {
  const bin = join(dir, "bin");
  const gh = join(bin, "gh");
  const body = `#!/usr/bin/env bash
if [[ "$*" == *"/actions/workflows/"* ]]; then
  if [ "\${STUB_RUNS_FAIL:-0}" = "1" ]; then exit 1; fi
  printf '%s' "\${STUB_LAST:-}"
  exit 0
fi
if [[ "$*" == *"/compare/"* ]]; then
  if [ "\${STUB_COMPARE_FAIL:-0}" = "1" ]; then exit 1; fi
  printf '%b' "\${STUB_COMPARE_OUTPUT:-}"
  exit 0
fi
exit 1
`;
  mkdirSync(bin, { recursive: true });
  writeFileSync(gh, body);
  chmodSync(gh, 0o755);
  return bin;
}

function runGate(env: Record<string, string> = {}): boolean {
  const out = join(dir, "github-output");
  writeFileSync(out, "");
  const bin = stubGh();
  const result = spawnSync("bash", [scriptPath], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: out,
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_WORKFLOW_REF: "myne-md/myne-clipper/.github/workflows/nightly.yml@refs/heads/develop",
      GITHUB_REF_NAME: "develop",
      GITHUB_REPOSITORY: "myne-md/myne-clipper",
      GITHUB_SHA: headSha,
      IGNORE_PATHS: ignorePaths,
      STUB_LAST: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      STUB_COMPARE_OUTPUT: "ahead\nREADME.md\n",
      ...env,
    },
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  const line = readFileSync(out, "utf8").trim().split("\n").find((l) => l.startsWith("run="));
  expect(line).toBeDefined();
  return line === "run=true";
}

describe("ci-change-gate", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "myne-ci-gate-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs on a manual dispatch", () => {
    expect(runGate({ GITHUB_EVENT_NAME: "workflow_dispatch", STUB_RUNS_FAIL: "1" })).toBe(true);
  });

  it("runs when there is no earlier successful run", () => {
    expect(runGate({ STUB_LAST: "" })).toBe(true);
  });

  it("skips when the workflow already succeeded on this commit", () => {
    expect(runGate({ STUB_LAST: headSha })).toBe(false);
  });

  it("skips a docs-only change", () => {
    expect(runGate({ STUB_COMPARE_OUTPUT: "ahead\ndocs/readme.md\nREADME.md\n" })).toBe(false);
  });

  it("runs for a code change", () => {
    expect(runGate({ STUB_COMPARE_OUTPUT: "ahead\nsrc/content.ts\n" })).toBe(true);
  });

  it("runs when a source file is renamed into an ignored path", () => {
    expect(runGate({ STUB_COMPARE_OUTPUT: "ahead\ndocs/foo.md\nsrc/foo.ts\n" })).toBe(true);
  });

  it("runs when the compare status is behind or diverged", () => {
    expect(runGate({ STUB_COMPARE_OUTPUT: "behind\ndocs/readme.md\n" })).toBe(true);
    expect(runGate({ STUB_COMPARE_OUTPUT: "diverged\nREADME.md\n" })).toBe(true);
  });

  it("runs when the compare API fails", () => {
    expect(runGate({ STUB_COMPARE_FAIL: "1" })).toBe(true);
  });

  it("runs when the runs API fails", () => {
    expect(runGate({ STUB_RUNS_FAIL: "1" })).toBe(true);
  });

  it("rebuilds for legal notice changes that are packaged into dist", () => {
    expect(runGate({ STUB_COMPARE_OUTPUT: "ahead\nLICENSE\n" })).toBe(true);
    expect(runGate({ STUB_COMPARE_OUTPUT: "ahead\nNOTICE\n" })).toBe(true);
  });
});
