// Contest settings, ICPC-style scoreboard, freeze snapshots and first blood.
const WRONG_STATUSES = new Set([
  "Wrong Answer", "Runtime Error", "Time Limit Exceeded", "Memory Limit Exceeded",
]);

function parseTime(value) {
  if (!value) return null;
  const s = String(value);
  // Legacy rows use SQLite's "YYYY-MM-DD HH:MM:SS" (UTC); new rows use ISO.
  const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

function minutesBetween(start, end) {
  if (!start || !end) return 0;
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60000));
}

export function createScoring({ db, io }) {
  function nowIso() {
    return new Date().toISOString();
  }

  function settings() {
    return db.prepare("SELECT start_time, end_time, freeze_minutes FROM contest WHERE id = 1").get()
      || { start_time: null, end_time: null, freeze_minutes: 0 };
  }

  function freezeInfo() {
    const s = settings();
    // The ceremony unfreezes the real results for everyone.
    if (s.ceremony_started) return { frozen: false, freezeAt: null };
    const end = parseTime(s.end_time);
    const freezeMs = Math.max(0, Number(s.freeze_minutes) || 0) * 60000;
    const freezeAt = end && freezeMs > 0 ? new Date(end.getTime() - freezeMs) : null;
    return { frozen: !!freezeAt && Date.now() >= freezeAt.getTime(), freezeAt };
  }

  function getContestInfo() {
    const s = settings();
    const now = Date.now();
    const start = parseTime(s.start_time);
    const end = parseTime(s.end_time);
    const phase = !start || !end
      ? "unscheduled"
      : now < start.getTime() ? "before" : now > end.getTime() ? "ended" : "running";
    return {
      startTime: s.start_time || null,
      endTime: s.end_time || null,
      freezeMinutes: Math.max(0, Number(s.freeze_minutes) || 0),
      serverNow: new Date(now).toISOString(),
      phase,
      frozen: freezeInfo().frozen,
      ceremonyStarted: !!s.ceremony_started,
      ceremonyAuto: !!s.ceremony_auto,
      ceremonyFinished: !!s.ceremony_finished,
      ceremonyAt: s.ceremony_at || null,
    };
  }

  function updateContest({ startTime, endTime, freezeMinutes }) {
    const start = startTime ? parseTime(startTime) : null;
    const end = endTime ? parseTime(endTime) : null;
    if (startTime && !start) throw new Error("Invalid start time.");
    if (endTime && !end) throw new Error("Invalid end time.");
    if (start && end && end <= start) throw new Error("End time must be after start time.");
    const freeze = Math.max(0, Math.min(120, Number(freezeMinutes) || 0));
    db.prepare("UPDATE contest SET start_time=?, end_time=?, freeze_minutes=? WHERE id=1")
      .run(start ? start.toISOString() : null, end ? end.toISOString() : null, freeze);
    const info = getContestInfo();
    io.emit("contest:update", info);
    broadcastScoreboard();
    return info;
  }

  function submissionWindowError() {
    const s = settings();
    const now = Date.now();
    const start = parseTime(s.start_time);
    const end = parseTime(s.end_time);
    if (start && now < start.getTime()) return "Contest has not started yet.";
    if (end && now > end.getTime()) return "Contest has ended.";
    return null;
  }

  // First blood is decided inside one IMMEDIATE transaction together with the
  // INSERT into solves, so two workers cannot both claim it.
  function recordAccepted({ submissionId, contestantId, problemId, detail }) {
    const now = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      const existingSolve = db.prepare(`
        SELECT id FROM solves WHERE problem_id = ?
        ORDER BY solved_at ASC, id ASC LIMIT 1
      `).get(problemId);
      const alreadySolved = db.prepare(`
        SELECT id FROM solves WHERE contestant_id = ? AND problem_id = ?
      `).get(contestantId, problemId);

      let isFirstBlood = 0;
      if (!alreadySolved) {
        isFirstBlood = existingSolve ? 0 : 1;
        db.prepare(`
          INSERT INTO solves (contestant_id, problem_id, submission_id, is_first_blood, solved_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(contestantId, problemId, submissionId, isFirstBlood, now);
      }

      db.prepare(`
        UPDATE submissions SET status='Accepted', verdict_detail=?, is_first_blood=?, judged_at=?
        WHERE id=?
      `).run(detail, isFirstBlood, now, submissionId);

      db.exec("COMMIT");
      return isFirstBlood;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  // Clear a solve so a rejudge can decide the verdict again. An existing first
  // blood marker is handed to the next earliest solve for that problem.
  function prepareRejudge(submissionId) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const sub = db.prepare("SELECT id FROM submissions WHERE id = ?").get(submissionId);
      if (!sub) { db.exec("ROLLBACK"); return null; }
      const solve = db.prepare("SELECT * FROM solves WHERE submission_id = ?").get(submissionId);
      db.prepare("DELETE FROM solves WHERE submission_id = ?").run(submissionId);
      if (solve && solve.is_first_blood) {
        const next = db.prepare(`
          SELECT id FROM solves WHERE problem_id = ? ORDER BY solved_at ASC, id ASC LIMIT 1
        `).get(solve.problem_id);
        if (next) db.prepare("UPDATE solves SET is_first_blood = 1 WHERE id = ?").run(next.id);
      }
      db.prepare(`
        UPDATE submissions SET status='Pending', verdict_detail='', is_first_blood=0, judged_at=NULL
        WHERE id=?
      `).run(submissionId);
      db.exec("COMMIT");
      return sub;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  function buildScoreboard({ cutoff = null }) {
    const start = parseTime(settings().start_time);
    const problems = db.prepare(`SELECT id, title FROM problems ORDER BY id ASC`).all();
    const submissions = db.prepare(`
      SELECT id, contestant_id, problem_id, status, created_at, judged_at
      FROM submissions ORDER BY id ASC
    `).all();
    let solves = db.prepare(`SELECT * FROM solves`).all();

    if (cutoff) {
      const visible = (t) => {
        const d = parseTime(t);
        return d && d < cutoff;
      };
      solves = solves.filter((sv) => visible(sv.solved_at));
    }
    const visibleSubs = cutoff
      ? submissions.filter((s) => {
          const d = parseTime(s.created_at);
          return d && d < cutoff;
        })
      : submissions;

    const perContestant = {};
    for (const c of db.prepare(`SELECT id, handle FROM contestants ORDER BY id ASC`).all()) {
      perContestant[c.id] = {
        handle: c.handle,
        solved: 0,
        penalty: 0,
        first_bloods: 0,
        problems: {},
      };
    }

    for (const sv of solves) {
      const who = perContestant[sv.contestant_id];
      if (!who) continue;
      const accepted = visibleSubs.find((s) => s.id === sv.submission_id && s.status === "Accepted");
      const solvedAt = parseTime(accepted?.created_at) || parseTime(sv.solved_at);
      const solvedTime = minutesBetween(start, solvedAt);
      const attempts = visibleSubs.filter((s) =>
        s.contestant_id === sv.contestant_id &&
        s.problem_id === sv.problem_id &&
        s.id < sv.submission_id &&
        WRONG_STATUSES.has(s.status)
      ).length; // Compilation Error deliberately does not count

      who.solved += 1;
      who.penalty += solvedTime + 20 * attempts;
      who.first_bloods += sv.is_first_blood ? 1 : 0;
      who.problems[sv.problem_id] = {
        solved: true,
        solvedTime,
        attempts,
        isFirstBlood: !!sv.is_first_blood,
        solvedAt: sv.solved_at,
      };
    }

    const rows = Object.entries(perContestant)
      .map(([id, c]) => ({
        contestant_id: Number(id),
        handle: c.handle,
        solved: c.solved,
        penalty: c.penalty,
        first_bloods: c.first_bloods,
        problems: c.problems,
      }))
      .sort((a, b) => b.solved - a.solved || a.penalty - b.penalty || a.handle.localeCompare(b.handle));

    return { problems, scoreboard: rows, details: perContestant, frozen: !!cutoff };
  }

  function getScoreboardPayload({ asAdmin = false } = {}) {
    const s = settings();
    const info = freezeInfo();
    // Ceremony unfreezes the real results for everyone.
    const live = s.ceremony_started ? true : asAdmin;
    return buildScoreboard({
      cutoff: info.frozen && !live ? info.freezeAt : null,
    });
  }

  function broadcastScoreboard() {
    // Admins always get the live board; public clients get a frozen snapshot
    // during the last N minutes of the contest.
    const info = freezeInfo();
    const live = getScoreboardPayload({ asAdmin: true });
    const publicPayload = info.frozen ? getScoreboardPayload({ asAdmin: false }) : live;
    for (const socket of io.sockets.sockets.values()) {
      socket.emit("scoreboard:update", socket.data.isAdmin || !info.frozen ? live : publicPayload);
    }
  }

  function triggerCeremony() {
    const s = settings();
    if (s.ceremony_started) return getContestInfo();
    db.prepare(`UPDATE contest SET ceremony_started=1, ceremony_finished=0, ceremony_at=? WHERE id=1`)
      .run(nowIso());
    // The ceremony has a fixed duration; after it, late visitors see results directly.
    setTimeout(() => {
      db.prepare(`UPDATE contest SET ceremony_finished=1 WHERE id=1`).run();
      io.emit("ceremony:finished", { at: new Date().toISOString() });
    }, 20000);
    const info = getContestInfo();
    io.emit("ceremony:start", { contest: info, scoreboard: getScoreboardPayload({ asAdmin: true }) });
    broadcastScoreboard();
    return info;
  }

  function setCeremonyAuto(value) {
    db.prepare(`UPDATE contest SET ceremony_auto=? WHERE id=1`).run(value ? 1 : 0);
    return getContestInfo();
  }

  function maybeAutoCeremony() {
    const info = getContestInfo();
    if (info.phase !== "ended") return false;
    const s = settings();
    if (!s.ceremony_auto || s.ceremony_started) return false;
    triggerCeremony();
    return true;
  }

  return {
    recordAccepted,
    prepareRejudge,
    getScoreboardPayload,
    broadcastScoreboard,
    getContestInfo,
    updateContest,
    submissionWindowError,
    freezeInfo,
    triggerCeremony,
    setCeremonyAuto,
    maybeAutoCeremony,
  };
}
