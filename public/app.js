/* Pharaonic Hall of Fame — vanilla front end.
   Every API route and socket event from the original platform is kept. */
const state = {
  me: null,
  adminToken: null,
  problems: [],
  selectedProblemId: null,
  ownSubmission: null,
  feedItems: new Map(),
  codeByProblem: new Map(),
  submitting: false,
  contest: null,
  serverOffsetMs: 0,
  lang: "en",
  soundOn: false,
  scoreboard: null,
  ownAttempts: {},
  prevSolved: {},
  adminHint: { key: "notLoggedIn", ok: null },
  contestHint: null,
  entered: false,
  ceremonyDone: false,
  ceremonyRunning: false,
  loadedAfterStart: false,
  firstContestLoad: true,
};

const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;

const el = {
  connPill: document.getElementById("connPill"), // legacy id, kept null-safe
  countdownPill: document.getElementById("countdownPill"),
  gateCountdown: document.getElementById("gateCountdown"),
  tokenNotice: document.getElementById("tokenNotice"),
  tokenValue: document.getElementById("tokenValue"),
  btnCopyToken: document.getElementById("btnCopyToken"),
  btnDismissNotice: document.getElementById("btnDismissNotice"),
  btnShowToken: document.getElementById("btnShowToken"),
  tokenInput: document.getElementById("tokenInput"),
  btnSignIn: document.getElementById("btnSignIn"),
  btnEnter: document.getElementById("btnEnter"),
  enteredHint: document.getElementById("enteredHint"),
  endedBanner: document.getElementById("endedBanner"),
  hall: document.getElementById("hall"),
  clockRing: document.getElementById("clockRing"),
  clockText: document.getElementById("clockText"),
  ankhIcon: document.getElementById("ankhIcon"),
  btnSound: document.getElementById("btnSound"),
  btnLang: document.getElementById("btnLang"),
  freezeTag: document.getElementById("freezeTag"),
  liveTag: document.getElementById("liveTag"),
  frozenSlab: document.getElementById("frozenSlab"),
  freezeAnnouncement: document.getElementById("freezeAnnouncement"),
  firstBloodOverlay: document.getElementById("firstBloodOverlay"),
  firstBloodBanner: document.getElementById("firstBloodBanner"),
  ceremonyScreen: document.getElementById("ceremonyScreen"),
  ceremonyRanks: document.getElementById("ceremonyRanks"),
  ceremonyPodium: document.getElementById("ceremonyPodium"),
  ceremonyResults: document.getElementById("ceremonyResults"),
  ceremonyTablet: document.getElementById("ceremonyTablet"),
  ceremonyCertificates: document.getElementById("ceremonyCertificates"),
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
  ceremonyAuto: document.getElementById("ceremonyAuto"),
  btnBeginCeremony: document.getElementById("btnBeginCeremony"),
  btnReplayCeremony: document.getElementById("btnReplayCeremony"),
  ceremonyHint: document.getElementById("ceremonyHint"),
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

const STATUS_ICON = {
  "Pending": "◷",
  "Judging": "⚖",
  "Accepted": "✔",
  "Wrong Answer": "✖",
  "Runtime Error": "⌁",
  "Compilation Error": "✂",
  "Time Limit Exceeded": "⧗",
  "Memory Limit Exceeded": "⌛",
};

const STATUS_KEY = {
  "Pending": "statusPending",
  "Judging": "statusJudging",
  "Accepted": "statusAccepted",
  "Wrong Answer": "statusWrong",
  "Runtime Error": "statusRuntime",
  "Compilation Error": "statusCompile",
  "Time Limit Exceeded": "statusTle",
  "Memory Limit Exceeded": "statusMle",
};

const WINGED_SUN = `<svg viewBox="0 0 64 32" aria-hidden="true">
  <g class="ray-halo" style="transform-origin:32px 16px">
    <circle cx="32" cy="16" r="5" fill="currentColor"/>
    <path d="M32 3v3M32 26v3M19 16h4M41 16h4M22 7l3 3M42 7l-3 3M22 25l3-3M42 25l-3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </g>
  <path d="M26 13C16 6 8 8 2 14c8-1 14 1 22 4Z" fill="currentColor" opacity=".75"/>
  <path d="M38 13C48 6 56 8 62 14c-8-1-14 1-22 4Z" fill="currentColor" opacity=".75"/>
</svg>`;

function t(key, vars) {
  return window.tr(key, vars);
}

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
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function statusLabel(status) {
  return t(STATUS_KEY[status] || "statusPending");
}

function statusMicro(status) {
  const key = {
    "Pending": "verdictPending", "Judging": "verdictJudging", "Accepted": "verdictAccepted",
    "Wrong Answer": "verdictWrong", "Runtime Error": "verdictRuntime",
    "Compilation Error": "verdictCompile", "Time Limit Exceeded": "verdictTle",
    "Memory Limit Exceeded": "verdictMle",
  }[status];
  return key ? t(key) : "";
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

/* ---------- Bilingual shell ---------- */
function applyTranslations() {
  const lang = state.lang === "ar" ? "ar" : "en";
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
    node.setAttribute("aria-label", t(node.dataset.i18nAria));
  });
  el.btnLang.textContent = "EN / ع";
  updateSoundButton();
  updateConnection();
  updateMeHint();
  if (el.enteredHint) el.enteredHint.textContent = state.entered ? t("entered") : "";
  updateAdminHint();
  updateContestHint();
  renderProblemsGrid();
  if (state.scoreboard) renderScoreboard(state.scoreboard);
  refreshFeed();
  updateCountdown();
}

function updateMeHint() {
  if (!el.meHint) return;
  el.meHint.textContent = state.me
    ? t("registeredAs", { handle: state.me.handle, id: state.me.id })
    : t("notRegistered");
  el.meHint.style.color = state.me ? "var(--malachite)" : "var(--sandstone)";
  if (el.btnShowToken) el.btnShowToken.hidden = !state.me?.token;
}

function updateAdminHint() {
  if (!el.adminHint) return;
  el.adminHint.textContent = t(state.adminHint.key);
  el.adminHint.style.color = state.adminHint.ok === true
    ? "var(--malachite)" : state.adminHint.ok === false ? "var(--carnelian)" : "var(--sandstone)";
}

