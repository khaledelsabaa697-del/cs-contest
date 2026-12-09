// Docker-backed judge: compiles and runs each submission in a throwaway,
// network-less, non-root container with a hard timeout enforced from the host.
import { spawn } from "node:child_process";
import crypto from "node:crypto";

const MAX_CONTAINER_OUTPUT = 1024 * 1024;

function b64(value) {
  return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

function buildScript({ mark, code, testCases, perCaseSec, maxOutputBytes, compileOutputBytes }) {
  const lines = [
    "set -u",
    `printf '%s' '${b64(code)}' | base64 -d > /work/main.cpp`,
    ...testCases.map((tc, i) => `printf '%s' '${b64(tc.input)}' | base64 -d > /work/case_${i}.in`),
    "g++ -O2 -std=c++17 /work/main.cpp -o /work/main 2>/tmp/compile.err",
    `echo "@@${mark}_COMPILE_CODE@@$?"`,
    `echo "@@${mark}_COMPILE_START@@"`,
    `head -c ${compileOutputBytes} /tmp/compile.err`,
    `echo "@@${mark}_COMPILE_END@@"`,
    "if [ -x /work/main ]; then",
  ];
  for (let i = 0; i < testCases.length; i++) {
    lines.push(`  timeout ${perCaseSec} /work/main < /work/case_${i}.in > /work/out_${i}.txt 2>/dev/null`);
    lines.push("  __code=$?");
    lines.push(`  echo "@@${mark}_CASE_${i}_CODE@@$__code"`);
    lines.push(`  echo "@@${mark}_CASE_${i}_START@@"`);
    lines.push(`  head -c ${maxOutputBytes} /work/out_${i}.txt`);
    lines.push(`  echo "@@${mark}_CASE_${i}_END@@"`);
  }
  lines.push("fi", `echo "@@${mark}_DONE@@"`);
  return lines.join("\n") + "\n";
}

function parseOutput(text, mark, caseCount) {
  const compileCodeMatch = text.match(new RegExp(`@@${mark}_COMPILE_CODE@@(\\d+)`));
  const compileDetailMatch = text.match(new RegExp(`@@${mark}_COMPILE_START@@([\\s\\S]*?)@@${mark}_COMPILE_END@@`));
  const cases = [];
  for (let i = 0; i < caseCount; i++) {
    const codeMatch = text.match(new RegExp(`@@${mark}_CASE_${i}_CODE@@(\\d+)`));
    if (!codeMatch) break;
    const outMatch = text.match(new RegExp(`@@${mark}_CASE_${i}_START@@([\\s\\S]*?)@@${mark}_CASE_${i}_END@@`));
    const code = Number(codeMatch[1]);
    cases.push({
      code,
      stdout: outMatch ? outMatch[1] : "",
      timeout: code === 124, // GNU timeout exit status
    });
  }
  return {
    compileCode: compileCodeMatch ? Number(compileCodeMatch[1]) : null,
    compileOk: compileCodeMatch ? Number(compileCodeMatch[1]) === 0 : false,
    compileDetail: compileDetailMatch ? compileDetailMatch[1] : "",
    cases,
    done: text.includes(`@@${mark}_DONE@@`),
  };
}

export function createDockerRunner({ image, compileTimeoutMs, maxOutputBytes, compileOutputBytes, memoryMb }) {
  async function judgeInDocker({ code, testCases, timeLimitMs, memoryLimitMb }) {
    const mark = crypto.randomBytes(6).toString("hex");
    const name = `csjudge_${mark}`;
    const perCaseSec = Math.max(0.5, timeLimitMs / 1000);
    const mem = Math.max(64, Number(memoryLimitMb) || memoryMb || 256);
    const script = buildScript({ mark, code, testCases, perCaseSec, maxOutputBytes, compileOutputBytes });
    // Leave room for compile time, every case's timeout and container startup.
    const outerBudgetMs = compileTimeoutMs + testCases.length * (timeLimitMs + 500) + 5000;

    let stdout = "";
    let stderr = "";
    let hostKilled = false;

    const args = [
      "run", "--rm", "--name", name,
      "--network", "none",
      "--memory", `${mem}m`,
      "--memory-swap", `${mem}m`,
      "--pids-limit", "64",
      "--cpus", "1",
      "--read-only",
      "--tmpfs", "/tmp:rw,nosuid,size=32m,uid=10001,gid=10001",
      // Docker adds noexec to tmpfs by default; the compiled binary must run.
      "--tmpfs", "/work:rw,exec,nosuid,size=128m,uid=10001,gid=10001",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges",
      "--user", "10001:10001",
      "-i", image, "sh", "-s",
    ];

    const result = await new Promise((resolve) => {
      const child = spawn("docker", args, { windowsHide: true });
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      const timer = setTimeout(() => {
        hostKilled = true;
        // Kill by name from outside so a stuck container cannot outlive its budget.
        try { spawn("docker", ["kill", name]); } catch {}
        try { child.kill("SIGKILL"); } catch {}
      }, outerBudgetMs);

      child.stdout.on("data", (d) => {
        if (stdout.length < MAX_CONTAINER_OUTPUT) stdout += d.toString();
      });
      child.stderr.on("data", (d) => {
        if (stderr.length < MAX_CONTAINER_OUTPUT) stderr += d.toString();
      });
      child.on("error", (err) => finish({ code: -1, stderr: String(err) }));
      child.on("close", (code) => finish({ code }));

      // Feed the script through stdin (avoids command-line length limits).
      try { child.stdin.write(script); child.stdin.end(); } catch {}
    });

    if (process.env.DEBUG_DOCKER) console.log("DOCKER RAW OUTPUT:\n" + stdout);
    const parsed = parseOutput(stdout, mark, testCases.length);
    if (!parsed.compileOk && !parsed.compileDetail) {
      parsed.compileDetail = (stderr || "Docker judge did not produce a result.").slice(0, 4000);
    }
    // Exit 137 = SIGKILL. With no host timeout this is the container (or the
    // compile/run step inside it) being OOM-killed by the Docker daemon.
    const oom = !hostKilled && (
      result.code === 137 ||
      parsed.compileCode === 137 ||
      parsed.cases.some((c) => c.code === 137)
    );
    return { ...parsed, oom, timedOut: hostKilled, exitCode: result.code };
  }

  return { judgeInDocker };
}
