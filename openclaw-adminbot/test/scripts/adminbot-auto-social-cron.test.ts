import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

function runPass(body: unknown, status = "200") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adminbot-auto-social-"));
  try {
    const envFile = path.join(dir, "env");
    writeFileSync(envFile, "ADMINBOT_SERVICE_TOKEN=synthetic-test-token\n");
    writeFileSync(path.join(dir, "body.json"), JSON.stringify(body));
    writeFileSync(
      path.join(dir, "curl"),
      '#!/bin/bash\nprintf "%s" "${@: -1}" >"$TEST_DIR/url"\ncat "$TEST_DIR/body.json"\nprintf "\\n%s" "$TEST_STATUS"\n',
      { mode: 0o700 },
    );
    const result = spawnSync("bash", ["scripts/adminbot-auto-social-cron.sh"], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        ADMINBOT_ENV_FILE: envFile,
        TEST_DIR: dir,
        TEST_STATUS: status,
      },
    });
    return { ...result, url: readFileSync(path.join(dir, "url"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("automatic social drafts cron", () => {
  it("reports each draft and why one was held", () => {
    const run = runPass({
      outcome: "ran",
      remaining_papers: 1,
      items: [
        { paper_id: "p1", platform: "x", outcome: "circulated" },
        { paper_id: "p1", platform: "linkedin", outcome: "held", reasons: ["too long"] },
      ],
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.url).toBe("http://127.0.0.1:8765/papers/social-drafts/auto/run");
    expect(run.stdout).toContain("2 drafts handled, 1 papers left for later");
    expect(run.stdout).toContain("p1 linkedin: held (too long)");
  });

  it("says why nothing was written", () => {
    const run = runPass({ outcome: "not_configured", items: [], remaining_papers: 0 });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("OPENROUTER_API_KEY is not set");
  });

  it("fails the job when the service refuses", () => {
    const run = runPass({ error: "no" }, "503");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("HTTP 503");
  });

  // A deploy waits ten minutes for a running job, then stops the services under it.
  it("ends within the time a deploy waits for it", () => {
    const manifest = readFileSync("config/adminbot-cron.json", "utf8");
    const job = (
      JSON.parse(manifest) as { jobs: Array<{ name: string; timeoutSeconds: number }> }
    ).jobs.find((entry) => entry.name === "adminbot-auto-social");
    expect(job?.timeoutSeconds).toBeLessThanOrEqual(600);
  });
});
