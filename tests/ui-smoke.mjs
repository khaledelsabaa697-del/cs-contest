// Phase 1 UI checks: real Chromium, three widths, EN/AR, reduced motion on/off.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-ui-"));
const ADMIN_PASSWORD = "ui-admin-secret";
const CHROMIUM = process.env.CHROMIUM_PATH || "/usr/bin/chromium";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      DB_PATH: path.join(TMP, "contest.db"),
      RUNS_DIR: path.join(TMP, "runs"),
      ADMIN_PASSWORD,
      NODE_ENV: "test",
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
    const login = await api(server.base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    });
    const adminToken = login.data.token;
    const problem = await api(server.base, "/api/admin/problems", {
      method: "POST", token: adminToken,
      body: { title: "A + B", statement: "Read two integers and print their sum.", timeLimitMs: 2000 },
    });
    await api(server.base, `/api/admin/problems/${problem.data.id}/testcases`, {
      method: "POST", token: adminToken,
      body: { input: "1 2\n", expectedOutput: "3\n", isSample: true, position: 1 },
    });

    browser = await chromium.launch({
      executablePath: CHROMIUM,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      headless: true,
    });

    for (const reducedMotion of [false, true]) {
      for (const width of [360, 768, 1440]) {
        for (const lang of ["en", "ar"]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            reducedMotion: reducedMotion ? "reduce" : "no-preference",
          });
          const page = await context.newPage();
          const errors = [];
          const external = [];
          page.on("pageerror", (e) => errors.push(String(e)));
          page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
          page.on("request", (r) => {
            if (!r.url().startsWith(server.base) && !r.url().startsWith("data:")) external.push(r.url());
          });

          await page.goto(server.base, { waitUntil: "networkidle" });
          await page.evaluate(() => document.fonts.ready);

          const info = await page.evaluate(() => ({
            chambers: document.querySelectorAll(".chamber").length,
            pylons: document.querySelectorAll(".pylon").length,
            pylonShape: getComputedStyle(document.querySelector(".pylon")).clipPath,
            sticky: getComputedStyle(document.querySelector(".topbar")).position,
            pillars: !!document.querySelector("#ankhIcon"),
            clockDash: document.querySelector("#clockRing").style.strokeDasharray,
            fonts: [...new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family))],
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            title: document.querySelector("#gateTitle").textContent.trim(),
            lang: document.documentElement.lang,
            dir: document.documentElement.dir,
            soundLabel: document.querySelector("#btnSound").getAttribute("aria-label"),
            zigzags: document.querySelectorAll(".zigzag.divider").length,
            headings: [...document.querySelectorAll(".chamber h2")].map((n) => n.textContent.trim()),
          }));

          assert.equal(info.chambers, 4, `chambers at ${width}`);
          assert.equal(info.zigzags, 3, `dividers at ${width}`);
          assert.equal(info.pylons, 1, `pylons at ${width}`);
          assert.match(info.pylonShape, /polygon/, "pylon clip-path missing");
          assert.equal(info.sticky, "sticky", "top bar must be sticky");
          assert.ok(info.clockDash, "clock ring must have a dasharray");
          const requiredFonts = ["Cinzel Decorative", "Spectral", "IBM Plex Mono"];
          for (const family of requiredFonts) {
            assert.ok(info.fonts.includes(family), `local font ${family} not loaded at ${width} (${info.fonts})`);
          }
          assert.ok(info.overflow <= 2, `horizontal overflow at ${width}: ${info.overflow}px`);
          assert.equal(info.lang, "en");
          assert.equal(info.dir, "ltr");
          assert.deepEqual(info.headings, ["Hall of Trials", "The Tablet", "The Scribes' Record"], "untranslated headings");
          assert.equal(external.length, 0, `external requests: ${external.join(", ")}`);

          if (lang === "ar") {
            await page.click("#btnLang");
            const ar = await page.evaluate(() => ({
              lang: document.documentElement.lang,
              dir: document.documentElement.dir,
              title: document.querySelector("#gateTitle").textContent.trim(),
              scribe: document.querySelector("#btnOpenAdmin").textContent.trim(),
              headings: [...document.querySelectorAll(".chamber h2")].map((n) => n.textContent.trim()),
              overflow: document.documentElement.scrollWidth - window.innerWidth,
            }));
            assert.equal(ar.lang, "ar");
            assert.equal(ar.dir, "rtl");
            assert.match(ar.title, /محاكمات/);
            assert.match(ar.scribe, /الكاتب/);
            assert.deepEqual(ar.headings, ["قاعة المحاكمات", "اللوح", "سجل الكتّاب"], "untranslated Arabic headings");
            assert.ok(ar.overflow <= 2, `RTL horizontal overflow at ${width}: ${ar.overflow}px`);
            await page.evaluate(() => document.fonts.ready);
            const arFonts = await page.evaluate(() =>
              [...new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family))]);
            assert.ok(arFonts.includes("Amiri"), `Amiri not loaded in Arabic at ${width}`);
          }

          // Sound starts off and only changes on a user gesture.
          const before = await page.getAttribute("#btnSound", "aria-label");
          await page.click("#btnSound");
          const after = await page.getAttribute("#btnSound", "aria-label");
          assert.notEqual(before, after, "sound toggle did not react to the click");

          assert.deepEqual(errors, [], `page errors at ${width}/${lang}/${reducedMotion}`);
          if (width === 1440 && lang === "en" && !reducedMotion) {
            await page.screenshot({ path: "/tmp/opencode/ui-desktop.png", fullPage: true });
          }
          if (width === 360 && lang === "ar" && !reducedMotion) {
            await page.screenshot({ path: "/tmp/opencode/ui-mobile-rtl.png", fullPage: true });
          }
          console.log(`  ✓ ${String(width).padStart(4)}px ${lang} reduced=${reducedMotion}`);
          await context.close();
        }
      }
    }
    console.log("\nAll UI checks passed.");
  } finally {
    if (browser) await browser.close();
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
    await Promise.race([new Promise((r) => server.proc.once("exit", r)), delay(2000)]);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("UI smoke FAILED:", err);
  process.exit(1);
});
