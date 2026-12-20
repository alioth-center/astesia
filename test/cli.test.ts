import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { describe, test, type TestContext } from "node:test";

type Paths = { root: string; workspace: string; prompt: string; config: string; trace: string; record: string; tmp: string };
type Summary = {
  ok: boolean; reason: string | null; settled: boolean; aborted: boolean | null;
  piExitCode: number | null; piSignal: string | null; durationMs: number; tracePath: string;
};

const API_KEY = "sk-test-apikey-0001";
const MODEL = {
  provider: "test-provider", model: "test-model", baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: API_KEY,
};
const SUMMARY_KEYS = ["ok", "reason", "settled", "aborted", "piExitCode", "piSignal", "durationMs", "tracePath"];
const SETTLED = { type: "agent_settled", aborted: false };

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
  const args = [
    "--workspace", paths.workspace, "--prompt", paths.prompt, "--trace", paths.trace,
    "--model-config", paths.config, "--pi", "test/fixtures/fake-pi.mjs",
  ];
  prepare?.(paths, args);

  const record = scenario === "ok" ? paths.record : undefined;
  const child = spawn(process.execPath, ["src/cli.ts", ...args], {
    env: { ...process.env, TMPDIR: paths.tmp, FAKE_PI_SCENARIO: scenario, FAKE_PI_RECORD: record },
    stdio: ["ignore", "pipe", "pipe"], timeout: 20_000, killSignal: "SIGKILL",
  });
  let stdout = "";
  let stderr = "";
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
  assert.deepEqual(readdirSync(paths.tmp), [], `${scenario}: isolation directory left behind`);
  assert.ok(!stdout.includes(API_KEY) && !stderr.includes(API_KEY), `${scenario}: output leaked apiKey`);
  assert.equal(/^pi-driver: /m.test(stderr), code !== 0, `${scenario}: expected diagnostics only on failure`);

  if (code === 2) {
    assert.equal(stdout, "", `${scenario}: input errors must leave stdout empty`);
    return { paths, code, stderr, trace, outcome: undefined };
  }
  assert.match(stdout, /^[^\r\n]+\n$/, `${scenario}: expected one summary line`);
  const summary: Summary = JSON.parse(stdout);
  assert.deepEqual(Object.keys(summary), SUMMARY_KEYS, `${scenario}: unexpected summary fields`);
  const { durationMs, tracePath, ...outcome } = summary;
  assert.ok(Number.isInteger(durationMs) && durationMs >= 0, `${scenario}: durationMs must be a non-negative integer`);
  assert.equal(tracePath, paths.trace, `${scenario}: summary points to the wrong trace`);
  assert.equal(outcome.ok, code === 0, `${scenario}: ok must match the exit code`);
  assert.equal(outcome.reason === null, outcome.ok, `${scenario}: only failures should have a reason`);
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
  const agentDir: string = record.env.PI_CODING_AGENT_DIR;
  const childTmp: string = record.env.TMPDIR;
  const isoRoot = dirname(agentDir);
  assert.equal(basename(agentDir), "agent");
  assert.equal(basename(childTmp), "tmp");
  assert.equal(dirname(childTmp), isoRoot);
  assert.match(basename(isoRoot), /^astesia-pi-/);
  assert.equal(realpathSync(dirname(isoRoot)), realpathSync(res.paths.tmp));
  assert.equal(record.mode, 0o700);
  assert.deepEqual(record.files, ["models.json", "settings.json"]);
  const { provider, model, baseUrl, api, apiKey } = MODEL;
  assert.deepEqual(record.models, { providers: { [provider]: { baseUrl, api, apiKey, models: [{ id: model }] } } });
  assert.deepEqual(record.settings, { defaultProvider: provider, defaultModel: model, enableInstallTelemetry: false });
});

