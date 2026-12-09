import express from "express";
import http from "http";
import https from "https";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";
import { Server as SocketIOServer } from "socket.io";
import { spawn } from "child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
const RUN_TIMEOUT_MS = 2000; // judge execution timeout (ms)
const MAX_OUTPUT_BYTES = 64 * 1024;
const SSL_CERT_PATH = process.env.SSL_CERT_PATH;
const SSL_KEY_PATH = process.env.SSL_KEY_PATH;

const app = express();

let server;
if (SSL_CERT_PATH && SSL_KEY_PATH) {
  const httpsOptions = {
    cert: fs.readFileSync(SSL_CERT_PATH),
    key: fs.readFileSync(SSL_KEY_PATH),
  };
  server = https.createServer(httpsOptions, app);
} else {
  server = http.createServer(app);
}
const io = new SocketIOServer(server);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));

// DB setup
const dbPath = path.join(__dirname, "contest.db");
const db = new DatabaseSync(dbPath);

db.exec(`
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS contestants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handle TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  statement TEXT NOT NULL DEFAULT '',
  time_limit_ms INTEGER NOT NULL DEFAULT 2000,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS test_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id INTEGER NOT NULL,
  input TEXT NOT NULL,
  expected_output TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(problem_id) REFERENCES problems(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contestant_id INTEGER NOT NULL,
  problem_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending', -- Pending|Accepted|Wrong Answer|Runtime Error|Compilation Error|Time Limit Exceeded
  verdict_detail TEXT NOT NULL DEFAULT '',
  is_first_blood INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  judged_at TEXT,
  FOREIGN KEY(contestant_id) REFERENCES contestants(id) ON DELETE CASCADE,
  FOREIGN KEY(problem_id) REFERENCES problems(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS solves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contestant_id INTEGER NOT NULL,
  problem_id INTEGER NOT NULL,
  submission_id INTEGER NOT NULL,
  is_first_blood INTEGER NOT NULL DEFAULT 0,
  solved_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(contestant_id, problem_id),
  FOREIGN KEY(contestant_id) REFERENCES contestants(id) ON DELETE CASCADE,
  FOREIGN KEY(problem_id) REFERENCES problems(id) ON DELETE CASCADE,
  FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_submissions_problem ON submissions(problem_id);
CREATE INDEX IF NOT EXISTS idx_submissions_contestant ON submissions(contestant_id);
CREATE INDEX IF NOT EXISTS idx_solves_problem ON solves(problem_id);
`);

// Helpers
function nowIso() {
  return new Date().toISOString();
}

function normalizeOutput(s) {
  return (s ?? "").replace(/\r\n/g, "\n").trimEnd();
}

function adminAuth(req, res, next) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const token = header.slice("Bearer ".length);
  if (token !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

function ensureDirs() {
  const runsDir = path.join(__dirname, "runs");
  if (!fs.existsSync(runsDir)) fs.mkdirSync(runsDir, { recursive: true });
  return runsDir;
}

async function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || __dirname,
      windowsHide: true,
      env: { ...process.env, ...(opts.env || {}) }
    });
    let stdout = "";
    let stderr = "";
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch {}
    }, opts.timeoutMs || RUN_TIMEOUT_MS);

    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += d.toString();
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, killed, timeout: killed });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), killed: false, timeout: false, error: true });
    });
  });
}

