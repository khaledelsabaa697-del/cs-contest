// End-to-end smoke test for the contest platform.
// Starts a real server on a random port with a throwaway database, then checks
// the judge verdicts and that contestants never receive hidden test data.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = mkdtempSync(path.join(tmpdir(), "cs-contest-smoke-"));
const ADMIN_PASSWORD = "smoke-admin-secret";

let child;
let logs = "";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startServer(extraEnv = {}) {
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: "0", // ephemeral port; the server logs the port it actually bound
      DB_PATH: path.join(TMP, `contest-${Math.random().toString(36).slice(2)}.db`),
      RUNS_DIR: path.join(TMP, `runs-${Math.random().toString(36).slice(2)}`),
      ADMIN_PASSWORD,
      NODE_ENV: "test",
      // Verdict tests use many submissions, so the cooldown is disabled here.
      // Phase 3+ honours this; earlier phases simply ignore it.
      SUBMISSION_COOLDOWN_MS: "0",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => { logs += d.toString(); });
  proc.stderr.on("data", (d) => { logs += d.toString(); });

  let base = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const m = logs.match(/running at https?:\/\/localhost:(\d+)/);
    if (m) { base = `http://localhost:${m[1]}`; break; }
    if (proc.exitCode !== null) break;
    await delay(100);
  }
  if (!base) throw new Error(`Server did not start.\n${logs}`);
  // Wait for the API to be ready.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { proc, base };
    } catch {}
    await delay(100);
  }
  throw new Error(`Server health check failed.\n${logs}`);
}

