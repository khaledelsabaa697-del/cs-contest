// Phase 3 UI checks: full-screen chamber, verdict scale, CE detail, in-memory
// code persistence, previous submissions and the rate-limit message.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-verdict-"));
const ADMIN_PASSWORD = "verdict-admin-secret";
const CHROMIUM = process.env.CHROMIUM_PATH || "/usr/bin/chromium";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

const CORRECT = `#include <iostream>\nusing namespace std;\nint main(){int a,b;cin>>a>>b;cout<<a+b<<endl;}`;
const WRONG = `#include <iostream>\nusing namespace std;\nint main(){int a,b;cin>>a>>b;cout<<a-b<<endl;}`;
const CE = `int main( { nope }`;
const TLE = `int main(){ for(;;){} }`;

async function startServer() {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: "0",
      DB_PATH: path.join(TMP, "contest.db"),
      RUNS_DIR: path.join(TMP, "runs"),
      ADMIN_PASSWORD, NODE_ENV: "test",
      SUBMISSION_COOLDOWN_MS: "10000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => { logs += d.toString(); });
  proc.stderr.on("data", (d) => { logs += d.toString(); });
  let base;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const m = logs.match(/running at http:\/\/localhost:(\d+)/);
    if (m) { base = `http://localhost:${m[1]}`; break; }
    if (proc.exitCode !== null) break;
    await delay(100);
  }
  if (!base) throw new Error(`Server did not start:\n${logs}`);
  return { proc, base };
}

async function api(base, urlPath, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${base}${urlPath}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

async function main() {
  const server = await startServer();
  let browser;
  try {
    const adminToken = (await api(server.base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    })).data.token;
    const problem = await api(server.base, "/api/admin/problems", {
      method: "POST", token: adminToken,
      body: { title: "A + B", statement: "Read two integers and print their sum.", timeLimitMs: 2000 },
    });
    await api(server.base, `/api/admin/problems/${problem.data.id}/testcases`, {
      method: "POST", token: adminToken,
      body: { input: "1 2\n", expectedOutput: "3\n", isSample: true, position: 1 },
    });
    const pid = problem.data.id;

    browser = await chromium.launch({
      executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true,
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto(server.base, { waitUntil: "networkidle" });
    await page.fill("#handleInput", "verdict_tester");
    await page.click("#btnRegister");
    await page.waitForFunction(() => document.getElementById("meHint").textContent.includes("verdict_tester"));

    // Before start? No window set, so pylons unlocked; open the chamber.
    await page.click(".pylon");
    await page.waitForSelector(".chamber-body", { timeout: 10000 });
    assert.ok(await page.locator(".chamber-body").isVisible(), "chamber did not open full-screen");
    assert.ok(await page.locator("#pmGutter").isVisible(), "line gutter missing");
    assert.equal(await page.locator("#btnBackToHall, #btnCloseProblem").count(), 1);

    // Line numbers: typing 3 lines must show 1 2 3 in the gutter.
    await page.fill("#pmCode", "int a;\nint b;\nint c;");
    assert.equal((await page.locator("#pmGutter").textContent()).trim(), "1\n2\n3");

    // In-memory code persists between visits.
    await page.click("#btnCloseProblem");
    await page.waitForSelector("#problemModal:not([open])", { timeout: 5000 }).catch(() => {});
    await delay(200);
    await page.click(".pylon");
    await page.waitForSelector("#pmCode", { timeout: 5000 });
    assert.equal(await page.locator("#pmCode").inputValue(), "int a;\nint b;\nint c;", "code did not persist");
    console.log("  ✓ full-screen chamber, line numbers and code persistence");

    // Clear and submit each kind, checking the verdict panel.
    const cases = [
      { code: CORRECT, status: "Accepted", micro: "Ma'at is satisfied" },
      { code: WRONG, status: "Wrong Answer", micro: "The heart is heavy" },
      { code: TLE, status: "Time Limit Exceeded", micro: "The sands ran out" },
      { code: CE, status: "Compilation Error", micro: "The scribe cannot read this" },
    ];
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      await page.fill("#pmCode", c.code);
      await page.click("#pmSubmitBtn");
      await page.waitForFunction((expected) =>
        document.getElementById("verdictStatus")?.textContent?.includes(expected),
        c.status, { timeout: 30000 });
      const statusText = await page.locator("#verdictStatus").textContent();
      const microText = await page.locator("#verdictMicro").textContent();
      assert.match(statusText, new RegExp(c.status), `${c.status} status missing`);
      assert.match(microText, new RegExp(c.micro.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${c.status} microcopy missing`);
      if (c.status === "Compilation Error") {
        assert.ok(await page.locator("#verdictCE").isVisible(), "CE message hidden");
        assert.match(await page.locator("#verdictCE").textContent(), /error/i);
      } else {
        assert.equal(await page.locator("#verdictCE").isVisible(), false, "CE block shown for non-CE");
      }
      console.log(`  ✓ ${c.status.padEnd(20)} → verdict panel + microcopy`);
      if (i < cases.length - 1) await delay(10500); // respect the 10s rate limit
    }

    // Previous submissions list under the editor.
    await page.waitForSelector("#prevSubsList li", { timeout: 5000 });
    const prevCount = await page.locator("#prevSubsList li").count();
    assert.ok(prevCount >= 1, "previous submissions list empty");
    console.log(`  ✓ previous submissions list (${prevCount} entries)`);

    // Rate limit: a second submit inside 10s must surface the 429 message clearly.
    await page.fill("#pmCode", CORRECT);
    await page.click("#pmSubmitBtn");
    await page.waitForFunction(() =>
      /wait/i.test(document.getElementById("pmSubmitHint")?.textContent || ""), null, { timeout: 5000 });
    assert.match(await page.locator("#pmSubmitHint").textContent(), /wait/i);
    console.log("  ✓ 429 rate-limit message shown");

    assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
    console.log("\nAll verdict checks passed.");
    await context.close();
  } finally {
    if (browser) await browser.close();
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
    await Promise.race([new Promise((r) => server.proc.once("exit", r)), delay(2000)]);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Verdict UI test FAILED:", err);
  process.exit(1);
});