function updateContestHint() {
  if (!el.contestHint) return;
  const c = state.contestHint;
  if (!c || !c.startTime) {
    el.contestHint.textContent = t("noWindow");
  } else {
    el.contestHint.textContent = `${c.startTime} → ${c.endTime}${c.freezeMinutes ? ` (${t("freezeMinutes")}: ${c.freezeMinutes})` : ""}`;
  }
}

function updateSoundButton() {
  if (!el.btnSound) return;
  el.btnSound.textContent = state.soundOn ? "♫" : "♪";
  el.btnSound.classList.toggle("active", state.soundOn);
  const label = state.soundOn ? "soundOn" : "soundOff";
  el.btnSound.setAttribute("aria-label", t(label));
  el.btnSound.title = t(label);
}

function updateConnection() {
  if (!el.ankhIcon) return;
  const connected = !!state.connected;
  el.ankhIcon.classList.toggle("connected", connected);
  el.ankhIcon.setAttribute("aria-label", t(connected ? "connected" : "disconnected"));
}

/* ---------- Clock ---------- */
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

function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return days ? `${days}d ${pad(hours)}:${pad(minutes)}` : `${pad(hours)}:${pad(minutes)}`;
}

// Phase is derived locally from the server-synchronised clock so a page that
// stayed open across the start line does not keep a stale "before" state.
function contestPhase() {
  const c = state.contest;
  if (!c?.startTime || !c?.endTime) return "unscheduled";
  const now = Date.now() + state.serverOffsetMs;
  if (now < new Date(c.startTime).getTime()) return "before";
  if (now > new Date(c.endTime).getTime()) return "ended";
  return "running";
}

function finishCeremony() {
  refreshProblems();
  refreshFeed();
  if (el.hall) {
    el.hall.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
  }
}

function openHall(animate) {
  if (state.ceremonyDone || state.ceremonyRunning) return;
  if (!animate || REDUCED_MOTION) {
    document.body.classList.add("gate-open");
    state.ceremonyDone = true;
    finishCeremony();
    return;
  }
  state.ceremonyRunning = true;
  document.body.classList.add("ceremony-running");
  window.Sound.play("horn");
  const cx = innerWidth / 2;
  const cy = innerHeight * 0.4;
  window.FX.burst(cx, cy, { count: 150, color: "#D9B98A", speed: 4.2, gravity: 0.045 });
  setTimeout(() => window.FX.burst(cx, cy + 70, { count: 90, color: "#F2CF73", speed: 3 }), 1100);
  setTimeout(() => {
    document.body.classList.remove("ceremony-running");
    document.body.classList.add("gate-open");
    state.ceremonyRunning = false;
    state.ceremonyDone = true;
    finishCeremony();
  }, 3100);
}

function updateCountdown() {
  const c = state.contest;
  const now = Date.now() + state.serverOffsetMs;
  const start = c?.startTime ? new Date(c.startTime).getTime() : null;
  const end = c?.endTime ? new Date(c.endTime).getTime() : null;

  if (el.clockRing) {
    const circumference = 2 * Math.PI * 27;
    let progress = 0;
    if (start && end && end > start) progress = Math.max(0, Math.min(1, (end - now) / (end - start)));
    el.clockRing.style.strokeDasharray = String(circumference);
    el.clockRing.style.strokeDashoffset = String(circumference * (1 - progress));
    el.clockRing.style.stroke = progress < 0.1 ? "var(--carnelian)" : "var(--gold-bright)";
  }
  if (el.clockText) {
    el.clockText.textContent = end ? formatClock(end - now) : "--:--";
  }
  if (el.countdownPill) {
    el.countdownPill.textContent = !start || !end
      ? t("contestNotScheduled")
      : now < start ? `${t("startsIn")} ${formatDuration(start - now)}`
        : now > end ? t("contestEnded") : `${t("timeLeft")} ${formatDuration(end - now)}`;
  }
  if (el.gateCountdown) {
    if (start && end && now < start) {
      el.gateCountdown.hidden = false;
      el.gateCountdown.textContent = formatDuration(start - now);
    } else {
      el.gateCountdown.hidden = true;
    }
  }
  if (el.endedBanner) el.endedBanner.hidden = !(end && now > end);

  // Opening ceremony: crossed the start line live, or loaded after it.
  if (start && now >= start && (!end || now <= end)) openHall(state.loadedAfterStart);
}

/* ---------- Pylons ---------- */
function problemInfo(p, i) {
  const letter = String.fromCharCode(65 + (i % 26));
  const details = state.scoreboard?.details || {};
  const rows = state.scoreboard?.scoreboard || [];
  let cell = null;
  let solver = null;
  for (const row of rows) {
    const pc = details[row.contestant_id]?.problems?.[p.id];
    if (pc?.solved) {
      cell = pc;
      if (pc.isFirstBlood) solver = row.handle;
    }
  }
  const attempts = state.ownAttempts[p.id] || 0;
  let status = "unsolved";
  if (contestPhase() === "before") status = "locked";
  else if (cell?.isFirstBlood) status = "first-blood";
  else if (cell) status = "solved";
  else if (attempts > 0) status = "attempted";
  return { letter, cell, solver, attempts, status };
}

function pylonLabel(info) {
  if (info.status === "locked") return t("locked");
  if (info.status === "first-blood") return t("firstBlood");
  if (info.status === "solved") return t("solved");
  if (info.status === "attempted") return t("attempted", { count: info.attempts });
  return t("unsolved");
}