async function api(base, urlPath, { method = "GET", body, token, adminToken } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (adminToken) headers["Authorization"] = `Bearer ${adminToken}`;
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForVerdict(base, id) {
  const deadline = Date.now() + 30000;
  let last;
  while (Date.now() < deadline) {
    const r = await api(base, `/api/submissions/${id}`);
    assert.equal(r.status, 200, `submission ${id} lookup failed: ${JSON.stringify(r.data)}`);
    last = r.data;
    if (!["Pending", "Judging"].includes(last.status)) return last;
    await delay(200);
  }
  throw new Error(`Submission ${id} never finished: ${JSON.stringify(last)}`);
}

async function submit(base, { handle, problemId, code, token, contestantId, bogusContestantId }) {
  const body = { problemId, code };
  // Before token auth exists the server needs contestantId in the body; later
  // phases ignore it and derive the contestant from the token.
  if (contestantId !== undefined) body.contestantId = contestantId;
  if (bogusContestantId !== undefined) body.contestantId = bogusContestantId;
  const r = await api(base, "/api/submissions", { method: "POST", token, body });
  return { ...r, id: r.data?.id };
}

const CORRECT = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a + b << endl; return 0; }
`;
const WRONG = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a - b << endl; return 0; }
`;
const COMPILE_ERROR = `#include <iostream>
int main( { this is not valid C++ }
`;
const INFINITE_LOOP = `int main() { while (true) {} return 0; }
`;
const NO_INPUT = `#include <iostream>
int main() { std::cout << 3 << std::endl; return 0; }
`;
const EXTRA_WHITESPACE = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << "\\n   " << a + b << "    \\n\\n"; return 0; }
`;
const MEMORY_HOG = `#include <iostream>
int main() {
  size_t n = 2000000000ULL;
  char* p = new char[n];
  for (size_t i = 0; i < n; i += 4096) p[i] = char(i);
  std::cout << (int)p[0] << std::endl;
  return 0;
}
`;

let contestantHasToken = false;

async function register(base, handle) {
  const r = await api(base, "/api/contestants", { method: "POST", body: { handle } });
  assert.equal(r.status, 201, `register ${handle}: ${JSON.stringify(r.data)}`);
  if (r.data.token) contestantHasToken = true; // phase 3+
  return r.data; // { id, handle, ... , token? (phase 3+) }
}

async function main() {
  const server = await startServer();
  child = server.proc;
  const base = server.base;

  try {
    const login = await api(base, "/api/admin/login", {
      method: "POST", body: { password: ADMIN_PASSWORD },
    });
    assert.equal(login.status, 200, `admin login: ${JSON.stringify(login.data)}`);
    const adminToken = login.data.token;
    assert.ok(typeof adminToken === "string" && adminToken.length > 0, "admin login must return a token");

    const problem = await api(base, "/api/admin/problems", {
      method: "POST", adminToken,
      body: { title: "A + B", statement: "Read two integers and print their sum.", timeLimitMs: 1000 },
    });
    assert.equal(problem.status, 201, `create problem: ${JSON.stringify(problem.data)}`);
    const pid = problem.data.id;

    for (const tc of [
      { input: "1 2\n", expectedOutput: "3\n", isSample: true, position: 1 },
      { input: "5 7\n", expectedOutput: "12\n", position: 2 },
    ]) {
      const r = await api(base, `/api/admin/problems/${pid}/testcases`, {
        method: "POST", adminToken, body: tc,
      });
      assert.equal(r.status, 201, `add test case: ${JSON.stringify(r.data)}`);
    }

    const cases = [
      { name: "correct", code: CORRECT, expect: "Accepted", handle: "smoke_correct" },
      { name: "wrong", code: WRONG, expect: "Wrong Answer", handle: "smoke_wrong" },
      { name: "compile error", code: COMPILE_ERROR, expect: "Compilation Error", handle: "smoke_ce" },
      { name: "infinite loop", code: INFINITE_LOOP, expect: "Time Limit Exceeded", handle: "smoke_tle" },
      { name: "reads no input", code: NO_INPUT, expect: "Wrong Answer", handle: "smoke_noinput" },
      { name: "extra whitespace", code: EXTRA_WHITESPACE, expect: "Accepted", handle: "smoke_ws" },
    ];
    if (process.env.JUDGE_MODE === "docker") {
      cases.push({ name: "memory hog", code: MEMORY_HOG, expect: "Memory Limit Exceeded", handle: "smoke_mle" });
    }

    for (const c of cases) {
      const who = await register(base, c.handle);
      const sent = await submit(base, {
        handle: c.handle,
        problemId: pid,
        code: c.code,
        token: who.token,
        contestantId: who.id,
      });
      assert.equal(sent.status, 201, `${c.name}: submit failed: ${JSON.stringify(sent.data)}`);
      const verdict = await waitForVerdict(base, sent.id);
      assert.equal(verdict.status, c.expect, `${c.name}: expected ${c.expect}, got ${verdict.status}`);
      console.log(`  ✓ ${c.name.padEnd(16)} → ${verdict.status}`);

      if (c.name === "wrong") {
        // Hidden test data must never be returned to contestants.
        assert.ok(!/Expected:|Got:/.test(verdict.detail || ""), "contestant detail leaked expected/got output");
        assert.ok(!String(verdict.detail).includes("12"), "contestant detail leaked hidden expected output");
      }
      if (c.name === "compile error") {
        assert.ok((verdict.detail || "").length > 0, "compile error detail should be shown");
      }
    }

    // A second accepted solution must not get first blood.
    const second = await register(base, "smoke_second");
    const s2 = await submit(base, {
      problemId: pid, code: CORRECT, token: second.token, contestantId: second.id,
    });
    const v2 = await waitForVerdict(base, s2.id);
    assert.equal(v2.status, "Accepted");
    assert.equal(v2.isFirstBlood, false, "second accepted solver must not get first blood");

    // Phase 3+: tokens exist, a bogus body contestantId must be ignored and
    // admin login must never hand back the password itself.
    if (contestantHasToken) {
      assert.notEqual(adminToken, ADMIN_PASSWORD, "admin login must not return the password");
      const t = await register(base, "smoke_token_check");
      const sent = await submit(base, {
        problemId: pid, code: WRONG, token: t.token, bogusContestantId: 999999,
      });
      assert.equal(sent.status, 201, `token submit: ${JSON.stringify(sent.data)}`);
      const v = await waitForVerdict(base, sent.id);
      assert.equal(v.status, "Wrong Answer");
      console.log("  ✓ token auth ignores contestantId in body");
    }

    const board = await api(base, "/api/scoreboard");
    assert.equal(board.status, 200);
    assert.ok(Array.isArray(board.data.problems) && board.data.problems.length >= 1, "scoreboard has problems");
    assert.ok(Array.isArray(board.data.scoreboard) && board.data.scoreboard.length >= 1, "scoreboard has contestants");
    console.log("  ✓ scoreboard endpoint works");

    console.log("\nAll smoke checks passed.");
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((r) => child.once("exit", r)), delay(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\nSmoke test FAILED:", err);
  if (child && child.exitCode === null) child.kill("SIGKILL");
  console.error(logs);
  process.exit(1);
});
