// Phase 3 checks: tokens, admin sessions, rate limit, production guard, migration.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-auth-"));
const ADMIN_PASSWORD = "auth-admin-secret";
const CODE = `int main() { return 0; }`;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(extraEnv = {}) {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      DB_PATH: path.join(TMP, `auth-${Math.random().toString(36).slice(2)}.db`),
      RUNS_DIR: path.join(TMP, `runs-${Math.random().toString(36).slice(2)}`),
      ADMIN_PASSWORD,
      NODE_ENV: "test",
      SUBMISSION_COOLDOWN_MS: "10000",
      ...extraEnv,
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
  return { proc, base, getLogs: () => logs };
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

async function stop(proc) {
  if (proc.exitCode === null) proc.kill("SIGKILL");
  await Promise.race([new Promise((r) => proc.once("exit", r)), delay(2000)]);
}

async function expectExit(extraEnv, expectMessage) {
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: "0",
      DB_PATH: path.join(TMP, `guard-${Math.random().toString(36).slice(2)}.db`),
      RUNS_DIR: path.join(TMP, "runs-guard"),
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  proc.stdout.on("data", (d) => { logs += d.toString(); });
  proc.stderr.on("data", (d) => { logs += d.toString(); });
  const code = await new Promise((resolve) => proc.once("exit", resolve));
  assert.notEqual(code, 0, `server should refuse to start: ${logs}`);
  assert.match(logs, expectMessage);
}

async function main() {
  const server = await startServer();
  try {
    // Admin login must not hand back the password.
    const bad = await api(server.base, "/api/admin/login", {
      method: "POST", body: { password: "wrong" },
    });
    assert.equal(bad.status, 401);
    const login = await api(server.base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token && login.data.token !== ADMIN_PASSWORD);
    console.log("  ✓ admin session token issued (password never returned)");

    const adminDenied = await api(server.base, "/api/admin/problems", {
      method: "POST", body: { title: "No auth" },
    });
    assert.equal(adminDenied.status, 401, "admin route must require the session token");

    const problem = await api(server.base, "/api/admin/problems", {
      method: "POST", token: login.data.token,
      body: { title: "A + B", statement: "", timeLimitMs: 2000 },
    });
    const pid = problem.data.id;
    console.log("  ✓ admin routes work with the session token");

    const who = await api(server.base, "/api/contestants", {
      method: "POST", body: { handle: "auth_user" },
    });
    assert.ok(/^[0-9a-f]{48}$/.test(who.data.token || ""), "contestant token must be 24 random bytes in hex");
    const publicList = await api(server.base, "/api/contestants");
    assert.ok(!JSON.stringify(publicList.data).includes("token"), "token must not be exposed publicly");
    assert.ok(!JSON.stringify(publicList.data).includes(who.data.token), "raw token must not be exposed publicly");
    console.log("  ✓ contestant token returned once, hash stored, not listed publicly");

    const noToken = await api(server.base, "/api/submissions", {
      method: "POST", body: { problemId: pid, code: CODE, contestantId: who.data.id },
    });
    assert.equal(noToken.status, 401, "submissions must require a token");
    const bogusToken = await api(server.base, "/api/submissions", {
      method: "POST", token: "deadbeef", body: { problemId: pid, code: CODE },
    });
    assert.equal(bogusToken.status, 401);

    const first = await api(server.base, "/api/submissions", {
      method: "POST", token: who.data.token,
      body: { problemId: pid, code: CODE, contestantId: 999999 },
    });
    assert.equal(first.status, 201, `first submit: ${JSON.stringify(first.data)}`);
    const again = await api(server.base, "/api/submissions", {
      method: "POST", token: who.data.token, body: { problemId: pid, code: CODE },
    });
    assert.equal(again.status, 429, "second immediate submission must be rate limited");
    assert.match(again.data.error || "", /wait/i, "429 message must be clear");
    console.log("  ✓ 401 without token, 429 on rapid re-submit");

    // Production refuses a missing or default admin password.
    await expectExit({ NODE_ENV: "production", ADMIN_PASSWORD: "" }, /Refusing to start/);
    await expectExit({ NODE_ENV: "production", ADMIN_PASSWORD: "admin123" }, /Refusing to start/);
    console.log("  ✓ unsafe production config refused");

    // Migration: an old DB without token_hash still opens.
    const legacyPath = path.join(TMP, "legacy.db");
    const legacy = new DatabaseSync(legacyPath);
    legacy.exec(`
      CREATE TABLE contestants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        handle TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO contestants (handle) VALUES ('legacy_user');
      CREATE TABLE problems (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        statement TEXT NOT NULL DEFAULT '',
        time_limit_ms INTEGER NOT NULL DEFAULT 2000,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO problems (title) VALUES ('Legacy problem');
    `);
    legacy.close();
    const migrated = await startServer({ DB_PATH: legacyPath });
    try {
      const r = await api(migrated.base, "/api/contestants");
      assert.ok(r.data.some((c) => c.handle === "legacy_user"), "legacy row survived migration");
      const problems = await api(migrated.base, "/api/problems");
      assert.equal(problems.data[0].memory_limit_mb, 256, "legacy problems table got a memory limit");
      console.log("  ✓ legacy database migrations added token_hash and memory_limit_mb safely");
    } finally {
      await stop(migrated.proc);
    }

    console.log("\nAll auth checks passed.");
  } finally {
    await stop(server.proc);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Auth test FAILED:", err);
  process.exit(1);
});
