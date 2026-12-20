import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

export type FailureReason =
  | "interrupted"
  | "spawn_failed"
  | "prompt_not_started"
  | "not_settled"
  | "settled_aborted"
  | "retry_failed"
  | "assistant_error"
  | "shutdown_timeout"
  | "pi_exit_abnormal";

export type PiRunResult = {
  spawnFailed: boolean;
  promptNotStarted: boolean;
  detail: string | null;
  settled: boolean;
  aborted: boolean | null;
  retryFailed: boolean;
  lastStopReason: string | null;
  forced: boolean;
  interrupted: boolean;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stderrTail: string;
};

export type RunPiOptions = {
  piPath: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  apiKey: string;
  promptText: string;
  traceFd: number;
  signal: AbortSignal;
};

const PI_ARGS = ["--mode", "rpc", "--no-approve", "--no-extensions", "--no-session"] as const;
const EOF_GRACE_MS = 5000;
const KILL_GRACE_MS = 3000;
const STDERR_TAIL_CHARS = 8192;

export function splitLines(onLine: (line: string) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  return (chunk: Buffer) => {
    const lines = (pending + decoder.write(chunk)).split("\n");
    pending = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.length > 0) onLine(line);
    }
  };
}

export function failureReason(result: PiRunResult): FailureReason | null {
  if (result.interrupted) return "interrupted";
  if (result.spawnFailed) return "spawn_failed";
  if (result.promptNotStarted) return "prompt_not_started";
  if (!result.settled) return "not_settled";
  if (result.aborted === true) return "settled_aborted";
  if (result.retryFailed) return "retry_failed";
  if (result.lastStopReason === "error" || result.lastStopReason === "aborted") return "assistant_error";
  if (result.forced) return "shutdown_timeout";
  if (result.exitCode !== 0) return "pi_exit_abnormal";
  return null;
}

export async function runPi(options: RunPiOptions): Promise<PiRunResult> {
  const { piPath, workspace, env, apiKey, promptText, traceFd, signal } = options;
  const result: PiRunResult = {
    spawnFailed: false, promptNotStarted: false, detail: null,
    settled: false, aborted: null, retryFailed: false, lastStopReason: null,
    forced: false, interrupted: false,
    exitCode: null, signal: null, durationMs: 0, stderrTail: "",
  };
  let eofTimer: NodeJS.Timeout | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let traceError: unknown;

  const startMs = performance.now();
  const child = spawn(piPath, PI_ARGS, { cwd: workspace, env, stdio: "pipe" });

  const terminate = () => {
    if (killTimer) return;
    clearTimeout(eofTimer);
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
  };

  const closeStdin = () => {
    if (eofTimer) return;
    child.stdin.end();
    eofTimer = setTimeout(() => {
      result.forced = true;
      terminate();
    }, EOF_GRACE_MS);
  };

  const handleLine = (line: string) => {
    if (traceError) return;
    try {
      writeSync(traceFd, line + "\n");
    } catch (error) {
      traceError = error;
      terminate();
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return; }
    if (!parsed || typeof parsed !== "object") return;
    const event = parsed as {
      type?: unknown; command?: unknown; success?: unknown; error?: unknown; aborted?: unknown;
      data?: { disposition?: unknown } | null; message?: { role?: unknown; stopReason?: unknown } | null;
    };
    if (event.type === "response" && event.command === "prompt") {
      // A command or extension that handled the prompt starts no turn and emits no agent_settled.
      const handled = event.data?.disposition === "handled";
      if (event.success !== true || handled) {
        result.promptNotStarted = true;
        if (typeof event.error === "string" && event.error) result.detail = event.error;
        else if (handled) result.detail = "disposition=handled";
        closeStdin();
      }
    } else if (event.type === "message_end" && event.message?.role === "assistant") {
      result.lastStopReason = typeof event.message.stopReason === "string" ? event.message.stopReason : null;
    } else if (event.type === "auto_retry_end" && event.success === false) {
      result.retryFailed = true;
    } else if (event.type === "agent_settled") {
      // An agent_end can precede an automatic retry, so wait for agent_settled.
      result.settled = true;
      result.aborted = event.aborted === true;
      closeStdin();
    }
  };

  return new Promise<PiRunResult>((resolve, reject) => {
    const onAbort = () => {
      result.interrupted = true;
      terminate();
    };
    child.stdout.on("data", splitLines(handleLine));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      const tail = result.stderrTail + chunk;
      result.stderrTail = (apiKey ? tail.replaceAll(apiKey, "***") : tail).slice(-STDERR_TAIL_CHARS);
    });
    child.stdin.on("error", () => {});
    child.on("error", (err) => {
      result.spawnFailed = true;
      result.detail = err.message;
    });
    child.on("close", (code, exitSignal) => {
      clearTimeout(eofTimer);
      clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
      if (traceError) return reject(traceError);
      result.exitCode = result.spawnFailed ? null : code;
      result.signal = exitSignal;
      result.durationMs = Math.round(performance.now() - startMs);
      resolve(result);
    });

    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    // Escape JS line separators U+2028 and U+2029 so the JSONL prompt stays on one line.
    const prompt = JSON.stringify({ id: "prompt", type: "prompt", message: promptText })
      .replaceAll("\u2028", "\\u2028")
      .replaceAll("\u2029", "\\u2029");
    child.stdin.write(prompt + "\n");
  });
}