function renderProblemsGrid() {
  // Before the start, no problem data is fetched: only sealed placeholders.
  const sealedBeforeStart = contestPhase() === "before";
  const problems = sealedBeforeStart
    ? (state.scoreboard?.problems || []).map((p) => ({ id: p.id, title: t("sealedTrial") }))
    : (state.problems || []);
  if (!problems.length) {
    el.problemGrid.innerHTML = `<p class="hint" style="grid-column:1/-1;">${escapeHtml(t("noProblems"))}</p>`;
    return;
  }
  el.problemGrid.innerHTML = problems
    .map((p, i) => {
      const info = problemInfo(p, i);
      const locked = info.status === "locked";
      const active = Number(p.id) === Number(state.selectedProblemId) ? " active" : "";
      const cartouche = info.solver
        ? `<span class="solver-cartouche">${escapeHtml(info.solver)}</span>` : "";
      return `
      <button type="button" class="pylon state-${info.status}${active}" data-pid="${p.id}" role="listitem"
              ${locked ? "disabled" : `title="${escapeHtml(t("openProblem"))}"`}>
        <span class="pylon-top"><span class="winged-sun">${WINGED_SUN}</span>${cartouche}</span>
        <span class="pylon-letter">${info.letter}</span>
        <span class="pylon-door"><span class="door-light"></span><span class="pylon-slab"></span></span>
        <span class="pylon-plaque">
          <span class="pylon-title">${escapeHtml(p.title)}</span>
          <span class="pylon-meta">${escapeHtml(pylonLabel(info))}</span>
        </span>
      </button>`;
    })
    .join("");

  el.problemGrid.querySelectorAll(".pylon:not(:disabled)").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = Number(btn.dataset.pid);
      state.selectedProblemId = pid;
      renderProblemsGrid();
      openProblemModal(pid);
    });
  });
}

function updateOwnAttempts(rows) {
  if (!state.me) { state.ownAttempts = {}; renderProblemsGrid(); return; }
  const counts = {};
  for (const r of rows || []) {
    if (r.contestant !== state.me.handle) continue;
    if (["Accepted", "Compilation Error", "Pending", "Judging"].includes(r.status)) continue;
    counts[r.problem_id] = (counts[r.problem_id] || 0) + 1;
  }
  state.ownAttempts = counts;
  renderProblemsGrid();
}

/* ---------- Scoreboard ---------- */
function medal(rank) {
  if (rank === 1) return `<span class="rank medal-1" title="${escapeHtml(t("solved"))}">☉ ${rank}</span>`;
  if (rank === 2) return `<span class="rank medal-2">☽ ${rank}</span>`;
  if (rank === 3) return `<span class="rank medal-3">✧ ${rank}</span>`;
  return `<span class="rank">${rank}</span>`;
}

function renderScoreboard(payload) {
  const rows = payload.scoreboard || [];
  const problems = payload.problems || [];
  const details = payload.details || {};
  state.scoreboard = payload;
  state.problems = problems;

  el.scoreboardHeadRow.innerHTML =
    [t("rank"), t("contestant"), t("solvedColumn"), t("penalty"), t("firstBlood")]
      .map((h) => `<th>${escapeHtml(h)}</th>`).join("") +
    problems.map((p, i) => `<th title="${escapeHtml(contestPhase() === "before" ? t("sealedTrial") : p.title)}">${String.fromCharCode(65 + i)}</th>`).join("");

  const changed = new Set();
  for (const r of rows) {
    if (state.prevSolved[r.contestant_id] !== undefined && state.prevSolved[r.contestant_id] !== r.solved) {
      changed.add(r.contestant_id);
    }
  }

  // FLIP: remember where each row was before we re-render.
  const oldPositions = new Map();
  el.scoreboardBody.querySelectorAll("tr").forEach((tr) => {
    const handle = tr.querySelector("td:nth-child(2) .cartouche, td:nth-child(2)")?.textContent?.trim();
    if (handle) oldPositions.set(handle, tr.getBoundingClientRect().top);
  });

  el.scoreboardBody.innerHTML =
    rows.map((r, idx) => {
      const cells = problems.map((p) => {
        const s = details[r.contestant_id]?.problems?.[p.id];
        if (!s) return `<td class="empty-cell">—</td>`;
        const glyph = s.isFirstBlood ? " ☉" : "";
        return `<td class="solved-cell ${s.isFirstBlood ? "fb" : ""}">${s.solvedTime}<span class="attempts">+${s.attempts}</span>${glyph}</td>`;
      }).join("");
      const mine = state.me && r.handle === state.me.handle ? " me-row" : "";
      const glow = changed.has(r.contestant_id) ? " row-changed" : "";
      return `<tr class="${mine.trim()}${glow}">
        <td>${medal(idx + 1)}</td>
        <td><span class="cartouche">${escapeHtml(r.handle)}</span></td>
        <td>${r.solved}</td>
        <td class="penalty-cell">${r.penalty || 0}</td>
        <td class="fb-count">${r.first_bloods || 0}</td>
        ${cells}
      </tr>`;
    }).join("") ||
    `<tr><td colspan="${5 + problems.length}" style="color:var(--sandstone);">${escapeHtml(t("noContestants"))}</td></tr>`;

  const frozen = !!payload.frozen;
  if (frozen && !state.wasFrozen && !state.adminToken) {
    window.Sound.play("grind");
    if (el.freezeAnnouncement) {
      el.freezeAnnouncement.textContent = t("freezeAnnouncement");
      el.freezeAnnouncement.classList.add("show");
      setTimeout(() => el.freezeAnnouncement.classList.remove("show"), 4000);
    }
  }
  state.wasFrozen = frozen;
  el.freezeTag.hidden = !frozen;
  el.liveTag.hidden = frozen;
  if (el.frozenSlab) el.frozenSlab.classList.toggle("active", frozen && !state.adminToken);
  // FLIP play: animate rows from their old position to the new one.
  requestAnimationFrame(() => {
    el.scoreboardBody.querySelectorAll("tr").forEach((tr) => {
      const handle = tr.querySelector("td:nth-child(2) .cartouche, td:nth-child(2)")?.textContent?.trim();
      const oldTop = oldPositions.get(handle);
      if (oldTop == null) return;
      const newTop = tr.getBoundingClientRect().top;
      const delta = oldTop - newTop;
      if (Math.abs(delta) < 1) return;
      tr.style.transition = "none";
      tr.style.transform = `translateY(${delta}px)`;
      requestAnimationFrame(() => {
        tr.style.transition = "transform 460ms cubic-bezier(.2,.7,.3,1)";
        tr.style.transform = "";
        setTimeout(() => { tr.style.transition = ""; }, 480);
      });
    });
  });

  state.prevSolved = Object.fromEntries(rows.map((r) => [r.contestant_id, r.solved]));
  renderProblemsGrid();
}