test("input boundary", async (t) => {
  const drop = (a: string[], f: string) => a.splice(a.indexOf(f), 2);
  const set = (a: string[], f: string, v: string) => { a[a.indexOf(f) + 1] = v; };
  const cfg = (p: Paths, v: unknown) => writeFileSync(p.config, typeof v === "string" ? v : JSON.stringify(v));
  const secret = "secret-cfg-fragment-001";
  const { provider: _, ...noProvider } = MODEL;
  const cases: { name: string; exit: 1 | 2; keepsOldTrace?: true; match?: RegExp; prepare: (p: Paths, a: string[]) => void }[] = [
    ...["--workspace", "--prompt", "--trace", "--model-config"].map((f) => ({
      name: `missing ${f}`, exit: 2 as const, keepsOldTrace: true as const, match: new RegExp(f),
      prepare: (_: Paths, a: string[]) => drop(a, f),
    })),
    { name: "unknown --bogus", exit: 2, keepsOldTrace: true, match: /--bogus/, prepare: (_, a) => a.push("--bogus") },
    {
      name: "missing --trace value", exit: 2, keepsOldTrace: true, match: /--trace/,
      prepare: (_, a) => { drop(a, "--trace"); a.push("--trace"); },
    },
    { name: "empty --pi value", exit: 2, keepsOldTrace: true, match: /--pi/, prepare: (_, a) => set(a, "--pi", "") },
    { name: "extra positional", exit: 2, keepsOldTrace: true, match: /positional/i, prepare: (_, a) => a.push("extra") },
    { name: "workspace missing", exit: 2, match: /workspace/, prepare: (p) => rmSync(p.workspace, { recursive: true }) },
    { name: "workspace file", exit: 2, match: /workspace/i, prepare: (p, a) => set(a, "--workspace", p.prompt) },
    { name: "prompt missing", exit: 2, match: /prompt/i, prepare: (p) => rmSync(p.prompt) },
    { name: "prompt whitespace", exit: 2, match: /prompt/i, prepare: (p) => writeFileSync(p.prompt, "   \n\t") },
    {
      name: "trace parent missing", exit: 2, match: /trace/i,
      prepare: (p, a) => { p.trace = join(p.root, "missing-dir", "trace.jsonl"); set(a, "--trace", p.trace); },
    },
    { name: "config missing", exit: 2, match: /failed to read model config/, prepare: (p) => rmSync(p.config) },
    { name: "config invalid JSON", exit: 2, match: /not valid JSON/, prepare: (p) => cfg(p, `{"${secret}":"${API_KEY}"`) },
    { name: "config array", exit: 2, match: /JSON object/, prepare: (p) => cfg(p, [MODEL]) },
    { name: "config missing provider", exit: 2, match: /fields: provider/, prepare: (p) => cfg(p, noProvider) },
    { name: "config empty apiKey", exit: 2, match: /fields: apiKey/, prepare: (p) => cfg(p, { ...MODEL, apiKey: "" }) },
    { name: "config non-string model", exit: 2, match: /fields: model/, prepare: (p) => cfg(p, { ...MODEL, model: 123 }) },
    { name: "missing --pi", exit: 1, prepare: (p, a) => set(a, "--pi", join(p.root, "missing-pi")) },
    { name: "non-executable --pi", exit: 1, prepare: (p, a) => set(a, "--pi", p.prompt) },
  ];
  for (const c of cases) {
    const res = await runCli(t, "ok", (p, a) => {
      if (c.keepsOldTrace) writeFileSync(p.trace, "old-trace\n");
      c.prepare(p, a);
    });
    assert.equal(res.code, c.exit, c.name);
    if (c.exit === 1) {
      assert.deepEqual(res.outcome, {
        ok: false, reason: "spawn_failed", settled: false, aborted: null, piExitCode: null, piSignal: null,
      }, c.name);
      assert.equal(res.trace, "", c.name);
      continue;
    }
    assert.match(res.stderr, /^pi-driver: usage:/m, c.name);
    const diagnostic = res.stderr.match(/^pi-driver: (.+)$/m)?.[1];
    assert.ok(diagnostic && c.match?.test(diagnostic), `${c.name}: ${diagnostic}`);
    assert.ok(!res.stderr.includes(secret), c.name);
    assert.equal(existsSync(res.paths.record), false, c.name);
    assert.equal(res.trace, c.keepsOldTrace ? "old-trace\n" : undefined, c.name);
    if (dirname(res.paths.trace) !== res.paths.root) assert.equal(existsSync(dirname(res.paths.trace)), false, c.name);
  }
});

test("wire frames", async (t) => {
  const prompt = "\nfirst 'q' \"d\" \\ line\na\u2028b\u2029c\n\n";
  const echo = await runCli(t, "echo", (p) => { writeFileSync(p.prompt, prompt); writeFileSync(p.trace, "old-trace\n"); });
  assert.equal(echo.code, 0);
  const echoEvents = parseTrace(echo.trace);
  const line = echoEvents[0]?.line;
  assert.doesNotMatch(line, /[\n\u2028\u2029]/);
  assert.ok(line.includes("\\u2028") && line.includes("\\u2029"));
  assert.deepEqual(JSON.parse(line), { id: "prompt", type: "prompt", message: prompt });
  assert.deepEqual(echoEvents, [
    { type: "echo", line }, { type: "response", command: "prompt", success: true, data: { disposition: "started" } },
    SETTLED, { type: "eof" },
  ]);

  const frames = await runCli(t, "frames");
  assert.equal(frames.code, 0);
  assert.ok(!frames.trace!.includes("PI-STDERR-MARK"));
  assert.deepEqual(parseTrace(frames.trace), [
    { type: "frame", text: "中文" }, { type: "frame", text: "crlf" }, { type: "frame", text: "a\u2028b\u2029c" }, SETTLED,
  ]);
});

