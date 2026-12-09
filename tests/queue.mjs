// Phase 2 checks: async queue, Judging status/event, and startup recovery.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { io as ioClient } from "socket.io-client";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-queue-"));
const DB_PATH = path.join(TMP, "contest.db");
const RUNS_DIR = path.join(TMP, "runs");
const ADMIN_PASSWORD = "queue-admin-secret";

const CORRECT = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a + b << endl; return 0; }
`;
const SLOW = `#include <iostream>
#include <unistd.h>
using namespace std;
int main() { sleep(2); int a, b; cin >> a >> b; cout << a + b << endl; return 0; }
`;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  let logs = "";
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0",
      DB_PATH,
      RUNS_DIR,
      ADMIN_PASSWORD,
      NODE_ENV: "test",
      JUDGE_WORKERS: "1",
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

async function waitFor(base, id, wanted) {
  const deadline = Date.now() + 30000;
  let last;
  while (Date.now() < deadline) {
    const r = await api(base, `/api/submissions/${id}`);
    last = r.data;
    if (wanted.includes(last.status)) return last;
    await delay(100);
  }
  throw new Error(`Submission ${id} never reached ${wanted}: ${JSON.stringify(last)}`);
}

async function stop(proc) {
  if (proc.exitCode === null) proc.kill("SIGKILL");
  await Promise.race([new Promise((r) => proc.once("exit", r)), delay(2000)]);
}

async function main() {
  let server = await startServer();
  try {
    const login = await api(server.base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    });
    const adminToken = login.data.token;
    const problem = await api(server.base, "/api/admin/problems", {
      method: "POST", token: adminToken,
      body: { title: "A + B", statement: "", timeLimitMs: 5000 },
    });
    const pid = problem.data.id;
    await api(server.base, `/api/admin/problems/${pid}/testcases`, {
      method: "POST", token: adminToken,
      body: { input: "1 2\n", expectedOutput: "3\n", isSample: true, position: 1 },
    });
    const who = await api(server.base, "/api/contestants", {
      method: "POST", body: { handle: "queue_tester" },
    });
    const contestantToken = who.data.token;

    const socket = ioClient(server.base);
    const events = { new: [], judging: [], judged: [] };
    socket.on("submission:new", (d) => events.new.push(d));
    socket.on("submission:judging", (d) => events.judging.push(d));
    socket.on("submission:judged", (d) => events.judged.push(d));
    await new Promise((resolve) => socket.on("connect", resolve));

    const started = Date.now();
    const sent = await api(server.base, "/api/submissions", {
      method: "POST", token: contestantToken, body: { problemId: pid, code: CORRECT },
    });
    assert.equal(sent.status, 201);
    assert.equal(sent.data.status, "Pending", "POST must return immediately with Pending");
    assert.ok(Date.now() - started < 1000, "POST must not wait for judging");
    console.log(`  ✓ POST returns immediately (${Date.now() - started} ms)`);

    const v = await waitFor(server.base, sent.data.id, ["Accepted"]);
    assert.equal(v.status, "Accepted");
    assert.ok(events.judging.some((e) => e.submissionId === sent.data.id), "submission:judging was not emitted");
    assert.ok(events.judged.some((e) => e.submissionId === sent.data.id), "submission:judged was not emitted");
    console.log("  ✓ Judging + judged socket events observed");

    // Kill the server while a job is Judging, then restart with the same DB.
    const slow = await api(server.base, "/api/submissions", {
      method: "POST", token: contestantToken, body: { problemId: pid, code: SLOW },
    });
    await waitFor(server.base, slow.data.id, ["Judging"]);
    await stop(server.proc);
    console.log("  ✓ Killed server during judging");

    server = await startServer();
    assert.match(server.getLogs(), /Re-enqueued 1 unfinished submission/, "startup did not re-enqueue the job");
    const recovered = await waitFor(server.base, slow.data.id, ["Accepted"]);
    assert.equal(recovered.status, "Accepted", "recovered submission was not judged");
    console.log("  ✓ Startup recovery judged the unfinished submission");

    socket.close();
    console.log("\nAll queue checks passed.");
  } finally {
    await stop(server.proc);
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Queue test FAILED:", err);
  process.exit(1);
});
