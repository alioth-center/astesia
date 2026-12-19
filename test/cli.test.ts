import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";

type Paths = { root: string; workspace: string; prompt: string; config: string; trace: string; record: string; tmp: string };
type Summary = {
  ok: boolean; reason: string | null; settled: boolean; aborted: boolean | null;
  piExitCode: number | null; piSignal: string | null; durationMs: number; tracePath: string;
};

const API_KEY = "sk-test-apikey-0001";
const MODEL = { provider: "test-provider", model: "test-model", baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: API_KEY };
const SUMMARY_KEYS = ["ok", "reason", "settled", "aborted", "piExitCode", "piSignal", "durationMs", "tracePath"];

async function runCli(
  t: TestContext, scenario: string, prepare?: (paths: Paths, args: string[]) => void, interrupt?: "SIGINT" | "SIGTERM",
) {
  const root = mkdtempSync(resolve(tmpdir(), "astesia-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths: Paths = {
    root, workspace: join(root, "workspace"), prompt: join(root, "prompt.md"), config: join(root, "model.json"),
    trace: join(root, "trace.jsonl"), record: join(root, "record.json"), tmp: join(root, "tmp"),
  };
  mkdirSync(paths.workspace);
  mkdirSync(paths.tmp);
  writeFileSync(paths.prompt, "Run test task.\n");
  writeFileSync(paths.config, JSON.stringify({ ...MODEL, extraField: "ignored" }));
  const args = ["--workspace", paths.workspace, "--prompt", paths.prompt, "--trace", paths.trace, "--model-config", paths.config, "--pi", "test/fixtures/fake-pi.mjs"];
  prepare?.(paths, args);

  const child = spawn(process.execPath, ["src/cli.ts", ...args], {
    env: {
      ...process.env, TMPDIR: paths.tmp, FAKE_PI_SCENARIO: scenario,
      FAKE_PI_RECORD: scenario === "ok" ? paths.record : undefined,
    },
    stdio: ["ignore", "pipe", "pipe"], timeout: 20_000, killSignal: "SIGKILL",
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const poll = interrupt && setInterval(() => {
    if (!statSync(paths.trace, { throwIfNoEntry: false })?.size) return;
    clearInterval(poll);
    child.kill(interrupt);
  }, 20);
  const [code, signal] = await once(child, "close").finally(() => clearInterval(poll));

  assert.ok(code === 0 || code === 1 || code === 2, `${scenario}: unexpected code=${code} signal=${signal}`);
  const trace = existsSync(paths.trace) ? readFileSync(paths.trace, "utf8") : undefined;
  assert.deepEqual(readdirSync(paths.tmp), []);
  assert.ok(!stdout.includes(API_KEY) && !stderr.includes(API_KEY), "output leaked apiKey");
  assert.equal(/^pi-driver: /m.test(stderr), code !== 0);

  if (code === 2) {
    assert.equal(stdout, "");
    return { paths, code, stderr, trace, outcome: undefined };
  }
  assert.match(stdout, /^[^\r\n]+\n$/);
  const summary: Summary = JSON.parse(stdout);
  assert.deepEqual(Object.keys(summary), SUMMARY_KEYS);
  const { durationMs, tracePath, ...outcome } = summary;
  assert.ok(Number.isInteger(durationMs) && durationMs >= 0);
  assert.equal(tracePath, paths.trace);
  assert.equal(outcome.ok, code === 0);
  assert.equal(outcome.reason === null, outcome.ok);
  return { paths, code, stderr, trace, outcome };
}

function parseTrace(trace: string | undefined) {
  assert.ok(trace && trace.endsWith("\n") && !trace.includes("\r"), "trace must use LF");
  return trace.slice(0, -1).split("\n").map((line) => JSON.parse(line));
}

test("isolated run", async (t) => {
  const res = await runCli(t, "ok", (p) => { p.tmp = relative(process.cwd(), p.tmp); });
  assert.equal(res.code, 0);
  assert.deepEqual(res.outcome, { ok: true, reason: null, settled: true, aborted: false, piExitCode: 0, piSignal: null });
  const record = JSON.parse(readFileSync(res.paths.record, "utf8"));
  assert.deepEqual(record.argv, ["--mode", "rpc", "--no-approve", "--no-extensions", "--no-session"]);
  assert.equal(realpathSync(record.cwd), realpathSync(res.paths.workspace));
  assert.equal(record.env.HOME, process.env.HOME);
  assert.equal(record.env.PATH, process.env.PATH);
  assert.equal(record.env.PI_OFFLINE, "1");
  const agentDir: string = record.env.PI_CODING_AGENT_DIR, childTmp: string = record.env.TMPDIR, isoRoot = dirname(agentDir);
  assert.equal(basename(agentDir), "agent");
  assert.equal(basename(childTmp), "tmp");
  assert.equal(dirname(childTmp), isoRoot);
  assert.match(basename(isoRoot), /^astesia-pi-/);
  assert.equal(realpathSync(dirname(isoRoot)), realpathSync(res.paths.tmp));
  assert.equal(record.mode, 0o700);
  assert.deepEqual(record.files, ["models.json", "settings.json"]);
  assert.deepEqual(record.models, {
    providers: { [MODEL.provider]: { baseUrl: MODEL.baseUrl, api: MODEL.api, apiKey: MODEL.apiKey, models: [{ id: MODEL.model }] } },
  });
  assert.deepEqual(record.settings, { defaultProvider: MODEL.provider, defaultModel: MODEL.model, enableInstallTelemetry: false });
});

test("input boundary", async (t) => {
  const drop = (a: string[], f: string) => a.splice(a.indexOf(f), 2);
  const set = (a: string[], f: string, v: string) => { a[a.indexOf(f) + 1] = v; };
  const cfg = (p: Paths, v: unknown) => writeFileSync(p.config, typeof v === "string" ? v : JSON.stringify(v));
  const secret = "secret-cfg-fragment-001", { provider: _, ...noProvider } = MODEL;
  const cases: { name: string; exit: 1 | 2; old?: true; match?: RegExp; prepare: (p: Paths, a: string[]) => void }[] = [
    ...["--workspace", "--prompt", "--trace", "--model-config"].map((f) => ({
      name: `missing ${f}`, exit: 2 as const, old: true as const, match: new RegExp(f),
      prepare: (_: Paths, a: string[]) => drop(a, f),
    })),
    { name: "unknown --bogus", exit: 2, old: true, match: /--bogus/, prepare: (_, a) => { a.push("--bogus"); } },
    { name: "missing --trace value", exit: 2, old: true, match: /--trace/, prepare: (_, a) => { drop(a, "--trace"); a.push("--trace"); } },
    { name: "empty --pi value", exit: 2, old: true, match: /--pi/, prepare: (_, a) => set(a, "--pi", "") },
    { name: "extra positional", exit: 2, old: true, match: /extra-positional|positional/i, prepare: (_, a) => { a.push("extra-positional"); } },
    { name: "workspace missing", exit: 2, match: /missing-ws/, prepare: (p, a) => set(a, "--workspace", join(p.root, "missing-ws")) },
    { name: "workspace file", exit: 2, match: /workspace/i, prepare: (p) => { rmSync(p.workspace, { recursive: true }); writeFileSync(p.workspace, "x"); } },
    { name: "prompt missing", exit: 2, match: /prompt/i, prepare: (p) => rmSync(p.prompt) },
    { name: "prompt whitespace", exit: 2, match: /prompt/i, prepare: (p) => writeFileSync(p.prompt, "   \n\t") },
    { name: "trace parent missing", exit: 2, match: /trace/i, prepare: (p, a) => { p.trace = join(p.root, "missing-dir", "trace.jsonl"); set(a, "--trace", p.trace); } },
    { name: "config invalid json", exit: 2, match: /model-config|json/i, prepare: (p) => cfg(p, `{"provider":"${secret}","apiKey":"${API_KEY}"`) },
    { name: "config array", exit: 2, match: /JSON 对象/, prepare: (p) => cfg(p, [MODEL]) },
    { name: "config missing provider", exit: 2, match: /provider/, prepare: (p) => cfg(p, noProvider) },
    { name: "config empty apiKey", exit: 2, match: /apiKey/, prepare: (p) => cfg(p, { ...MODEL, apiKey: "" }) },
    { name: "config non-string model", exit: 2, match: /model/, prepare: (p) => cfg(p, { ...MODEL, model: 123 }) },
    { name: "missing --pi", exit: 1, prepare: (p, a) => set(a, "--pi", join(p.root, "missing-pi")) },
    { name: "non-executable --pi", exit: 1, prepare: (p, a) => { const f = join(p.root, "plain-pi"); writeFileSync(f, "x", { mode: 0o644 }); set(a, "--pi", f); } },
  ];
  for (const c of cases) {
    const res = await runCli(t, "ok", (p, a) => { if (c.old) writeFileSync(p.trace, "old-trace\n"); c.prepare(p, a); });
    assert.equal(res.code, c.exit, c.name);
    if (c.exit === 1) {
      assert.deepEqual(res.outcome, { ok: false, reason: "spawn_failed", settled: false, aborted: null, piExitCode: null, piSignal: null }, c.name);
      assert.equal(res.trace, "", c.name);
      continue;
    }
    assert.match(res.stderr, /^pi-driver: usage:/m, c.name);
    const diagnostic = res.stderr.match(/^pi-driver: (.+)$/m)?.[1];
    assert.ok(diagnostic && c.match?.test(diagnostic), `${c.name}: ${diagnostic}`);
    assert.ok(!res.stderr.includes(secret) && !/JSON\.parse|Unexpected token|Unexpected end|Expected property|Expected ','|Expected '}'|at position/i.test(res.stderr), c.name);
    assert.equal(existsSync(res.paths.record), false, c.name);
    assert.equal(res.trace, c.old ? "old-trace\n" : undefined, c.name);
    assert.equal(existsSync(res.paths.trace), Boolean(c.old), c.name);
    if (dirname(res.paths.trace) !== res.paths.root) assert.equal(existsSync(dirname(res.paths.trace)), false, c.name);
  }
});

test("wire frames", async (t) => {
  const prompt = "\nfirst 'q' \"d\" \\ line\na\u2028b\u2029c\n\n";
  const echo = await runCli(t, "echo", (p) => { writeFileSync(p.prompt, prompt); writeFileSync(p.trace, "old-1\nold-2\nold-3\n"); });
  assert.equal(echo.code, 0);
  const echoEvents = parseTrace(echo.trace);
  const line = echoEvents[0]?.line;
  assert.ok(typeof line === "string" && !/[\n\u2028\u2029]/.test(line) && line.includes("\\u2028") && line.includes("\\u2029") && !echo.trace!.includes("old-"));
  assert.deepEqual(JSON.parse(line), { id: "prompt", type: "prompt", message: prompt });
  assert.deepEqual(echoEvents, [{ type: "echo", line }, { type: "response", command: "prompt", success: true, data: { disposition: "started" } }, { type: "agent_settled", aborted: false }, { type: "eof" }]);

  const frames = await runCli(t, "frames");
  assert.equal(frames.code, 0);
  const frameEvents = parseTrace(frames.trace);
  assert.ok(!frames.trace!.includes("PI-STDERR-MARK"));
  assert.deepEqual(frameEvents, [{ type: "frame", text: "中文" }, { type: "frame", text: "crlf" }, { type: "frame", text: "a\u2028b\u2029c" }, { type: "agent_settled", aborted: false }]);
});

test("settled outcomes", async (t) => {
  const msg = (stopReason: string) => ({ type: "message_end", message: { role: "assistant", stopReason } });
  const cases: { scenario: string; exit: 0 | 1; reason: string | null; aborted: boolean; events: object[] }[] = [
    {
      scenario: "retry-ok", exit: 0, reason: null, aborted: false,
      events: [
        { type: "tool_execution_start" }, { type: "tool_execution_end" },
        msg("error"), { type: "agent_end", willRetry: true }, { type: "auto_retry_start" },
        msg("stop"), { type: "auto_retry_end", success: true }, { type: "agent_end", willRetry: false },
        { type: "agent_settled", aborted: false }, { type: "eof" },
      ],
    },
    { scenario: "retry-fail", exit: 1, reason: "retry_failed", aborted: false, events: [{ type: "auto_retry_end", success: false }, msg("error"), { type: "agent_settled", aborted: false }] },
    { scenario: "aborted", exit: 1, reason: "settled_aborted", aborted: true, events: [{ type: "tool_execution_start" }, { type: "tool_execution_end" }, { type: "agent_settled", aborted: true }] },
    { scenario: "assistant-error", exit: 1, reason: "assistant_error", aborted: false, events: [msg("error"), { type: "agent_settled", aborted: false }] },
    { scenario: "assistant-aborted", exit: 1, reason: "assistant_error", aborted: false, events: [msg("aborted"), { type: "agent_settled", aborted: false }] },
  ];
  for (const c of cases) {
    const res = await runCli(t, c.scenario);
    assert.equal(res.code, c.exit, c.scenario);
    assert.deepEqual(res.outcome, { ok: c.exit === 0, reason: c.reason, settled: true, aborted: c.aborted, piExitCode: 0, piSignal: null }, c.scenario);
    assert.deepEqual(parseTrace(res.trace), c.events, c.scenario);
  }
});

test("abnormal closure", async (t) => {
  const steps = [1, 2, 3].map((n) => ({ type: "step", n }));
  const cases: {
    scenario: string; reason: string; piExitCode: number | null; piSignal: string | null;
    settled?: boolean; aborted?: boolean; has?: string[]; absent?: string[]; trace?: ""; events?: object[];
  }[] = [
    { scenario: "exit-3", reason: "pi_exit_abnormal", settled: true, aborted: false, piExitCode: 3, piSignal: null, has: ["pi stderr (tail):", "PI-STDERR-TAIL", "***"], absent: ["PI-STDERR-HEAD", API_KEY] },
    { scenario: "boot", reason: "not_settled", piExitCode: 2, piSignal: null, has: ["PI-BOOT-ERR"], trace: "" },
    { scenario: "rejected", reason: "prompt_not_started", piExitCode: 0, piSignal: null, absent: ["disposition=handled"], events: [{ type: "response", command: "prompt", success: false }, { type: "eof" }] },
    { scenario: "handled", reason: "prompt_not_started", piExitCode: 0, piSignal: null, has: ["disposition=handled"], events: [{ type: "response", command: "prompt", success: true, data: { disposition: "handled" } }, { type: "eof" }] },
    { scenario: "crash", reason: "not_settled", piExitCode: 9, piSignal: null, events: steps },
    { scenario: "killed", reason: "not_settled", piExitCode: null, piSignal: "SIGKILL", events: steps },
  ];
  for (const c of cases) {
    const res = await runCli(t, c.scenario);
    assert.equal(res.code, 1, c.scenario);
    assert.deepEqual(res.outcome, {
      ok: false, reason: c.reason, settled: c.settled ?? false, aborted: c.aborted ?? null,
      piExitCode: c.piExitCode, piSignal: c.piSignal,
    }, c.scenario);
    assert.ok(res.stderr.includes(`run failed: ${c.reason}`), c.scenario);
    for (const s of c.has ?? []) assert.ok(res.stderr.includes(s), `${c.scenario}: missing ${s}`);
    for (const s of c.absent ?? []) assert.ok(!res.stderr.includes(s), `${c.scenario}: unexpected ${s}`);
    if (c.trace === "") assert.equal(res.trace, "", c.scenario);
    if (c.events) assert.deepEqual(parseTrace(res.trace), c.events, c.scenario);
  }
});

describe("shutdown signals", { concurrency: true }, () => {
  test("shutdown timeout escalates TERM to KILL", async (t) => {
    const res = await runCli(t, "stubborn");
    assert.equal(res.code, 1);
    assert.deepEqual(res.outcome, { ok: false, reason: "shutdown_timeout", settled: true, aborted: false, piExitCode: null, piSignal: "SIGKILL" });
    assert.deepEqual(parseTrace(res.trace), [{ type: "agent_settled", aborted: false }, { type: "signal", signal: "SIGTERM" }]);
  });

  for (const [scenario, interrupt, piSignal] of [["hang", "SIGINT", "SIGTERM"], ["hang", "SIGTERM", "SIGTERM"], ["hang-ignore", "SIGTERM", "SIGKILL"]] as const) {
    test(`${scenario} interrupted by ${interrupt}`, async (t) => {
      const res = await runCli(t, scenario, undefined, interrupt);
      assert.equal(res.code, 1);
      assert.deepEqual(res.outcome, { ok: false, reason: "interrupted", settled: false, aborted: null, piExitCode: null, piSignal });
      assert.ok(res.stderr.includes(`received ${interrupt}`));
      assert.ok(parseTrace(res.trace).some((e) => e.type === "tick"));
    });
  }
});
