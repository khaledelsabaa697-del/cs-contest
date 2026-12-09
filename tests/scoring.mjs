// Phase 5 checks: contest window, ICPC penalty, freeze and rejudge.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { io as ioClient } from "socket.io-client";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-scoring-"));
const ADMIN_PASSWORD = "scoring-admin-secret";
const CORRECT = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a + b << endl; return 0; }
`;
const WRONG = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a - b << endl; return 0; }
`;
const CE = `int main( { nope`;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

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
      SUBMISSION_COOLDOWN_MS: "0",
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

async function submit(base, token, problemId, code) {
  return api(base, "/api/submissions", { method: "POST", token, body: { problemId, code } });
}

async function waitFor(base, id, wanted) {
  const deadline = Date.now() + 30000;
  let last;
  while (Date.now() < deadline) {
    last = (await api(base, `/api/submissions/${id}`)).data;
    if (wanted.includes(last.status)) return last;
    await delay(150);
  }
  throw new Error(`Submission ${id} never reached ${wanted}: ${JSON.stringify(last)}`);
}

async function main() {
  const { proc, base } = await startServer();
  try {
    const adminToken = (await api(base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    })).data.token;
    const pid = (await api(base, "/api/admin/problems", {
      method: "POST", token: adminToken,
      body: { title: "A + B", statement: "", timeLimitMs: 2000 },
    })).data.id;
    await api(base, `/api/admin/problems/${pid}/testcases`, {
      method: "POST", token: adminToken,
      body: { input: "1 2\n", expectedOutput: "3\n", position: 1 },
    });
    const contestant = (await api(base, "/api/contestants", {
      method: "POST", body: { handle: "icpc_a" },
    })).data;

    // --- Contest window ---
    await api(base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: iso(3600000), endTime: iso(7200000), freezeMinutes: 0 },
    });
    const tooEarly = await submit(base, contestant.token, pid, CORRECT);
    assert.equal(tooEarly.status, 403);
    assert.match(tooEarly.data.error || "", /not started/i);
    console.log("  ✓ submission before the start is rejected");

    const start = iso(-180000); // 3 minutes ago
    await api(base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: start, endTime: iso(3600000), freezeMinutes: 0 },
    });

    const wrong1 = (await submit(base, contestant.token, pid, WRONG)).data;
    const ce = (await submit(base, contestant.token, pid, CE)).data;
    const wrong2 = (await submit(base, contestant.token, pid, WRONG)).data;
    const ok = (await submit(base, contestant.token, pid, CORRECT)).data;
    for (const id of [wrong1.id, ce.id, wrong2.id, ok.id]) {
      await waitFor(base, id, ["Accepted", "Wrong Answer", "Compilation Error"]);
    }
    const accepted = await waitFor(base, ok.id, ["Accepted"]);
    console.log("  ✓ wrong, CE, wrong, correct judged");

    const expectedMinutes = Math.max(0, Math.floor(
      (new Date(accepted.createdAt) - new Date(start)) / 60000
    ));
    const board = await api(base, "/api/scoreboard");
    const row = board.data.scoreboard.find((r) => r.handle === "icpc_a");
    assert.ok(row, "contestant missing from scoreboard");
    assert.equal(row.solved, 1);
    // Two wrong answers count (+20 each); the compilation error does not.
    assert.equal(row.penalty, expectedMinutes + 40, `penalty ${row.penalty} != ${expectedMinutes} + 40`);
    assert.equal(row.first_bloods, 1);
    const cell = board.data.details[row.contestant_id].problems[pid];
    assert.equal(cell.attempts, 2);
    assert.equal(cell.solvedTime, expectedMinutes);
    console.log(`  ✓ ICPC penalty = ${expectedMinutes} + 2×20 = ${row.penalty}, CE excluded`);

    await api(base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: start, endTime: iso(-1000), freezeMinutes: 0 },
    });
    const tooLate = await submit(base, contestant.token, pid, CORRECT);
    assert.equal(tooLate.status, 403);
    assert.match(tooLate.data.error || "", /ended/i);
    console.log("  ✓ submission after the end is rejected");

    // --- Freeze: end in 30s with a 1-minute freeze => already frozen.
    await api(base, "/api/admin/contest", {
      method: "POST", token: adminToken,
      body: { startTime: iso(-180000), endTime: iso(30000), freezeMinutes: 1 },
    });
    assert.equal((await api(base, "/api/contest")).data.frozen, true);

    const publicSocket = ioClient(base);
    const adminSocket = ioClient(base, { auth: { token: adminToken } });
    let publicBoard, adminBoard;
    publicSocket.on("scoreboard:update", (p) => { publicBoard = p; });
    adminSocket.on("scoreboard:update", (p) => { adminBoard = p; });
    await Promise.all([
      new Promise((r) => publicSocket.on("connect", r)),
      new Promise((r) => adminSocket.on("connect", r)),
    ]);

    const other = (await api(base, "/api/contestants", {
      method: "POST", body: { handle: "icpc_b" },
    })).data;
    const frozenSolve = (await submit(base, other.token, pid, CORRECT)).data;
    await waitFor(base, frozenSolve.id, ["Accepted"]);
    await delay(300);

    const publicRest = (await api(base, "/api/scoreboard")).data;
    const adminRest = (await api(base, "/api/scoreboard", { token: adminToken })).data;
    const solvedCount = (payload, handle) => payload.scoreboard.find((r) => r.handle === handle)?.solved || 0;
    assert.equal(solvedCount(publicRest, "icpc_b"), 0, "public board must stay frozen");
    assert.equal(solvedCount(adminRest, "icpc_b"), 1, "admin board must stay live");
    assert.equal(publicRest.frozen, true);
    assert.equal(solvedCount(publicBoard, "icpc_b"), 0, "public socket must get the frozen snapshot");
    assert.equal(solvedCount(adminBoard, "icpc_b"), 1, "admin socket must get live data");
    console.log("  ✓ freeze holds the public board while admin sees live updates");
    publicSocket.close();
    adminSocket.close();

    // --- Rejudge ---
    const rejudge = await api(base, `/api/admin/submissions/${ok.id}/rejudge`, {
      method: "POST", token: adminToken,
    });
    assert.equal(rejudge.status, 200);
    assert.equal(rejudge.data.status, "Pending");
    const again = await waitFor(base, ok.id, ["Accepted"]);
    assert.equal(again.status, "Accepted");
    const after = (await api(base, "/api/scoreboard", { token: adminToken })).data;
    assert.equal(after.scoreboard.find((r) => r.handle === "icpc_a").solved, 1, "rejudge duplicated or lost the solve");
    console.log("  ✓ rejudge re-queued and re-judged the submission");

    console.log("\nAll scoring checks passed.");
  } finally {
    if (proc.exitCode === null) proc.kill("SIGKILL");
    await Promise.race([new Promise((r) => proc.once("exit", r)), delay(2000)]);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Scoring test FAILED:", err);
  process.exit(1);
});