/* ---------- Feed ---------- */
function addFeedItem(item) {
  const div = document.createElement("div");
  div.className = "feed-item";
  const status = item.status || "Pending";
  const icon = STATUS_ICON[status] || "◷";
  const label = statusLabel(status);
  const fb = item.is_first_blood
    ? `<span class="badge fb">★ ${escapeHtml(t("firstBloodBadge").replace("★ ", ""))}</span>` : "";
  div.innerHTML = `
    <div class="feed-top">
      <div class="feed-title">${escapeHtml(item.contestant || t("unknown"))} → ${escapeHtml(item.problem || `P#${item.problem_id || "?"}`)}</div>
      <div class="feed-time">${item.created_at ? new Date(item.created_at).toLocaleTimeString() : ""}</div>
    </div>
    <div><span class="badge ${badgeClass(status)}">${icon} ${escapeHtml(label)}</span>${fb}</div>
  `;
  el.feed.prepend(div);
  while (el.feed.children.length > 60) el.feed.removeChild(el.feed.lastChild);
  return div;
}

function toastFirstBlood({ contestant, problem, problemId }) {
  const idx = (state.problems || []).findIndex((p) => p.id === problemId);
  const letter = idx >= 0 ? String.fromCharCode(65 + (idx % 26)) : "?";
  el.firstBloodBanner.textContent = `${t("firstBlood").toUpperCase()}. ${t("firstBloodBy", { handle: contestant, letter })}`;
  el.firstBloodOverlay.classList.add("active");
  window.Sound.play("chime");
  const cx = innerWidth / 2, cy = innerHeight / 2;
  window.FX.burst(cx, cy, { count: 220, color: "#F2CF73", speed: 5, gravity: 0.02 });
  setTimeout(() => window.FX.burst(cx, cy, { count: 120, color: "#D4A63A", speed: 3 }), 400);
  setTimeout(() => el.firstBloodOverlay.classList.remove("active"), 3500);
}

/* ---------- Data loading ---------- */
async function refreshContest() {
  try {
    const c = await api("/api/contest");
    if (state.firstContestLoad) {
      state.loadedAfterStart = !!c.startTime && Date.now() >= new Date(c.startTime).getTime();
      state.firstContestLoad = false;
    }
    state.contest = c;
    state.serverOffsetMs = new Date(c.serverNow).getTime() - Date.now();
    updateCountdown();
    renderProblemsGrid();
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
    if (el.ceremonyAuto) el.ceremonyAuto.checked = !!c.ceremonyAuto;
    state.contest = c;
    state.contestHint = c;
    updateContestHint();
    updateCountdown();
  } catch (e) {
    console.warn(e);
  }
}

async function refreshProblems() {
  if (!state.contest) return;
  if (contestPhase() === "before") {
    state.problems = [];
    renderProblemsGrid();
    return;
  }
  try {
    const problems = await api("/api/problems");
    state.problems = problems;
    renderProblemsGrid();
  } catch (e) {
    console.warn(e);
  }
}

async function refreshFeed() {
  if (!state.contest) return;
  if (contestPhase() === "before") {
    el.feed.innerHTML = "";
    state.feedItems.clear();
    return;
  }
  try {
    const rows = await api("/api/submissions/recent?limit=30");
    el.feed.innerHTML = "";
    state.feedItems.clear();
    rows.forEach((r) => state.feedItems.set(r.id, addFeedItem(r)));
    updateOwnAttempts(rows);
  } catch (e) {
    console.warn(e);
  }
}

/* ---------- Verdict display (kept from the original UI) ---------- */
async function showOwnVerdict(id, hint) {
  try {
    const s = await api(`/api/submissions/${id}`);
    const done = !["Pending", "Judging"].includes(s.status);
    hint.innerHTML = `${escapeHtml(t("submissionLabel", { id }))}: <span class="badge ${badgeClass(s.status)}">${STATUS_ICON[s.status] || "◷"} ${escapeHtml(statusLabel(s.status))}</span>` +
      (done ? `<div class="pm-hint">${escapeHtml(statusMicro(s.status))}</div>` : "");
    if (!done) {
      state.ownSubmission = { id, hint };
      setTimeout(() => {
        if (state.ownSubmission && state.ownSubmission.id === id) showOwnVerdict(id, hint);
      }, 600);
    } else if (state.ownSubmission && state.ownSubmission.id === id) {
      state.ownSubmission = null;
    }
  } catch (e) {
    hint.textContent = e.message || t("submitFailed");
    hint.style.color = "var(--carnelian)";
  }
}

/* ---------- Problem dialog (Phase 3 replaces with the full chamber) ---------- */
async function openProblemModal(pid) {
  if (!pid) return;
  state.selectedProblemId = pid;
  el.pmEyebrow.textContent = t("problem");
  el.pmTitle.textContent = t("loading");
  el.pmMeta.textContent = "";
  el.pmBody.innerHTML = `<div class="pm-loading">${escapeHtml(t("loading"))}</div>`;
  if (typeof el.problemModal.showModal === "function") el.problemModal.showModal();
  else el.problemModal.setAttribute("open", "");
  el.problemModal.classList.add("chamber-open");

  try {
    const p = await api(`/api/problems/${pid}`);
    el.pmEyebrow.textContent = `${t("problem")} #${p.id}`;
    el.pmTitle.textContent = p.title || `${t("problem")} #${p.id}`;
    el.pmMeta.textContent = `${t("timeLimit", { ms: p.time_limit_ms || 2000 })}  •  ${t("memoryLimit", { mb: p.memory_limit_mb || 256 })}`;

    const stmt = p.statement && String(p.statement).trim() ? p.statement : t("noStatement");
    const samples = Array.isArray(p.samples) ? p.samples : [];
    const samplesHtml = samples.length
      ? `<h4 class="pm-section-title">${escapeHtml(t("samples"))}</h4><div class="pm-samples">${samples.map((s, i) => `
        <div class="pm-sample">
          <div class="pm-sample-label">${escapeHtml(t("sampleInput"))} ${i + 1}</div>
          <pre>${escapeHtml(s.input || "")}</pre>
          <div class="pm-sample-label">${escapeHtml(t("sampleOutput"))} ${i + 1}</div>
          <pre>${escapeHtml(s.expected_output || "")}</pre>
        </div>`).join("")}</div>`
      : `<p class="hint">${escapeHtml(t("noSamples"))}</p>`;

    // In-memory code per problem so revisiting keeps the editor contents.
    const savedCode = state.codeByProblem.get(pid) || "";

    el.pmBody.innerHTML = `
      <div class="chamber-body">
        <div class="chamber-statement">
          <div class="papyrus-scroll">
            <div class="pm-statement">${escapeHtml(stmt)}</div>
            ${samplesHtml}
          </div>
        </div>
        <div class="chamber-editor">
          <label class="field-label" for="pmCode">${escapeHtml(t("cppSolution"))}</label>
          <div class="editor-wrap">
            <div class="line-gutter" id="pmGutter" aria-hidden="true">1</div>
            <textarea id="pmCode" class="editor-textarea" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off"></textarea>
          </div>
          <div class="editor-actions">
            <button class="btn btn-lapis" id="pmSubmitBtn" type="button">${escapeHtml(t("submit"))}</button>
            <span class="hint editor-sub">${escapeHtml(t("submitSub"))}</span>
          </div>
          <div class="pm-hint" id="pmSubmitHint">${escapeHtml(t("submitSub"))}</div>

          <div class="verdict-panel" id="verdictPanel" hidden>
            <div class="verdict-visual">
              <svg class="scale-svg" viewBox="0 0 200 120" aria-hidden="true">
                <g class="scale-base">
                  <line x1="100" y1="52" x2="100" y2="82" stroke="currentColor" stroke-width="3"/>
                  <rect x="62" y="82" width="76" height="6" rx="3" fill="currentColor"/>
                </g>
                <g class="scale-beam">
                  <line x1="20" y1="52" x2="180" y2="52" stroke="currentColor" stroke-width="3"/>
                  <circle cx="100" cy="52" r="4" fill="currentColor"/>
                  <g class="pan pan-left">
                    <line x1="30" y1="52" x2="30" y2="72"/>
                    <ellipse cx="30" cy="76" rx="18" ry="6"/>
                  </g>
                  <g class="pan pan-right">
                    <line x1="170" y1="52" x2="170" y2="72"/>
                    <ellipse cx="170" cy="76" rx="18" ry="6"/>
                  </g>
                </g>
                <g class="feather" transform="translate(170,68)">
                  <path d="M0 0 C8 -12 16 -12 16 0 C10 2 4 2 0 0 Z" fill="currentColor"/>
                </g>
                <g class="heart" transform="translate(30,68)">
                  <path d="M0 0 C-8 -10 -16 0 -8 8 L0 14 L8 8 C16 0 8 -10 0 0 Z" fill="currentColor"/>
                </g>
              </svg>
              <div class="verdict-icon verdict-icon-tle" hidden>⧗</div>
              <div class="verdict-icon verdict-icon-runtime" hidden>⌁</div>
              <div class="verdict-icon verdict-icon-compile" hidden>✂</div>
              <div class="verdict-icon verdict-icon-mle" hidden>⌛</div>
            </div>
            <div class="verdict-text">
              <div class="verdict-status" id="verdictStatus"></div>
              <div class="verdict-micro" id="verdictMicro"></div>
              <div class="verdict-ce" id="verdictCE" hidden></div>
            </div>
          </div>

          <div class="prev-subs" id="prevSubs">
            <div class="prev-subs-title">${escapeHtml(t("previousSubmissions"))}</div>
            <ul class="prev-subs-list" id="prevSubsList"></ul>
          </div>
        </div>
      </div>
    `;

    const pmCode = document.getElementById("pmCode");
    const pmSubmitBtn = document.getElementById("pmSubmitBtn");
    const pmSubmitHint = document.getElementById("pmSubmitHint");
    const verdictPanel = document.getElementById("verdictPanel");
    const verdictStatus = document.getElementById("verdictStatus");
    const verdictMicro = document.getElementById("verdictMicro");
    const verdictCE = document.getElementById("verdictCE");
    const pmGutter = document.getElementById("pmGutter");
    const prevSubsList = document.getElementById("prevSubsList");

    pmCode.value = savedCode;
    updateLineNumbers(pmCode, pmGutter);
    pmCode.addEventListener("input", () => {
      state.codeByProblem.set(pid, pmCode.value);
      updateLineNumbers(pmCode, pmGutter);
    });
    pmCode.addEventListener("scroll", () => syncGutterScroll(pmCode, pmGutter));

    function updateLineNumbers(textarea, gutter) {
      const lines = Math.max(1, textarea.value.split("\n").length);
      const nums = [];
      for (let i = 1; i <= lines; i++) nums.push(i);
      gutter.textContent = nums.join("\n");
    }
    function syncGutterScroll(textarea, gutter) {
      gutter.scrollTop = textarea.scrollTop;
    }

    async function loadPreviousSubmissions() {
      if (!state.me) { prevSubsList.innerHTML = `<li class="hint">${escapeHtml(t("noPrevious"))}</li>`; return; }
      try {
        const rows = await api("/api/submissions/recent?limit=100");
        const mine = rows.filter((r) => r.contestant === state.me.handle && r.problem_id === pid);
        if (!mine.length) {
          prevSubsList.innerHTML = `<li class="hint">${escapeHtml(t("noPrevious"))}</li>`;
          return;
        }
        prevSubsList.innerHTML = mine.slice(0, 8).map((r) =>
          `<li><span class="badge ${badgeClass(r.status)}">${STATUS_ICON[r.status] || "◷"} ${escapeHtml(statusLabel(r.status))}</span>
           <span class="feed-time">${r.created_at ? new Date(r.created_at).toLocaleTimeString() : ""}</span></li>`).join("");
      } catch {
        prevSubsList.innerHTML = `<li class="hint">${escapeHtml(t("submitFailed"))}</li>`;
      }
    }
    loadPreviousSubmissions();

    function renderVerdict(s) {
      const status = s.status;
      const cls = "verdict-panel " + status.toLowerCase().replace(/\s+/g, "-");
      verdictPanel.className = cls;
      verdictPanel.hidden = false;
      verdictStatus.textContent = `${STATUS_ICON[status] || "◷"} ${statusLabel(status)}`;
      verdictMicro.textContent = statusMicro(status);
      // Show only the safe detail (compiler message for CE; never hidden expected output).
      if (status === "Compilation Error" && s.detail) {
        verdictCE.hidden = false;
        verdictCE.textContent = s.detail;
      } else {
        verdictCE.hidden = true;
        verdictCE.textContent = "";
      }
      // Toggle special icons.
      verdictPanel.classList.toggle("state-accepted", status === "Accepted");
      verdictPanel.classList.toggle("state-wrong", status === "Wrong Answer");
      verdictPanel.classList.toggle("state-tle", status === "Time Limit Exceeded");
      verdictPanel.classList.toggle("state-runtime", status === "Runtime Error");
      verdictPanel.classList.toggle("state-compile", status === "Compilation Error");
      verdictPanel.classList.toggle("state-mle", status === "Memory Limit Exceeded");
      verdictPanel.classList.toggle("state-judging", status === "Judging");
      verdictPanel.classList.toggle("state-pending", status === "Pending");
    }

    pmSubmitBtn.addEventListener("click", async () => {
      if (!state.me) {
        pmSubmitHint.textContent = t("registerFirst");
        pmSubmitHint.style.color = "var(--carnelian)";
        return;
      }
      const code = pmCode.value;
      if (!String(code).trim()) {
        pmSubmitHint.textContent = t("codeEmpty");
        pmSubmitHint.style.color = "var(--carnelian)";
        return;
      }
      if (state.submitting) return;
      state.submitting = true;
      pmSubmitBtn.disabled = true;
      try {
        pmSubmitHint.textContent = t("submitting");
        pmSubmitHint.style.color = "var(--sandstone)";
        const res = await api("/api/submissions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          token: state.me.token,
          body: JSON.stringify({ problemId: pid, code }),
        });
        state.codeByProblem.set(pid, code);
        pmSubmitHint.innerHTML = `${escapeHtml(t("submissionLabel", { id: res.id }))}. <span class="badge pending">${STATUS_ICON.Pending} ${escapeHtml(statusLabel("Pending"))}</span>`;
        verdictPanel.hidden = false;
        renderVerdict({ status: "Pending", detail: "" });
        showOwnVerdict(res.id, pmSubmitHint);
        // Poll and re-render the verdict panel until final.
        pollVerdictPanel(res.id, verdictPanel, verdictStatus, verdictMicro, verdictCE);
        loadPreviousSubmissions();
      } catch (e) {
        if (e.message && /wait/i.test(e.message)) {
          pmSubmitHint.textContent = e.message;
        } else {
          pmSubmitHint.textContent = e.message || t("submitFailed");
        }
        pmSubmitHint.style.color = "var(--carnelian)";
      } finally {
        state.submitting = false;
        pmSubmitBtn.disabled = false;
      }
    });

    async function pollVerdictPanel(id, panel, statusEl, microEl, ceEl) {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        try {
          const s = await api(`/api/submissions/${id}`);
          renderVerdict(s);
          if (!["Pending", "Judging"].includes(s.status)) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } catch (e) {
    el.pmTitle.textContent = t("close");
    el.pmMeta.textContent = "";
    el.pmBody.innerHTML = `<p class="hint">${escapeHtml(e.message || t("submitFailed"))}</p>`;
  }
}

