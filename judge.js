// Compile + run untrusted C++ submissions and turn results into verdicts.
// Local mode uses child processes; docker mode runs everything inside a locked
// down throwaway container (see docker.js).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function nowIso() {
  return new Date().toISOString();
}

function normalizeOutput(s) {
  return (s ?? "").replace(/\r\n/g, "\n");
}

// Contestant output is compared token by token: trailing spaces, blank lines
// and CRLF differences do not change the verdict.
export function outputMatches(actual, expected) {
  const a = normalizeOutput(actual).trim().split(/\s+/).filter(Boolean);
  const e = normalizeOutput(expected).trim().split(/\s+/).filter(Boolean);
  if (a.length !== e.length) return false;
  return a.every((token, i) => token === e[i]);
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

export function createJudge({ db, io, scoring, config }) {
  const {
    runsDir,
    fallbackTimeoutMs = 2000,
    minTimeLimitMs = 500,
    maxTimeLimitMs = 10000,
    compileTimeoutMs = 10000,
    maxOutputBytes = 64 * 1024,
    compileOutputBytes = 4000,
    judgeMode = "local",
    dockerRunner = null,
  } = config;

  function ensureDirs() {
    if (!fs.existsSync(runsDir)) fs.mkdirSync(runsDir, { recursive: true });
    return runsDir;
  }

  function runCommand(cmd, args, opts = {}) {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        cwd: opts.cwd || process.cwd(),
        windowsHide: true,
        env: { ...process.env, ...(opts.env || {}) },
      });
      let stdout = "";
      let stderr = "";
      let killed = false;
      let stdinError = null;

      if (child.stdin) {
        // Programs often exit before reading all input; EPIPE is expected.
        child.stdin.on("error", (err) => {
          if (err && err.code !== "EPIPE") stdinError = String(err.message || err);
        });
        if (opts.input !== undefined && opts.input !== null) {
          try {
            child.stdin.write(String(opts.input));
          } catch (err) {
            if (!err || err.code !== "EPIPE") stdinError = String(err?.message || err);
          }
        }
        // Always send EOF so programs that read input do not hang.
        try { child.stdin.end(); } catch {}
      }

      const timer = setTimeout(() => {
        killed = true;
        try { child.kill(); } catch {}
      }, opts.timeoutMs || fallbackTimeoutMs);

      child.stdout.on("data", (d) => {
        if (stdout.length < maxOutputBytes) stdout += d.toString();
      });
      child.stderr.on("data", (d) => {
        if (stderr.length < maxOutputBytes) stderr += d.toString();
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr: stdinError ? `${stderr}\n${stdinError}` : stderr, timeout: killed });
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: String(err), timeout: false, error: true });
      });
    });
  }

  async function localResult({ submission, tcs, jobDir, timeLimitMs }) {
    const cppPath = path.join(jobDir, "main.cpp");
    // Linux binaries have no extension; keep .exe for Windows compatibility.
    const exePath = path.join(jobDir, process.platform === "win32" ? "main.exe" : "main");
    fs.writeFileSync(cppPath, submission.code, "utf8");

    const compileRes = await runCommand("g++", ["-O2", "-std=c++17", cppPath, "-o", exePath], {
      cwd: jobDir,
      timeoutMs: compileTimeoutMs,
    });
    if (compileRes.error || !fs.existsSync(exePath)) {
      // Compiler diagnostics are safe; hidden test data is never included.
      return {
        compileOk: false,
        compileDetail: (compileRes.stderr || compileRes.stdout || "Compilation failed.").slice(0, compileOutputBytes),
        cases: [],
      };
    }

    const cases = [];
    for (const tc of tcs) {
      const runRes = await runCommand(exePath, [], {
        cwd: jobDir,
        timeoutMs: timeLimitMs,
        input: tc.input,
        env: {},
      });
      cases.push({ code: runRes.code, stdout: runRes.stdout, stderr: runRes.stderr, timeout: runRes.timeout });
      // Hard failures cannot recover on later cases; hard output failures can.
      if (runRes.timeout || runRes.code !== 0) break;
    }
    return { compileOk: true, compileDetail: "", cases };
  }

  function evaluate({ result, tcs }) {
    if (result.oom) {
      return { status: "Memory Limit Exceeded", detail: `Memory limit exceeded on test case ${result.cases.length + 1}.` };
    }
    if (result.timedOut) {
      return { status: "Time Limit Exceeded", detail: "Execution time budget exceeded." };
    }
    if (!result.compileOk) {
      return { status: "Compilation Error", detail: result.compileDetail || "Compilation failed." };
    }
    for (let i = 0; i < result.cases.length; i++) {
      const c = result.cases[i];
      if (c.timeout) {
        return { status: "Time Limit Exceeded", detail: `Time limit exceeded on test case ${i + 1}.` };
      }
      if (c.code !== 0) {
        return { status: "Runtime Error", detail: `Runtime error on test case ${i + 1} (exit code ${c.code}).\n${(c.stderr || "").slice(0, 2000)}` };
      }
      if (!outputMatches(c.stdout, tcs[i].expected_output)) {
        // Expected/Got stay in the DB for admins; contestants only get status.
        return {
          status: "Wrong Answer",
          detail: `Wrong answer on test case ${i + 1}.\nExpected:\n${normalizeOutput(tcs[i].expected_output).slice(0, 1000)}\n\nGot:\n${normalizeOutput(c.stdout).slice(0, 1000)}`,
        };
      }
    }
    if (result.cases.length !== tcs.length) {
      return { status: "Runtime Error", detail: `Judge did not finish all test cases (exit code ${result.cases.at(-1)?.code ?? "unknown"}).` };
    }
    return { status: "Accepted", detail: "All test cases passed." };
  }

  async function finish(submission, { status, detail }) {
    let isFirstBlood = 0;
    if (status === "Accepted") {
      isFirstBlood = scoring.recordAccepted({
        submissionId: submission.id,
        contestantId: submission.contestant_id,
        problemId: submission.problem_id,
        detail,
      });
    } else {
      db.prepare(`UPDATE submissions SET status=?, verdict_detail=?, is_first_blood=?, judged_at=? WHERE id=?`)
        .run(status, detail || "", 0, nowIso(), submission.id);
    }

    io.emit("submission:judged", {
      submissionId: submission.id,
      status,
      contestant: submission.handle,
      problem: submission.problem_title,
      problemId: submission.problem_id,
      isFirstBlood: !!isFirstBlood,
    });
    if (status === "Accepted" && isFirstBlood) {
      io.emit("contest:firstblood", {
        contestant: submission.handle,
        problem: submission.problem_title,
        problemId: submission.problem_id,
        submissionId: submission.id,
      });
    }
    await scoring.broadcastScoreboard();
  }

  async function judgeSubmission(submissionId) {
    const submission = db.prepare(`
      SELECT s.*, c.handle, p.title AS problem_title, p.time_limit_ms AS time_limit_ms,
             p.memory_limit_mb AS memory_limit_mb
      FROM submissions s
      JOIN contestants c ON c.id = s.contestant_id
      JOIN problems p ON p.id = s.problem_id
      WHERE s.id = ?
    `).get(submissionId);
    if (!submission) return;

    db.prepare(`UPDATE submissions SET status='Judging' WHERE id=? AND status='Pending'`).run(submissionId);
    io.emit("submission:judging", {
      submissionId,
      contestant: submission.handle,
      problem: submission.problem_title,
      problemId: submission.problem_id,
    });

    const tcs = db.prepare(`
      SELECT input, expected_output FROM test_cases
      WHERE problem_id = ? ORDER BY position ASC, id ASC
    `).all(submission.problem_id);

    let jobDir = null;
    try {
      if (!tcs || tcs.length === 0) {
        await finish(submission, { status: "Wrong Answer", detail: "No test cases configured for this problem." });
        return;
      }

      // Per-problem time limit, clamped to a sane range.
      const timeLimitMs = Math.min(
        maxTimeLimitMs,
        Math.max(minTimeLimitMs, Number(submission.time_limit_ms) || fallbackTimeoutMs)
      );

      let result;
      if (judgeMode === "docker") {
        result = await dockerRunner.judgeInDocker({
          code: submission.code,
          testCases: tcs,
          timeLimitMs,
          memoryLimitMb: submission.memory_limit_mb,
        });
      } else {
        jobDir = path.join(ensureDirs(), `sub_${submissionId}_${crypto.randomBytes(8).toString("hex")}`);
        fs.mkdirSync(jobDir, { recursive: true });
        result = await localResult({ submission, tcs, jobDir, timeLimitMs });
      }

      await finish(submission, evaluate({ result, tcs }));
    } catch (err) {
      console.error(`Judge failed for submission ${submissionId}:`, err);
      try {
        await finish(submission, { status: "Runtime Error", detail: `Judge internal error: ${String(err?.message || err).slice(0, 2000)}` });
      } catch (secondErr) {
        console.error("Could not persist judge failure:", secondErr);
      }
    } finally {
      // Always remove the temp job dir, even when judging throws.
      if (jobDir) cleanupDir(jobDir);
    }
  }

  return { judgeSubmission, runCommand, outputMatches };
}
