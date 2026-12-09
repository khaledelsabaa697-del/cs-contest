const state = {
  me: null,
  adminToken: null,
  problems: [],
  selectedProblemId: null,
  ownSubmission: null,
  feedItems: new Map(),
  contest: null,
  serverOffsetMs: 0,
};

const el = {
  connPill: document.getElementById("connPill"),
  countdownPill: document.getElementById("countdownPill"),
  freezeTag: document.getElementById("freezeTag"),
  liveTag: document.getElementById("liveTag"),
  scoreboardHeadRow: document.getElementById("scoreboardHeadRow"),
  handleInput: document.getElementById("handleInput"),
  btnRegister: document.getElementById("btnRegister"),
  meHint: document.getElementById("meHint"),
  problemGrid: document.getElementById("problemGrid"),
  scoreboardBody: document.getElementById("scoreboardBody"),
  feed: document.getElementById("feed"),
  toastWrap: document.getElementById("toastWrap"),

  problemModal: document.getElementById("problemModal"),
  btnCloseProblem: document.getElementById("btnCloseProblem"),
  pmEyebrow: document.getElementById("pmEyebrow"),
  pmTitle: document.getElementById("pmTitle"),
  pmMeta: document.getElementById("pmMeta"),
  pmBody: document.getElementById("pmBody"),

  btnOpenAdmin: document.getElementById("btnOpenAdmin"),
  adminModal: document.getElementById("adminModal"),
  btnCloseAdmin: document.getElementById("btnCloseAdmin"),
  adminPass: document.getElementById("adminPass"),
  btnAdminLogin: document.getElementById("btnAdminLogin"),
  adminHint: document.getElementById("adminHint"),
  ctStart: document.getElementById("ctStart"),
  ctEnd: document.getElementById("ctEnd"),
  ctFreeze: document.getElementById("ctFreeze"),
  btnSaveContest: document.getElementById("btnSaveContest"),
  contestHint: document.getElementById("contestHint"),
  pTitle: document.getElementById("pTitle"),
  pStatement: document.getElementById("pStatement"),
  pTl: document.getElementById("pTl"),
  pMem: document.getElementById("pMem"),
  btnCreateProblem: document.getElementById("btnCreateProblem"),
  tcPid: document.getElementById("tcPid"),
  tcInput: document.getElementById("tcInput"),
  tcOut: document.getElementById("tcOut"),
  tcSample: document.getElementById("tcSample"),
  tcPos: document.getElementById("tcPos"),
  btnAddTc: document.getElementById("btnAddTc"),
};

function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  // Admin endpoints use the in-memory admin session; contestant endpoints use
  // the token kept in localStorage.
  const token = opts.token !== undefined
    ? opts.token
    : ((path.startsWith("/api/admin/") || path === "/api/scoreboard") ? state.adminToken : null);
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return fetch(path, { ...opts, headers }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed: ${r.status}`);
    return data;
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function toastFirstBlood({ contestant, problem }) {
  const t = document.createElement("div");
  t.className = "toast";
  t.innerHTML = `
    <div class="toast-title">FIRST BLOOD</div>
    <div class="toast-body"><strong>${escapeHtml(contestant)}</strong> solved <strong>${escapeHtml(problem)}</strong></div>
    <div class="toast-sub">Recorded in database</div>
  `;
  el.toastWrap.prepend(t);
  setTimeout(() => {
    t.style.opacity = "0";
    t.style.transform = "translateY(6px)";
    t.style.transition = "all 220ms ease";
    setTimeout(() => t.remove(), 260);
  }, 4200);
}

function badgeClass(status) {
  const st = String(status || "").toLowerCase();
  if (st === "accepted") return "accepted";
  if (st === "pending" || st === "judging") return "pending";
  if (st === "compilation error") return "ce";
  if (st === "time limit exceeded") return "tle";
  if (st === "memory limit exceeded") return "mle";
  return "wa";
}

// Show the contestant's own verdict. Only status + safe detail come back from
// /api/submissions/:id, so hidden test cases are never revealed.
async function showOwnVerdict(id, hint) {
  try {
    const s = await api(`/api/submissions/${id}`);
    const done = !["Pending", "Judging"].includes(s.status);
    hint.innerHTML = `Submission #${id}: <span class="badge ${badgeClass(s.status)}">${escapeHtml(s.status)}</span>` +
      (done && s.detail ? `<div class="pm-hint">${escapeHtml(s.detail)}</div>` : "");
    if (!done) {
      state.ownSubmission = { id, hint };
      setTimeout(() => {
        if (state.ownSubmission && state.ownSubmission.id === id) showOwnVerdict(id, hint);
      }, 600);
    } else if (state.ownSubmission && state.ownSubmission.id === id) {
      state.ownSubmission = null;
    }
  } catch (e) {
    hint.textContent = e.message || "Could not load verdict.";
    hint.style.color = "#fb7185";
  }
}

