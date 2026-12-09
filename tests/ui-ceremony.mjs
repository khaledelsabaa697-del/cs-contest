// Phase 2 UI checks: sealed problems, token recovery, the opening ceremony,
// audio unlock and the ended state — all in real Chromium.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-ceremony-"));
const ADMIN_PASSWORD = "ceremony-admin-secret";
const CHROMIUM = process.env.CHROMIUM_PATH || "/usr/bin/chromium";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

async function startServer() {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: "0",
      DB_PATH: path.join(TMP, "contest.db"),
      RUNS_DIR: path.join(TMP, "runs"),
      ADMIN_PASSWORD, NODE_ENV: "test",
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
    await api(server.base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: iso(4500), endTime: iso(7200000), freezeMinutes: 0 },
    });

    browser = await chromium.launch({
      executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true,
    });
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    const requests = [];
    page.on("request", (r) => requests.push(r.url()));

    await page.goto(server.base, { waitUntil: "networkidle" });

    // Before the start: sealed gates, a live numeral countdown, no problem fetch.
    assert.equal(await page.locator(".pylon.state-locked").count(), 1, "pylon must be sealed");
    assert.ok(await page.locator("#problemGrid .pylon").first().isDisabled(), "sealed pylon must be disabled");
    assert.ok(await page.locator("#gateCountdown").isVisible(), "countdown missing");
    assert.match(await page.locator("#gateCountdown").textContent(), /^\d{2}:\d{2}/);
    assert.ok(!requests.some((u) => u.includes("/api/problems")), "problem data was fetched before the start");
    assert.ok(!(await page.locator("body").innerText()).includes("A + B"), "problem title leaked before the start");
    assert.equal(await page.evaluate(() => fetch("/api/problems").then((r) => r.status)), 403);
    assert.equal(await page.evaluate((tok) =>
      fetch("/api/problems", { headers: { Authorization: `Bearer ${tok}` } }).then((r) => r.status), adminToken), 200);
    console.log("  ✓ gate sealed; statements refused before start (admin still allowed)");

    // Registration shows a one-time token notice and the audio gesture unlocks.
    await page.fill("#handleInput", "gate_tester");
    await page.click("#btnRegister");
    await page.waitForSelector("#tokenNotice:not([hidden])");
    const token = (await page.locator("#tokenValue").textContent()).trim();
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("csContestMe")).token), token);
    await page.click("#btnEnter");
    assert.ok(await page.locator("#enteredHint").isVisible(), "entry gesture did nothing");
    assert.equal(await page.locator("#btnEnter").isVisible(), false);
    console.log("  ✓ registration token notice + gesture entry");

    // Countdown reaches zero: doors open, dust bursts, hall fades in and scrolls.
    await page.waitForFunction(() => document.body.classList.contains("gate-open"), null, { timeout: 15000 });
    await delay(1200);
    const opened = await page.evaluate(() => ({
      hallOpacity: getComputedStyle(document.getElementById("hall")).opacity,
      doorTransform: getComputedStyle(document.querySelector(".door-left")).transform,
      scrollY: window.scrollY,
      pylons: document.querySelectorAll(".pylon:not(.state-locked)").length,
      title: document.querySelector(".pylon-title")?.textContent.trim(),
    }));
    assert.equal(opened.hallOpacity, "1", "hall did not fade in");
    assert.notEqual(opened.doorTransform, "none", "doors did not slide");
    assert.ok(opened.scrollY > 0, "page did not scroll to the hall");
    assert.equal(opened.pylons, 1, "gates stayed locked after the ceremony");
    assert.equal(opened.title, "A + B", "problem data was not fetched after opening");
    console.log("  ✓ opening ceremony opened the gates and revealed the hall");

    // Token recovery on a clean browser profile.
    const fresh = await browser.newContext({ viewport: { width: 900, height: 800 } });
    const p2 = await fresh.newPage();
    p2.on("pageerror", (e) => errors.push(String(e)));
    await p2.goto(server.base, { waitUntil: "networkidle" });
    const meStatus = await p2.evaluate((tok) =>
      fetch("/api/me", { headers: { Authorization: `Bearer ${tok}` } })
        .then(async (r) => ({ status: r.status, body: await r.json() })), token);
    assert.equal(meStatus.status, 200);
    assert.equal(meStatus.body.handle, "gate_tester");
    await p2.fill("#tokenInput", token);
    await p2.click("#btnSignIn");
    await p2.waitForFunction(() => document.getElementById("meHint").textContent.includes("gate_tester"));
    assert.equal(await p2.evaluate(() => JSON.parse(localStorage.getItem("csContestMe")).token), token);
    console.log("  ✓ GET /api/me and sign-in by pasted token");

    // After the end: closed gates and a results link, live for everyone.
    await api(server.base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: iso(-60000), endTime: iso(-1000), freezeMinutes: 0 },
    });
    await page.waitForSelector("#endedBanner:not([hidden])", { timeout: 6000 });
    assert.match(await page.locator("#endedBanner").textContent(), /trials have ended/i);
    assert.ok(await page.locator('#endedBanner a[href="#tablet"]').count() === 1);
    await p2.reload({ waitUntil: "networkidle" });
    assert.ok(await p2.locator("#endedBanner").isVisible(), "late visitor did not see the ended state");
    console.log("  ✓ ended state shown to live and late visitors");

    assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
    console.log("\nAll ceremony checks passed.");
    await fresh.close();
    await context.close();
  } finally {
    if (browser) await browser.close();
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
    await Promise.race([new Promise((r) => server.proc.once("exit", r)), delay(2000)]);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Ceremony UI test FAILED:", err);
  process.exit(1);
});