async function judgeSubmission(submissionId) {
  const runsDir = ensureDirs();

  const subStmt = db.prepare(`
    SELECT s.*, c.handle, p.title AS problem_title
    FROM submissions s
    JOIN contestants c ON c.id = s.contestant_id
    JOIN problems p ON p.id = s.problem_id
    WHERE s.id = ?
  `);
  const submission = subStmt.get(submissionId);
  if (!submission) return;

  const tcs = db.prepare(`
    SELECT input, expected_output FROM test_cases
    WHERE problem_id = ?
    ORDER BY position ASC, id ASC
  `).all(submission.problem_id);

  if (!tcs || tcs.length === 0) {
    db.prepare(`UPDATE submissions SET status=?, verdict_detail=?, judged_at=? WHERE id=?`)
      .run("Wrong Answer", "No test cases configured for this problem.", nowIso(), submissionId);
    io.emit("submission:judged", { submissionId, status: "Wrong Answer" });
    await broadcastScoreboard();
    return;
  }

  const jobId = crypto.randomBytes(8).toString("hex");
  const jobDir = path.join(runsDir, `sub_${submissionId}_${jobId}`);
  fs.mkdirSync(jobDir, { recursive: true });

  const cppPath = path.join(jobDir, "main.cpp");
  const exePath = path.join(jobDir, "main.exe");
  fs.writeFileSync(cppPath, submission.code, "utf8");

  // Compile
  const compileRes = await runCommand("g++", ["-O2", "-std=c++17", cppPath, "-o", exePath], {
    cwd: jobDir,
    timeoutMs: 10000
  });

  if (compileRes.error || !fs.existsSync(exePath)) {
    const detail = (compileRes.stderr || compileRes.stdout || "Compilation failed.").slice(0, 4000);
    db.prepare(`UPDATE submissions SET status=?, verdict_detail=?, judged_at=? WHERE id=?`)
      .run("Compilation Error", detail, nowIso(), submissionId);
    cleanupDir(jobDir);
    io.emit("submission:judged", { submissionId, status: "Compilation Error", contestant: submission.handle, problem: submission.problem_title });
    await broadcastScoreboard();
    return;
  }

  // Run against test cases
  let finalStatus = "Accepted";
  let finalDetail = "All test cases passed.";

  for (let i = 0; i < tcs.length; i++) {
    const tc = tcs[i];
    const runRes = await runCommand(exePath, [], {
      cwd: jobDir,
      timeoutMs: RUN_TIMEOUT_MS,
      env: {}
    });

    if (runRes.timeout) {
      finalStatus = "Time Limit Exceeded";
      finalDetail = `Time limit exceeded on test case ${i + 1}.`;
      break;
    }
    if (runRes.code !== 0 && !runRes.timeout) {
      finalStatus = "Runtime Error";
      finalDetail = `Runtime error on test case ${i + 1} (exit code ${runRes.code}).\n${(runRes.stderr || "").slice(0, 2000)}`;
      break;
    }

    const actual = normalizeOutput(runRes.stdout);
    const expected = normalizeOutput(tc.expected_output);
    if (actual !== expected) {
      finalStatus = "Wrong Answer";
      finalDetail = `Wrong answer on test case ${i + 1}.\nExpected:\n${expected.slice(0, 1000)}\n\nGot:\n${actual.slice(0, 1000)}`;
      break;
    }
  }

  // Persist result + first blood
  let isFirstBlood = 0;
  if (finalStatus === "Accepted") {
    const existingSolve = db.prepare(`SELECT id, is_first_blood FROM solves WHERE problem_id = ? ORDER BY solved_at ASC, id ASC LIMIT 1`).get(submission.problem_id);
    const alreadySolved = db.prepare(`SELECT id FROM solves WHERE contestant_id = ? AND problem_id = ?`).get(submission.contestant_id, submission.problem_id);

    if (!alreadySolved) {
      const isFb = (!existingSolve) ? 1 : 0;
      isFirstBlood = isFb;
      db.prepare(`INSERT INTO solves (contestant_id, problem_id, submission_id, is_first_blood) VALUES (?, ?, ?, ?)`)
        .run(submission.contestant_id, submission.problem_id, submissionId, isFb);
    }
  }

  db.prepare(`UPDATE submissions SET status=?, verdict_detail=?, is_first_blood=?, judged_at=? WHERE id=?`)
    .run(finalStatus, finalDetail, isFirstBlood, nowIso(), submissionId);

  cleanupDir(jobDir);

  io.emit("submission:judged", {
    submissionId,
    status: finalStatus,
    contestant: submission.handle,
    problem: submission.problem_title,
    problemId: submission.problem_id,
    isFirstBlood: !!isFirstBlood
  });

  if (finalStatus === "Accepted" && isFirstBlood) {
    io.emit("contest:firstblood", {
      contestant: submission.handle,
      problem: submission.problem_title,
      problemId: submission.problem_id,
      submissionId
    });
  }

  await broadcastScoreboard();
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

async function broadcastScoreboard() {
  const rows = db.prepare(`
    SELECT
      c.id AS contestant_id,
      c.handle,
      COUNT(sv.id) AS solved,
      COALESCE(SUM(sv.is_first_blood), 0) AS first_bloods
    FROM contestants c
    LEFT JOIN solves sv ON sv.contestant_id = c.id
    GROUP BY c.id, c.handle
    ORDER BY solved DESC, first_bloods DESC, c.handle ASC
  `).all();

  const problems = db.prepare(`SELECT id, title FROM problems ORDER BY id ASC`).all();

  const perContestant = {};
  for (const c of rows) perContestant[c.contestant_id] = { handle: c.handle, solved: c.solved, first_bloods: c.first_bloods, problems: {} };

  const solveRows = db.prepare(`
    SELECT sv.contestant_id, sv.problem_id, sv.is_first_blood, sv.solved_at
    FROM solves sv
  `).all();

  for (const sr of solveRows) {
    if (!perContestant[sr.contestant_id]) continue;
    perContestant[sr.contestant_id].problems[sr.problem_id] = {
      solved: true,
      isFirstBlood: !!sr.is_first_blood,
      solvedAt: sr.solved_at
    };
  }

  io.emit("scoreboard:update", { problems, scoreboard: rows, details: perContestant });
}

// REST API
app.get("/api/health", (req, res) => res.json({ ok: true }));

app.get("/api/problems", (req, res) => {
  const problems = db.prepare(`SELECT id, title, statement, time_limit_ms, created_at FROM problems ORDER BY id ASC`).all();
  res.json(problems);
});

app.get("/api/problems/:id", (req, res) => {
  const id = Number(req.params.id);
  const problem = db.prepare(`SELECT id, title, statement, time_limit_ms, created_at FROM problems WHERE id = ?`).get(id);
  if (!problem) return res.status(404).json({ error: "Problem not found" });
  const samples = db.prepare(`SELECT input, expected_output FROM test_cases WHERE problem_id = ? AND is_sample = 1 ORDER BY position ASC, id ASC`).all(id);
  res.json({ ...problem, samples });
});

app.post("/api/contestants", (req, res) => {
  const handle = String(req.body?.handle || "").trim();
  if (!handle || handle.length < 2 || handle.length > 32) {
    return res.status(400).json({ error: "Handle must be 2-32 characters." });
  }
  try {
    const info = db.prepare(`INSERT INTO contestants (handle) VALUES (?)`).run(handle);
    const contestant = db.prepare(`SELECT id, handle, created_at FROM contestants WHERE id = ?`).get(info.lastInsertRowid);
    io.emit("contestants:update");
    broadcastScoreboard();
    res.status(201).json(contestant);
  } catch (e) {
    return res.status(409).json({ error: "Handle already exists." });
  }
});

app.get("/api/contestants", (req, res) => {
  const rows = db.prepare(`SELECT id, handle, created_at FROM contestants ORDER BY id ASC`).all();
  res.json(rows);
});

app.post("/api/submissions", async (req, res) => {
  const contestantId = Number(req.body?.contestantId);
  const problemId = Number(req.body?.problemId);
  const code = String(req.body?.code || "");

  if (!contestantId || !problemId) return res.status(400).json({ error: "contestantId and problemId are required." });
  if (!code.trim()) return res.status(400).json({ error: "Code is empty." });
  if (code.length > 200000) return res.status(400).json({ error: "Code too large." });

  const c = db.prepare(`SELECT id FROM contestants WHERE id = ?`).get(contestantId);
  if (!c) return res.status(404).json({ error: "Contestant not found." });
  const p = db.prepare(`SELECT id FROM problems WHERE id = ?`).get(problemId);
  if (!p) return res.status(404).json({ error: "Problem not found." });

  const info = db.prepare(`INSERT INTO submissions (contestant_id, problem_id, code, status) VALUES (?, ?, ?, 'Pending')`)
    .run(contestantId, problemId, code);
  const submissionId = Number(info.lastInsertRowid);

  io.emit("submission:new", { submissionId, contestantId, problemId });

  // Judge async
  judgeSubmission(submissionId).catch((err) => {
    console.error("Judge error:", err);
    db.prepare(`UPDATE submissions SET status=?, verdict_detail=?, judged_at=? WHERE id=?`)
      .run("Runtime Error", "Judge internal error.", nowIso(), submissionId);
    io.emit("submission:judged", { submissionId, status: "Runtime Error" });
    broadcastScoreboard();
  });

  res.status(201).json({ id: submissionId, status: "Pending" });
});

app.get("/api/submissions/recent", (req, res) => {
  const limit = Math.min(Number(req.query.limit || 30), 100);
  const rows = db.prepare(`
    SELECT s.id, s.status, s.is_first_blood, s.created_at, s.judged_at,
           c.handle AS contestant, p.title AS problem, p.id AS problem_id
    FROM submissions s
    JOIN contestants c ON c.id = s.contestant_id
    JOIN problems p ON p.id = s.problem_id
    ORDER BY s.id DESC
    LIMIT ?
  `).all(limit);
  res.json(rows);
});

app.get("/api/scoreboard", async (req, res) => {
  const rows = db.prepare(`
    SELECT c.id AS contestant_id, c.handle,
      COUNT(sv.id) AS solved,
      COALESCE(SUM(sv.is_first_blood), 0) AS first_bloods
    FROM contestants c
    LEFT JOIN solves sv ON sv.contestant_id = c.id
    GROUP BY c.id, c.handle
    ORDER BY solved DESC, first_bloods DESC, c.handle ASC
  `).all();
  const problems = db.prepare(`SELECT id, title FROM problems ORDER BY id ASC`).all();
  res.json({ problems, scoreboard: rows });
});

// Admin endpoints
app.post("/api/admin/login", (req, res) => {
  const password = String(req.body?.password || "");
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Invalid password." });
  res.json({ token: ADMIN_PASSWORD });
});

app.post("/api/admin/problems", adminAuth, (req, res) => {
  const title = String(req.body?.title || "").trim();
  const statement = String(req.body?.statement || "").trim();
  const timeLimitMs = Number(req.body?.timeLimitMs || 2000);
  if (!title) return res.status(400).json({ error: "Title is required." });
  const info = db.prepare(`INSERT INTO problems (title, statement, time_limit_ms) VALUES (?, ?, ?)`)
    .run(title, statement, Number.isFinite(timeLimitMs) ? timeLimitMs : 2000);
  const problem = db.prepare(`SELECT * FROM problems WHERE id = ?`).get(info.lastInsertRowid);
  broadcastScoreboard();
  res.status(201).json(problem);
});

app.post("/api/admin/problems/:id/testcases", adminAuth, (req, res) => {
  const problemId = Number(req.params.id);
  const p = db.prepare(`SELECT id FROM problems WHERE id = ?`).get(problemId);
  if (!p) return res.status(404).json({ error: "Problem not found." });

  const input = String(req.body?.input ?? "");
  const expectedOutput = String(req.body?.expectedOutput ?? "");
  const isSample = req.body?.isSample ? 1 : 0;
  const position = Number(req.body?.position || 0);

  const info = db.prepare(`INSERT INTO test_cases (problem_id, input, expected_output, is_sample, position) VALUES (?, ?, ?, ?, ?)`)
    .run(problemId, input, expectedOutput, isSample, Number.isFinite(position) ? position : 0);
  const tc = db.prepare(`SELECT * FROM test_cases WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json(tc);
});

app.get("/api/admin/problems/:id/testcases", adminAuth, (req, res) => {
  const problemId = Number(req.params.id);
  const rows = db.prepare(`SELECT * FROM test_cases WHERE problem_id = ? ORDER BY position ASC, id ASC`).all(problemId);
  res.json(rows);
});

// Socket.io
io.on("connection", async (socket) => {
  // send initial scoreboard
  const rows = db.prepare(`
    SELECT c.id AS contestant_id, c.handle,
      COUNT(sv.id) AS solved,
      COALESCE(SUM(sv.is_first_blood), 0) AS first_bloods
    FROM contestants c
    LEFT JOIN solves sv ON sv.contestant_id = c.id
    GROUP BY c.id, c.handle
    ORDER BY solved DESC, first_bloods DESC, c.handle ASC
  `).all();
  const problems = db.prepare(`SELECT id, title FROM problems ORDER BY id ASC`).all();
  socket.emit("scoreboard:update", { problems, scoreboard: rows });
});

server.listen(PORT, () => {
  const proto = SSL_CERT_PATH && SSL_KEY_PATH ? "https" : "http";
  console.log(`Contest platform running at ${proto}://localhost:${PORT}`);
  if (SSL_CERT_PATH && SSL_KEY_PATH) {
    console.log("HTTPS enabled via SSL_CERT_PATH/SSL_KEY_PATH.");
  }
  console.log(`Admin password: ${ADMIN_PASSWORD} (set ADMIN_PASSWORD env to change)`);
});
