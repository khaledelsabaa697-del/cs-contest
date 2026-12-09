import express from "express";
import http from "http";
import https from "https";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";
import { Server as SocketIOServer } from "socket.io";
import { createJudgeQueue } from "./queue.js";
import { createScoring } from "./scoring.js";
import { createJudge } from "./judge.js";
import { createDockerRunner } from "./docker.js";
import { createAuth, hashToken } from "./auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
const RUN_TIMEOUT_MS = 2000; // fallback judge execution timeout (ms)
const JUDGE_WORKERS = Math.max(1, Number(process.env.JUDGE_WORKERS || 2) || 2);
const SUBMISSION_COOLDOWN_MS = Math.max(0, Number(process.env.SUBMISSION_COOLDOWN_MS ?? 10000) || 0);
const JUDGE_MODE = process.env.JUDGE_MODE === "docker" ? "docker" : "local";
const JUDGE_IMAGE = process.env.JUDGE_IMAGE || "cs-contest-judge";
const COMPILE_TIMEOUT_MS = Math.max(1000, Number(process.env.COMPILE_TIMEOUT_MS || 10000) || 10000);
const DEFAULT_MEMORY_MB = Math.max(64, Number(process.env.DEFAULT_MEMORY_MB || 256) || 256);
if (process.env.JUDGE_MODE && !["local", "docker"].includes(process.env.JUDGE_MODE)) {
  console.error("JUDGE_MODE must be 'local' or 'docker'.");
  process.exit(1);
}
const SSL_CERT_PATH = process.env.SSL_CERT_PATH;
const SSL_KEY_PATH = process.env.SSL_KEY_PATH;
// Allow tests / multiple instances to use isolated databases and run dirs.
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(__dirname, "contest.db");
const RUNS_DIR = process.env.RUNS_DIR ? path.resolve(process.env.RUNS_DIR) : path.join(__dirname, "runs");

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
const db = new DatabaseSync(DB_PATH);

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
  status TEXT NOT NULL DEFAULT 'Pending', -- Pending|Judging|Accepted|Wrong Answer|Runtime Error|Compilation Error|Time Limit Exceeded|Memory Limit Exceeded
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