el.btnCloseProblem.addEventListener("click", () => {
  el.problemModal.classList.remove("chamber-open");
  el.problemModal.close();
});

/* ---------- IV. Tablet helpers, frozen slab, first blood, ceremony ---------- */
let ceremonyRunning = false;

function showCeremonyResults(scoreboard) {
  if (scoreboard) state.scoreboard = scoreboard;
  el.ceremonyScreen.classList.add("active");
  document.body.style.overflow = "hidden";
  el.ceremonyRanks.innerHTML = "";
  el.ceremonyPodium.innerHTML = "";
  el.ceremonyResults.classList.add("show");
  el.ceremonyTablet.innerHTML = "";
  const table = document.createElement("table");
  table.className = "table";
  table.innerHTML = buildResultsTableHTML(state.scoreboard || {});
  el.ceremonyTablet.appendChild(table);
  renderCertificates(state.scoreboard || {});
  el.ceremonyCertificates.classList.add("show");
}

function buildResultsTableHTML(scoreboard) {
  const rows = scoreboard.scoreboard || [];
  const problems = scoreboard.problems || [];
  const details = scoreboard.details || {};
  let html = `<thead><tr><th>${escapeHtml(t("rank"))}</th><th>${escapeHtml(t("contestant"))}</th><th>${escapeHtml(t("solvedColumn"))}</th><th>${escapeHtml(t("penalty"))}</th>${problems.map((p, i) => `<th>${String.fromCharCode(65 + i)}</th>`).join("")}</tr></thead><tbody>`;
  rows.forEach((r, i) => {
    html += `<tr><td>${i + 1}</td><td>${escapeHtml(r.handle)}</td><td>${r.solved}</td><td>${r.penalty || 0}</td>` +
      problems.map((p) => {
        const s = details[r.contestant_id]?.problems?.[p.id];
        return `<td>${s ? `${s.solvedTime}+${s.attempts}` : "—"}</td>`;
      }).join("") + `</tr>`;
  });
  return html + "</tbody>";
}