function renderProblemsGrid() {
  const problems = state.problems || [];
  if (!problems.length) {
    el.problemGrid.innerHTML = `<p class="hint" style="grid-column:1/-1;">No problems yet. Admin can add problems from the Admin panel.</p>`;
    return;
  }
  el.problemGrid.innerHTML = problems
    .map((p, idx) => {
      const n = idx + 1;
      const active = Number(p.id) === Number(state.selectedProblemId) ? "active" : "";
      return `
      <button type="button" class="problem-tile ${active}" data-pid="${p.id}" role="listitem">
        <div class="tile-top">
          <span class="tile-num">PROBLEM ${String(n).padStart(2, "0")}</span>
          <span class="tile-badge">P${p.id}</span>
        </div>
        <div class="tile-title">${escapeHtml(p.title)}</div>
        <div class="tile-meta">Click to view &amp; submit</div>
      </button>`;
    })
    .join("");

  el.problemGrid.querySelectorAll(".problem-tile").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = Number(btn.dataset.pid);
      state.selectedProblemId = pid;
      renderProblemsGrid();
      openProblemModal(pid);
    });
  });
}

function renderScoreboard(payload) {
  const rows = payload.scoreboard || [];
  const problems = payload.problems || [];
  const details = payload.details || {};
  state.problems = problems;
  renderProblemsGrid();

  el.scoreboardHeadRow.innerHTML =
    `<th>#</th><th>Handle</th><th>Solved</th><th>Penalty</th><th>FB</th>` +
    problems.map((p, i) => `<th title="${escapeHtml(p.title)}">P${i + 1}</th>`).join("");

  el.scoreboardBody.innerHTML =
    rows
      .map((r, idx) => {
        const cells = problems
          .map((p) => {
            const s = details[r.contestant_id]?.problems?.[p.id];
            if (!s) return `<td class="empty-cell">·</td>`;
            const star = s.isFirstBlood ? " ★" : "";
            return `<td class="solved-cell ${s.isFirstBlood ? "fb" : ""}">${s.solvedTime}m<span class="attempts">/${s.attempts}</span>${star}</td>`;
          })
          .join("");
        return `
    <tr>
      <td class="rank">${idx + 1}</td>
      <td>${escapeHtml(r.handle)}</td>
      <td>${r.solved}</td>
      <td class="penalty-cell">${r.penalty || 0}</td>
      <td class="fb-count">${r.first_bloods || 0}</td>
      ${cells}
    </tr>`;
      })
      .join("") ||
    `<tr><td colspan="${5 + problems.length}" style="color: var(--muted);">No contestants yet.</td></tr>`;

  const frozen = !!payload.frozen;
  el.freezeTag.hidden = !frozen;
  el.liveTag.hidden = frozen;
}