CREATE TABLE IF NOT EXISTS contest (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  start_time TEXT,
  end_time TEXT,
  freeze_minutes INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO contest (id) VALUES (1);

CREATE INDEX IF NOT EXISTS idx_submissions_problem ON submissions(problem_id);
CREATE INDEX IF NOT EXISTS idx_submissions_contestant ON submissions(contestant_id);
CREATE INDEX IF NOT EXISTS idx_solves_problem ON solves(problem_id);
`);

function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Safe migrations for databases created before tokens / memory limits existed.
addColumnIfMissing("contestants", "token_hash", "TEXT");
addColumnIfMissing("problems", "memory_limit_mb", "INTEGER NOT NULL DEFAULT 256");
addColumnIfMissing("contest", "ceremony_started", "INTEGER NOT NULL DEFAULT 0");
addColumnIfMissing("contest", "ceremony_auto", "INTEGER NOT NULL DEFAULT 0");
addColumnIfMissing("contest", "ceremony_finished", "INTEGER NOT NULL DEFAULT 0");
addColumnIfMissing("contest", "ceremony_at", "TEXT");

const auth = createAuth({
  db,
  adminPassword: ADMIN_PASSWORD,
  rateLimitMs: SUBMISSION_COOLDOWN_MS,
});
const adminAuth = auth.adminAuth;

const scoring = createScoring({ db, io });
const dockerRunner = createDockerRunner({
  image: JUDGE_IMAGE,
  compileTimeoutMs: COMPILE_TIMEOUT_MS,
  maxOutputBytes: 64 * 1024,
  compileOutputBytes: 4000,
  memoryMb: DEFAULT_MEMORY_MB,
});
const judge = createJudge({
  db,
  io,
  scoring,
  config: {
    runsDir: RUNS_DIR,
    fallbackTimeoutMs: RUN_TIMEOUT_MS,
    compileTimeoutMs: COMPILE_TIMEOUT_MS,
    judgeMode: JUDGE_MODE,
    dockerRunner,
  },
});

if (JUDGE_MODE === "local") {
  console.warn("\n" + "!".repeat(72));
  console.warn("WARNING: JUDGE_MODE=local — student code runs directly on this host.");
  console.warn("For a real contest, build judge/Dockerfile and set JUDGE_MODE=docker.");
  console.warn("!".repeat(72) + "\n");
} else {
  console.log(`Judge mode: docker (image ${JUDGE_IMAGE}).`);
}

// FIFO queue with N workers; jobs are enqueued by POST /api/submissions and
// re-enqueued from the database on startup.
const queue = createJudgeQueue({
  workers: JUDGE_WORKERS,
  run: (id) => judge.judgeSubmission(id),
});

// REST API
app.get("/api/health", (req, res) => res.json({ ok: true }));

// Before the start, problem data is sealed for contestants; the Scribe keeps access.
function problemsSealed(req) {
  return scoring.getContestInfo().phase === "before" && !auth.isAdmin(req);
}

app.get("/api/problems", (req, res) => {
  if (problemsSealed(req)) return res.status(403).json({ error: "The trials have not begun." });
  const problems = db.prepare(`SELECT id, title, statement, time_limit_ms, memory_limit_mb, created_at FROM problems ORDER BY id ASC`).all();
  res.json(problems);
});

app.get("/api/problems/:id", (req, res) => {
  if (problemsSealed(req)) return res.status(403).json({ error: "The trials have not begun." });
  const id = Number(req.params.id);
  const problem = db.prepare(`SELECT id, title, statement, time_limit_ms, memory_limit_mb, created_at FROM problems WHERE id = ?`).get(id);
  if (!problem) return res.status(404).json({ error: "Problem not found" });
  const samples = db.prepare(`SELECT input, expected_output FROM test_cases WHERE problem_id = ? AND is_sample = 1 ORDER BY position ASC, id ASC`).all(id);
  res.json({ ...problem, samples });
});

app.post("/api/contestants", (req, res) => {
  const handle = String(req.body?.handle || "").trim();
  if (!handle || handle.length < 2 || handle.length > 32) {
    return res.status(400).json({ error: "Handle must be 2-32 characters." });
  }
  // Raw token is returned exactly once; only its hash is stored.
  const token = crypto.randomBytes(24).toString("hex");
  try {
    const info = db.prepare(`INSERT INTO contestants (handle, token_hash) VALUES (?, ?)`)
      .run(handle, hashToken(token));
    const contestant = db.prepare(`SELECT id, handle, created_at FROM contestants WHERE id = ?`).get(info.lastInsertRowid);
    io.emit("contestants:update");
    scoring.broadcastScoreboard();
    res.status(201).json({ ...contestant, token });
  } catch (e) {
    return res.status(409).json({ error: "Handle already exists." });
  }
});

app.get("/api/contestants", (req, res) => {
  const rows = db.prepare(`SELECT id, handle, created_at FROM contestants ORDER BY id ASC`).all();
  res.json(rows);
});

// A contestant can recover their identity on another device with their token.
app.get("/api/me", (req, res) => {
  const contestant = auth.resolveContestant(req);
  if (!contestant) return res.status(401).json({ error: "A valid contestant token is required." });
  const me = db.prepare(`SELECT id, handle, created_at FROM contestants WHERE id = ?`).get(contestant.id);
  res.json(me);
});

app.post("/api/submissions", (req, res) => {
  // The token is authoritative: any contestantId in the body is ignored.
  const contestant = auth.resolveContestant(req);
  if (!contestant) return res.status(401).json({ error: "A valid contestant token is required." });
  const contestantId = contestant.id;

  const problemId = Number(req.body?.problemId);
  const code = String(req.body?.code || "");

  if (!problemId) return res.status(400).json({ error: "problemId is required." });
  if (!code.trim()) return res.status(400).json({ error: "Code is empty." });
  if (code.length > 200000) return res.status(400).json({ error: "Code too large." });

  const p = db.prepare(`SELECT id FROM problems WHERE id = ?`).get(problemId);
  if (!p) return res.status(404).json({ error: "Problem not found." });

  const windowError = scoring.submissionWindowError();
  if (windowError) return res.status(403).json({ error: windowError });

  const limit = auth.checkRateLimit(contestantId);
  if (!limit.ok) {
    const seconds = Math.ceil(limit.retryAfterMs / 1000);
    return res.status(429).json({ error: `Please wait ${seconds} more second(s) before submitting again.` });
  }

  // Store ISO timestamps so contest timing and freeze snapshots compare reliably.
  const createdAt = new Date().toISOString();
  const info = db.prepare(`INSERT INTO submissions (contestant_id, problem_id, code, status, created_at) VALUES (?, ?, ?, 'Pending', ?)`)
    .run(contestantId, problemId, code, createdAt);
  const submissionId = Number(info.lastInsertRowid);

  io.emit("submission:new", { submissionId, contestantId, problemId });

  // Return immediately: judging happens on the worker queue.
  queue.enqueue(submissionId);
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

// Contestants get only the verdict and a safe, generic detail. Hidden test
// case data (Expected/Got) stays in the database for administrators.
app.get("/api/submissions/:id", (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`
    SELECT id, status, problem_id, created_at, judged_at, is_first_blood, verdict_detail
    FROM submissions WHERE id = ?
  `).get(id);
  if (!row) return res.status(404).json({ error: "Submission not found" });

  const safeDetails = {
    "Pending": "Queued for judging.",
    "Judging": "Judging in progress.",
    "Accepted": "All test cases passed.",
    "Wrong Answer": "Output did not match the expected output.",
    "Runtime Error": "The program exited abnormally.",
    "Time Limit Exceeded": "Time limit exceeded.",
    "Memory Limit Exceeded": "Memory limit exceeded.",
  };
  const detail = row.status === "Compilation Error"
    ? (row.verdict_detail || "Compilation failed.").slice(0, 4000)
    : (safeDetails[row.status] || "");

  res.json({
    id: row.id,
    status: row.status,
    detail,
    problemId: row.problem_id,
    createdAt: row.created_at,
    judgedAt: row.judged_at,
    isFirstBlood: !!row.is_first_blood,
  });
});

app.get("/api/contest", (req, res) => {
  res.json(scoring.getContestInfo());
});

app.get("/api/scoreboard", (req, res) => {
  // Admins keep the live board while the public board is frozen.
  res.json(scoring.getScoreboardPayload({ asAdmin: auth.isAdmin(req) }));
});

// Admin endpoints
app.post("/api/admin/login", (req, res) => {
  const password = String(req.body?.password || "");
  if (!auth.checkAdminPassword(password)) return res.status(401).json({ error: "Invalid password." });
  // Never hand the password back — issue a short-lived session token instead.
  res.json({ token: auth.issueAdminSession() });
});

app.post("/api/admin/problems", adminAuth, (req, res) => {
  const title = String(req.body?.title || "").trim();
  const statement = String(req.body?.statement || "").trim();
  const timeLimitMs = Number(req.body?.timeLimitMs || 2000);
  const memoryLimitMb = Math.min(2048, Math.max(64, Number(req.body?.memoryLimitMb || DEFAULT_MEMORY_MB) || DEFAULT_MEMORY_MB));
  if (!title) return res.status(400).json({ error: "Title is required." });
  const info = db.prepare(`INSERT INTO problems (title, statement, time_limit_ms, memory_limit_mb) VALUES (?, ?, ?, ?)`)
    .run(title, statement, Number.isFinite(timeLimitMs) ? timeLimitMs : 2000, memoryLimitMb);
  const problem = db.prepare(`SELECT * FROM problems WHERE id = ?`).get(info.lastInsertRowid);
  scoring.broadcastScoreboard();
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

// Full judge detail (including Expected/Got for Wrong Answer) — admin only.
app.get("/api/admin/submissions/:id", adminAuth, (req, res) => {
  const row = db.prepare(`SELECT * FROM submissions WHERE id = ?`).get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Submission not found" });
  res.json(row);
});

app.get("/api/admin/contest", adminAuth, (req, res) => {
  res.json(scoring.getContestInfo());
});

app.post("/api/admin/contest", adminAuth, (req, res) => {
  try {
    const info = scoring.updateContest({
      startTime: req.body?.startTime,
      endTime: req.body?.endTime,
      freezeMinutes: req.body?.freezeMinutes,
    });
    if (req.body?.ceremonyAuto !== undefined) {
      scoring.setCeremonyAuto(!!req.body.ceremonyAuto);
    }
    res.json(scoring.getContestInfo());
  } catch (e) {
    res.status(400).json({ error: String(e?.message || e) });
  }
});

app.post("/api/admin/ceremony", adminAuth, (req, res) => {
  res.json(scoring.triggerCeremony());
});

app.post("/api/admin/ceremony/replay", adminAuth, (req, res) => {
  // Reset the finished flag so late visitors re-run the sequence.
  db.prepare(`UPDATE contest SET ceremony_started=1, ceremony_finished=0, ceremony_at=? WHERE id=1`).run(new Date().toISOString());
  const info = scoring.getContestInfo();
  io.emit("ceremony:start", { contest: info, scoreboard: scoring.getScoreboardPayload({ asAdmin: true }) });
  scoring.broadcastScoreboard();
  // Re-arm the auto-finish timer.
  setTimeout(() => {
    db.prepare(`UPDATE contest SET ceremony_finished=1 WHERE id=1`).run();
    io.emit("ceremony:finished", { at: new Date().toISOString() });
  }, 20000);
  res.json(info);
});

// Rejudge: clear the old solve/verdict, then put the job back on the queue.
app.post("/api/admin/submissions/:id/rejudge", adminAuth, (req, res) => {
  const id = Number(req.params.id);
  const sub = scoring.prepareRejudge(id);
  if (!sub) return res.status(404).json({ error: "Submission not found" });
  io.emit("submission:new", { submissionId: id, contestantId: sub.contestant_id, problemId: sub.problem_id });
  queue.enqueue(id);
  scoring.broadcastScoreboard();
  res.json({ id, status: "Pending" });
});

// Socket.io
io.on("connection", (socket) => {
  function authenticate() {
    const token = socket.handshake.auth?.token || socket.data.adminToken;
    socket.data.isAdmin = auth.isAdmin({ headers: { authorization: `Bearer ${token || ""}` } });
    socket.emit("scoreboard:update", scoring.getScoreboardPayload({ asAdmin: socket.data.isAdmin }));
  }
  // Admins can identify after logging in, so they keep the live board during a freeze.
  socket.on("admin:auth", (payload = {}) => {
    socket.data.adminToken = payload.token;
    authenticate();
  });
  authenticate();
});

// Refuse to run with a missing/default admin password in production.
auth.enforceProductionConfig();

// Recovery: anything left Pending/Judging from a previous process is judged now.
db.prepare(`UPDATE submissions SET status='Pending' WHERE status='Judging'`).run();
const pendingRows = db.prepare(`SELECT id FROM submissions WHERE status='Pending' ORDER BY id ASC`).all();
for (const row of pendingRows) queue.enqueue(row.id);
if (pendingRows.length) {
  console.log(`Re-enqueued ${pendingRows.length} unfinished submission(s) from the database.`);
}

// Auto-ceremony check: trigger when the contest ends and the admin enabled it.
setInterval(() => {
  try { scoring.maybeAutoCeremony(); } catch (e) { console.error("Auto ceremony check failed:", e); }
}, 10000);

server.listen(PORT, () => {
  const actualPort = server.address()?.port ?? PORT;
  const proto = SSL_CERT_PATH && SSL_KEY_PATH ? "https" : "http";
  console.log(`Contest platform running at ${proto}://localhost:${actualPort}`);
  if (SSL_CERT_PATH && SSL_KEY_PATH) {
    console.log("HTTPS enabled via SSL_CERT_PATH/SSL_KEY_PATH.");
  }
  if (process.env.NODE_ENV !== "production") {
    console.log(`Admin password: ${ADMIN_PASSWORD} (set ADMIN_PASSWORD env to change)`);
  }
});