function renderCertificates(scoreboard) {
  const rows = scoreboard.scoreboard || [];
  const contestName = "CS Trials";
  const date = new Date().toLocaleDateString();
  el.ceremonyCertificates.innerHTML =
    `<h3 style="font-family:var(--font-display);color:var(--gold-bright);text-align:center;margin:0 0 12px 0;">Certificates</h3>` +
    rows.map((r, i) => `
      <div class="certificate-row">
        <span class="handle">${escapeHtml(r.handle)}</span>
        <span class="meta">Rank ${i + 1} · ${r.solved} solved · ${r.penalty} penalty</span>
        <button class="btn btn-ghost btn-small" data-cert="${escapeHtml(r.handle)}" data-rank="${i + 1}" data-solved="${r.solved}" data-penalty="${r.penalty}">${escapeHtml(t("downloadCertificate"))}</button>
      </div>`).join("");
  el.ceremonyCertificates.querySelectorAll("button[data-cert]").forEach((btn) => {
    btn.addEventListener("click", () => {
      drawCertificate(btn.dataset.cert, Number(btn.dataset.rank), Number(btn.dataset.solved), Number(btn.dataset.penalty), contestName, date);
    });
  });
}

function drawCertificate(handle, rank, solved, penalty, contestName, date) {
  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 640;
  const g = canvas.getContext("2d");
  g.fillStyle = "#F3E8CF"; g.fillRect(0, 0, canvas.width, canvas.height);
  g.strokeStyle = "#D4A63A"; g.lineWidth = 12; g.strokeRect(24, 24, canvas.width - 48, canvas.height - 48);
  g.strokeStyle = "#1F3A8A"; g.lineWidth = 3; g.strokeRect(48, 48, canvas.width - 96, canvas.height - 96);
  g.textAlign = "center";
  g.fillStyle = "#2A2018";
  g.font = "bold 46px Cinzel, serif"; g.fillText("Certificate of Participation", canvas.width / 2, 140);
  g.font = "26px Spectral, serif"; g.fillText(contestName, canvas.width / 2, 190);
  g.font = "bold 38px Cinzel, serif"; g.fillStyle = "#1F3A8A"; g.fillText(handle, canvas.width / 2, 290);
  g.fillStyle = "#2A2018"; g.font = "22px Spectral, serif";
  g.fillText(`Rank ${rank}  ·  ${solved} problems solved  ·  ${penalty} penalty`, canvas.width / 2, 350);
  g.fillText(`Date: ${date}`, canvas.width / 2, 410);
  g.font = "18px Spectral, serif"; g.fillText("The Hall of Trials", canvas.width / 2, 520);
  canvas.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${handle}-certificate.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function runCeremony(data) {
  if (ceremonyRunning) return;
  ceremonyRunning = true;
  const scoreboard = data.scoreboard || state.scoreboard || { scoreboard: [], problems: [], details: {} };
  state.scoreboard = scoreboard;
  const rows = (scoreboard.scoreboard || []).slice();
  const ascending = [...rows].reverse();
  const bottomUp = ascending.slice(0, Math.max(0, rows.length - 3));

  el.ceremonyScreen.classList.add("active");
  document.body.style.overflow = "hidden";
  el.ceremonyRanks.innerHTML = "";
  el.ceremonyPodium.innerHTML = "";
  el.ceremonyResults.classList.remove("show");
  el.ceremonyCertificates.classList.remove("show");

  let delayMs = 400;
  bottomUp.forEach((r) => {
    const rankNo = rows.indexOf(r) + 1;
    setTimeout(() => {
      const strip = document.createElement("div");
      strip.className = "ceremony-rank-strip";
      strip.innerHTML = `<span class="rank-no">#${rankNo}</span><span class="handle">${escapeHtml(r.handle)}</span><span class="stats">${r.solved} solved · ${r.penalty} penalty</span>`;
      el.ceremonyRanks.appendChild(strip);
      requestAnimationFrame(() => strip.classList.add("show"));
    }, delayMs);
    delayMs += 1500;
  });

  const podiumStart = delayMs + 1200;
  const topThree = rows.slice(0, 3);
  [topThree[2], topThree[1], topThree[0]].forEach((r, i) => {
    if (!r) return;
    const place = 3 - i;
    setTimeout(() => {
      const ob = document.createElement("div");
      ob.className = "obelisk" + (place === 1 ? " first" : "");
      const crown = place === 1 ? '<div class="winner-crown"><div class="sun"></div></div>' : "";
      const glyph = place === 1 ? "☉" : place === 2 ? "☽" : "✧";
      ob.innerHTML = `${crown}<div class="place">${glyph} ${place}</div><div class="cartouche">${escapeHtml(r.handle)}</div><div class="stats">${r.solved} solved · ${r.penalty} penalty</div>`;
      el.ceremonyPodium.appendChild(ob);
      requestAnimationFrame(() => ob.classList.add("rise"));
      if (place === 1) {
        window.Sound.play("horn");
        window.FX.burst(innerWidth / 2, innerHeight * 0.35, { count: 260, color: "#F2CF73", speed: 5, gravity: 0.03 });
      }
    }, podiumStart + i * 1400);
  });

  const resultsStart = podiumStart + 3 * 1400 + 1200;
  setTimeout(() => {
    el.ceremonyResults.classList.add("show");
    renderCertificates(scoreboard);
    el.ceremonyCertificates.classList.add("show");
    try { localStorage.setItem("csContestCeremonySeen", "1"); } catch {}
    ceremonyRunning = false;
  }, resultsStart);
}

/* ---------- Socket events (all originals preserved) ---------- */
const socket = io();

socket.on("connect", () => {
  state.connected = true;
  updateConnection();
  if (state.adminToken) socket.emit("admin:auth", { token: state.adminToken });
});

socket.on("disconnect", () => {
  state.connected = false;
  updateConnection();
});

socket.on("scoreboard:update", (payload) => renderScoreboard(payload));

socket.on("contest:update", (info) => {
  state.loadedAfterStart = !!info.startTime && Date.now() >= new Date(info.startTime).getTime();
  state.contest = info;
  state.serverOffsetMs = new Date(info.serverNow).getTime() - Date.now();
  updateCountdown();
  renderProblemsGrid();
  if (info.ceremonyStarted) {
    try { localStorage.setItem("csContestCeremonySeen", "1"); } catch {}
    api("/api/scoreboard").then(showCeremonyResults).catch(() => {});
  }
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
  if (badge) badge.outerHTML = `<span class="badge pending">⚖ ${escapeHtml(statusLabel("Judging"))}</span>`;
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
  toastFirstBlood({ contestant: data.contestant, problem: data.problem, problemId: data.problemId });
});

socket.on("ceremony:start", (data) => {
  if (localStorage.getItem("csContestCeremonySeen") === "1") {
    showCeremonyResults(data.scoreboard);
    return;
  }
  runCeremony(data);
});

socket.on("ceremony:finished", () => {
  try { localStorage.setItem("csContestCeremonySeen", "1"); } catch {}
});

/* ---------- UI events ---------- */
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
    try { localStorage.setItem("csContestMe", JSON.stringify(state.me)); } catch {}
    updateMeHint();
    showTokenNotice(me.token);
    refreshFeed();
  } catch (e) {
    el.meHint.textContent = e.message || t("submitFailed");
    el.meHint.style.color = "var(--carnelian)";
  }
});