function addFeedItem(item) {
  const div = document.createElement("div");
  div.className = "feed-item";
  const status = item.status || "Pending";
  const fb = item.is_first_blood ? `<span class="badge fb">★ First Blood</span>` : "";
  div.innerHTML = `
    <div class="feed-top">
      <div class="feed-title">${escapeHtml(item.contestant || "Unknown")} → ${escapeHtml(item.problem || "P#" + (item.problem_id || "?"))}</div>
      <div class="feed-time">${item.created_at ? new Date(item.created_at).toLocaleTimeString() : ""}</div>
    </div>
    <div>
      <span class="badge ${badgeClass(status)}">${escapeHtml(status)}</span>
      ${fb}
    </div>
  `;
  el.feed.prepend(div);
  while (el.feed.children.length > 60) el.feed.removeChild(el.feed.lastChild);
  return div;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return days
    ? `${days}d ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function updateCountdown() {
  const c = state.contest;
  if (!c || !c.startTime || !c.endTime) {
    el.countdownPill.textContent = "Contest: not scheduled";
    return;
  }
  const now = Date.now() + state.serverOffsetMs;
  const start = new Date(c.startTime).getTime();
  const end = new Date(c.endTime).getTime();
  if (now < start) el.countdownPill.textContent = `Starts in ${formatDuration(start - now)}`;
  else if (now > end) el.countdownPill.textContent = "Contest ended";
  else el.countdownPill.textContent = `Time left ${formatDuration(end - now)}`;
}

async function refreshContest() {
  try {
    const c = await api("/api/contest");
    state.contest = c;
    state.serverOffsetMs = new Date(c.serverNow).getTime() - Date.now();
    updateCountdown();
  } catch (e) {
    console.warn(e);
  }
}

function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function loadContestSettings() {
  try {
    const c = await api("/api/admin/contest");
    el.ctStart.value = toLocalInput(c.startTime);
    el.ctEnd.value = toLocalInput(c.endTime);
    el.ctFreeze.value = c.freezeMinutes || 0;
    state.contest = c;
    updateCountdown();
  } catch (e) {
    console.warn(e);
  }
}

async function refreshProblems() {
  try {
    const problems = await api("/api/problems");
    state.problems = problems;
    renderProblemsGrid();
  } catch (e) {
    console.warn(e);
  }
}

async function refreshFeed() {
  try {
    const rows = await api("/api/submissions/recent?limit=30");
    el.feed.innerHTML = "";
    state.feedItems.clear();
    rows.forEach((r) => state.feedItems.set(r.id, addFeedItem(r)));
  } catch (e) {
    console.warn(e);
  }
}

async function openProblemModal(pid) {
  if (!pid) return;
  state.selectedProblemId = pid;
  el.pmEyebrow.textContent = "Problem";
  el.pmTitle.textContent = "Loading…";
  el.pmMeta.textContent = "";
  el.pmBody.innerHTML = `<div class="pm-loading">Loading problem…</div>`;
  if (typeof el.problemModal.showModal === "function") {
    el.problemModal.showModal();
  } else {
    el.problemModal.setAttribute("open", "");
  }

  try {
    const p = await api(`/api/problems/${pid}`);
    el.pmEyebrow.textContent = `Problem #${p.id}`;
    el.pmTitle.textContent = p.title || `Problem #${p.id}`;
    el.pmMeta.textContent = `Time limit: ${p.time_limit_ms || 2000} ms  •  Memory: ${p.memory_limit_mb || 256} MB`;

    const stmt = p.statement && String(p.statement).trim() ? p.statement : "No statement provided.";
    const samples = Array.isArray(p.samples) ? p.samples : [];
    const samplesHtml = samples.length
      ? `<h4 class="pm-section-title">Samples</h4><div class="pm-samples">${samples
          .map(
            (s, i) => `
        <div class="pm-sample">
          <div class="pm-sample-label">Sample ${i + 1} — Input</div>
          <pre>${escapeHtml(s.input || "")}</pre>
          <div class="pm-sample-label">Sample ${i + 1} — Output</div>
          <pre>${escapeHtml(s.expected_output || "")}</pre>
        </div>`
          )
          .join("")}</div>`
      : `<h4 class="pm-section-title">Samples</h4><p class="hint">No sample test cases provided.</p>`;

    el.pmBody.innerHTML = `
      <div class="pm-statement">${escapeHtml(stmt)}</div>
      ${samplesHtml}
      <div class="pm-submit">
        <label class="field-label" for="pmCode">C++ solution</label>
        <textarea id="pmCode" class="textarea" spellcheck="false" placeholder="#include <bits/stdc++.h>
using namespace std;
int main() {
  ios::sync_with_stdio(false);
  cin.tie(nullptr);
  // your code
  return 0;
}"></textarea>
        <div class="pm-submit-actions">
          <button class="btn btn-primary" id="pmSubmitBtn" type="button">Submit Run</button>
        </div>
        <div class="pm-hint" id="pmSubmitHint">Submit your C++ solution for this problem.</div>
      </div>
    `;

    const pmCode = document.getElementById("pmCode");
    const pmSubmitBtn = document.getElementById("pmSubmitBtn");
    const pmSubmitHint = document.getElementById("pmSubmitHint");

    pmSubmitBtn.addEventListener("click", async () => {
      if (!state.me) {
        pmSubmitHint.textContent = "Register first using the contestant bar above.";
        pmSubmitHint.style.color = "#fb7185";
        return;
      }
      const code = pmCode.value;
      if (!String(code).trim()) {
        pmSubmitHint.textContent = "Code is empty.";
        pmSubmitHint.style.color = "#fb7185";
        return;
      }
      try {
        pmSubmitHint.textContent = "Submitting…";
        pmSubmitHint.style.color = "var(--muted)";
        const res = await api("/api/submissions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          token: state.me.token,
          body: JSON.stringify({ problemId: pid, code }),
        });
        pmSubmitHint.innerHTML = `Submitted (#${res.id}). <span class="badge pending">Judging…</span>`;
        pmSubmitHint.style.color = "#fbbf24";
        showOwnVerdict(res.id, pmSubmitHint);
      } catch (e) {
        pmSubmitHint.textContent = e.message || "Submit failed.";
        pmSubmitHint.style.color = "#fb7185";
      }
    });
  } catch (e) {
    el.pmTitle.textContent = "Error";
    el.pmMeta.textContent = "";
    el.pmBody.innerHTML = `<p class="hint">${escapeHtml(e.message || "Failed to load problem.")}</p>`;
  }
}

