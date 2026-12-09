# CS Contest

Real-time C++ programming contest platform: Node.js + Express + Socket.io + `node:sqlite`, with a `g++` judge.

## Quick start

```bash
npm install
npm start                  # http://localhost:3000
```

Set a password for the admin panel with `ADMIN_PASSWORD` (it defaults to `admin123` for local development only).

## Tests

```bash
node tests/smoke.mjs       # end-to-end verdicts, API and token checks
node tests/queue.mjs       # async queue, judging events, startup recovery
node tests/auth.mjs        # tokens, admin sessions, rate limit, migration
node tests/scoring.mjs     # contest window, penalty, freeze, rejudge
node tests/ui-smoke.mjs    # headless Chromium layout/i18n checks
node tests/ui-ceremony.mjs # sealed gates, ceremony, token recovery, ended state
node tests/ui-verdict.mjs  # chamber, verdict scale, CE detail, rate limit
node tests/ui-tablet.mjs   # tablet, first blood, frozen slab, ceremony, certificates

To exercise the Docker judge, run the smoke test with `JUDGE_MODE=docker node tests/smoke.mjs` after building the image.

Tests start the real server on a random port with a temporary database and clean up after themselves.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port (`0` picks a free port; the bound port is logged). |
| `DB_PATH` | `./contest.db` | SQLite database path. |
| `RUNS_DIR` | `./runs` | Temporary judge workspace. |
| `ADMIN_PASSWORD` | `admin123` | Admin password. **Required and must not be `admin123` in production.** |
| `JUDGE_WORKERS` | `2` | Number of FIFO judge workers. |
| `JUDGE_MODE` | `local` | `local` or `docker`. |
| `JUDGE_IMAGE` | `cs-contest-judge` | Docker image used by the docker judge. |
| `COMPILE_TIMEOUT_MS` | `10000` | Compile time cap. |
| `DEFAULT_MEMORY_MB` | `256` | Default per-problem memory limit. |
| `SUBMISSION_COOLDOWN_MS` | `10000` | Minimum gap between a contestant's submissions. |
| `SSL_CERT_PATH`, `SSL_KEY_PATH` | — | Enable HTTPS. |

## Contest timing and scoring

Admins set `start_time`, `end_time` and a freeze window from the Admin panel ("Contest window"). Submissions outside the window are rejected with a clear message, and the top bar shows a live countdown. If no window is configured, submissions are always accepted.

Ranking is by problems solved (desc), then total penalty (asc). Per solved problem, penalty is the whole minutes from contest start to the accepted submission plus 20 minutes for each earlier wrong attempt; Compilation Error does not count as an attempt. The scoreboard shows a per-problem cell (`minutes/attempts` with a ★ for first blood). During the last N minutes the public scoreboard freezes (REST and sockets), while admins keep the live board. `POST /api/admin/submissions/:id/rejudge` clears the old solve and puts the submission back on the judge queue.

## Running with Docker

Student code is untrusted. For a real contest, judge inside throwaway containers instead of on the host:

```bash
# 1. Build the judge image (gcc:13, non-root user 10001).
docker build -t cs-contest-judge ./judge

# 2. Start the platform in docker judge mode.
JUDGE_MODE=docker ADMIN_PASSWORD='a-strong-password' npm start
```

Each submission is compiled and run in a single `--rm` container with `--network none`, `--memory` / `--memory-swap` from the problem's memory limit, `--pids-limit 64`, `--cpus 1`, `--read-only` root filesystem plus small tmpfs mounts for `/tmp` and `/work`, `--cap-drop ALL`, `--security-opt no-new-privileges`, and a non-root user. A host-side timer calls `docker kill <name>` if the job exceeds its budget; an OOM kill (exit 137 without a timeout) becomes `Memory Limit Exceeded`. Compile time and program output are both capped.

Leave `JUDGE_MODE` unset for local development; the server prints a loud warning that contestant code is running on the host.

## API / socket overview

The rate-limit counters and admin sessions are in-memory, so they reset on restart and are per server process. A single process is assumed; run the contest with one server instance (judge workers are separate async workers inside it).

Existing routes and events are preserved: `/api/problems`, `/api/contestants`, `/api/submissions`, `/api/submissions/recent`, `/api/scoreboard`, `/api/admin/*`, and the `scoreboard:update`, `submission:new`, `submission:judging`, `submission:judged`, `contest:firstblood`, `contest:update` socket events. Contestants authenticate with `Authorization: Bearer <token>` (returned once at registration, stored in localStorage); admins authenticate with the session token returned by `POST /api/admin/login`. Submission details exposed to contestants contain only the verdict and a safe message.