function showTokenNotice(token, force = false) {
  if (!el.tokenNotice) return;
  if (!force && localStorage.getItem("csContestNoticeSeen") === "1") return;
  el.tokenValue.textContent = token || state.me?.token || "";
  el.tokenNotice.hidden = false;
  try { localStorage.setItem("csContestNoticeSeen", "1"); } catch {}
}

function fallbackCopy(value) {
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch {}
  ta.remove();
  el.btnCopyToken.textContent = t("tokenCopied");
  setTimeout(() => { el.btnCopyToken.textContent = t("copyToken"); }, 1600);
}

el.btnCopyToken.addEventListener("click", () => {
  const value = el.tokenValue.textContent;
  if (!value) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(value)
      .then(() => {
        el.btnCopyToken.textContent = t("tokenCopied");
        setTimeout(() => { el.btnCopyToken.textContent = t("copyToken"); }, 1600);
      })
      .catch(() => fallbackCopy(value));
  } else {
    fallbackCopy(value);
  }
});

el.btnDismissNotice.addEventListener("click", () => { el.tokenNotice.hidden = true; });

el.btnShowToken.addEventListener("click", () => showTokenNotice(state.me?.token, true));

el.btnSignIn.addEventListener("click", async () => {
  const token = el.tokenInput.value.trim();
  if (!token) return;
  try {
    const me = await api("/api/me", { token });
    state.me = { id: me.id, handle: me.handle, token };
    try { localStorage.setItem("csContestMe", JSON.stringify(state.me)); } catch {}
    el.tokenInput.value = "";
    updateMeHint();
    refreshFeed();
  } catch (e) {
    el.meHint.textContent = t("signInFailed");
    el.meHint.style.color = "var(--carnelian)";
  }
});

