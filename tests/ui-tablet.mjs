// Phase 4 UI checks: tablet medals/frozen slab, first-blood flourish, ceremony,
// and certificate download button.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-tablet-"));
const ADMIN_PASSWORD = "tablet-admin-secret";
const CHROMIUM = process.env.CHROMIUM_PATH || "/usr/bin/chromium";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

async function startServer() {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", DB_PATH: path.join(TMP, "contest.db"), RUNS_DIR: path.join(TMP, "runs"), ADMIN_PASSWORD, NODE_ENV: "test", SUBMISSION_COOLDOWN_MS: "0" },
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
    const adminToken = (await api(server.base, "/api/admin/login", { method: "POST", body: { password: ADMIN_PASSWORD } })).data.token;
    const problem = await api(server.base, "/api/admin/problems", { method: "POST", token: adminToken, body: { title: "A + B", statement: "sum", timeLimitMs: 2000 } });
    const pid = problem.data.id;
    await api(server.base, `/api/admin/problems/${pid}/testcases`, { method: "POST", token: adminToken, body: { input: "1 2\n", expectedOutput: "3\n", position: 1 } });

    browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto(server.base, { waitUntil: "networkidle" });
    await page.fill("#handleInput", "first_solver");
    await page.click("#btnRegister");
    await page.waitForFunction(() => document.getElementById("meHint").textContent.includes("first_solver"));
    await page.click(".pylon");
    await page.waitForSelector(".chamber-body", { timeout: 10000 });
    await page.fill("#pmCode", "#include <iostream>\nusing namespace std;\nint main(){int a,b;cin>>a>>b;cout<<a+b<<endl;}");
    await page.click("#pmSubmitBtn");
    await page.waitForFunction(() => /Accepted/.test(document.getElementById("verdictStatus")?.textContent || ""), null, { timeout: 30000 });

    // First blood flourish appears and is pointer-events:none.
    await page.waitForSelector("#firstBloodOverlay.active", { timeout: 5000 });
    const fbPointer = await page.locator("#firstBloodOverlay").evaluate((e) => getComputedStyle(e).pointerEvents);
    assert.equal(fbPointer, "none");
    await page.waitForFunction(() => !document.getElementById("firstBloodOverlay").classList.contains("active"), null, { timeout: 5000 });
    console.log("  ✓ first-blood flourish shown and pointer-events:none");

    // Tablet: medal glyph for rank 1 and solved cell time+attempts.
    await page.click("#btnCloseProblem");
    await delay(500);
    const medalText = await page.locator(".rank.medal-1, .rank").first().textContent();
    assert.match(medalText, /☉/);
    const solvedCell = await page.locator(".solved-cell").first().textContent();
    assert.match(solvedCell, /\d+\+\d+/);
    console.log("  ✓ rank medal + solved cell (time+attempts)");

    // Freeze: set end in 30s with 1-minute freeze => already frozen.
    await api(server.base, "/api/admin/contest", { method: "POST", token: adminToken, body: { startTime: iso(-180000), endTime: iso(30000), freezeMinutes: 1 } });
    await delay(600);
    assert.ok(await page.locator("#frozenSlab").evaluate((e) => e.classList.contains("active")), "frozen slab did not descend");
    assert.ok(await page.locator("#freezeTag").isVisible(), "frozen tag missing");
    console.log("  ✓ frozen slab descends over the tablet");

    // Ceremony: begin via admin, run sequence, results + certificates appear.
    await api(server.base, "/api/admin/contest", { method: "POST", token: adminToken, body: { startTime: iso(-180000), endTime: iso(-1000), freezeMinutes: 0, ceremonyAuto: false } });
    await api(server.base, "/api/admin/ceremony", { method: "POST", token: adminToken });
    // The already-open page receives ceremony:start and runs the sequence.
    await page.waitForSelector("#ceremonyScreen.active", { timeout: 5000 });
    await page.waitForSelector("#ceremonyCertificates.show", { timeout: 25000 });
    const certBtns = await page.locator("#ceremonyCertificates button[data-cert]").count();
    assert.ok(certBtns >= 1, "no certificate buttons");
    console.log(`  ✓ ceremony ran and ${certBtns} certificate button(s) present`);

    // Certificate download creates a PNG via canvas (no libraries).
    const downloadPromise = page.waitForEvent("download", { timeout: 5000 });
    await page.locator("#ceremonyCertificates button[data-cert]").first().click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /\.png$/);
    console.log("  ✓ certificate downloaded as PNG");

    assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
    console.log("\nAll tablet checks passed.");
    await context.close();
  } finally {
    if (browser) await browser.close();
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
    await Promise.race([new Promise((r) => server.proc.once("exit", r)), delay(2000)]);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Tablet UI test FAILED:", err);
  process.exit(1);
});