// Socket.io
const socket = io();

socket.on("connect", () => {
  el.connPill.textContent = "Connected";
  el.connPill.style.color = "#a7f3d0";
  el.connPill.style.borderColor = "rgba(52,211,153,0.45)";
  if (state.adminToken) socket.emit("admin:auth", { token: state.adminToken });
});

socket.on("disconnect", () => {
  el.connPill.textContent = "Disconnected";
  el.connPill.style.color = "#fecdd3";
  el.connPill.style.borderColor = "rgba(251,113,133,0.45)";
});

socket.on("scoreboard:update", (payload) => {
  renderScoreboard(payload);
});

socket.on("submission:new", (data) => {
  const div = addFeedItem({
    contestant: "…",
    problem_id: data.problemId,
    problem: `P#${data.problemId}`,
    status: "Pending",
    created_at: new Date().toISOString(),
  });
  state.feedItems.set(data.submissionId, div);
});

socket.on("submission:judging", (data) => {
  const div = state.feedItems.get(data.submissionId);
  const badge = div && div.querySelector(".badge");
  if (badge) badge.outerHTML = `<span class="badge pending">Judging</span>`;
});

socket.on("submission:judged", (data) => {
  addFeedItem({
    contestant: data.contestant,
    problem: data.problem || `P#${data.problemId}`,
    problem_id: data.problemId,
    status: data.status,
    is_first_blood: data.isFirstBlood,
    created_at: new Date().toISOString(),
  });
  refreshFeed();
  if (state.ownSubmission && data.submissionId === state.ownSubmission.id) {
    showOwnVerdict(state.ownSubmission.id, state.ownSubmission.hint);
  }
});

socket.on("contest:firstblood", (data) => {
  toastFirstBlood({ contestant: data.contestant, problem: data.problem });
});