el.btnEnter.addEventListener("click", () => {
  window.Sound.unlock();
  state.entered = true;
  el.btnEnter.hidden = true;
  el.enteredHint.hidden = false;
  el.enteredHint.textContent = t("entered");
  window.FX.burst(innerWidth / 2, innerHeight * 0.42, { count: 50, color: "#D4A63A", speed: 2.4 });
});

el.btnLang.addEventListener("click", () => {
  state.lang = state.lang === "en" ? "ar" : "en";
  try { localStorage.setItem("csContestLang", state.lang); } catch {}
  applyTranslations();
});

el.btnSound.addEventListener("click", () => {
  state.soundOn = window.Sound.setEnabled(!state.soundOn);
  updateSoundButton();
  if (state.soundOn) window.Sound.play("chime");
});
document.addEventListener("pointerdown", () => window.Sound.unlock(), { once: true });

// handled above (removes chamber-open class before closing)
el.btnOpenAdmin.addEventListener("click", () => el.adminModal.showModal());
el.btnCloseAdmin.addEventListener("click", () => el.adminModal.close());

el.btnAdminLogin.addEventListener("click", async () => {
  try {
    const res = await api("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: el.adminPass.value }),
    });
    state.adminToken = res.token;
    socket.emit("admin:auth", { token: state.adminToken });
    await loadContestSettings();
    state.adminHint = { key: "loggedIn", ok: true };
  } catch (e) {
    state.adminToken = null;
    state.adminHint = { key: e.message || "loginFailed", ok: false };
  }
  updateAdminHint();
});

el.btnCreateProblem.addEventListener("click", async () => {
  if (!state.adminToken) { alert(t("adminFirst")); return; }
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
    alert(t("createdProblem", { id: p.id, title: p.title }));
    await refreshProblems();
  } catch (e) {
    alert(e.message || t("submitFailed"));
  }
});

el.btnAddTc.addEventListener("click", async () => {
  if (!state.adminToken) { alert(t("adminFirst")); return; }
  const pid = Number(el.tcPid.value);
  if (!pid) { alert(t("problemId")); return; }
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
    alert(t("testcaseAdded"));
    el.tcInput.value = "";
    el.tcOut.value = "";
  } catch (e) {
    alert(e.message || t("submitFailed"));
  }
});

el.btnSaveContest.addEventListener("click", async () => {
  if (!state.adminToken) { alert(t("adminFirst")); return; }
  const toIso = (v) => (v ? new Date(v).toISOString() : null);
  try {
    const c = await api("/api/admin/contest", {
      method: "POST",
      body: {
        startTime: toIso(el.ctStart.value),
        endTime: toIso(el.ctEnd.value),
        freezeMinutes: Number(el.ctFreeze.value || 0),
        ceremonyAuto: el.ceremonyAuto ? el.ceremonyAuto.checked : false,
      },
    });
    state.contest = c;
    state.contestHint = c;
    updateContestHint();
    updateCountdown();
    alert(t("settingsSaved"));
  } catch (e) {
    alert(e.message || t("saveFailed"));
  }
});

el.btnBeginCeremony.addEventListener("click", async () => {
  if (!state.adminToken) { alert(t("adminFirst")); return; }
  try {
    await api("/api/admin/ceremony", { method: "POST" });
    alert(t("ceremony"));
  } catch (e) { alert(e.message || t("submitFailed")); }
});

el.btnReplayCeremony.addEventListener("click", async () => {
  if (!state.adminToken) { alert(t("adminFirst")); return; }
  try {
    await api("/api/admin/ceremony/replay", { method: "POST" });
    try { localStorage.removeItem("csContestCeremonySeen"); } catch {}
    alert(t("replayCeremony"));
  } catch (e) { alert(e.message || t("submitFailed")); }
});

el.ceremonyAuto.addEventListener("change", async () => {
  if (!state.adminToken) return;
  try {
    await api("/api/admin/contest", { method: "POST", body: { ceremonyAuto: el.ceremonyAuto.checked } });
  } catch (e) { alert(e.message || t("saveFailed")); }
});

/* ---------- Init ---------- */
try { state.lang = localStorage.getItem("csContestLang") === "ar" ? "ar" : "en"; } catch {}
try {
  const saved = JSON.parse(localStorage.getItem("csContestMe") || "null");
  if (saved && saved.id && saved.token) state.me = saved;
} catch {}

applyTranslations();
if (state.me?.token && localStorage.getItem("csContestNoticeSeen") !== "1") showTokenNotice(state.me.token);
refreshProblems();
refreshFeed();
// Wait for the contest clock before deciding whether problem data is sealed.
refreshContest().finally(() => {
  refreshProblems();
  refreshFeed();
  if (state.contest?.ceremonyStarted) {
    try { localStorage.setItem("csContestCeremonySeen", "1"); } catch {}
    api("/api/scoreboard").then(showCeremonyResults).catch(() => {});
  }
});
setInterval(updateCountdown, 1000);
setInterval(refreshContest, 30000);