test("settled outcomes", async (t) => {
  const msg = (stopReason: string) => ({ type: "message_end", message: { role: "assistant", stopReason } });
  const retryEnd = (success: boolean) => ({ type: "auto_retry_end", success });
  const tools = [{ type: "tool_execution_start" }, { type: "tool_execution_end" }];
  const cases = [
    {
      scenario: "retry-ok", reason: null,
      events: [
        ...tools, msg("error"), { type: "agent_end", willRetry: true }, { type: "auto_retry_start" },
        msg("stop"), retryEnd(true), { type: "agent_end", willRetry: false },
        SETTLED, { type: "eof" },
      ],
    },
    { scenario: "retry-fail", reason: "retry_failed", events: [retryEnd(false), msg("error"), SETTLED] },
    { scenario: "aborted", reason: "settled_aborted", aborted: true, events: [...tools, { ...SETTLED, aborted: true }] },
    { scenario: "assistant-error", reason: "assistant_error", events: [msg("error"), SETTLED] },
    { scenario: "assistant-aborted", reason: "assistant_error", events: [msg("aborted"), SETTLED] },
  ];
  for (const { scenario, reason, aborted = false, events } of cases) {
    const res = await runCli(t, scenario);
    const ok = reason === null;
    assert.equal(res.code, ok ? 0 : 1, scenario);
    assert.deepEqual(res.outcome, { ok, reason, settled: true, aborted, piExitCode: 0, piSignal: null }, scenario);
    assert.deepEqual(parseTrace(res.trace), events, scenario);
  }
});

test("abnormal closure", async (t) => {
  const steps = [1, 2, 3].map((n) => ({ type: "step", n }));
  const cases = [
    {
      scenario: "exit-3", reason: "pi_exit_abnormal", settled: true, aborted: false, piExitCode: 3,
      stderrIncludes: ["pi stderr (tail):", "PI-STDERR-TAIL", "***"], stderrExcludes: ["PI-STDERR-HEAD", API_KEY, "apikey-0001"],
    },
    { scenario: "boot", reason: "not_settled", piExitCode: 2, stderrIncludes: ["PI-BOOT-ERR"], expectEmptyTrace: true },
    {
      scenario: "rejected", reason: "prompt_not_started", piExitCode: 0, stderrExcludes: ["disposition=handled"],
      events: [{ type: "response", command: "prompt", success: false }, { type: "eof" }],
    },
    {
      scenario: "handled", reason: "prompt_not_started", piExitCode: 0, stderrIncludes: ["disposition=handled"],
      events: [{ type: "response", command: "prompt", success: true, data: { disposition: "handled" } }, { type: "eof" }],
    },
    { scenario: "crash", reason: "not_settled", piExitCode: 9, events: steps },
    { scenario: "killed", reason: "not_settled", piExitCode: null, piSignal: "SIGKILL", events: steps },
  ];
  for (const c of cases) {
    const res = await runCli(t, c.scenario);
    assert.equal(res.code, 1, c.scenario);
    assert.deepEqual(res.outcome, {
      ok: false, reason: c.reason, settled: c.settled ?? false, aborted: c.aborted ?? null,
      piExitCode: c.piExitCode, piSignal: c.piSignal ?? null,
    }, c.scenario);
    assert.ok(res.stderr.includes(`run failed: ${c.reason}`), c.scenario);
    for (const s of c.stderrExcludes ?? []) assert.ok(!res.stderr.includes(s), `${c.scenario}: unexpected ${s}`);
    for (const s of c.stderrIncludes ?? []) assert.ok(res.stderr.includes(s), `${c.scenario}: missing ${s}`);
    if (c.expectEmptyTrace) assert.equal(res.trace, "", c.scenario);
    if (c.events) assert.deepEqual(parseTrace(res.trace), c.events, c.scenario);
  }
});

describe("shutdown signals", { concurrency: true }, () => {
  test("shutdown timeout escalates TERM to KILL", async (t) => {
    const res = await runCli(t, "stubborn");
    assert.equal(res.code, 1);
    assert.deepEqual(res.outcome, {
      ok: false, reason: "shutdown_timeout", settled: true, aborted: false, piExitCode: null, piSignal: "SIGKILL",
    });
    assert.deepEqual(parseTrace(res.trace), [SETTLED, { type: "signal", signal: "SIGTERM" }]);
  });

  const cases = [["hang", "SIGINT", "SIGTERM"], ["hang", "SIGTERM", "SIGTERM"], ["hang-ignore", "SIGTERM", "SIGKILL"]] as const;
  for (const [scenario, interrupt, piSignal] of cases) {
    test(`${scenario} interrupted by ${interrupt}`, async (t) => {
      const res = await runCli(t, scenario, undefined, interrupt);
      assert.equal(res.code, 1);
      assert.deepEqual(res.outcome, {
        ok: false, reason: "interrupted", settled: false, aborted: null, piExitCode: null, piSignal,
      });
      assert.ok(res.stderr.includes(`received ${interrupt}`));
      assert.ok(parseTrace(res.trace).some((e) => e.type === "tick"));
    });
  }
});