// UI events
el.btnRegister.addEventListener("click", async () => {
  const handle = el.handleInput.value.trim();
  if (!handle) return;
  try {
    const me = await api("/api/contestants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle }),
    });
    state.me = { id: me.id, handle: me.handle, token: me.token };
    // Persist the raw token locally; the server keeps only its hash.
    try {
      localStorage.setItem("csContestMe", JSON.stringify(state.me));
    } catch {}
    el.meHint.textContent = `Registered as ${me.handle} (#${me.id}).`;
    el.meHint.style.color = "#a7f3d0";
  } catch (e) {
    el.meHint.textContent = e.message || "Registration failed.";
    el.meHint.style.color = "#fecdd3";
  }
});

el.btnCloseProblem.addEventListener("click", () => el.problemModal.close());

el.btnOpenAdmin.addEventListener("click", () => el.adminModal.showModal());
el.btnCloseAdmin.addEventListener("click", () => el.adminModal.close());

el.btnAdminLogin.addEventListener("click", async () => {
  const password = el.adminPass.value;
  try {
    const res = await api("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    state.adminToken = res.token;
    socket.emit("admin:auth", { token: state.adminToken });
    await loadContestSettings();
    el.adminHint.textContent = "Logged in (token in memory).";
    el.adminHint.style.color = "#a7f3d0";
  } catch (e) {
    state.adminToken = null;
    el.adminHint.textContent = e.message || "Login failed.";
    el.adminHint.style.color = "#fecdd3";
  }
});

el.btnCreateProblem.addEventListener("click", async () => {
  if (!state.adminToken) {
    alert("Login as admin first.");
    return;
  }
  try {
    const p = await api("/api/admin/problems", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: el.pTitle.value,
        statement: el.pStatement.value,
        timeLimitMs: Number(el.pTl.value || 2000),
        memoryLimitMb: Number(el.pMem.value || 256),
      }),
    });
    el.tcPid.value = String(p.id);
    alert(`Created problem #${p.id}: ${p.title}`);
    await refreshProblems();
  } catch (e) {
    alert(e.message || "Create failed.");
  }
});

el.btnAddTc.addEventListener("click", async () => {
  if (!state.adminToken) {
    alert("Login as admin first.");
    return;
  }
  const pid = Number(el.tcPid.value);
  if (!pid) {
    alert("Problem ID required.");
    return;
  }
  try {
    await api(`/api/admin/problems/${pid}/testcases`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: el.tcInput.value,
        expectedOutput: el.tcOut.value,
        isSample: el.tcSample.checked,
        position: Number(el.tcPos.value || 0),
      }),
    });
    alert("Test case added.");
    el.tcInput.value = "";
    el.tcOut.value = "";
  } catch (e) {
    alert(e.message || "Failed to add test case.");
  }
});

el.btnSaveContest.addEventListener("click", async () => {
  if (!state.adminToken) {
    alert("Login as admin first.");
    return;
  }
  const toIso = (v) => (v ? new Date(v).toISOString() : null);
  try {
    const c = await api("/api/admin/contest", {
      method: "POST",
      body: {
        startTime: toIso(el.ctStart.value),
        endTime: toIso(el.ctEnd.value),
        freezeMinutes: Number(el.ctFreeze.value || 0),
      },
    });
    state.contest = c;
    el.contestHint.textContent = c.startTime
      ? `${c.startTime} → ${c.endTime}${c.freezeMinutes ? ` (freeze ${c.freezeMinutes}m)` : ""}`
      : "No window set — submissions are always accepted.";
    updateCountdown();
    alert("Contest settings saved.");
  } catch (e) {
    alert(e.message || "Save failed.");
  }
});

// Init
try {
  const saved = JSON.parse(localStorage.getItem("csContestMe") || "null");
  if (saved && saved.id && saved.token) {
    state.me = saved;
    el.handleInput.value = saved.handle || "";
    el.meHint.textContent = `Registered as ${saved.handle} (#${saved.id}).`;
    el.meHint.style.color = "#a7f3d0";
  }
} catch {}
refreshProblems();
refreshFeed();
refreshContest();
setInterval(updateCountdown, 1000);
setInterval(refreshContest, 30000);
